/**
 * 整库备份导出（换机迁移）。
 *
 * 一个 .lfbak 文件包含：数据库（app_configs 清空）+ jobs + billing + uploads +
 * metrics + 便携模型/网络配置。数据库与配置在加密载荷内，文件本身使用
 * AES-256-GCM 加密并由 HMAC-SHA256 签名；恢复前必须先验签。
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { readModelConfigSnapshot } from '../config/model-config.js';
import { readNetworkConfigSnapshot } from '../config/network-config.js';
import {
  checkDatabaseIntegrity,
  clearAppConfigsInFile,
  countAppConfigs,
  vacuumInto,
} from '../db/backup.js';
import { getDb } from '../db/driver.js';
import { appliedMigrations } from '../db/migrate.js';
import type { RuntimePaths } from '../runtime/paths.js';

import {
  readBackupArchive,
  writeBackupArchive,
  type BackupArchiveHeader,
} from './archive.js';

export const BACKUP_EXTENSION = '.lfbak';

export interface BackupMeta {
  formatVersion: 2;
  appVersion: string;
  schemaVersion: string;
  createdAt: string;
  platform: string;
  included: string[];
  excluded: string[];
  configIncluded: boolean;
  uploadsIncluded: boolean;
  fileCount: number;
  bytes: number;
  sha256: string;
  restoreNotes: string;
}

export interface BackupResult {
  file: string;
  meta: BackupMeta;
}

export interface VerifyResult {
  ok: boolean;
  issues: string[];
  meta: BackupMeta | null;
}

const INCLUDED = ['db', 'jobs', 'billing', 'uploads', 'config', 'metrics'] as const;
const EXCLUDED = ['logs', 'backups', 'profile'] as const;
const CONFIG_ENTRY = 'config/portable-config.json';
const DB_ENTRY = 'db/listingfoundry.db';

function currentSchemaVersion(): string {
  try {
    const applied = appliedMigrations(getDb());
    return applied.at(-1) ?? '0001_init_sqlite.sql';
  } catch {
    return '0001_init_sqlite.sql';
  }
}

async function sha256File(file: string): Promise<string> {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

async function collectFiles(
  dataRoot: string,
  relative: string,
  files: Array<{ path: string; data: Buffer }>,
): Promise<void> {
  const dir = path.join(dataRoot, relative);
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      await collectFiles(dataRoot, child, files);
    } else if (entry.isFile()) {
      files.push({ path: child, data: await readFile(path.join(dataRoot, child)) });
    }
  }
}

/** 生成整库备份文件；manifest 最后随加密容器一起写入。 */
export async function createBackup(options: {
  paths: RuntimePaths;
  targetFile: string;
  appVersion: string;
  platform?: string;
  now?: Date;
}): Promise<BackupResult> {
  const { paths } = options;
  const targetFile = path.resolve(options.targetFile);
  const createdAt = (options.now ?? new Date()).toISOString();
  const platform = options.platform ?? `${process.platform}-${process.arch}`;
  const staging = await mkdtemp(path.join(tmpdir(), 'lf-backup-stage-'));
  const files: Array<{ path: string; data: Buffer }> = [];

  try {
    const dbCopy = path.join(staging, 'listingfoundry.db');
    vacuumInto(paths.dbFile, dbCopy);
    clearAppConfigsInFile(dbCopy);
    const integrity = checkDatabaseIntegrity(dbCopy);
    if (!integrity.ok) throw new Error(`备份数据库校验失败：${integrity.detail}`);
    if (countAppConfigs(dbCopy) !== 0) throw new Error('备份数据库 app_configs 未清空');
    files.push({ path: DB_ENTRY, data: await readFile(dbCopy) });

    for (const dir of ['jobs', 'billing', 'uploads', 'metrics'] as const) {
      await collectFiles(paths.dataRoot, dir, files);
    }

    let model: unknown = null;
    try {
      model = await readModelConfigSnapshot();
    } catch {
      // 仅使用 .env 且没有应用内保存配置时，模型快照为空
    }
    const network = await readNetworkConfigSnapshot();
    files.push({
      path: CONFIG_ENTRY,
      data: Buffer.from(JSON.stringify({ version: 1, model, network }, null, 2), 'utf8'),
    });

    const header: Omit<BackupArchiveHeader, 'algorithm' | 'iv' | 'tag' | 'files'> = {
      format: 'listingfoundry-backup',
      version: 2,
      createdAt,
      appVersion: options.appVersion,
      schemaVersion: currentSchemaVersion(),
      platform,
      configIncluded: true,
      uploadsIncluded: true,
      included: [...INCLUDED],
      excluded: [...EXCLUDED],
    };
    const written = await writeBackupArchive(targetFile, { header, files });
    return {
      file: targetFile,
      meta: {
        formatVersion: 2,
        appVersion: header.appVersion,
        schemaVersion: header.schemaVersion,
        createdAt: header.createdAt,
        platform: header.platform,
        included: [...INCLUDED],
        excluded: [...EXCLUDED],
        configIncluded: true,
        uploadsIncluded: true,
        fileCount: files.length,
        bytes: written.bytes,
        sha256: written.sha256,
        restoreNotes: '整库备份：恢复后应用会自动重启，模型/代理配置与上传图随备份恢复。',
      },
    };
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

function metaFromHeader(header: BackupArchiveHeader, bytes: number, sha256: string): BackupMeta {
  return {
    formatVersion: 2,
    appVersion: header.appVersion,
    schemaVersion: header.schemaVersion,
    createdAt: header.createdAt,
    platform: header.platform,
    included: header.included,
    excluded: header.excluded,
    configIncluded: header.configIncluded,
    uploadsIncluded: header.uploadsIncluded,
    fileCount: header.files.length,
    bytes,
    sha256,
    restoreNotes: '整库备份：恢复后应用会自动重启，模型/代理配置与上传图随备份恢复。',
  };
}

/** 校验备份：先验签/解密，再校验 schema、DB 完整性与 app_configs 已清空。 */
export async function verifyBackup(
  backupFile: string,
  currentVersion = currentSchemaVersion(),
): Promise<VerifyResult> {
  const file = path.resolve(backupFile);
  let archive;
  try {
    archive = await readBackupArchive(file);
  } catch (error) {
    return {
      ok: false,
      issues: [error instanceof Error ? error.message : '备份文件无法读取'],
      meta: null,
    };
  }

  const issues: string[] = [];
  const { header, files } = archive;
  if (header.schemaVersion > currentVersion) {
    issues.push(`备份 schemaVersion ${header.schemaVersion} 高于当前应用 ${currentVersion}，请先升级应用`);
  }
  const dbEntry = files.find((entry) => entry.path === DB_ENTRY);
  if (!dbEntry) {
    issues.push('备份中缺少数据库文件');
  } else {
    const tmp = await mkdtemp(path.join(tmpdir(), 'lf-backup-verify-'));
    try {
      const dbFile = path.join(tmp, 'listingfoundry.db');
      await writeFile(dbFile, dbEntry.data);
      const integrity = checkDatabaseIntegrity(dbFile);
      if (!integrity.ok) issues.push(`数据库完整性校验失败：${integrity.detail}`);
      if (countAppConfigs(dbFile) !== 0) issues.push('备份数据库 app_configs 未清空');
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  if (!files.some((entry) => entry.path === CONFIG_ENTRY)) {
    issues.push('备份中缺少模型/网络配置快照');
  }

  const info = await stat(file).catch(() => null);
  const meta = info
    ? metaFromHeader(header, info.size, await sha256File(file).catch(() => ''))
    : null;
  return { ok: issues.length === 0, issues, meta };
}

/** 备份预览：文件数、明文载荷总字节与创建时间。 */
export async function summarizeBackup(
  backupFile: string,
): Promise<{ files: number; bytes: number; createdAt?: string }> {
  try {
    const archive = await readBackupArchive(backupFile);
    return {
      files: archive.header.files.length,
      bytes: archive.header.files.reduce((sum, entry) => sum + entry.size, 0),
      createdAt: archive.header.createdAt,
    };
  } catch {
    const info = await stat(backupFile).catch(() => null);
    return { files: 0, bytes: info?.size ?? 0 };
  }
}

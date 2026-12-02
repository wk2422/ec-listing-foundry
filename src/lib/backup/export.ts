/**
 * 用户导出备份（方案 §6.6）。
 *
 * 只备份可重建成本高的数据：DB（清空 app_configs）+ jobs + billing。
 * uploads / config / logs / profile / backups 明确不纳入，恢复后重新上传/配置即可。
 * 导出为目录而不是 ZIP，避免大包半截文件与额外依赖。
 */
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  checkDatabaseIntegrity,
  clearAppConfigsInFile,
  countAppConfigs,
  vacuumInto,
} from '../db/backup.js';
import { appliedMigrations } from '../db/migrate.js';
import { getDb } from '../db/driver.js';
import type { RuntimePaths } from '../runtime/paths.js';

export interface BackupMeta {
  formatVersion: 2;
  appVersion: string;
  schemaVersion: string;
  createdAt: string;
  platform: string;
  included: string[];
  excluded: string[];
  configStripped: boolean;
  uploadsIncluded: boolean;
  dbSha256: string;
  dbBytes: number;
  restoreNotes: string;
}

export interface BackupResult {
  dir: string;
  meta: BackupMeta;
}

export interface VerifyResult {
  ok: boolean;
  issues: string[];
  meta: BackupMeta | null;
}

const INCLUDED = ['db', 'jobs', 'billing'];
const EXCLUDED = ['uploads', 'config', 'logs', 'profile', 'backups'];

function stamp(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(
    date.getMinutes(),
  )}${pad(date.getSeconds())}`;
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  hash.update(await readFile(file));
  return hash.digest('hex');
}

async function dirStats(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const nested = await dirStats(full);
        files += nested.files;
        bytes += nested.bytes;
      } else if (entry.isFile()) {
        files += 1;
        bytes += (await stat(full)).size;
      }
    }
  } catch {
    return { files, bytes };
  }
  return { files, bytes };
}

function currentSchemaVersion(): string {
  const applied = appliedMigrations(getDb());
  return applied.at(-1) ?? '0001_init_sqlite.sql';
}

/** 生成备份目录；manifest 最后写入，半截备份不会被误认为完整。 */
export async function createBackup(options: {
  paths: RuntimePaths;
  targetParent: string;
  appVersion: string;
  platform?: string;
  now?: Date;
}): Promise<BackupResult> {
  const { paths } = options;
  const targetParent = path.resolve(options.targetParent);
  await mkdir(targetParent, { recursive: true });

  const name = `ListingFoundry-backup-${stamp(options.now ?? new Date())}`;
  const finalDir = path.join(targetParent, name);
  const stagingDir = `${finalDir}.tmp-${Date.now()}`;
  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(path.join(stagingDir, 'db'), { recursive: true });

  try {
    const dbCopy = path.join(stagingDir, 'db', 'listingfoundry.db');
    vacuumInto(paths.dbFile, dbCopy);
    clearAppConfigsInFile(dbCopy);
    const integrity = checkDatabaseIntegrity(dbCopy);
    if (!integrity.ok) throw new Error(`备份数据库校验失败：${integrity.detail}`);
    if (countAppConfigs(dbCopy) !== 0) throw new Error('备份数据库 app_configs 未清空');

    for (const entry of ['jobs', 'billing'] as const) {
      const source = path.join(paths.dataRoot, entry);
      try {
        if ((await stat(source)).isDirectory()) {
          await cp(source, path.join(stagingDir, entry), { recursive: true });
        }
      } catch {
        // 目录不存在时跳过
      }
    }

    const meta: BackupMeta = {
      formatVersion: 2,
      appVersion: options.appVersion,
      schemaVersion: currentSchemaVersion(),
      createdAt: (options.now ?? new Date()).toISOString(),
      platform: options.platform ?? `${process.platform}-${process.arch}`,
      included: [...INCLUDED],
      excluded: [...EXCLUDED],
      configStripped: true,
      uploadsIncluded: false,
      dbSha256: await sha256File(dbCopy),
      dbBytes: (await stat(dbCopy)).size,
      restoreNotes:
        '恢复后需重新配置模型/代理，并重新上传商品图；历史任务中的图片可能缺失。',
    };
    await writeFile(path.join(stagingDir, 'backup-meta.json'), JSON.stringify(meta, null, 2), 'utf8');

    await rm(finalDir, { recursive: true, force: true });
    await rename(stagingDir, finalDir);
    return { dir: finalDir, meta };
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

/** 校验备份目录：formatVersion / schemaVersion / sha256 / integrity_check。 */
export async function verifyBackup(
  backupDir: string,
  currentVersion = currentSchemaVersion(),
): Promise<VerifyResult> {
  const issues: string[] = [];
  let meta: BackupMeta | null = null;
  try {
    meta = JSON.parse(await readFile(path.join(backupDir, 'backup-meta.json'), 'utf8')) as BackupMeta;
  } catch {
    return { ok: false, issues: ['缺少或无法读取 backup-meta.json'], meta: null };
  }
  if (meta.formatVersion !== 2) issues.push(`不支持的备份格式：${String(meta.formatVersion)}`);
  if (meta.schemaVersion > currentVersion) {
    issues.push(`备份 schemaVersion ${meta.schemaVersion} 高于当前应用 ${currentVersion}，请先升级应用`);
  }
  const dbFile = path.join(backupDir, 'db', 'listingfoundry.db');
  try {
    const bytes = await stat(dbFile);
    if (meta.dbBytes !== bytes.size) issues.push('数据库字节数与 manifest 不一致');
    if ((await sha256File(dbFile)) !== meta.dbSha256) issues.push('数据库 sha256 与 manifest 不一致');
  } catch {
    issues.push('备份中缺少 db/listingfoundry.db');
  }
  if (!issues.length) {
    const integrity = checkDatabaseIntegrity(dbFile);
    if (!integrity.ok) issues.push(`数据库完整性校验失败：${integrity.detail}`);
  }
  return { ok: issues.length === 0, issues, meta };
}

/** 恢复前的备份内容统计，用于界面提示（不复制 uploads/config）。 */
export async function summarizeBackup(backupDir: string): Promise<{ files: number; bytes: number }> {
  return dirStats(backupDir);
}

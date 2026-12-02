/**
 * 从整库备份恢复（换机迁移）。
 *
 * 约束：
 * 1. 调用前必须先关闭 SQLite 连接与本地服务；
 * 2. 先验签/解密/校验，再把当前数据快照到 backups/pre-restore-*.db；
 * 3. 旧 jobs/billing/uploads/metrics/config 改名保留，配置从备份的便携快照重建；
 * 4. 全部成功后写 .restore-pending.json；失败回滚目录改名，不改数据目录指针。
 */
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { parseModelConfigSnapshot } from '../config/model-config.js';
import { parseNetworkConfigSnapshot } from '../config/network-config.js';
import { encryptValue } from '../config/secure-store.js';
import { clearAppConfigsInFile, schemaVersionOfFile, vacuumInto } from '../db/backup.js';
import { listMigrations } from '../db/migrate.js';
import type { RuntimePaths } from '../runtime/paths.js';

import { readBackupArchive } from './archive.js';
import { verifyBackup, type BackupMeta } from './export.js';

export const RESTORE_MARKER_FILE = '.restore-pending.json';

export interface RestoreMarker {
  version: 1 | 2;
  restoredAt: string;
  backupFile: string;
  backupCreatedAt: string;
  backupAppVersion: string;
  schemaVersion: string;
  configIncluded?: boolean;
  uploadsIncluded: boolean;
  notes: string;
}

export interface RestoreOptions {
  backupFile: string;
  paths: RuntimePaths;
  now?: Date;
  /** 当前应用支持的 schema 版本；缺省依次取当前库与迁移目录。 */
  currentSchemaVersion?: string;
}

export interface RestoreResult {
  backupFile: string;
  preRestoreDb: string | null;
  preRestoreSuffix: string;
  markerFile: string;
  meta: BackupMeta;
  movedAside: string[];
}

export class RestoreError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[] = []) {
    super(message);
    this.name = 'RestoreError';
    this.issues = issues;
  }
}

function stamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

function currentVersionOf(options: RestoreOptions): string {
  const version =
    options.currentSchemaVersion ??
    schemaVersionOfFile(options.paths.dbFile) ??
    listMigrations(options.paths.migrationsDir).at(-1) ??
    null;
  if (!version) throw new RestoreError('无法确定当前应用的数据库版本，已取消恢复');
  return version;
}

async function moveAside(target: string, suffix: string): Promise<string | null> {
  if (!(await pathExists(target))) return null;
  const aside = `${target}.${suffix}`;
  if (await pathExists(aside)) throw new RestoreError(`恢复暂存目录已存在：${aside}`);
  await rename(target, aside);
  return aside;
}

function portableConfigOf(files: Array<{ path: string; data: Buffer }>): {
  model?: unknown;
  network?: unknown;
} {
  const entry = files.find((file) => file.path === 'config/portable-config.json');
  if (!entry) return {};
  try {
    const parsed = JSON.parse(entry.data.toString('utf8')) as {
      model?: unknown;
      network?: unknown;
    };
    return {
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.network ? { network: parsed.network } : {}),
    };
  } catch {
    throw new RestoreError('备份中的模型/网络配置快照无法解析');
  }
}

/** 校验备份并恢复到 paths.dataRoot；成功返回恢复摘要与首启标记位置。 */
export async function restoreBackup(options: RestoreOptions): Promise<RestoreResult> {
  const { paths } = options;
  const backupFile = path.resolve(options.backupFile);
  const now = options.now ?? new Date();
  const suffix = `pre-restore-${stamp(now)}`;

  const verified = await verifyBackup(backupFile, currentVersionOf(options));
  if (!verified.ok || !verified.meta) {
    throw new RestoreError('备份校验失败，未做任何修改', verified.issues);
  }
  const meta = verified.meta;
  const archive = await readBackupArchive(backupFile);
  const portable = portableConfigOf(archive.files);
  const staging = await mkdtemp(path.join(tmpdir(), 'lf-restore-stage-'));
  const moved: Array<{ target: string; aside: string }> = [];
  let preRestoreDb: string | null = null;
  let dbSwapped = false;

  try {
    // 先把备份载荷写到临时目录，避免解压过程中触碰当前数据。
    for (const entry of archive.files) {
      if (entry.path === 'config/portable-config.json') continue;
      const target = path.join(staging, entry.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, entry.data);
    }

    await mkdir(paths.dataRoot, { recursive: true });
    if (await pathExists(paths.dbFile)) {
      await mkdir(paths.backupsDir, { recursive: true });
      preRestoreDb = path.join(paths.backupsDir, `${suffix}.db`);
      vacuumInto(paths.dbFile, preRestoreDb);
    }

    for (const entry of ['jobs', 'billing', 'uploads', 'metrics', 'config'] as const) {
      const target = path.join(paths.dataRoot, entry);
      const aside = await moveAside(target, suffix);
      if (aside) moved.push({ target, aside });
      await mkdir(target, { recursive: true, ...(entry === 'config' ? { mode: 0o700 } : {}) });
    }

    for (const entry of ['jobs', 'billing', 'uploads', 'metrics'] as const) {
      const source = path.join(staging, entry);
      if (await pathExists(source)) {
        await cp(source, path.join(paths.dataRoot, entry), { recursive: true, force: true });
      }
    }

    // 配置在数据库替换前用当前机器的密钥重新加密，确保换机后仍可读取。
    let configWritten = false;
    if (portable.model) {
      const model = parseModelConfigSnapshot(portable.model);
      const encrypted = await encryptValue(JSON.stringify(model));
      await writeFile(path.join(paths.configDir, 'models.enc'), encrypted, { mode: 0o600 });
      configWritten = true;
    }
    if (portable.network) {
      const network = parseNetworkConfigSnapshot(portable.network);
      const encrypted = await encryptValue(JSON.stringify(network));
      await writeFile(path.join(paths.configDir, 'network.enc'), encrypted, { mode: 0o600 });
      configWritten = true;
    }
    // Electron 的密钥环密钥在 config/secret.bin；恢复时 config 被替换，必须把当前
    // 进程使用的密钥落到 .secret，否则重启后新 secret.bin 无法解密刚写入的 models.enc。
    if (configWritten && process.env.ECOM_CONFIG_SECRET) {
      await writeFile(path.join(paths.configDir, '.secret'), process.env.ECOM_CONFIG_SECRET, {
        mode: 0o600,
      });
    }

    const stagingDb = path.join(staging, 'db', 'listingfoundry.db');
    if (!(await pathExists(stagingDb))) throw new RestoreError('备份中缺少数据库文件');
    clearAppConfigsInFile(stagingDb);
    await mkdir(paths.dbDir, { recursive: true });
    const staged = path.join(paths.dbDir, `.restore-${stamp(now)}.db`);
    await cp(stagingDb, staged);
    await rm(`${paths.dbFile}-wal`, { force: true });
    await rm(`${paths.dbFile}-shm`, { force: true });
    await rename(staged, paths.dbFile);
    dbSwapped = true;

    const marker: RestoreMarker = {
      version: 2,
      restoredAt: now.toISOString(),
      backupFile,
      backupCreatedAt: meta.createdAt,
      backupAppVersion: meta.appVersion,
      schemaVersion: meta.schemaVersion,
      configIncluded: meta.configIncluded,
      uploadsIncluded: meta.uploadsIncluded,
      notes: meta.restoreNotes,
    };
    const markerFile = path.join(paths.dataRoot, RESTORE_MARKER_FILE);
    await writeFile(markerFile, `${JSON.stringify(marker, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });

    return {
      backupFile,
      preRestoreDb,
      preRestoreSuffix: suffix,
      markerFile,
      meta,
      movedAside: moved.map((entry) => entry.aside),
    };
  } catch (error) {
    if (!dbSwapped) {
      for (const entry of moved.reverse()) {
        try {
          await rm(entry.target, { recursive: true, force: true });
          await rename(entry.aside, entry.target);
        } catch {
          // 回滚失败时保留旧目录，错误信息里提示手动恢复
        }
      }
    }
    if (error instanceof RestoreError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new RestoreError(
      dbSwapped
        ? `恢复失败：${detail}；数据库已替换，恢复前快照：${preRestoreDb ?? '无'}`
        : `恢复失败：${detail}；已回滚到恢复前状态`,
    );
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 读取首启恢复提示标记；没有或损坏时返回 null。 */
export async function readRestoreMarker(dataRoot: string): Promise<RestoreMarker | null> {
  try {
    const marker = JSON.parse(await readFile(path.join(dataRoot, RESTORE_MARKER_FILE), 'utf8')) as RestoreMarker;
    return marker.version === 1 || marker.version === 2 ? marker : null;
  } catch {
    return null;
  }
}

/** 用户确认首启提示后删除标记。 */
export async function clearRestoreMarker(dataRoot: string): Promise<void> {
  await rm(path.join(dataRoot, RESTORE_MARKER_FILE), { force: true });
}

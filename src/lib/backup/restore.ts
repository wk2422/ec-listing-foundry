/**
 * 从用户导出备份恢复到 dataRoot（方案 §6.6.1）。
 *
 * 约束：
 * 1. 调用前必须先关闭 SQLite 连接与本地服务；本模块不做进程/窗口管理；
 * 2. 恢复前把当前 DB 快照到 backups/pre-restore-*.db，旧 jobs/billing/config 改名保留；
 * 3. config 不随备份恢复，改名后新建空目录，确保恢复后从“未配置”开始，不误用旧密钥；
 * 4. 只有全部步骤成功后才写 .restore-pending.json；失败回滚目录改名，不改数据目录指针。
 */
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { schemaVersionOfFile, vacuumInto } from '../db/backup.js';
import { listMigrations } from '../db/migrate.js';
import type { RuntimePaths } from '../runtime/paths.js';
import { verifyBackup, type BackupMeta } from './export.js';

export const RESTORE_MARKER_FILE = '.restore-pending.json';

export interface RestoreMarker {
  version: 1;
  restoredAt: string;
  backupDir: string;
  backupCreatedAt: string;
  backupAppVersion: string;
  schemaVersion: string;
  configStripped: true;
  uploadsIncluded: false;
  notes: string;
}

export interface RestoreOptions {
  backupDir: string;
  paths: RuntimePaths;
  now?: Date;
  /** 当前应用支持的 schema 版本；缺省依次取当前库与迁移目录。 */
  currentSchemaVersion?: string;
}

export interface RestoreResult {
  backupDir: string;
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

/** 校验备份并恢复到 paths.dataRoot；成功返回恢复摘要与首启标记位置。 */
export async function restoreBackup(options: RestoreOptions): Promise<RestoreResult> {
  const { paths } = options;
  const backupDir = path.resolve(options.backupDir);
  const now = options.now ?? new Date();
  const suffix = `pre-restore-${stamp(now)}`;

  const verified = await verifyBackup(backupDir, currentVersionOf(options));
  if (!verified.ok || !verified.meta) {
    throw new RestoreError('备份校验失败，未做任何修改', verified.issues);
  }
  const meta = verified.meta;

  await mkdir(paths.dataRoot, { recursive: true });
  const moved: Array<{ target: string; aside: string }> = [];
  let preRestoreDb: string | null = null;
  let dbSwapped = false;

  try {
    if (await pathExists(paths.dbFile)) {
      await mkdir(paths.backupsDir, { recursive: true });
      preRestoreDb = path.join(paths.backupsDir, `${suffix}.db`);
      vacuumInto(paths.dbFile, preRestoreDb);
    }

    for (const entry of ['jobs', 'billing'] as const) {
      const target = path.join(paths.dataRoot, entry);
      const aside = await moveAside(target, suffix);
      if (aside) moved.push({ target, aside });
      await mkdir(target, { recursive: true });
      const source = path.join(backupDir, entry);
      if (await pathExists(source)) await cp(source, target, { recursive: true });
    }

    // 配置与密钥材料不随备份恢复：旧目录改名保留，确保恢复后重新填写配置。
    const configAside = await moveAside(paths.configDir, suffix);
    if (configAside) moved.push({ target: paths.configDir, aside: configAside });
    await mkdir(paths.configDir, { recursive: true, mode: 0o700 });

    await mkdir(paths.dbDir, { recursive: true });
    const staged = path.join(paths.dbDir, `.restore-${stamp(now)}.db`);
    await cp(path.join(backupDir, 'db', 'listingfoundry.db'), staged);
    await rm(`${paths.dbFile}-wal`, { force: true });
    await rm(`${paths.dbFile}-shm`, { force: true });
    await rename(staged, paths.dbFile);
    dbSwapped = true;

    const marker: RestoreMarker = {
      version: 1,
      restoredAt: now.toISOString(),
      backupDir,
      backupCreatedAt: meta.createdAt,
      backupAppVersion: meta.appVersion,
      schemaVersion: meta.schemaVersion,
      configStripped: true,
      uploadsIncluded: false,
      notes: meta.restoreNotes,
    };
    const markerFile = path.join(paths.dataRoot, RESTORE_MARKER_FILE);
    await writeFile(markerFile, `${JSON.stringify(marker, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });

    return {
      backupDir,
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
  }
}

/** 读取首启恢复提示标记；没有或损坏时返回 null。 */
export async function readRestoreMarker(dataRoot: string): Promise<RestoreMarker | null> {
  try {
    const marker = JSON.parse(await readFile(path.join(dataRoot, RESTORE_MARKER_FILE), 'utf8')) as RestoreMarker;
    return marker.version === 1 ? marker : null;
  } catch {
    return null;
  }
}

/** 用户确认首启提示后删除标记。 */
export async function clearRestoreMarker(dataRoot: string): Promise<void> {
  await rm(path.join(dataRoot, RESTORE_MARKER_FILE), { force: true });
}

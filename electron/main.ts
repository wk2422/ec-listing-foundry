/**
 * Electron 主进程：单实例、路径、密钥、启动服务、窗口、菜单、退出保护。
 *
 * 该文件是唯一 import 'electron' 的入口；server 与 src/lib 都不感知 Electron。
 * 启动顺序见方案 §4.3：单实例 → 路径 → 数据目录/迁移 → 密钥 → startServer → 窗口。
 */
import { app, BrowserWindow, dialog, safeStorage, screen, session, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, rm, stat, statfs, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { startServer, type DesktopHost, type RunningServer } from '../server/app.js';
import { BACKUP_EXTENSION, createBackup, summarizeBackup, verifyBackup } from '../src/lib/backup/export.js';
import { RestoreError, clearRestoreMarker, readRestoreMarker, restoreBackup } from '../src/lib/backup/restore.js';
import { formatBytes } from '../src/lib/storage/space.js';
import { getRuntimePaths } from '../src/lib/runtime/paths.js';
import {
  applyPendingRelocation,
  defaultDataRoot,
  readRelocation,
  resolveDataDir,
  validateDataDir,
  writeDataLocation,
  writeRelocation,
  type RelocationMode,
  type ResolveDataDirResult,
} from './data-dir.js';
import { Logger } from './logger.js';
import { buildMenu } from './menu.js';

/** 内部数据目录沿用旧名，避免已有安装的数据迁移丢失；对外展示名与远端仓库一致。 */
const PRODUCT_NAME = 'ListingFoundry';
const DISPLAY_NAME = 'ListingFoundry';
const DEFAULT_PORT = 47831;
const MAX_PORT_TRIES = 10;

/** 必须在 app ready 前设置 userData，才能让 localStorage/缓存落在固定 profile。 */
const APP_ROOT = (() => {
  const base =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')
      : process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share');
  return path.join(base, PRODUCT_NAME);
})();
app.setPath('userData', path.join(APP_ROOT, 'profile'));

interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
  lastExportDir?: string;
}

let appRoot = '';
let profileRoot = '';
let stateRoot = '';
let dataRoot = '';
let assetsRoot = '';
let installRoot = '';
let token = '';
let logger: Logger;
let server: RunningServer | null = null;
let mainWindow: BrowserWindow | null = null;
let relocationWindow: BrowserWindow | null = null;
let quitting = false;
let windowState: WindowState = { width: 1440, height: 900 };

function stateFile(name: string): string {
  return path.join(stateRoot, name);
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function readWindowState(): Promise<void> {
  const stored = await readJson<WindowState>(stateFile('window.json'));
  if (!stored) return;
  windowState = {
    width: Number(stored.width) || 1440,
    height: Number(stored.height) || 900,
    ...(Number.isFinite(stored.x) ? { x: Number(stored.x) } : {}),
    ...(Number.isFinite(stored.y) ? { y: Number(stored.y) } : {}),
    ...(stored.maximized ? { maximized: true } : {}),
    ...(typeof stored.lastExportDir === 'string' ? { lastExportDir: stored.lastExportDir } : {}),
  };
  // 多显示器拔插后校验位置是否仍可见，不可见则交给系统居中。
  if (typeof windowState.x === 'number' && typeof windowState.y === 'number') {
    const visible = screen.getAllDisplays().some((display) => {
      const area = display.workArea;
      return (
        windowState.x! >= area.x &&
        windowState.y! >= area.y &&
        windowState.x! < area.x + area.width &&
        windowState.y! < area.y + area.height
      );
    });
    if (!visible) {
      delete windowState.x;
      delete windowState.y;
    }
  }
}

async function saveWindowState(): Promise<void> {
  if (!mainWindow) return;
  try {
    const bounds = mainWindow.getNormalBounds();
    await writeJson(stateFile('window.json'), {
      ...bounds,
      maximized: mainWindow.isMaximized(),
      ...(windowState.lastExportDir ? { lastExportDir: windowState.lastExportDir } : {}),
    } satisfies WindowState);
  } catch {
    // 窗口状态保存失败不影响退出
  }
}

async function freeBytes(target: string): Promise<number> {
  try {
    const stats = await statfs(target);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return 0;
  }
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += await dirSize(full);
      else if (entry.isFile()) total += (await stat(full)).size;
    }
  } catch {
    return total;
  }
  return total;
}

async function ensureWritable(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const probe = path.join(dir, '.lf-write-test');
  await writeFile(probe, 'ok', 'utf8');
  await rm(probe, { force: true }).catch(() => undefined);
}

/** 指针损坏/目标不可用时弹窗；绝不静默新建空库覆盖用户数据。 */
async function resolveDataDirWithDialog(): Promise<string> {
  let resolution: ResolveDataDirResult = await resolveDataDir(appRoot);
  let attempts = 0;
  while (resolution.pointerStatus === 'invalid' || resolution.pointerStatus === 'unavailable') {
    attempts += 1;
    if (attempts > 5) {
      dialog.showErrorBox('数据目录不可用', '多次选择失败，应用将退出。');
      app.exit(1);
    }
    const choice = dialog.showMessageBoxSync({
      type: 'error',
      title: '数据目录不可用',
      message: resolution.pointerStatus === 'invalid' ? '数据目录指针已损坏' : '上次使用的数据目录不可用',
      detail: [
        resolution.error ?? '',
        `记录的位置：${resolution.isCustom ? resolution.dataRoot : resolution.defaultRoot}`,
        '',
        '为避免误建空库，请选择处理方式。',
      ].join('\n'),
      buttons: ['重新选择目录', '使用默认目录（仅本次）', '退出'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (choice === 2) {
      app.exit(1);
      throw new Error('用户退出');
    }
    if (choice === 1) {
      return resolution.defaultRoot;
    }
    const picked = await dialog.showOpenDialog({
      title: '选择数据目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      resolution = await resolveDataDir(appRoot);
      continue;
    }
    const target = picked.filePaths[0];
    const validation = await validateDataDir(target, { appRoot, assetsRoot, installRoot });
    if (!validation.ok) {
      dialog.showErrorBox('目录不可用', validation.issues.join('\n'));
      continue;
    }
    await writeDataLocation(appRoot, target);
    return target;
  }
  return resolution.dataRoot;
}

async function prepareConfigSecret(): Promise<void> {
  const configDir = path.join(dataRoot, 'config');
  await mkdir(configDir, { recursive: true });
  const secretFile = path.join(configDir, 'secret.bin');
  const fallbackSecretFile = path.join(configDir, '.secret');
  // 备份恢复会写入 .secret（本进程密钥）；已有 .secret 时优先沿用它，避免新建 secret.bin 后无法解密。
  if (!existsSync(secretFile) && existsSync(fallbackSecretFile)) {
    logger.log('检测到 config/.secret，使用文件密钥');
    return;
  }
  const backend =
    typeof (safeStorage as unknown as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend === 'function'
      ? (safeStorage as unknown as { getSelectedStorageBackend: () => string }).getSelectedStorageBackend()
      : 'unknown';
  if (!safeStorage.isEncryptionAvailable() || backend === 'basic_text') {
    logger.log('系统密钥环不可用，回退到 config/.secret（0600）');
    return;
  }
  if (existsSync(secretFile)) {
    try {
      const raw = await readFile(secretFile);
      process.env.ECOM_CONFIG_SECRET = safeStorage.decryptString(raw);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.log(`secret.bin 无法解密：${message}`);
      if (existsSync(fallbackSecretFile)) {
        logger.log('改用 config/.secret 文件密钥');
        return;
      }
      // 不覆盖 secret.bin：它可能是用旧的系统密钥加密的，覆盖会永久失去恢复可能。
      // 回退到 config/.secret 后，后续保存的配置在每次启动都能正常解密。
      const fallback = randomBytes(32);
      await writeFile(fallbackSecretFile, fallback, { mode: 0o600 });
      await chmod(fallbackSecretFile, 0o600).catch(() => undefined);
      logger.log('已生成 config/.secret 文件密钥（secret.bin 保留）');
      return;
    }
  }
  const secret = randomBytes(32).toString('base64url');
  await writeFile(secretFile, safeStorage.encryptString(secret), { mode: 0o600 });
  await chmod(secretFile, 0o600).catch(() => undefined);
  process.env.ECOM_CONFIG_SECRET = secret;
}

async function startWithPersistentPort(): Promise<RunningServer> {
  const saved = await readJson<{ port?: number }>(stateFile('server.json'));
  const basePort = Number(saved?.port) || DEFAULT_PORT;
  for (let offset = 0; offset < MAX_PORT_TRIES; offset += 1) {
    const port = basePort + offset;
    if (port > 65535) break;
    try {
      const running = await startServer({
        webDir: path.join(app.getAppPath(), 'web'),
        dataRoot,
        assetsRoot,
        host: '127.0.0.1',
        port,
        token,
        production: app.isPackaged,
        desktop: desktopHost,
        restart: relaunchApp,
        log: (line) => logger.log(line),
      });
      await writeJson(stateFile('server.json'), { port: running.port, updatedAt: new Date().toISOString() });
      return running;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EADDRINUSE') throw error;
      logger.error(`端口 ${port} 被占用，尝试下一个`);
    }
  }
  throw new Error(`端口 ${basePort}–${basePort + MAX_PORT_TRIES - 1} 均被占用，无法启动本地服务`);
}

function relaunchApp(): void {
  quitting = true;
  logger?.log('准备重启应用…');
  const finish = (): void => {
    // 先释放单实例锁：新进程启动时旧进程可能还没完全退出，否则会拿不到锁而静默退出。
    app.releaseSingleInstanceLock();
    logger?.log('正在重启应用…');
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
    }, 150);
  };
  if (server) {
    void server.close().then(finish, finish);
  } else {
    finish();
  }
}

function injectToken(): void {
  if (!server) return;
  const origin = `http://127.0.0.1:${server.port}`;
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [`${origin}/*`] },
    (details, callback) => {
      details.requestHeaders['x-app-token'] = token;
      callback({ requestHeaders: details.requestHeaders });
    },
  );
}

const desktopHost: DesktopHost = {
  async getDataDirInfo() {
    const resolution = await resolveDataDir(appRoot);
    return {
      path: dataRoot,
      defaultPath: resolution.defaultRoot,
      isCustom: resolution.isCustom,
      freeBytes: await freeBytes(dataRoot),
    };
  },
  async selectDataDir() {
    const picked = await dialog.showOpenDialog({
      title: '选择数据目录',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: path.dirname(dataRoot),
    });
    if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
    const target = picked.filePaths[0];
    const validation = await validateDataDir(target, { appRoot, assetsRoot, installRoot });
    if (!validation.ok) {
      dialog.showErrorBox('目录不可用', validation.issues.join('\n'));
      return { canceled: true };
    }
    const free = await freeBytes(target);
    const sourceBytes = await dirSize(dataRoot);
    if (free < sourceBytes * 1.15) {
      dialog.showErrorBox(
        '目标磁盘空间不足',
        `迁移需要至少 ${(sourceBytes * 1.15 / 1024 ** 2).toFixed(0)} MB，目标剩余 ${(free / 1024 ** 2).toFixed(0)} MB。`,
      );
      return { canceled: true };
    }
    const choice = dialog.showMessageBoxSync({
      type: 'question',
      title: '更改数据目录',
      message: '如何切换到新目录？',
      detail: `当前：${dataRoot}\n目标：${target}\n\n迁移会复制 DB、上传图、任务、账单、配置与备份；旧目录改名保留。新目录模式不复制任何数据。`,
      buttons: ['迁移现有数据（推荐）', '在新位置新建空目录', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (choice === 2) return { canceled: true };
    const mode: RelocationMode = choice === 0 ? 'move' : 'fresh';
    await writeRelocation(appRoot, {
      version: 1,
      mode,
      from: dataRoot,
      to: target,
      phase: 'pending',
      createdAt: new Date().toISOString(),
    });
    logger.log(`待迁移数据目录：${dataRoot} -> ${target}（${mode}）`);
    return { canceled: false, path: target, mode };
  },
  async openPath(target: string) {
    const result = await shell.openPath(target);
    if (result) throw new Error(result);
  },
  async exportBackup() {
    return exportBackup();
  },
  async restoreBackup() {
    return restoreFromBackup();
  },
  relaunch() {
    relaunchApp();
  },
  async resetDataDir() {
    const target = defaultDataRoot(appRoot);
    if (path.resolve(target) === path.resolve(dataRoot)) {
      dialog.showMessageBoxSync({
        type: 'info',
        title: '已经在默认位置',
        message: '当前数据目录就是默认位置。',
        buttons: ['知道了'],
      });
      return { canceled: true };
    }
    if (existsSync(target)) {
      const entries = await readdir(target);
      if (entries.length) {
        dialog.showErrorBox(
          '默认位置已有数据',
          `默认目录 ${target} 已存在数据。请先改名或选择其它目录，应用不会覆盖它。`,
        );
        return { canceled: true };
      }
    }
    await writeRelocation(appRoot, {
      version: 1,
      mode: 'fresh',
      from: dataRoot,
      to: target,
      phase: 'pending',
      createdAt: new Date().toISOString(),
    });
    return { canceled: false };
  },
};

async function runRelocationOnStartup(): Promise<void> {
  const plan = await readRelocation(appRoot);
  if (!plan) return;
  logger.log(`开始数据目录迁移：${plan.from} -> ${plan.to}（${plan.mode}/${plan.phase}）`);
  relocationWindow = new BrowserWindow({
    width: 420,
    height: 160,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#f7f7f8',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await relocationWindow.loadFile(path.join(__dirname, 'relocation.html')).catch(() => undefined);
  relocationWindow.once('ready-to-show', () => relocationWindow?.show());
  const result = await applyPendingRelocation(appRoot, { appRoot, assetsRoot, installRoot });
  relocationWindow.destroy();
  relocationWindow = null;
  if (!result.applied) {
    logger.error(`数据目录迁移失败：${result.error ?? '未知错误'}`);
    dialog.showErrorBox('数据目录迁移失败', result.error ?? '未知错误，已继续使用原目录。');
    return;
  }
  logger.log(`数据目录迁移完成：${result.to}${result.previous ? `；旧目录：${result.previous}` : ''}`);
  if (result.previous) {
    const choice = dialog.showMessageBoxSync({
      type: 'info',
      title: '数据目录迁移完成',
      message: '已切换到新的数据目录，旧目录已改名保留。',
      detail: `新位置：${result.to}\n旧位置：${result.previous}\n\n确认数据无误后，可以手动删除旧目录。`,
      buttons: ['打开新目录', '打开旧目录', '稍后处理'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (choice === 0) void shell.openPath(result.to ?? '');
    if (choice === 1) void shell.openPath(result.previous);
  }
}

function isSameOrigin(url: string, port: number): boolean {
  return url.startsWith(`http://127.0.0.1:${port}/`);
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: windowState.width,
    height: windowState.height,
    ...(typeof windowState.x === 'number' ? { x: windowState.x } : {}),
    ...(typeof windowState.y === 'number' ? { y: windowState.y } : {}),
    minWidth: 1100,
    minHeight: 720,
    show: false,
    backgroundColor: '#f7f7f8',
    title: `套图工坊 · ${DISPLAY_NAME}`,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  const port = server?.port ?? 0;
  win.once('ready-to-show', () => {
    if (windowState.maximized) win.maximize();
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSameOrigin(url, port)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    if (/^https:\/\/(github\.com|avatars\.githubusercontent\.com)\//.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (isSameOrigin(url, port)) return;
    event.preventDefault();
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    logger.error('渲染进程退出：', details.reason);
    dialog.showMessageBoxSync(win, {
      type: 'error',
      title: '界面已崩溃',
      message: '界面进程异常退出，已尝试重新加载。',
      detail: `原因：${details.reason}`,
      buttons: ['重新加载'],
    });
    win.reload();
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    logger?.error(`页面加载失败 ${errorCode} ${errorDescription} ${validatedURL}`);
    if (!isMainFrame || errorCode === -3) return; // -3 = ERR_ABORTED（重定向/取消）
    const choice = dialog.showMessageBoxSync(win, {
      type: 'error',
      title: '页面加载失败',
      message: '本地服务未就绪或端口被占用。',
      detail: `${errorDescription}（${errorCode}）\n${validatedURL}`,
      buttons: ['重试', '退出'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (choice === 1) app.quit();
    else win.reload();
  });
  win.webContents.on('did-finish-load', () => {
    logger?.log(`界面已加载：http://127.0.0.1:${port}/`);
  });

  win.on('close', () => {
    void saveWindowState();
  });
  win.on('closed', () => {
    mainWindow = null;
  });

  void win.loadURL(`http://127.0.0.1:${port}/`);
  return win;
}

function installSessionPolicies(): void {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.on('will-download', (_event, item) => {
    const defaultDir = windowState.lastExportDir ?? app.getPath('downloads');
    item.setSaveDialogOptions({
      defaultPath: path.join(defaultDir, item.getFilename()),
      title: '保存导出文件',
    });
    item.once('done', () => {
      const saved = item.getSavePath();
      if (saved) {
        windowState.lastExportDir = path.dirname(saved);
        void saveWindowState();
      }
    });
  });
}

async function exportBackup(): Promise<{ canceled: boolean; file?: string }> {
  if (!server) throw new Error('本地服务尚未启动');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '-').slice(0, 19);
  const picked = await dialog.showSaveDialog({
    title: '导出整库数据备份',
    defaultPath: path.join(
      windowState.lastExportDir ?? app.getPath('documents'),
      `ListingFoundry-backup-${stamp}${BACKUP_EXTENSION}`,
    ),
    filters: [{ name: 'ListingFoundry 数据备份', extensions: ['lfbak'] }],
  });
  if (picked.canceled || !picked.filePath) return { canceled: true };
  const result = await createBackup({
    paths: getRuntimePaths(),
    targetFile: picked.filePath,
    appVersion: app.getVersion(),
    platform: `${process.platform}-${process.arch}`,
  });
  windowState.lastExportDir = path.dirname(result.file);
  await saveWindowState();
  dialog.showMessageBox({
    type: 'info',
    title: '数据备份已导出',
    message: '整库备份文件已生成。',
    detail: `位置：${result.file}\n\n包含数据库、任务、账单、上传图、耗时统计、模型与网络配置。文件已 AES-256 加密并签名，可用于换机迁移。`,
    buttons: ['打开所在目录', '知道了'],
    defaultId: 0,
    noLink: true,
  }).then((choice) => {
    if (choice.response === 0) shell.showItemInFolder(result.file);
  });
  return { canceled: false, file: result.file };
}

/**
 * 从整库备份恢复：验签/解密/校验 → 关闭服务 → 替换数据与配置 → 重启。
 * 备份包含上传图、模型与网络配置；首启只提示恢复完成。
 */
async function restoreFromBackup(): Promise<{ canceled: boolean }> {
  if (!server) throw new Error('本地服务尚未启动');
  const running = await runningJobCount();
  if (running > 0) {
    dialog.showMessageBoxSync({
      type: 'warning',
      title: '仍有任务进行中',
      message: `有 ${running} 个任务正在生成，暂时无法恢复备份。`,
      detail: '请等待任务完成或退出应用后重新打开，再执行恢复。',
      buttons: ['知道了'],
      noLink: true,
    });
    return { canceled: true };
  }

  const picked = await dialog.showOpenDialog({
    title: '选择整库数据备份',
    properties: ['openFile'],
    defaultPath: windowState.lastExportDir ?? app.getPath('documents'),
    filters: [{ name: 'ListingFoundry 数据备份', extensions: ['lfbak'] }],
  });
  if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
  const backupFile = picked.filePaths[0];

  const verified = await verifyBackup(backupFile);
  if (!verified.ok) {
    dialog.showErrorBox('备份校验失败', verified.issues.join('\n'));
    return { canceled: true };
  }
  const summary = await summarizeBackup(backupFile);
  const choice = dialog.showMessageBoxSync({
    type: 'warning',
    title: '从整库备份恢复',
    message: '恢复会用备份覆盖当前数据库、任务、账单、上传图与配置。',
    detail: [
      `备份：${backupFile}`,
      `备份时间：${verified.meta?.createdAt ?? '未知'}`,
      `大小：${formatBytes(summary.bytes)}（${summary.files} 个文件）`,
      '签名校验：通过',
      '',
      '当前数据库会先快照到 backups/，旧任务、账单、上传图与配置会改名保留。',
      '模型/代理配置会随备份恢复；应用会自动重启。',
    ].join('\n'),
    buttons: ['恢复并重启', '取消'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (choice !== 0) return { canceled: true };

  quitting = true;
  windowState.lastExportDir = path.dirname(backupFile);
  await saveWindowState();
  await server?.close().catch(() => undefined);
  server = null;
  try {
    const result = await restoreBackup({ backupFile, paths: getRuntimePaths() });
    logger.log(`整库备份已恢复：${result.backupFile}（恢复前快照：${result.preRestoreDb ?? '无'}）`);
  } catch (error) {
    logger.error('恢复备份失败', error);
    if (error instanceof RestoreError) {
      dialog.showErrorBox('恢复失败', [error.message, ...error.issues].join('\n'));
    } else {
      dialog.showErrorBox('恢复失败', error instanceof Error ? error.message : String(error));
    }
  }
  app.releaseSingleInstanceLock();
  setTimeout(() => {
    app.relaunch();
    app.exit(0);
  }, 150);
  return { canceled: false };
}

/** 恢复成功后首次启动的提示；用户确认后删除标记。 */
async function showRestoreNoticeIfNeeded(): Promise<void> {
  const marker = await readRestoreMarker(dataRoot);
  if (!marker) return;
  const choice = await dialog.showMessageBox({
    type: 'info',
    title: '已从整库备份恢复',
    message: '数据库、上传图、模型与网络配置已随备份恢复。',
    detail: [
      marker.notes,
      '',
      `备份时间：${marker.backupCreatedAt}`,
      `恢复时间：${marker.restoredAt}`,
      '如提示配置缺失，请到「系统设置 → 模型与密钥」检查是否需要重新填写。',
    ].join('\n'),
    buttons: ['打开系统设置', '知道了'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  await clearRestoreMarker(dataRoot);
  if (choice.response === 0) {
    await mainWindow?.webContents
      .executeJavaScript("document.querySelector('[data-action=\"settings\"]')?.click();")
      .catch(() => undefined);
  }
}

function openLogsDir(): void {
  void shell.openPath(path.join(appRoot, 'logs'));
}

async function runningJobCount(): Promise<number> {
  if (!server) return 0;
  try {
    const response = await fetch(`${server.url}api/jobs`, { headers: { 'x-app-token': token } });
    if (!response.ok) return 0;
    const records = (await response.json()) as Array<{ status?: string }>;
    return records.filter((record) => record.status === 'running').length;
  } catch {
    return 0;
  }
}

async function handleBeforeQuit(event: Electron.Event): Promise<void> {
  if (quitting) return;
  event.preventDefault();
  const running = await runningJobCount();
  if (running > 0) {
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      title: '仍有任务进行中',
      message: `有 ${running} 个任务正在生成，退出将中断。`,
      detail: '未完成的图位会在下次启动时续跑；使用过参考图的任务需要重新上传商品图后再跑。',
      buttons: ['退出', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (choice === 1) return;
  }
  quitting = true;
  await saveWindowState();
  await server?.close().catch(() => undefined);
  server = null;
  app.quit();
}

async function bootstrap(): Promise<void> {
  appRoot = APP_ROOT;
  profileRoot = path.join(appRoot, 'profile');
  stateRoot = path.join(appRoot, 'state');
  app.setPath('userData', profileRoot);
  await mkdir(profileRoot, { recursive: true });
  await mkdir(stateRoot, { recursive: true });

  logger = new Logger(path.join(appRoot, 'logs'), 'main');
  logger.teeConsole();

  assetsRoot = app.isPackaged
    ? path.join(process.resourcesPath, 'data')
    : path.join(app.getAppPath(), 'data');
  installRoot = path.dirname(app.getPath('exe'));

  if (!existsSync(path.join(assetsRoot, 'manifest.json'))) {
    dialog.showErrorBox('安装包不完整', `缺少资源清单：${path.join(assetsRoot, 'manifest.json')}`);
    app.exit(1);
    return;
  }

  await readWindowState();

  dataRoot = await resolveDataDirWithDialog();
  await runRelocationOnStartup();
  dataRoot = (await resolveDataDir(appRoot)).dataRoot;
  await ensureWritable(dataRoot);
  logger.log(`数据目录：${dataRoot}`);
  logger.log(`资源目录：${assetsRoot}`);

  await prepareConfigSecret();

  // 打包版固定 production（全量生图范围）；开发版保持 development 便于本地联调。
  process.env.ECOM_ENV = app.isPackaged ? 'production' : process.env.ECOM_ENV ?? 'development';

  token = randomBytes(32).toString('hex');
  server = await startWithPersistentPort();
  logger.log(`本地服务：${server.url}`);

  injectToken();
  installSessionPolicies();

  mainWindow = createWindow();
  mainWindow.webContents.once('did-finish-load', () => {
    void showRestoreNoticeIfNeeded();
  });

  buildMenu(mainWindow, {
    async exportBackup() {
      await exportBackup();
    },
    async restoreBackup() {
      await restoreFromBackup();
    },
    async openDataDir() {
      await shell.openPath(dataRoot);
    },
    async openLogsDir() {
      openLogsDir();
    },
  });
}

async function main(): Promise<void> {
  if (process.platform === 'linux') {
    app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  }

  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  process.on('uncaughtException', (error) => {
    logger?.error('uncaughtException', error);
  });
  process.on('unhandledRejection', (error) => {
    logger?.error('unhandledRejection', error);
  });

  app.on('before-quit', (event) => {
    if (quitting) return;
    void handleBeforeQuit(event);
  });
  app.on('window-all-closed', () => {
    app.quit();
  });

  await app.whenReady();
  try {
    await bootstrap();
  } catch (error) {
    logger?.error('启动失败', error);
    await showStartupFailure(error);
  }
}

/** 启动失败时给出可操作入口：数据库损坏/迁移失败可打开备份或数据目录。 */
async function showStartupFailure(error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const corrupt = /SQLITE_CORRUPT|database disk image is malformed|file is not a database/i.test(message);
  const migration = message.includes('迁移');
  const targetData = dataRoot || APP_ROOT;
  if (!corrupt && !migration) {
    dialog.showErrorBox('套图工坊启动失败', message);
    app.exit(1);
    return;
  }
  const choice = dialog.showMessageBoxSync({
    type: 'error',
    title: corrupt ? '数据库损坏' : '数据库迁移失败',
    message: corrupt ? '数据库文件损坏，无法打开。' : '数据库迁移失败，已回滚到迁移前状态。',
    detail: [
      message,
      '',
      corrupt ? '已保留迁移前备份；不会自动删除或重建数据库。' : '迁移前的备份保存在 backups/ 目录。',
      '可以先打开备份目录确认，再决定是否从备份恢复。',
    ].join('\n'),
    buttons: ['打开备份目录', '打开数据目录', '退出'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  if (choice === 0) await shell.openPath(path.join(targetData, 'backups'));
  else if (choice === 1) await shell.openPath(targetData);
  app.exit(1);
}

void main();

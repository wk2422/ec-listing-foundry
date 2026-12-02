/**
 * 下载并解压 Windows 7/8 32 位构建使用的 Electron 22.3.27（win32-ia32）。
 *
 * Electron 23 起不再支持 Windows 7/8/8.1；Electron 22 内置 Node 16，
 * 没有 node:sqlite，运行时由 src/lib/db/sqlite-legacy.ts 回退到 node-sqlite3-wasm。
 *
 * 产物：.cache/electron-22.3.27-win32-ia32/electron.exe（不提交到 git）
 */
import { spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = '22.3.27';
const CACHE = path.join(ROOT, '.cache');
const ZIP = path.join(CACHE, `electron-v${VERSION}-win32-ia32.zip`);
const DIR = path.join(CACHE, `electron-${VERSION}-win32-ia32`);
const MIRRORS = [
  `https://registry.npmmirror.com/-/binary/electron/v${VERSION}/electron-v${VERSION}-win32-ia32.zip`,
  `https://npmmirror.com/mirrors/electron/${VERSION}/electron-v${VERSION}-win32-ia32.zip`,
  `https://github.com/electron/electron/releases/download/v${VERSION}/electron-v${VERSION}-win32-ia32.zip`,
];

function log(line) {
  console.log(`[electron-legacy] ${line}`);
}

async function download(url) {
  log(`下载 ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  await mkdir(CACHE, { recursive: true });
  await pipeline(response.body, createWriteStream(ZIP));
  log(`已保存 ${(statSync(ZIP).size / 1024 / 1024).toFixed(1)} MB`);
}

function extract() {
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
  log('解压中…');
  const result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ProgressPreference='SilentlyContinue'; Expand-Archive -LiteralPath '${ZIP.replace(/'/g, "''")}' -DestinationPath '${DIR.replace(/'/g, "''")}' -Force`,
    ],
    { stdio: 'inherit' },
  );
  if (result.status !== 0) throw new Error('解压失败');
}

async function main() {
  if (existsSync(path.join(DIR, 'electron.exe'))) {
    log(`已存在：${DIR}`);
    return;
  }
  if (!existsSync(ZIP)) {
    let lastError = null;
    for (const url of MIRRORS) {
      try {
        await download(url);
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        log(`镜像不可用：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (lastError) throw lastError;
  }
  extract();
  if (!existsSync(path.join(DIR, 'electron.exe'))) throw new Error('解压后缺少 electron.exe');
  log(`完成：${DIR}`);
}

main().catch((error) => {
  console.error(`[electron-legacy] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

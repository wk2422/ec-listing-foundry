/**
 * CLI 入口（开发/测试）：加载 .env，按 dev 默认路径启动服务。
 * Electron 桌面入口不经过这里，也不加载 dotenv。
 */
import 'dotenv/config';

import path from 'node:path';

import { startServer } from './app.js';

async function main(): Promise<void> {
  const dataRoot = process.env.ECOM_DATA_DIR ?? path.resolve(process.cwd(), 'data');
  const server = await startServer({
    webDir: path.resolve(process.cwd(), 'web'),
    dataRoot,
    assetsRoot: process.env.ECOM_ASSETS_DIR ?? dataRoot,
    host: process.env.ECOM_HOST ?? '127.0.0.1',
    port: Number(process.env.PORT ?? 4173),
    cwd: process.cwd(),
  });
  console.log(`套图工坊已启动：${server.url}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void server.close().finally(() => process.exit(0));
    });
  }
}

main().catch((error: unknown) => {
  console.error('启动失败：', error instanceof Error ? error.message : error);
  process.exit(1);
});

/**
 * Node.js 16 运行时兼容层（Windows 7/8 32 位使用 Electron 22，内置 Node 16）。
 *
 * 现代系统（Node 18+）自带 fetch 与 AbortSignal.timeout，这里不会做任何替换。
 * 不改变业务代码：适配器层仍然按 `fetch(url, init)` 的 Web 标准调用。
 */

declare const require: (id: string) => unknown;

type FetchLike = (input: unknown, init?: unknown) => Promise<unknown>;

interface UndiciModule {
  fetch: FetchLike;
  Headers?: unknown;
  Request?: unknown;
  Response?: unknown;
  FormData?: unknown;
}

let installed = false;

/** 给旧 Node 补上 fetch；失败时保留原始错误，由调用方给出明确提示。 */
function installFetch(): void {
  const target = globalThis as Record<string, unknown>;
  if (typeof target.fetch === 'function') return;
  let undici: UndiciModule | null = null;
  try {
    undici = require('undici') as UndiciModule;
  } catch {
    undici = null;
  }
  if (!undici?.fetch) {
    throw new Error('当前系统缺少 fetch，且无法加载 undici 兼容层');
  }
  target.fetch = undici.fetch;
  for (const key of ['Headers', 'Request', 'Response', 'FormData'] as const) {
    if (target[key] === undefined && undici[key] !== undefined) target[key] = undici[key];
  }
}

/** Node 16 没有 AbortSignal.timeout；按 DOM 语义补一个。 */
function installAbortSignalTimeout(): void {
  if (typeof AbortSignal === 'undefined') return;
  const signal = AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal };
  if (typeof signal.timeout === 'function') return;
  signal.timeout = (ms: number): AbortSignal => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, Math.max(1, Math.trunc(ms)));
    // 不让计时器拖住进程退出
    (timer as { unref?: () => void }).unref?.();
    return controller.signal;
  };
}

export function installNodeCompat(): void {
  if (installed) return;
  installed = true;
  installAbortSignalTimeout();
  try {
    installFetch();
  } catch (error) {
    console.error(
      `[node-compat] fetch 兼容层加载失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

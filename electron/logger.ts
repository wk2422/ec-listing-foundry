/** 滚动日志：单文件 5MB，保留 3 份；同时 tee 到控制台。 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';

const SECRET_PATTERN = /((?:api[_-]?key|authorization|proxy[_-]?authorization|token|secret)\s*[:=]\s*)(["']?)([^\s"',;}&]+)/gi;
const BEARER_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const SK_PATTERN = /\b(?:sk|rk)-[A-Za-z0-9_-]{8,}\b/g;
const PROMPT_PATTERN = /("?(?:prompt|prompts|promptText|提示词)"?\s*[:：]\s*)([\s\S]*)/i;
const PROMPT_LOG_LIMIT = 200;

/** 写盘前脱敏：密钥、Authorization 与完整提示词不得进入日志。 */
export function redactForLog(line: string): string {
  let redacted = line
    .replace(BEARER_PATTERN, '$1 [REDACTED]')
    .replace(SK_PATTERN, '[REDACTED]')
    .replace(SECRET_PATTERN, (_match, prefix: string) => `${prefix}[REDACTED]`);
  const prompt = redacted.match(PROMPT_PATTERN);
  const promptPrefix = prompt?.[1] ?? '';
  const promptValue = prompt?.[2] ?? '';
  if (prompt?.index !== undefined && promptValue.length > PROMPT_LOG_LIMIT) {
    redacted = `${redacted.slice(0, prompt.index + promptPrefix.length + PROMPT_LOG_LIMIT)}…[提示词已截断]`;
  }
  return redacted;
}

export class Logger {
  private readonly file: string;

  constructor(
    private readonly dir: string,
    private readonly name: string,
    private readonly maxBytes = 5 * 1024 * 1024,
    private readonly keep = 3,
  ) {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, `${name}.log`);
  }

  private rotateIfNeeded(): void {
    try {
      if (statSync(this.file).size < this.maxBytes) return;
    } catch {
      return;
    }
    try {
      for (let index = this.keep - 1; index >= 1; index -= 1) {
        const from = `${this.file}.${index}`;
        const to = `${this.file}.${index + 1}`;
        try {
          statSync(from);
          renameSync(from, to);
        } catch {
          // 不存在的序号跳过
        }
      }
      renameSync(this.file, `${this.file}.1`);
    } catch {
      // 轮转失败时继续追加
    }
  }

  write(line: string): void {
    try {
      this.rotateIfNeeded();
      appendFileSync(this.file, `[${new Date().toISOString()}] ${redactForLog(line)}\n`, 'utf8');
    } catch {
      // 日志不可写不能影响主流程
    }
  }

  log(...args: unknown[]): void {
    this.write(format(...args));
  }

  error(...args: unknown[]): void {
    this.write(`[error] ${format(...args)}`);
  }

  /** 把 console 输出 tee 到文件；保留原控制台行为便于终端排障。 */
  teeConsole(): void {
    const originalLog = console.log.bind(console);
    const originalError = console.error.bind(console);
    console.log = (...args: unknown[]) => {
      originalLog(...args);
      this.write(format(...args));
    };
    console.error = (...args: unknown[]) => {
      originalError(...args);
      this.error(...args);
    };
  }
}

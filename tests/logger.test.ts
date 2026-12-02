import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { Logger, redactForLog } from '../electron/logger.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'lf-logger-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('密钥与 Authorization 在写日志前脱敏', () => {
  assert.doesNotMatch(redactForLog('Authorization: Bearer sk-abcdefgh1234'), /sk-abcdefgh1234/);
  assert.match(redactForLog('Authorization: Bearer sk-abcdefgh1234'), /Authorization: \[REDACTED\]/);
  assert.match(redactForLog('apiKey=sk-abcdefgh1234'), /apiKey=\[REDACTED\]/);
  assert.match(redactForLog('Proxy-Authorization: Basic dXNlcjpwYXNz'), /Proxy-Authorization: \[REDACTED\]/);
});

test('完整提示词在日志中截断到 200 字', () => {
  const longPrompt = '甲'.repeat(500);
  const redacted = redactForLog(`提示词：${longPrompt}`);
  assert.match(redacted, /提示词已截断/);
  assert.equal(redacted.includes('甲'.repeat(201)), false);
});

test('Logger 落盘内容已脱敏', () => {
  const dir = tempDir();
  const logger = new Logger(dir, 'test');
  logger.log('apiKey=sk-abcdefgh1234');
  logger.log(`提示词：${'乙'.repeat(500)}`);
  const content = readFileSync(path.join(dir, 'test.log'), 'utf8');
  assert.doesNotMatch(content, /sk-abcdefgh1234/);
  assert.match(content, /提示词已截断/);
});

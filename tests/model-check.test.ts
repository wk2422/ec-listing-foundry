import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkImageEndpointConnectivity } from '../src/lib/ai/http.js';
import type { ImageProvider } from '../src/lib/ai/types.js';
import { checkImageLlm, checkTextLlm } from '../src/lib/config/model-check.js';
import type { LlmProvider } from '../src/lib/llm/types.js';

test('文本模型连通性：正文正常返回即通过', async () => {
  const provider: LlmProvider = {
    id: 'deepseek',
    model: 'deepseek-flash',
    async chat() {
      return { text: 'OK', usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } };
    },
  };
  const result = await checkTextLlm(provider);
  assert.equal(result.ok, true);
  assert.equal(result.provider, 'deepseek');
  assert.equal(result.model, 'deepseek-flash');
  assert.match(result.message, /OK/);
  assert.deepEqual(result.usage, { promptTokens: 10, completionTokens: 2, totalTokens: 12 });
});

test('文本模型只返回推理内容时判为失败', async () => {
  const provider: LlmProvider = {
    id: 'deepseek',
    model: 'deepseek-flash',
    async chat() {
      return { text: '', usage: { completionTokens: 20, reasoningTokens: 20 } };
    },
  };
  const result = await checkTextLlm(provider);
  assert.equal(result.ok, false);
  assert.match(result.message, /正文为空/);
});

test('文本模型异常时返回失败原因', async () => {
  const provider: LlmProvider = {
    id: 'deepseek',
    model: 'deepseek-flash',
    async chat() {
      throw new Error('401 invalid api key');
    },
  };
  const result = await checkTextLlm(provider);
  assert.equal(result.ok, false);
  assert.match(result.message, /401/);
});

test('生图模型只做轻量连接检查，不实际生图', async () => {
  let generated = false;
  const provider: ImageProvider = {
    id: 'sensenova',
    model: 'sensenova-u1.6-lite',
    supportsReferenceImages: true,
    async checkConnectivity() {
      return { ok: true, status: 200, latencyMs: 120, message: '端点连接成功，API Key 可用' };
    },
    async generate() {
      generated = true;
      return { image: Buffer.from('png'), mime: 'image/png', meta: { provider: 'sensenova' } };
    },
  };
  const result = await checkImageLlm(provider);
  assert.equal(result.ok, true);
  assert.equal(result.provider, 'sensenova');
  assert.equal(result.status, 200);
  assert.equal(result.latencyMs, 120);
  assert.match(result.message, /API Key 可用/);
  assert.equal(generated, false);
});

test('生图模型连接失败时返回 API Key 错误', async () => {
  const provider: ImageProvider = {
    id: 'sensenova',
    model: 'sensenova-u1.6-lite',
    async checkConnectivity() {
      return { ok: false, status: 401, latencyMs: 80, message: 'API Key 无效或无权限（401/403）' };
    },
    async generate() {
      throw new Error('不应触发生图');
    },
  };
  const result = await checkImageLlm(provider);
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.match(result.message, /API Key 无效/);
});

test('未配置模型或缺少轻量检查能力时明确提示', async () => {
  assert.equal((await checkTextLlm(null)).message, '未配置文本模型。');
  assert.equal((await checkImageLlm(null)).message, '未配置生图模型。');
  const provider: ImageProvider = {
    id: 'sensenova',
    model: 'sensenova-u1.6-lite',
    async generate() {
      return { image: Buffer.from('png'), mime: 'image/png', meta: {} };
    },
  };
  assert.match((await checkImageLlm(provider)).message, /不支持轻量连接检查/);
});

test('生图轻量连接检查只请求 /models，并识别 401', async () => {
  let calledUrl = '';
  let auth = '';
  const fake = (async (url: string, init?: Record<string, unknown>) => {
    calledUrl = url;
    auth = String((init?.headers as Record<string, string>)?.authorization ?? '');
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({ data: [] }),
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: { get: () => 'application/json' },
    };
  }) as never;
  const ok = await checkImageEndpointConnectivity('task', 'https://task.example/v1', 'secret', fake);
  assert.equal(ok.ok, true);
  assert.equal(calledUrl, 'https://task.example/v1/models');
  assert.equal(auth, 'Bearer secret');

  const unauthorized = (async () => ({
    ok: false,
    status: 401,
    text: async () => '{"error":"invalid key"}',
    json: async () => ({}),
    arrayBuffer: async () => new ArrayBuffer(0),
    headers: { get: () => 'application/json' },
  })) as never;
  const denied = await checkImageEndpointConnectivity('sensenova', 'https://token.example/v1', 'bad', unauthorized);
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 401);
  assert.match(denied.message, /API Key 无效/);
});

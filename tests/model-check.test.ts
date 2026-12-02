import assert from 'node:assert/strict';
import { test } from 'node:test';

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

test('生图模型连通性：返回图片即通过', async () => {
  const provider: ImageProvider = {
    id: 'sensenova',
    model: 'sensenova-u1.6-lite',
    supportsReferenceImages: true,
    async generate() {
      return { image: Buffer.from('png'), mime: 'image/png', meta: { provider: 'sensenova' } };
    },
  };
  const result = await checkImageLlm(provider);
  assert.equal(result.ok, true);
  assert.equal(result.provider, 'sensenova');
  assert.equal(result.bytes, 3);
  assert.equal(result.mime, 'image/png');
});

test('生图模型异常时返回失败原因', async () => {
  const provider: ImageProvider = {
    id: 'sensenova',
    model: 'sensenova-u1.6-lite',
    async generate() {
      throw new Error('400 invalid size');
    },
  };
  const result = await checkImageLlm(provider);
  assert.equal(result.ok, false);
  assert.match(result.message, /400/);
});

test('未配置模型时明确提示', async () => {
  assert.equal((await checkTextLlm(null)).message, '未配置文本模型。');
  assert.equal((await checkImageLlm(null)).message, '未配置生图模型。');
});

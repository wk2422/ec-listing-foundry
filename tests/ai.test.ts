import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';

import { doubleImageSize, hdSeedreamSize, seedreamSize } from '../src/lib/ai/ark.js';
import { createOpenAICompatibleImageProvider, type FetchLike } from '../src/lib/ai/http.js';
import { createTaskImageClient } from '../src/lib/ai/task.js';
import { gptImageSize } from '../src/lib/ai/openai.js';
import { resolveImageProvider } from '../src/lib/ai/router.js';
import type { ImageEnv } from '../src/lib/ai/types.js';
import { createSenseNovaImageClient, sensenovaHdSize, sensenovaSize } from '../src/lib/ai/sensenova.js';
import { establishTunnel, parseProxyUrl } from '../src/lib/ai/tunnel.js';

test('未配置任何生图密钥时明确失败，不提供模拟兜底', () => {
  assert.throws(() => resolveImageProvider({ ECOM_ENV: 'development' }), /未配置/);
  assert.throws(() => resolveImageProvider({ ECOM_ENV: 'production' }), /未配置/);
});

test('生图只读 IMAGE_* 配置，不被文本 LLM_* 干扰', () => {
  assert.throws(() => resolveImageProvider({ LLM_OPENAI_API_KEY: 'k' } as ImageEnv), /未配置/);
  assert.equal(resolveImageProvider({ IMAGE_TASK_BASE_URL: 'https://x', IMAGE_TASK_API_KEY: 'k' }).id, 'task');
});

test('自动路由按密钥优先级选择：方舟 > 商汤 > OpenAI > 中转站', () => {
  assert.equal(resolveImageProvider({ ARK_API_KEY: 'k' }).id, 'ark');
  assert.equal(resolveImageProvider({ SENSENOVA_API_KEY: 'k' }).id, 'sensenova');
  assert.equal(resolveImageProvider({ OPENAI_API_KEY: 'k' }).id, 'openai');
  assert.equal(resolveImageProvider({ PROXY_BASE_URL: 'https://x', PROXY_API_KEY: 'k' }).id, 'proxy');
  assert.equal(resolveImageProvider({ ECOM_IMAGE_PROVIDER: 'openai', OPENAI_API_KEY: 'k' }).id, 'openai');
  assert.equal(resolveImageProvider({ ECOM_IMAGE_PROVIDER: 'sensenova', SENSENOVA_API_KEY: 'k' }).id, 'sensenova');
});

test('尺寸映射符合各供应商约束', () => {
  assert.equal(gptImageSize('1:1'), '1024x1024');
  assert.equal(gptImageSize('3:4'), '1024x1536');
  assert.equal(seedreamSize('1:1'), '1024x1024');
  assert.equal(seedreamSize('3:4'), '864x1152');
  assert.equal(seedreamSize('2:3'), '832x1248');
  assert.equal(seedreamSize('9:16'), '800x1424');
  for (const size of ['1024x1024', '864x1152', '832x1248', '800x1424']) {
    const [width, height] = size.split('x').map(Number);
    assert.ok(width! * height! >= 921600, `${size} 面积必须 >= 921600`);
  }
  assert.equal(hdSeedreamSize('3:4'), '1728x2304');
  assert.equal(hdSeedreamSize('2:3'), '1664x2496');
  assert.equal(hdSeedreamSize('9:16'), '1600x2848');
  assert.equal(hdSeedreamSize('1:1'), '2048x2048');
  // 高清 = 自动档位 ×2，且最长边封顶 4K。
  assert.equal(doubleImageSize('3000x2000'), '4096x2731');
  assert.equal(doubleImageSize('bad'), undefined);
  assert.equal(sensenovaSize('1:1'), '1024x1024');
  assert.equal(sensenovaSize('3:4'), '768x1024');
  assert.equal(sensenovaSize('2:3'), '1024x1536');
  assert.equal(sensenovaSize('9:16'), '864x1536');
  assert.equal(sensenovaHdSize('1:1'), '2048x2048');
  assert.equal(sensenovaHdSize('9:16'), '1536x2720');
  for (const size of ['1024x1024', '768x1024', '1024x1536', '864x1536', '2048x2048', '1536x2720']) {
    const [width, height] = size.split('x').map(Number);
    assert.ok(width! % 32 === 0 && height! % 32 === 0, `${size} 必须是 32 的倍数`);
    assert.ok(width! >= 512 && height! >= 512 && width! <= 4096 && height! <= 4096);
    assert.ok(Math.max(width!, height!) / Math.min(width!, height!) <= 3, `${size} 宽高比不得超过 3:1`);
  }
});

test('OpenAI 兼容客户端按协议构造请求并解析 b64 结果', async () => {
  const calls: Array<{ url: string; init: Record<string, unknown> }> = [];
  const fakeFetch = async (url: string, init: Record<string, unknown>) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({ data: [{ b64_json: Buffer.from('fake-png').toString('base64') }] }),
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: { get: () => 'image/png' },
    };
  };

  const provider = createOpenAICompatibleImageProvider('proxy', {
    baseUrl: 'https://gateway.example/v1/',
    apiKey: 'secret',
    model: 'gpt-image-1',
    sizeFor: gptImageSize,
    supportsReferenceImages: true,
    fetchImpl: fakeFetch as unknown as typeof fetch,
  });

  const result = await provider.generate({
    prompt: '测试提示词',
    ratio: '1:1',
    negativePrompt: '文字',
    referenceImages: ['data:image/png;base64,AAAA'],
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://gateway.example/v1/images/generations');
  assert.equal((calls[0]!.init.headers as Record<string, string>).authorization, 'Bearer secret');
  const body = JSON.parse(calls[0]!.init.body as string) as Record<string, unknown>;
  assert.equal(body.model, 'gpt-image-1');
  assert.equal(body.prompt, '测试提示词');
  assert.equal(body.size, '1024x1024');
  assert.deepEqual(body.image, ['data:image/png;base64,AAAA']);
  assert.equal(result.mime, 'image/png');
  assert.equal(result.image.toString(), 'fake-png');
});

test('SenseNova 文生图走 generations：固定无水印、不扩写、b64 返回', async () => {
  const calls: Array<{ url: string; init: Record<string, unknown> }> = [];
  const fakeFetch = async (url: string, init: Record<string, unknown>) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        data: [{ b64_json: Buffer.from('fake-png').toString('base64') }],
        usage: { input_tokens: 1403, output_tokens: 4096, total_tokens: 5499, images_count: 1 },
      }),
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: { get: () => 'image/png' },
    };
  };
  const provider = createSenseNovaImageClient({
    baseUrl: 'https://token.sensenova.cn/v1/',
    apiKey: 'secret',
    model: 'sensenova-u1.5-lite',
    fetchImpl: fakeFetch as unknown as typeof fetch,
  });
  const result = await provider.generate({
    prompt: '商品主图',
    negativePrompt: '文字',
    ratio: '3:4',
    hdImages: true,
  });

  assert.equal(provider.supportsReferenceImages, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://token.sensenova.cn/v1/images/generations');
  assert.equal((calls[0]!.init.headers as Record<string, string>).authorization, 'Bearer secret');
  const body = JSON.parse(calls[0]!.init.body as string) as Record<string, unknown>;
  assert.equal(body.model, 'sensenova-u1.5-lite');
  assert.equal(body.negative_prompt, '文字');
  assert.equal(body.size, '1536x2048');
  assert.equal(body.n, 1);
  assert.equal(body.watermark, false);
  assert.equal(body.prompt_extend, false);
  assert.equal(body.response_format, 'b64_json');
  assert.equal('image' in body, false);
  assert.equal('images' in body, false);
  assert.equal(result.image.toString(), 'fake-png');
  assert.equal(result.meta.mode, 'text-to-image');
  assert.equal(result.meta.pixels, 1536 * 2048);
  assert.deepEqual(result.meta.usage, {
    input_tokens: 1403,
    output_tokens: 4096,
    total_tokens: 5499,
    images_count: 1,
  });
});

test('SenseNova 有参考图时走 edits：images 数组与 auto 尺寸', async () => {
  const calls: Array<{ url: string; init: Record<string, unknown> }> = [];
  const fakeFetch = async (url: string, init: Record<string, unknown>) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        data: [{ url: 'https://cdn.example/out.png' }],
        usage: { input_tokens: 1000, output_tokens: 4096, input_tokens_details: { image_tokens: 8192 } },
      }),
      arrayBuffer: async () => Uint8Array.from(Buffer.from('downloaded')).buffer,
      headers: { get: (name: string) => (name === 'content-type' ? 'image/png' : null) },
    };
  };
  const provider = createSenseNovaImageClient({
    baseUrl: 'https://token.sensenova.cn/v1',
    apiKey: 'secret',
    model: 'sensenova-u1.5-lite',
    fetchImpl: fakeFetch as unknown as typeof fetch,
  });
  const result = await provider.generate({
    prompt: '保持主体不变，换个背景',
    ratio: '1:1',
    negativePrompt: '文字',
    referenceImages: ['data:image/png;base64,AAAA', 'https://cdn.example/ref.png'],
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.url, 'https://token.sensenova.cn/v1/images/edits');
  const body = JSON.parse(calls[0]!.init.body as string) as Record<string, unknown>;
  assert.deepEqual(body.images, [
    { image_url: 'data:image/png;base64,AAAA' },
    { image_url: 'https://cdn.example/ref.png' },
  ]);
  assert.equal(body.size, 'auto');
  assert.equal(body.watermark, false);
  assert.equal(body.prompt_extend, false);
  assert.equal('negative_prompt' in body, false);
  assert.equal(calls[1]!.url, 'https://cdn.example/out.png');
  assert.equal(result.image.toString(), 'downloaded');
  assert.equal(result.mime, 'image/png');
  assert.equal(result.meta.mode, 'image-to-image');
  assert.equal(result.meta.referenceCount, 2);
  assert.equal(result.meta.size, 'auto');
  assert.deepEqual(result.meta.usage, {
    input_tokens: 1000,
    output_tokens: 4096,
    input_tokens_details: { image_tokens: 8192 },
  });
});

test('高清开关开启时使用提供方的高清尺寸，关闭时回退常规尺寸', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch = async (_url: string, init: Record<string, unknown>) => {
    bodies.push(JSON.parse(init.body as string) as Record<string, unknown>);
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({ data: [{ b64_json: Buffer.from('fake-png').toString('base64') }] }),
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: { get: () => 'image/png' },
    };
  };
  const provider = createOpenAICompatibleImageProvider('ark', {
    baseUrl: 'https://ark.example/api/v3',
    apiKey: 'secret',
    model: 'seedream',
    sizeFor: seedreamSize,
    hdSizeFor: hdSeedreamSize,
    fetchImpl: fakeFetch as unknown as typeof fetch,
  });

  await provider.generate({ prompt: '高清详情', ratio: '3:4', hdImages: true });
  await provider.generate({ prompt: '常规详情', ratio: '3:4' });
  assert.equal(bodies[0]?.size, '1728x2304');
  assert.equal(bodies[1]?.size, '864x1152');
});

test('第三方中转站按创建任务→轮询状态→下载结果流程生图', async () => {
  const calls: Array<{ url: string; init?: Record<string, unknown> }> = [];
  const png = Buffer.from('fake-png');
  const respond = (body: string, contentType?: string) => ({
    ok: true,
    status: 200,
    text: async () => body,
    json: async () => JSON.parse(body),
    arrayBuffer: async () => Uint8Array.from(png).buffer,
    headers: { get: (name: string) => (name === 'content-type' ? contentType ?? null : null) },
  });
  const fakeFetch = async (url: string, init?: Record<string, unknown>) => {
    calls.push({ url, init });
    if (url === 'https://task.example/v1/tasks') {
      return respond(JSON.stringify({ id: 'img_1', status_url: '/v1/tasks/img_1' }));
    }
    if (url === 'https://task.example/v1/tasks/img_1') {
      return respond(JSON.stringify({ status: 'done', result_urls: ['https://cdn.example/out.png'] }));
    }
    return respond('', 'image/png');
  };

  const provider = createTaskImageClient({
    // 只填域名时客户端应自动补齐 /v1
    baseUrl: 'https://task.example',
    apiKey: 'secret',
    model: 'gpt-image-2',
    pollIntervalMs: 1,
    fetchImpl: fakeFetch as unknown as FetchLike,
  });

  const result = await provider.generate({
    prompt: '测试提示词',
    ratio: '3:4',
    referenceImages: ['data:image/png;base64,AAAA'],
  });

  assert.equal(calls.length, 3);
  assert.equal(calls[0]!.url, 'https://task.example/v1/tasks');
  const headers = calls[0]!.init!.headers as Record<string, string>;
  assert.equal(headers.authorization, 'Bearer secret');
  assert.ok(headers['idempotency-key']);
  const body = JSON.parse(calls[0]!.init!.body as string) as Record<string, unknown>;
  assert.equal(body.kind, 'image');
  assert.equal(body.model, 'gpt-image-2');
  assert.equal((body.input as Record<string, unknown>).size, '3:4');
  assert.deepEqual((body.input as Record<string, unknown>).image_urls, ['data:image/png;base64,AAAA']);
  assert.equal(calls[1]!.url, 'https://task.example/v1/tasks/img_1');
  assert.equal(calls[2]!.url, 'https://cdn.example/out.png');
  assert.equal(result.image.toString(), 'fake-png');
  assert.equal(result.meta.provider, 'task');
  assert.equal(result.meta.mode, 'image-to-image');
  assert.equal(result.meta.referenceCount, 1);
});

test('parseProxyUrl 解析带鉴权与简写形式的代理地址', () => {
  assert.deepEqual(parseProxyUrl('http://user:pass@10.0.0.1:7890'), {
    host: '10.0.0.1',
    port: 7890,
    auth: { username: 'user', password: 'pass' },
  });
  assert.deepEqual(parseProxyUrl('127.0.0.1:7890'), { host: '127.0.0.1', port: 7890 });
});

test('establishTunnel 向代理发起 CONNECT 并解析 200', async () => {
  let received = '';
  const server = net.createServer((sock) => {
    sock.on('data', (chunk) => {
      received += chunk.toString('latin1');
      if (received.includes('\r\n\r\n')) {
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = (address as net.AddressInfo).port;

  const socket = await establishTunnel(
    { host: '127.0.0.1', port, auth: { username: 'u', password: 'p' } },
    'api.example.com',
    443,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.ok(received.includes('CONNECT api.example.com:443'));
  assert.ok(received.includes('Proxy-Authorization: Basic '));
  socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

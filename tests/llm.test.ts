import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadCatalog } from '../src/lib/data/catalog.js';
import { describeProduct } from '../src/lib/llm/describe.js';
import { generateCopyCreative } from '../src/lib/llm/copy.js';
import { safeParseObject } from '../src/lib/llm/json.js';
import { createDeepSeekLlmProvider, deepSeekRatePeriod } from '../src/lib/llm/deepseek.js';
import { createOpenAICompatibleChatProvider } from '../src/lib/llm/http.js';
import { generateMarketingCreative } from '../src/lib/llm/marketing.js';
import { resolveLlmProvider } from '../src/lib/llm/router.js';
import { generateSellingCandidates } from '../src/lib/llm/selling.js';
import type { ChatRequest, LlmEnv, LlmProvider } from '../src/lib/llm/types.js';
import { homeBrief } from './helpers.js';

test('无密钥时返回 null，显式 none 也返回 null', () => {
  assert.equal(resolveLlmProvider({}), null);
  assert.equal(resolveLlmProvider({ ECOM_LLM_PROVIDER: 'none' }), null);
});

test('文本/识图只读 LLM_* 配置，不被生图 IMAGE_* 干扰', () => {
  assert.equal(resolveLlmProvider({ IMAGE_OPENAI_API_KEY: 'k' } as LlmEnv), null);
  assert.equal(resolveLlmProvider({ IMAGE_TASK_API_KEY: 'k' } as LlmEnv), null);
  assert.equal(resolveLlmProvider({ LLM_OPENAI_API_KEY: 'k' })?.id, 'openai');
});

test('按密钥优先级选择提供方', () => {
  assert.equal(resolveLlmProvider({ LLM_DEEPSEEK_API_KEY: 'k' })?.id, 'deepseek');
  assert.equal(resolveLlmProvider({ ARK_API_KEY: 'k' })?.id, 'ark');
  assert.equal(resolveLlmProvider({ SENSENOVA_API_KEY: 'k' })?.id, 'sensenova');
  assert.equal(resolveLlmProvider({ OPENAI_API_KEY: 'k' })?.id, 'openai');
  assert.equal(resolveLlmProvider({ PROXY_BASE_URL: 'https://x', PROXY_API_KEY: 'k' })?.id, 'proxy');
  assert.equal(resolveLlmProvider({ ECOM_LLM_PROVIDER: 'deepseek', LLM_DEEPSEEK_API_KEY: 'k' })?.id, 'deepseek');
  assert.equal(resolveLlmProvider({ ECOM_LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'k' })?.id, 'openai');
  assert.equal(resolveLlmProvider({ ECOM_LLM_PROVIDER: 'sensenova', SENSENOVA_API_KEY: 'k' })?.id, 'sensenova');
});

test('DeepSeek 按官方端点与当前模型调用，并按配置发送 reasoning_effort', async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: String(init?.body ?? '') });
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
    } as unknown as Response;
  }) as typeof fetch;
  try {
    const configured = createDeepSeekLlmProvider({
      LLM_DEEPSEEK_API_KEY: 'k',
      LLM_REASONING_EFFORT: 'high',
    });
    assert.equal(configured.id, 'deepseek');
    assert.equal(configured.model, 'deepseek-flash');
    await configured.chat({ messages: [{ role: 'user', content: 'hi' }] });

    const followModel = createDeepSeekLlmProvider({ LLM_DEEPSEEK_API_KEY: 'k' });
    await followModel.chat({ messages: [{ role: 'user', content: 'hi' }] });
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(JSON.parse(calls[0]!.body).reasoning_effort, 'high');
  assert.equal(JSON.parse(calls[0]!.body).model, 'deepseek-flash');
  assert.equal('reasoning_effort' in JSON.parse(calls[1]!.body), false);
});

test('DeepSeek 归一化缓存命中、推理 token 与计价时段', async () => {
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({
      choices: [{ message: { content: 'ok' } }],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 60 },
        completion_tokens_details: { reasoning_tokens: 8 },
      },
    }),
    arrayBuffer: async () => new ArrayBuffer(0),
    headers: { get: () => 'application/json' },
  });
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch as unknown as typeof fetch;
  try {
    const provider = createDeepSeekLlmProvider({
      LLM_DEEPSEEK_API_KEY: 'k',
      LLM_DEEPSEEK_RATE_PERIOD: 'offpeak',
    });
    const result = await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });
    assert.deepEqual(result.usage, {
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      cachedPromptTokens: 60,
      reasoningTokens: 8,
      ratePeriod: 'offpeak',
    });
  } finally {
    globalThis.fetch = original;
  }
});

test('DeepSeek 高峰/空闲时段按北京时间工作日判断', () => {
  assert.equal(deepSeekRatePeriod(new Date('2026-12-02T01:00:00Z')), 'peak'); // 北京 09:00 周三
  assert.equal(deepSeekRatePeriod(new Date('2026-12-02T02:00:00Z')), 'peak'); // 北京 10:00 周三
  assert.equal(deepSeekRatePeriod(new Date('2026-12-02T04:00:00Z')), 'offpeak'); // 北京 12:00 午休
  assert.equal(deepSeekRatePeriod(new Date('2026-12-02T06:00:00Z')), 'peak'); // 北京 14:00 周三
  assert.equal(deepSeekRatePeriod(new Date('2026-12-05T02:00:00Z')), 'offpeak'); // 北京 10:00 周六
});

test('chat 客户端按协议构造请求并解析 JSON 结果', async () => {
  const calls: Array<{ url: string; init: Record<string, unknown> }> = [];
  const fakeFetch = async (url: string, init: Record<string, unknown>) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        choices: [{ message: { content: '{"score": 3}' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: { get: () => 'application/json' },
    };
  };

  const provider = createOpenAICompatibleChatProvider('proxy', {
    baseUrl: 'https://gateway.example/v1/',
    apiKey: 'secret',
    model: 'gpt-4o-mini',
    reasoningEffort: 'none',
    fetchImpl: fakeFetch as unknown as typeof fetch,
  });

  const result = await provider.chat({
    system: '你是文案助手',
    messages: [{ role: 'user', content: '写一句标题' }],
    temperature: 0.7,
    maxTokens: 200,
    json: true,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://gateway.example/v1/chat/completions');
  assert.equal((calls[0]!.init.headers as Record<string, string>).authorization, 'Bearer secret');
  const body = JSON.parse(calls[0]!.init.body as string) as Record<string, unknown>;
  assert.equal(body.model, 'gpt-4o-mini');
  assert.deepEqual((body.messages as Array<{ role: string }>)[0], { role: 'system', content: '你是文案助手' });
  assert.equal(body.temperature, 0.7);
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(body.reasoning_effort, 'none');

  assert.equal(result.text, '{"score": 3}');
  assert.deepEqual(result.json, { score: 3 });
  assert.equal(result.usage?.totalTokens, 15);
});

test('普通文本不把 reasoning_content 当正文返回', async () => {
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({
      choices: [{ message: { content: '', reasoning_content: '用户需要一段商品描述，字数统计……' } }],
    }),
    arrayBuffer: async () => new ArrayBuffer(0),
    headers: { get: () => 'application/json' },
  });
  const provider = createOpenAICompatibleChatProvider('ark', {
    baseUrl: 'https://ark.example/api/plan/v3',
    apiKey: 'secret',
    model: 'ark-code-latest',
    fetchImpl: fakeFetch as unknown as typeof fetch,
  });

  const result = await provider.chat({
    messages: [{ role: 'user', content: '写一段商品描述' }],
  });
  assert.equal(result.text, '');
});

test('JSON 任务可从 reasoning_content 提取候选 JSON', async () => {
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({
      choices: [{ message: { content: '', reasoning_content: '先分析……最终输出：{"score": 5}' } }],
    }),
    arrayBuffer: async () => new ArrayBuffer(0),
    headers: { get: () => 'application/json' },
  });
  const provider = createOpenAICompatibleChatProvider('ark', {
    baseUrl: 'https://ark.example/api/plan/v3',
    apiKey: 'secret',
    model: 'ark-code-latest',
    fetchImpl: fakeFetch as unknown as typeof fetch,
  });

  const result = await provider.chat({
    messages: [{ role: 'user', content: '输出 JSON' }],
    json: true,
  });
  assert.equal(result.text, '{"score": 5}');
  assert.deepEqual(result.json, { score: 5 });
});

test('JSON 任务正文为空时自动去掉 response_format 重试一次', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fakeFetch = async (_url: string, init: Record<string, unknown>) => {
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    bodies.push(body);
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({
        choices: [{
          message: bodies.length === 1
            ? { content: '', reasoning_content: '先分析一下，不输出正文' }
            : { content: '{"score": 6}' },
        }],
      }),
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: { get: () => 'application/json' },
    };
  };
  const provider = createOpenAICompatibleChatProvider('ark', {
    baseUrl: 'https://ark.example/api/plan/v3',
    apiKey: 'secret',
    model: 'ark-code-latest',
    fetchImpl: fakeFetch as unknown as typeof fetch,
  });

  const result = await provider.chat({
    messages: [{ role: 'user', content: '输出 JSON' }],
    json: true,
  });

  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0]?.response_format, { type: 'json_object' });
  assert.equal(bodies[1]?.response_format, undefined);
  assert.deepEqual(result.json, { score: 6 });
});

test('JSON 输出能力可关闭，仍宽松解析文本中的 JSON', async () => {
  let capturedBody: Record<string, unknown> | undefined;
  const fakeFetch = async (_url: string, init: Record<string, unknown>) => {
    capturedBody = JSON.parse(init.body as string) as Record<string, unknown>;
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({ choices: [{ message: { content: '前言 {"score": 4}' } }] }),
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: { get: () => 'application/json' },
    };
  };
  const provider = createOpenAICompatibleChatProvider('sensenova', {
    baseUrl: 'https://gateway.example/v1',
    apiKey: 'secret',
    model: 'generic-model',
    jsonMode: false,
    fetchImpl: fakeFetch as unknown as typeof fetch,
  });
  const result = await provider.chat({ messages: [{ role: 'user', content: 'hello' }], json: true });
  assert.equal(capturedBody?.response_format, undefined);
  assert.equal(result.text, '前言 {"score": 4}');
  assert.equal(result.json, undefined);
  assert.deepEqual(safeParseObject(result.text), { score: 4 });
});

test('卖点生成只引用商品描述与商品图，不再绑定事实', async () => {
  const catalog = await loadCatalog();
  const pack = catalog.categoryPacks.get('home')!.pack;
  const calls: ChatRequest[] = [];
  const provider: LlmProvider = {
    id: 'sensenova',
    async chat(request) {
      calls.push(request);
      return {
        text: '',
        json: {
          points: [
            { dimensionKey: 'material_texture', text: '哑光釉手感温润，日常握持舒服', imageIndexes: [1], confidence: 0.9 },
            { dimensionKey: 'scene_fit', text: '米白配色克制，放在浅木桌面不突兀', imageIndexes: [], confidence: 0.7 },
          ],
        },
      };
    },
  };

  const brief = homeBrief();
  const candidates = await generateSellingCandidates(provider, pack, brief, {
    categoryName: pack.name,
    variation: 1,
    excludeTexts: ['旧卖点文案'],
  });

  assert.equal(candidates.length, 2);
  assert.equal(candidates[0]!.dimensionKey, 'material_texture');
  assert.deepEqual(candidates[0]!.evidenceIds, ['img_1']);
  assert.equal(candidates[0]!.risk, 'none');
  assert.deepEqual(candidates[1]!.evidenceIds, []);
  assert.equal(candidates[1]!.risk, 'no_evidence');
  const prompt = String(calls[0]?.messages[0]?.content ?? '');
  assert.match(prompt, /商品描述/);
  assert.match(prompt, /旧卖点文案/);
  assert.match(prompt, /哑光釉/);
  assert.doesNotMatch(prompt, /已确认的商品事实/);
});

test('识图描述过短时带上次结果重试一次', async () => {
  const calls: ChatRequest[] = [];
  const provider: LlmProvider = {
    id: 'sensenova',
    async chat(request) {
      calls.push(request);
      return calls.length === 1
        ? { text: '陶瓷滤杯。' }
        : { text: '一只米白哑光釉的陶瓷滤杯，锥形杯体，内壁有导流棱，杯身线条简洁，适合放在浅木桌面使用。' };
    },
  };

  const description = await describeProduct(provider, {
    productName: '陶瓷滤杯',
    categoryName: '家居生活',
    platformName: '淘宝/天猫',
    images: [{ id: 'img_1', name: 'front.png', role: 'front', dataUrl: 'data:image/png;base64,AAAA' }],
  });

  assert.equal(calls.length, 2);
  assert.match(description, /陶瓷滤杯/);
  const retryContent = calls[1]!.messages[0]!.content as Array<{ type: string; text?: string }>;
  assert.ok(retryContent.some((part) => part.type === 'text' && /太短/.test(part.text ?? '')));
});

test('识图描述检测到分析过程时重试，不把思考内容填进描述', async () => {
  const calls: ChatRequest[] = [];
  const provider: LlmProvider = {
    id: 'ark',
    async chat(request) {
      calls.push(request);
      return calls.length === 1
        ? { text: '用户需要一段120-220字的商品描述，分2-4句。第一句：这是什么。字数统计：150。' }
        : { text: '这是一份金椒鱼，盛在敞口金属盆中。鱼片呈白色至淡粉色，表面有油亮汤汁。图中未见独立包装，适合作为餐桌菜品。' };
    },
  };

  const description = await describeProduct(provider, {
    productName: '金椒鱼',
    categoryName: '食品',
    platformName: '淘宝/天猫',
    images: [{ id: 'img_1', name: 'front.png', role: 'front', dataUrl: 'data:image/png;base64,AAAA' }],
  });

  assert.equal(calls.length, 2);
  assert.match(description, /金椒鱼/);
  assert.doesNotMatch(description, /字数统计|用户需要|第一句/);
  const retryContent = calls[1]!.messages[0]!.content as Array<{ type: string; text?: string }>;
  assert.ok(retryContent.some((part) => part.type === 'text' && /分析过程/.test(part.text ?? '')));
});

test('识图描述把多张商品图交给多模态模型，返回可编辑文本', async () => {
  let captured: ChatRequest | undefined;
  const provider: LlmProvider = {
    id: 'sensenova',
    async chat(request) {
      captured = request;
      return { text: '一只米白哑光釉的陶瓷滤杯，锥形杯体，内壁有导流棱。', json: undefined };
    },
  };

  const description = await describeProduct(provider, {
    productName: '陶瓷滤杯',
    categoryName: '家居生活',
    platformName: '淘宝/天猫',
    images: [
      { id: 'img_1', name: 'front.png', role: 'front', dataUrl: 'data:image/png;base64,AAAA' },
      { id: 'img_2', name: 'detail.png', role: 'detail', dataUrl: 'data:image/png;base64,BBBB' },
    ],
  });

  assert.match(description, /陶瓷滤杯/);
  const content = captured!.messages[0]!.content as Array<{ type: string; image_url?: { url: string } }>;
  assert.equal(content.filter((part) => part.type === 'image_url').length, 2);
  assert.equal(content[1]!.image_url!.url, 'data:image/png;base64,AAAA');
});

test('营销文案生成把 LLM 输出裁剪到长度上限', async () => {
  const catalog = await loadCatalog();
  const pack = catalog.categoryPacks.get('home')!.pack;

  const provider: LlmProvider = {
    id: 'sensenova',
    async chat() {
      return {
        text: '',
        json: {
          title: '这是一个非常非常非常非常非常非常长的商品标题用于测试裁剪逻辑',
          shortDescription: '短描述',
          bullets: ['卖点一', '卖点二', '卖点三'],
          detailIntro: '详情开场白',
        },
      };
    },
  };

  const creative = await generateMarketingCreative(provider, {
    productName: '陶瓷滤杯',
    description: '米白哑光釉，锥形杯体',
    selling: ['高温陶瓷', '350ml容量'],
    priceText: '¥129',
    promoText: '',
    priceMode: 'provided',
    pack,
  });

  assert.ok(Array.from(creative.title).length <= 30);
  assert.equal(creative.bullets.length, 3);
  assert.equal(creative.shortDescription, '短描述');
});

test('图内文案按预算裁剪、剔除价格并回退缺失图位', async () => {
  const provider: LlmProvider = {
    id: 'sensenova',
    async chat() {
      return {
        text: '',
        json: {
          units: [
            {
              unitKey: 'main.scene',
              headline: '这是一个非常非常长的场景主标题¥129',
              subhead: '副标题',
              bullets: ['卖点一', '卖点二', '卖点三', '卖点四'],
            },
          ],
        },
      };
    },
  };

  const creative = await generateCopyCreative(provider, {
    productName: '陶瓷滤杯',
    tone: '克制、质感',
    selling: ['高温陶瓷', '350ml'],
    description: '米白哑光釉，锥形杯体',
    priceText: '¥129',
    priceMode: 'none',
    units: [
      { unitKey: 'main.white', kind: 'main', role: 'packshot', name: '白底图', headlineMax: 0, subheadMax: 0, bulletCount: 0, bulletMax: 0 },
      { unitKey: 'main.scene', kind: 'main', role: 'scene', name: '场景图', headlineMax: 6, subheadMax: 12, bulletCount: 2, bulletMax: 4 },
      { unitKey: 'detail.hero', kind: 'detail', role: 'hero', name: '首屏', headlineMax: 8, subheadMax: 12, bulletCount: 2, bulletMax: 8 },
    ],
    fallback: {
      'main.white': { headline: '', subhead: '', bullets: [] },
      'main.scene': { headline: '基准标题', subhead: '基准副标题', bullets: ['基准'] },
      'detail.hero': { headline: '陶瓷滤杯', subhead: '基准', bullets: ['基准卖点'] },
    },
  });

  assert.equal(creative.length, 3);
  assert.deepEqual(creative[0], { unitKey: 'main.white', headline: '', subhead: '', bullets: [] });
  assert.equal(creative[1]!.headline, '这是一个非常');
  assert.equal(creative[1]!.headline.includes('¥'), false);
  assert.deepEqual(creative[1]!.bullets, ['卖点一', '卖点二']);
  assert.deepEqual(creative[2], {
    unitKey: 'detail.hero',
    headline: '陶瓷滤杯',
    subhead: '基准',
    bullets: ['基准卖点'],
  });
});

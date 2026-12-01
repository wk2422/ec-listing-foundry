import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import type { ImageProvider } from '../ai/types.js';
import { resolveImageProvider } from '../ai/router.js';
import { withTextUsageMeter } from '../billing/usage.js';
import { prisma } from '../db/persist.js';
import type { LlmProvider } from '../llm/types.js';
import { resolveLlmProvider } from '../llm/router.js';

export type TextProviderSettingId = 'deepseek' | 'sensenova' | 'openai' | 'proxy' | 'ark' | 'none';
export type ImageProviderSettingId = 'task' | 'proxy' | 'openai' | 'ark' | 'sensenova' | 'auto';

const TEXT_PROVIDERS: TextProviderSettingId[] = ['deepseek', 'sensenova', 'openai', 'proxy', 'ark', 'none'];
const IMAGE_PROVIDERS: ImageProviderSettingId[] = ['task', 'proxy', 'openai', 'ark', 'sensenova', 'auto'];

const CONFIG_KEY = 'model-config';
const CONFIG_FILE = path.resolve(process.cwd(), 'data/config/models.enc');
const SECRET_FILE = path.resolve(process.cwd(), 'data/config/.secret');

const TextModelInputSchema = z.object({
  provider: z.enum(['deepseek', 'sensenova', 'openai', 'proxy', 'ark', 'none']),
  baseUrl: z.string().max(500).default(''),
  model: z.string().max(200).default(''),
  apiKey: z.string().max(3000).optional().default(''),
  reasoningEffort: z.enum(['none', 'low', 'medium', 'high', '']).optional().default('none'),
});

const ImageModelInputSchema = z.object({
  provider: z.enum(['task', 'proxy', 'openai', 'ark', 'sensenova', 'auto']),
  baseUrl: z.string().max(500).default(''),
  model: z.string().max(200).default(''),
  apiKey: z.string().max(3000).optional().default(''),
  resolution: z.string().max(30).optional().default(''),
});

export const SaveModelConfigSchema = z.object({
  text: TextModelInputSchema,
  image: ImageModelInputSchema,
});

export type SaveModelConfigInput = z.infer<typeof SaveModelConfigSchema>;

interface StoredTextConfig {
  provider: TextProviderSettingId;
  baseUrl: string;
  model: string;
  reasoningEffort: string;
  apiKey?: string;
}

interface StoredImageConfig {
  provider: ImageProviderSettingId;
  baseUrl: string;
  model: string;
  resolution: string;
  apiKey?: string;
}

interface StoredModelConfig {
  text: StoredTextConfig;
  image: StoredImageConfig;
  updatedAt: string;
}

type StorageKind = 'database' | 'local' | 'env';

interface LoadedState {
  stored: StoredModelConfig | null;
  storage: StorageKind;
  databaseAvailable: boolean;
}

export interface PublicModelGroup {
  provider: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keyHint: string;
  keySource: 'saved' | 'env' | 'none';
  /** 配置来源：数据库 > .env；数据库不可用时为 local，都没有时为 none。 */
  source: 'database' | 'local' | 'env' | 'none';
}

export interface PublicModelConfig {
  text: PublicModelGroup & { reasoningEffort: string };
  image: PublicModelGroup & { resolution: string };
  storage: StorageKind;
  databaseAvailable: boolean;
  updatedAt: string | null;
  textReady: boolean;
  imageReady: boolean;
  ready: boolean;
}

function trim(value: string | undefined): string {
  return String(value ?? '').trim();
}

function textProviderFromEnv(env: NodeJS.ProcessEnv): TextProviderSettingId {
  const explicit = env.ECOM_LLM_PROVIDER;
  if (explicit === 'none') return 'none';
  if (explicit && TEXT_PROVIDERS.includes(explicit as TextProviderSettingId)) {
    return explicit as TextProviderSettingId;
  }
  if (env.LLM_DEEPSEEK_API_KEY) return 'deepseek';
  if (env.LLM_SENSENOVA_API_KEY || env.SENSENOVA_API_KEY) return 'sensenova';
  if (env.LLM_OPENAI_API_KEY || env.OPENAI_API_KEY) return 'openai';
  if (env.LLM_PROXY_API_KEY || env.PROXY_API_KEY) return 'proxy';
  if (env.LLM_ARK_API_KEY || env.ARK_API_KEY) return 'ark';
  return 'none';
}

function imageProviderFromEnv(env: NodeJS.ProcessEnv): ImageProviderSettingId {
  const explicit = env.ECOM_IMAGE_PROVIDER;
  if (explicit && explicit !== 'auto' && IMAGE_PROVIDERS.includes(explicit as ImageProviderSettingId)) {
    return explicit as ImageProviderSettingId;
  }
  if (env.IMAGE_TASK_BASE_URL || env.TASK_BASE_URL) return 'task';
  if (env.IMAGE_PROXY_BASE_URL || env.PROXY_BASE_URL) return 'proxy';
  if (env.IMAGE_OPENAI_API_KEY || env.OPENAI_API_KEY) return 'openai';
  if (env.IMAGE_ARK_API_KEY || env.ARK_API_KEY) return 'ark';
  if (env.IMAGE_SENSENOVA_API_KEY || env.SENSENOVA_API_KEY) return 'sensenova';
  return 'auto';
}

function textProviderDefaults(env: NodeJS.ProcessEnv, provider: TextProviderSettingId) {
  switch (provider) {
    case 'deepseek':
      return {
        baseUrl: env.LLM_DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com/v1',
        apiKey: env.LLM_DEEPSEEK_API_KEY ?? '',
        model: env.LLM_DEEPSEEK_CHAT_MODEL ?? 'deepseek-chat',
      };
    case 'sensenova':
      return {
        baseUrl: env.LLM_SENSENOVA_BASE_URL ?? env.SENSENOVA_BASE_URL ?? 'https://token.sensenova.cn/v1',
        apiKey: env.LLM_SENSENOVA_API_KEY ?? env.SENSENOVA_API_KEY ?? '',
        model: env.LLM_SENSENOVA_CHAT_MODEL ?? env.SENSENOVA_CHAT_MODEL ?? 'sensenova-6.8-flash-lite',
      };
    case 'openai':
      return {
        baseUrl: env.LLM_OPENAI_BASE_URL ?? env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
        apiKey: env.LLM_OPENAI_API_KEY ?? env.OPENAI_API_KEY ?? '',
        model: env.LLM_OPENAI_CHAT_MODEL ?? env.OPENAI_CHAT_MODEL ?? 'gpt-4o-mini',
      };
    case 'proxy':
      return {
        baseUrl: env.LLM_PROXY_BASE_URL ?? env.PROXY_BASE_URL ?? '',
        apiKey: env.LLM_PROXY_API_KEY ?? env.PROXY_API_KEY ?? '',
        model: env.LLM_PROXY_CHAT_MODEL ?? env.PROXY_CHAT_MODEL ?? 'gpt-4o-mini',
      };
    case 'ark':
      return {
        baseUrl: env.LLM_ARK_BASE_URL ?? env.ARK_BASE_URL ?? 'https://ark.cn-beijing.volces.com/api/v3',
        apiKey: env.LLM_ARK_API_KEY ?? env.ARK_API_KEY ?? '',
        model: env.LLM_ARK_CHAT_MODEL ?? env.ARK_CHAT_MODEL ?? 'doubao-pro-32k',
      };
    default:
      return { baseUrl: '', apiKey: '', model: '' };
  }
}

function imageProviderDefaults(env: NodeJS.ProcessEnv, provider: ImageProviderSettingId) {
  switch (provider) {
    case 'task':
      return {
        baseUrl: env.IMAGE_TASK_BASE_URL ?? env.TASK_BASE_URL ?? '',
        apiKey: env.IMAGE_TASK_API_KEY ?? env.TASK_API_KEY ?? '',
        model: env.IMAGE_TASK_MODEL ?? env.TASK_MODEL ?? 'gpt-image-2',
        resolution: env.IMAGE_TASK_RESOLUTION ?? env.TASK_RESOLUTION ?? '2k',
      };
    case 'proxy':
      return {
        baseUrl: env.IMAGE_PROXY_BASE_URL ?? env.PROXY_BASE_URL ?? '',
        apiKey: env.IMAGE_PROXY_API_KEY ?? env.PROXY_API_KEY ?? '',
        model: env.IMAGE_PROXY_MODEL ?? env.PROXY_MODEL ?? 'gpt-image-1',
        resolution: '',
      };
    case 'openai':
      return {
        baseUrl: env.IMAGE_OPENAI_BASE_URL ?? env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
        apiKey: env.IMAGE_OPENAI_API_KEY ?? env.OPENAI_API_KEY ?? '',
        model: env.IMAGE_OPENAI_MODEL ?? env.OPENAI_MODEL ?? 'gpt-image-1',
        resolution: '',
      };
    case 'ark':
      return {
        baseUrl: env.IMAGE_ARK_BASE_URL ?? env.ARK_BASE_URL ?? 'https://ark.cn-beijing.volces.com/api/v3',
        apiKey: env.IMAGE_ARK_API_KEY ?? env.ARK_API_KEY ?? '',
        model: env.IMAGE_ARK_MODEL ?? env.ARK_MODEL ?? 'doubao-seedream-3-0-t2i-250415',
        resolution: '',
      };
    case 'sensenova':
      return {
        baseUrl: env.IMAGE_SENSENOVA_BASE_URL ?? env.SENSENOVA_BASE_URL ?? 'https://token.sensenova.cn/v1',
        apiKey: env.IMAGE_SENSENOVA_API_KEY ?? env.SENSENOVA_API_KEY ?? '',
        model: env.IMAGE_SENSENOVA_IMAGE_MODEL ?? env.SENSENOVA_IMAGE_MODEL ?? 'sensenova-image',
        resolution: '',
      };
    default:
      return { baseUrl: '', apiKey: '', model: '', resolution: '' };
  }
}

function defaultTextConfig(env: NodeJS.ProcessEnv): StoredTextConfig {
  const provider = textProviderFromEnv(env);
  const defaults = textProviderDefaults(env, provider);
  return {
    provider,
    baseUrl: defaults.baseUrl,
    model: defaults.model,
    // DeepSeek 官方没有 reasoning_effort，推理由模型本身决定。
    reasoningEffort: provider === 'deepseek' ? '' : env.LLM_REASONING_EFFORT ?? 'none',
  };
}

function defaultImageConfig(env: NodeJS.ProcessEnv): StoredImageConfig {
  const provider = imageProviderFromEnv(env);
  const defaults = imageProviderDefaults(env, provider);
  return {
    provider,
    baseUrl: defaults.baseUrl,
    model: defaults.model,
    resolution: defaults.resolution,
  };
}

function maskKey(key: string): string {
  if (!key) return '';
  return `••••${key.slice(-4)}`;
}

function publicGroup(
  value: { provider: string; baseUrl: string; model: string; apiKey?: string },
  envKey: string,
  storedSource: 'database' | 'local' | null,
): PublicModelGroup {
  const key = value.apiKey || envKey;
  return {
    provider: value.provider,
    baseUrl: value.baseUrl,
    model: value.model,
    hasKey: Boolean(key),
    keyHint: maskKey(key),
    keySource: value.apiKey ? 'saved' : envKey ? 'env' : 'none',
    source: storedSource ?? (key ? 'env' : 'none'),
  };
}

function publicConfig(state: LoadedState, env: NodeJS.ProcessEnv): PublicModelConfig {
  const text = state.stored?.text ?? defaultTextConfig(env);
  const image = state.stored?.image ?? defaultImageConfig(env);
  const textDefaults = textProviderDefaults(env, text.provider);
  const imageDefaults = imageProviderDefaults(env, image.provider);
  const storedSource = state.stored ? (state.storage === 'database' ? 'database' : 'local') : null;
  const textPublic = publicGroup(text, textDefaults.apiKey, storedSource);
  const imagePublic = publicGroup(image, imageDefaults.apiKey, storedSource);
  const textReady = textPublic.hasKey || text.provider === 'none';
  const imageReady = imagePublic.hasKey;
  return {
    text: { ...textPublic, reasoningEffort: text.reasoningEffort || '' },
    image: { ...imagePublic, resolution: image.resolution || imageDefaults.resolution },
    storage: state.storage,
    databaseAvailable: state.databaseAvailable,
    updatedAt: state.stored?.updatedAt ?? null,
    textReady,
    imageReady,
    ready: textReady && imageReady,
  };
}

let secretPromise: Promise<Buffer> | null = null;

async function getConfigSecret(): Promise<Buffer> {
  if (process.env.ECOM_CONFIG_SECRET) {
    return createHash('sha256').update(process.env.ECOM_CONFIG_SECRET).digest();
  }
  if (!secretPromise) {
    secretPromise = (async () => {
      try {
        const existing = await readFile(SECRET_FILE);
        if (existing.length >= 32) return createHash('sha256').update(existing).digest();
      } catch {
        // 首次运行时生成
      }
      const secret = randomBytes(32);
      await mkdir(path.dirname(SECRET_FILE), { recursive: true });
      await writeFile(SECRET_FILE, secret, { mode: 0o600 });
      await chmod(SECRET_FILE, 0o600).catch(() => undefined);
      return createHash('sha256').update(secret).digest();
    })();
  }
  return secretPromise;
}

async function encrypt(value: string): Promise<string> {
  const key = await getConfigSecret();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

async function decrypt(value: string): Promise<string | null> {
  try {
    const [version, ivRaw, tagRaw, body] = value.split(':');
    if (version !== 'v1' || !ivRaw || !tagRaw || !body) return null;
    const key = await getConfigSecret();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivRaw, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

let cachedState: LoadedState | null = null;
let loadingState: Promise<LoadedState> | null = null;

async function readLocal(): Promise<StoredModelConfig | null> {
  try {
    const encrypted = await readFile(CONFIG_FILE, 'utf8');
    const plain = await decrypt(encrypted.trim());
    if (!plain) return null;
    return JSON.parse(plain) as StoredModelConfig;
  } catch {
    return null;
  }
}

async function loadState(force = false): Promise<LoadedState> {
  if (!force && cachedState) return cachedState;
  if (!force && loadingState) return loadingState;
  loadingState = (async () => {
    if (process.env.DATABASE_URL) {
      try {
        const row = await prisma.appConfig.findUnique({ where: { key: CONFIG_KEY } });
        if (row) {
          const plain = await decrypt(row.valueEncrypted);
          if (plain) {
            const stored = JSON.parse(plain) as StoredModelConfig;
            return { stored, storage: 'database' as const, databaseAvailable: true };
          }
        }
        return { stored: null, storage: 'env' as const, databaseAvailable: true };
      } catch {
        // 数据库/表不可用时回退本地加密文件
      }
    }
    const local = await readLocal();
    return local
      ? { stored: local, storage: 'local' as const, databaseAvailable: false }
      : { stored: null, storage: 'env' as const, databaseAvailable: false };
  })();
  try {
    cachedState = await loadingState;
    return cachedState;
  } finally {
    loadingState = null;
  }
}

export async function getPublicModelConfig(env: NodeJS.ProcessEnv = process.env): Promise<PublicModelConfig> {
  return publicConfig(await loadState(), env);
}

export async function saveModelConfig(
  input: SaveModelConfigInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PublicModelConfig> {
  const parsed = SaveModelConfigSchema.parse(input);
  const previous = await loadState(true);
  const textDefaults = textProviderDefaults(env, parsed.text.provider);
  const imageDefaults = imageProviderDefaults(env, parsed.image.provider);
  const textKey =
    trim(parsed.text.apiKey) ||
    (previous.stored?.text.provider === parsed.text.provider ? previous.stored.text.apiKey : '') ||
    '';
  const imageKey =
    trim(parsed.image.apiKey) ||
    (previous.stored?.image.provider === parsed.image.provider ? previous.stored.image.apiKey : '') ||
    '';
  const stored: StoredModelConfig = {
    text: {
      provider: parsed.text.provider,
      baseUrl: trim(parsed.text.baseUrl) || textDefaults.baseUrl,
      model: trim(parsed.text.model) || textDefaults.model,
      reasoningEffort: parsed.text.provider === 'deepseek' ? '' : parsed.text.reasoningEffort,
      ...(textKey ? { apiKey: textKey } : {}),
    },
    image: {
      provider: parsed.image.provider,
      baseUrl: trim(parsed.image.baseUrl) || imageDefaults.baseUrl,
      model: trim(parsed.image.model) || imageDefaults.model,
      resolution: trim(parsed.image.resolution) || imageDefaults.resolution,
      ...(imageKey ? { apiKey: imageKey } : {}),
    },
    updatedAt: new Date().toISOString(),
  };

  const encrypted = await encrypt(JSON.stringify(stored));
  let storage: StorageKind = 'local';
  if (process.env.DATABASE_URL) {
    try {
      await prisma.appConfig.upsert({
        where: { key: CONFIG_KEY },
        create: { key: CONFIG_KEY, valueEncrypted: encrypted },
        update: { valueEncrypted: encrypted },
      });
      storage = 'database';
    } catch {
      // 落库失败时仍保留本地加密副本，保证设置不丢失
    }
  }
  if (storage !== 'database') {
    await mkdir(path.dirname(CONFIG_FILE), { recursive: true });
    await writeFile(CONFIG_FILE, encrypted, { mode: 0o600 });
    await chmod(CONFIG_FILE, 0o600).catch(() => undefined);
  }
  cachedState = { stored, storage, databaseAvailable: storage === 'database' };
  return publicConfig(cachedState, env);
}

function setTextEnv(env: NodeJS.ProcessEnv, config: StoredTextConfig): void {
  env.ECOM_LLM_PROVIDER = config.provider;
  if (config.provider === 'none') return;
  const defaults = textProviderDefaults(env, config.provider);
  const prefix = config.provider === 'deepseek'
    ? 'LLM_DEEPSEEK'
    : config.provider === 'sensenova'
      ? 'LLM_SENSENOVA'
      : config.provider === 'openai'
        ? 'LLM_OPENAI'
        : config.provider === 'proxy'
          ? 'LLM_PROXY'
          : 'LLM_ARK';
  env[`${prefix}_BASE_URL`] = config.baseUrl || defaults.baseUrl;
  if (config.apiKey) env[`${prefix}_API_KEY`] = config.apiKey;
  env[`${prefix}_CHAT_MODEL`] = config.model || defaults.model;
  // DeepSeek 官方没有该参数；其它提供方留空表示跟随模型默认，不发送 reasoning_effort。
  if (config.provider === 'deepseek' || !config.reasoningEffort) delete env.LLM_REASONING_EFFORT;
  else env.LLM_REASONING_EFFORT = config.reasoningEffort;
}

function setImageEnv(env: NodeJS.ProcessEnv, config: StoredImageConfig): void {
  env.ECOM_IMAGE_PROVIDER = config.provider;
  if (config.provider === 'auto') return;
  const defaults = imageProviderDefaults(env, config.provider);
  const baseKey = config.provider === 'task'
    ? 'IMAGE_TASK_BASE_URL'
    : config.provider === 'proxy'
      ? 'IMAGE_PROXY_BASE_URL'
      : config.provider === 'openai'
        ? 'IMAGE_OPENAI_BASE_URL'
        : config.provider === 'ark'
          ? 'IMAGE_ARK_BASE_URL'
          : 'IMAGE_SENSENOVA_BASE_URL';
  const keyKey = baseKey.replace('_BASE_URL', '_API_KEY');
  const modelKey = config.provider === 'task'
    ? 'IMAGE_TASK_MODEL'
    : config.provider === 'proxy'
      ? 'IMAGE_PROXY_MODEL'
      : config.provider === 'openai'
        ? 'IMAGE_OPENAI_MODEL'
        : config.provider === 'ark'
          ? 'IMAGE_ARK_MODEL'
          : 'IMAGE_SENSENOVA_IMAGE_MODEL';
  env[baseKey] = config.baseUrl || defaults.baseUrl;
  if (config.apiKey) env[keyKey] = config.apiKey;
  env[modelKey] = config.model || defaults.model;
  if (config.provider === 'task' && config.resolution) env.IMAGE_TASK_RESOLUTION = config.resolution;
}

export async function getRuntimeModelEnv(env: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  const state = await loadState();
  const copy: NodeJS.ProcessEnv = { ...env };
  setTextEnv(copy, state.stored?.text ?? defaultTextConfig(env));
  setImageEnv(copy, state.stored?.image ?? defaultImageConfig(env));
  return copy;
}

export async function resolveRuntimeLlmProvider(env: NodeJS.ProcessEnv = process.env): Promise<LlmProvider | null> {
  const provider = resolveLlmProvider(await getRuntimeModelEnv(env));
  return provider ? withTextUsageMeter(provider) : null;
}

export async function resolveRuntimeImageProvider(env: NodeJS.ProcessEnv = process.env): Promise<ImageProvider> {
  return resolveImageProvider(await getRuntimeModelEnv(env));
}

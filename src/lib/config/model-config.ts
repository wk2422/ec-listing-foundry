import { rm } from 'node:fs/promises';

import { z } from 'zod';

import type { ImageProvider } from '../ai/types.js';
import { resolveImageProvider } from '../ai/router.js';
import { withTextUsageMeter } from '../billing/usage.js';
import { deleteAppConfigSync, readAppConfigSync, writeAppConfigSync } from '../db/app-config.js';
import { isDbAvailable } from '../db/driver.js';
import type { LlmProvider } from '../llm/types.js';
import { resolveLlmProvider } from '../llm/router.js';
import { applyNetworkEnv, getEffectiveNetworkConfig } from './network-config.js';
import { configFilePath, decryptValue, encryptValue, readEncryptedFile, writeEncryptedFile } from './secure-store.js';

export type TextProviderSettingId = 'deepseek' | 'sensenova' | 'openai' | 'proxy' | 'ark' | 'none';
export type ImageProviderSettingId = 'task' | 'proxy' | 'openai' | 'ark' | 'sensenova' | 'none';

const TEXT_PROVIDERS: TextProviderSettingId[] = ['deepseek', 'sensenova', 'openai', 'proxy', 'ark', 'none'];
const IMAGE_PROVIDERS: ImageProviderSettingId[] = ['task', 'proxy', 'openai', 'ark', 'sensenova', 'none'];

/** 火山方舟的三种接入方式；仅作为配置预设，适配器仍只消费 OpenAI 兼容的 baseUrl/model/key。 */
export type ArkPlan = 'standard' | 'coding' | 'agent';
const ARK_BASE_URL: Record<ArkPlan, string> = {
  standard: 'https://ark.cn-beijing.volces.com/api/v3',
  coding: 'https://ark.cn-beijing.volces.com/api/coding/v3',
  agent: 'https://ark.cn-beijing.volces.com/api/plan/v3',
};
const ARK_TEXT_MODEL: Record<ArkPlan, string> = {
  standard: 'doubao-pro-32k',
  coding: 'ark-code-latest',
  agent: 'ark-code-latest',
};
const ARK_IMAGE_MODEL: Record<ArkPlan, string> = {
  standard: 'doubao-seedream-5-5-261028',
  coding: '',
  agent: 'doubao-seedream-5.0-pro',
};

function arkPlanFromBaseUrl(baseUrl: string | undefined): ArkPlan {
  const value = String(baseUrl ?? '');
  if (value.includes('/api/coding/v3')) return 'coding';
  if (value.includes('/api/plan/v3')) return 'agent';
  return 'standard';
}

const CONFIG_KEY = 'model-config';
const CONFIG_FILE_NAME = 'models.enc';

const TextModelInputSchema = z.object({
  provider: z.enum(['deepseek', 'sensenova', 'openai', 'proxy', 'ark', 'none']),
  arkPlan: z.enum(['standard', 'coding', 'agent']).optional(),
  baseUrl: z.string().max(500).default(''),
  model: z.string().max(200).default(''),
  apiKey: z.string().max(3000).optional().default(''),
  reasoningEffort: z.enum(['none', 'low', 'medium', 'high', 'max', '']).optional().default('none'),
});

const ImageModelInputSchema = z.object({
  provider: z.enum(['task', 'proxy', 'openai', 'ark', 'sensenova', 'none']),
  arkPlan: z.enum(['standard', 'coding', 'agent']).optional(),
  baseUrl: z.string().max(500).default(''),
  model: z.string().max(200).default(''),
  apiKey: z.string().max(3000).optional().default(''),
  resolution: z.string().max(30).optional(),
});

export const SaveModelConfigSchema = z.object({
  /** 保存范围：只保存文本、只保存生图，或两侧一起保存。 */
  scope: z.enum(['all', 'text', 'image']).optional().default('all'),
  text: TextModelInputSchema,
  image: ImageModelInputSchema,
});

export type SaveModelConfigInput = z.input<typeof SaveModelConfigSchema>;

/** 整库备份恢复时的严格校验，避免任意 JSON 被直接写入配置存储。 */
const StoredTextConfigSchema = z.object({
  provider: z.enum(['deepseek', 'sensenova', 'openai', 'proxy', 'ark', 'none']),
  arkPlan: z.enum(['standard', 'coding', 'agent']),
  baseUrl: z.string().max(500),
  model: z.string().max(200),
  reasoningEffort: z.string().max(20),
  apiKey: z.string().max(3000).optional(),
}).strict();

const StoredImageConfigSchema = z.object({
  provider: z.enum(['task', 'proxy', 'openai', 'ark', 'sensenova', 'none']),
  arkPlan: z.enum(['standard', 'coding', 'agent']),
  baseUrl: z.string().max(500),
  model: z.string().max(200),
  resolution: z.string().max(30),
  apiKey: z.string().max(3000).optional(),
}).strict();

const StoredProviderProfileSchema = z.object({
  provider: z.string().max(40),
  arkPlan: z.enum(['standard', 'coding', 'agent']),
  baseUrl: z.string().max(500),
  model: z.string().max(200),
  apiKey: z.string().max(3000).optional(),
  reasoningEffort: z.string().max(20).optional(),
  resolution: z.string().max(30).optional(),
}).strict();

const StoredModelConfigSchema = z.object({
  text: StoredTextConfigSchema,
  image: StoredImageConfigSchema,
  textProfiles: z.record(z.string(), StoredProviderProfileSchema).optional(),
  imageProfiles: z.record(z.string(), StoredProviderProfileSchema).optional(),
  updatedAt: z.string().min(1).max(40),
}).strict();

export interface StoredTextConfig {
  provider: TextProviderSettingId;
  arkPlan: ArkPlan;
  baseUrl: string;
  model: string;
  reasoningEffort: string;
  apiKey?: string;
}

export interface StoredImageConfig {
  provider: ImageProviderSettingId;
  arkPlan: ArkPlan;
  baseUrl: string;
  model: string;
  resolution: string;
  apiKey?: string;
}

export interface StoredProviderProfile {
  provider: string;
  arkPlan: ArkPlan;
  baseUrl: string;
  model: string;
  apiKey?: string;
  reasoningEffort?: string;
  resolution?: string;
}

export interface StoredModelConfig {
  text: StoredTextConfig;
  image: StoredImageConfig;
  /** 按提供方保存的配置档案；切换回来时无需重新填 Key。 */
  textProfiles?: Record<string, StoredProviderProfile>;
  imageProfiles?: Record<string, StoredProviderProfile>;
  updatedAt: string;
}

type StorageKind = 'database' | 'local' | 'env';

interface LoadedState {
  stored: StoredModelConfig | null;
  storage: StorageKind;
  databaseAvailable: boolean;
}

export interface PublicProviderProfile {
  provider: string;
  arkPlan: ArkPlan;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keySource: 'saved' | 'env' | 'none';
  reasoningEffort?: string;
  resolution?: string;
}

export interface PublicModelGroup {
  provider: string;
  arkPlan: ArkPlan;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keyHint: string;
  keySource: 'saved' | 'env' | 'none';
  /** 配置来源：数据库 > .env；数据库不可用时为 local，都没有时为 none。 */
  source: 'database' | 'local' | 'env' | 'none';
  /** 所有已配置/可配置的提供方档案；不含密钥明文。 */
  profiles: PublicProviderProfile[];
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

function isProductionEnv(env: NodeJS.ProcessEnv): boolean {
  return env.ECOM_ENV === 'production' || env.NODE_ENV === 'production';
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
  if (explicit && IMAGE_PROVIDERS.includes(explicit as ImageProviderSettingId)) {
    return explicit as ImageProviderSettingId;
  }
  if (env.IMAGE_TASK_BASE_URL || env.TASK_BASE_URL) return 'task';
  if (env.IMAGE_PROXY_BASE_URL || env.PROXY_BASE_URL) return 'proxy';
  if (env.IMAGE_OPENAI_API_KEY || env.OPENAI_API_KEY) return 'openai';
  if (env.IMAGE_ARK_API_KEY || env.ARK_API_KEY) return 'ark';
  if (env.IMAGE_SENSENOVA_API_KEY || env.SENSENOVA_API_KEY) return 'sensenova';
  // 生产环境（打包版）默认不配置生图模型，首次使用由界面引导用户配置；
  // 开发/CLI 环境保留方舟默认面板，方便本地联调。
  return isProductionEnv(env) ? 'none' : 'ark';
}

function textProviderDefaults(
  env: NodeJS.ProcessEnv,
  provider: TextProviderSettingId,
  plan?: ArkPlan,
) {
  switch (provider) {
    case 'deepseek':
      return {
        baseUrl: env.LLM_DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
        apiKey: env.LLM_DEEPSEEK_API_KEY ?? '',
        model: env.LLM_DEEPSEEK_CHAT_MODEL ?? 'deepseek-flash',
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
    case 'ark': {
      const envBase = env.LLM_ARK_BASE_URL ?? env.ARK_BASE_URL;
      const resolvedPlan = plan ?? arkPlanFromBaseUrl(envBase);
      return {
        baseUrl: plan ? ARK_BASE_URL[plan] : envBase ?? ARK_BASE_URL[resolvedPlan],
        apiKey: env.LLM_ARK_API_KEY ?? env.ARK_API_KEY ?? '',
        model: plan
          ? ARK_TEXT_MODEL[plan]
          : env.LLM_ARK_CHAT_MODEL ?? env.ARK_CHAT_MODEL ?? ARK_TEXT_MODEL[resolvedPlan],
        arkPlan: resolvedPlan,
      };
    }
    default:
      return { baseUrl: '', apiKey: '', model: '' };
  }
}

function imageProviderDefaults(
  env: NodeJS.ProcessEnv,
  provider: ImageProviderSettingId,
  plan?: ArkPlan,
) {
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
    case 'ark': {
      const envBase = env.IMAGE_ARK_BASE_URL ?? env.ARK_BASE_URL;
      const resolvedPlan = plan ?? arkPlanFromBaseUrl(envBase);
      return {
        baseUrl: plan ? ARK_BASE_URL[plan] : envBase ?? ARK_BASE_URL[resolvedPlan],
        apiKey: env.IMAGE_ARK_API_KEY ?? env.ARK_API_KEY ?? '',
        model: plan
          ? ARK_IMAGE_MODEL[plan]
          : env.IMAGE_ARK_MODEL ?? env.ARK_MODEL ?? ARK_IMAGE_MODEL[resolvedPlan],
        resolution: env.IMAGE_ARK_SIZE ?? '',
        arkPlan: resolvedPlan,
      };
    }
    case 'sensenova':
      return {
        baseUrl: env.IMAGE_SENSENOVA_BASE_URL ?? env.SENSENOVA_BASE_URL ?? 'https://token.sensenova.cn/v1',
        apiKey: env.IMAGE_SENSENOVA_API_KEY ?? env.SENSENOVA_API_KEY ?? '',
        model: env.IMAGE_SENSENOVA_IMAGE_MODEL ?? env.SENSENOVA_IMAGE_MODEL ?? 'sensenova-u1.5-lite',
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
    arkPlan: ('arkPlan' in defaults ? defaults.arkPlan : undefined) ?? arkPlanFromBaseUrl(defaults.baseUrl),
    baseUrl: defaults.baseUrl,
    model: defaults.model,
    // DeepSeek 官方支持 reasoning_effort（none/low/high/max），留空表示跟随模型默认。
    reasoningEffort: env.LLM_REASONING_EFFORT ?? (provider === 'deepseek' ? '' : 'none'),
  };
}

function defaultImageConfig(env: NodeJS.ProcessEnv): StoredImageConfig {
  const provider = imageProviderFromEnv(env);
  const defaults = imageProviderDefaults(env, provider);
  return {
    provider,
    arkPlan: ('arkPlan' in defaults ? defaults.arkPlan : undefined) ?? arkPlanFromBaseUrl(defaults.baseUrl),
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
  value: { provider: string; arkPlan?: ArkPlan; baseUrl: string; model: string; apiKey?: string },
  envKey: string,
  storedSource: 'database' | 'local' | null,
  profiles: PublicProviderProfile[],
): PublicModelGroup {
  const disabled = value.provider === 'none';
  const key = disabled ? '' : value.apiKey || envKey;
  return {
    provider: value.provider,
    arkPlan: value.arkPlan ?? arkPlanFromBaseUrl(value.baseUrl),
    baseUrl: disabled ? '' : value.baseUrl,
    model: disabled ? '' : value.model,
    hasKey: Boolean(key),
    keyHint: maskKey(key),
    keySource: disabled ? 'none' : value.apiKey ? 'saved' : envKey ? 'env' : 'none',
    source: disabled ? 'none' : storedSource ?? (key ? 'env' : 'none'),
    profiles,
  };
}

function publicTextProfiles(state: LoadedState, env: NodeJS.ProcessEnv): PublicProviderProfile[] {
  return TEXT_PROVIDERS.map((provider) => {
    const stored = state.stored?.textProfiles?.[provider]
      ?? (state.stored?.text.provider === provider ? state.stored.text : undefined);
    const plan = stored?.arkPlan ?? arkPlanFromBaseUrl(stored?.baseUrl);
    const defaults = textProviderDefaults(env, provider, plan);
    const key = stored?.apiKey || defaults.apiKey;
    const disabled = provider === 'none';
    return {
      provider,
      arkPlan: plan,
      baseUrl: disabled ? '' : stored?.baseUrl || defaults.baseUrl,
      model: disabled ? '' : stored?.model || defaults.model,
      hasKey: disabled ? false : Boolean(key),
      keySource: disabled ? 'none' : stored?.apiKey ? 'saved' : defaults.apiKey ? 'env' : 'none',
      reasoningEffort: stored?.reasoningEffort ?? '',
    };
  });
}

function publicImageProfiles(state: LoadedState, env: NodeJS.ProcessEnv): PublicProviderProfile[] {
  return IMAGE_PROVIDERS.map((provider) => {
    const stored = state.stored?.imageProfiles?.[provider]
      ?? (state.stored?.image.provider === provider ? state.stored.image : undefined);
    const plan = stored?.arkPlan ?? arkPlanFromBaseUrl(stored?.baseUrl);
    const defaults = imageProviderDefaults(env, provider, plan);
    const key = stored?.apiKey || defaults.apiKey;
    const disabled = provider === 'none';
    return {
      provider,
      arkPlan: plan,
      baseUrl: disabled ? '' : stored?.baseUrl || defaults.baseUrl,
      model: disabled ? '' : stored?.model || defaults.model,
      hasKey: disabled ? false : Boolean(key),
      keySource: disabled ? 'none' : stored?.apiKey ? 'saved' : defaults.apiKey ? 'env' : 'none',
      resolution: disabled ? '' : stored?.resolution ?? defaults.resolution,
    };
  });
}

function publicConfig(state: LoadedState, env: NodeJS.ProcessEnv): PublicModelConfig {
  const text = state.stored?.text ?? defaultTextConfig(env);
  const image = state.stored?.image ?? defaultImageConfig(env);
  const textDefaults = textProviderDefaults(env, text.provider, text.arkPlan);
  const imageDefaults = imageProviderDefaults(env, image.provider, image.arkPlan);
  const storedSource = state.stored ? (state.storage === 'database' ? 'database' : 'local') : null;
  const textPublic = publicGroup(text, textDefaults.apiKey, storedSource, publicTextProfiles(state, env));
  const imagePublic = publicGroup(image, imageDefaults.apiKey, storedSource, publicImageProfiles(state, env));
  // 「不使用」是显式选择，但不算已配置：界面仍要提示用户配置/导入后才能生成。
  const textReady = text.provider !== 'none' && textPublic.hasKey;
  const imageReady = image.provider !== 'none' && imagePublic.hasKey;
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

let cachedState: LoadedState | null = null;
let loadingState: Promise<LoadedState> | null = null;

function textProfile(config: StoredTextConfig): StoredProviderProfile {
  return {
    provider: config.provider,
    arkPlan: config.arkPlan,
    baseUrl: config.baseUrl,
    model: config.model,
    reasoningEffort: config.reasoningEffort,
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
  };
}

function imageProfile(config: StoredImageConfig): StoredProviderProfile {
  return {
    provider: config.provider,
    arkPlan: config.arkPlan,
    baseUrl: config.baseUrl,
    model: config.model,
    resolution: config.resolution,
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
  };
}

/** 兼容旧配置：生图曾允许 'auto'，同时把当前配置回填到提供方档案。 */
function normalizeStoredConfig(stored: StoredModelConfig): StoredModelConfig {
  const rawProvider = stored.image?.provider as string | undefined;
  const plan = stored.image?.arkPlan ?? arkPlanFromBaseUrl(stored.image?.baseUrl);
  const image: StoredImageConfig = rawProvider && IMAGE_PROVIDERS.includes(rawProvider as ImageProviderSettingId)
    ? stored.image
    : {
        provider: 'ark',
        arkPlan: plan,
        baseUrl: stored.image?.baseUrl || ARK_BASE_URL[plan],
        model: stored.image?.model || ARK_IMAGE_MODEL[plan] || '',
        resolution: stored.image?.resolution ?? '',
        ...(stored.image?.apiKey ? { apiKey: stored.image.apiKey } : {}),
      };
  const text: StoredTextConfig = stored.text
    ? {
        ...stored.text,
        arkPlan: stored.text.arkPlan ?? arkPlanFromBaseUrl(stored.text.baseUrl),
        reasoningEffort: stored.text.reasoningEffort ?? 'none',
      }
    : stored.text;
  const textProfiles = { ...(stored.textProfiles ?? {}) };
  if (text) textProfiles[text.provider] = textProfile(text);
  const imageProfiles = { ...(stored.imageProfiles ?? {}) };
  imageProfiles[image.provider] = imageProfile(image);
  return { ...stored, text, image, textProfiles, imageProfiles };
}

async function readLocal(): Promise<StoredModelConfig | null> {
  const plain = await readEncryptedFile(configFilePath(CONFIG_FILE_NAME));
  if (!plain) return null;
  try {
    return normalizeStoredConfig(JSON.parse(plain) as StoredModelConfig);
  } catch {
    return null;
  }
}

/** 仅测试使用：清空配置缓存，让数据库/路径变化生效。 */
export function resetModelConfigCache(): void {
  cachedState = null;
  loadingState = null;
}

async function loadState(force = false): Promise<LoadedState> {
  if (!force && cachedState) return cachedState;
  if (!force && loadingState) return loadingState;
  loadingState = (async () => {
    const databaseAvailable = isDbAvailable();
    if (databaseAvailable) {
      try {
        const row = readAppConfigSync(CONFIG_KEY);
        if (row) {
          const plain = await decryptValue(row.valueEncrypted);
          if (plain) {
            const stored = normalizeStoredConfig(JSON.parse(plain) as StoredModelConfig);
            return { stored, storage: 'database' as const, databaseAvailable: true };
          }
        }
      } catch {
        // 数据库/表不可用时回退本地加密文件
      }
    }
    const local = await readLocal();
    return local
      ? { stored: local, storage: 'local' as const, databaseAvailable }
      : { stored: null, storage: 'env' as const, databaseAvailable };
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
  // 只保存一侧时，另一侧直接沿用已保存值（没有则用环境默认），避免空白表单覆盖旧配置。
  const textInput = parsed.scope === 'image'
    ? (previous.stored?.text ?? defaultTextConfig(env))
    : parsed.text;
  const imageInput = parsed.scope === 'text'
    ? (previous.stored?.image ?? defaultImageConfig(env))
    : parsed.image;
  const textDisabled = textInput.provider === 'none';
  const imageDisabled = imageInput.provider === 'none';
  const previousText = textDisabled
    ? undefined
    : previous.stored?.textProfiles?.[textInput.provider]
      ?? (previous.stored?.text.provider === textInput.provider ? previous.stored.text : undefined);
  const previousImage = imageDisabled
    ? undefined
    : previous.stored?.imageProfiles?.[imageInput.provider]
      ?? (previous.stored?.image.provider === imageInput.provider ? previous.stored.image : undefined);
  const textPlan = textInput.arkPlan
    ?? previousText?.arkPlan
    ?? arkPlanFromBaseUrl(trim(textInput.baseUrl) || previousText?.baseUrl);
  const imagePlan = imageInput.arkPlan
    ?? previousImage?.arkPlan
    ?? arkPlanFromBaseUrl(trim(imageInput.baseUrl) || previousImage?.baseUrl);
  const textDefaults = textProviderDefaults(env, textInput.provider, textPlan);
  const imageDefaults = imageProviderDefaults(env, imageInput.provider, imagePlan);
  const textKey = textDisabled ? '' : trim(textInput.apiKey) || previousText?.apiKey || '';
  const imageKey = imageDisabled ? '' : trim(imageInput.apiKey) || previousImage?.apiKey || '';
  const textPlanChanged = Boolean(textInput.arkPlan && textInput.arkPlan !== previousText?.arkPlan);
  const imagePlanChanged = Boolean(imageInput.arkPlan && imageInput.arkPlan !== previousImage?.arkPlan);
  const textBaseUrl = textDisabled
    ? ''
    : trim(textInput.baseUrl)
      || (textPlanChanged ? textDefaults.baseUrl : previousText?.baseUrl)
      || textDefaults.baseUrl;
  const imageBaseUrl = imageDisabled
    ? ''
    : trim(imageInput.baseUrl)
      || (imagePlanChanged ? imageDefaults.baseUrl : previousImage?.baseUrl)
      || imageDefaults.baseUrl;
  const textModel = textDisabled
    ? ''
    : trim(textInput.model)
      || (textPlanChanged ? textDefaults.model : previousText?.model)
      || textDefaults.model;
  const imageModel = imageDisabled
    ? ''
    : trim(imageInput.model)
      || (imagePlanChanged ? imageDefaults.model : previousImage?.model)
      || imageDefaults.model;
  const textConfig: StoredTextConfig = {
    provider: textInput.provider,
    arkPlan: textPlan,
    baseUrl: textBaseUrl,
    model: textModel,
    reasoningEffort: textDisabled ? '' : textInput.reasoningEffort,
    ...(textKey ? { apiKey: textKey } : {}),
  };
  const imageConfig: StoredImageConfig = {
    provider: imageInput.provider,
    arkPlan: imagePlan,
    baseUrl: imageBaseUrl,
    model: imageModel,
    // 显式传空字符串表示「自动（按每张图比例）」，必须覆盖旧档位；省略字段才沿用旧值。
    resolution: imageDisabled
      ? ''
      : imageInput.resolution === undefined
        ? previousImage?.resolution ?? imageDefaults.resolution
        : trim(imageInput.resolution),
    ...(imageKey ? { apiKey: imageKey } : {}),
  };
  const textProfiles = { ...(previous.stored?.textProfiles ?? {}) };
  if (textDisabled) delete textProfiles[textConfig.provider];
  else textProfiles[textConfig.provider] = textProfile(textConfig);
  const imageProfiles = { ...(previous.stored?.imageProfiles ?? {}) };
  if (imageDisabled) delete imageProfiles[imageConfig.provider];
  else imageProfiles[imageConfig.provider] = imageProfile(imageConfig);
  const stored: StoredModelConfig = {
    text: textConfig,
    image: imageConfig,
    textProfiles,
    imageProfiles,
    updatedAt: new Date().toISOString(),
  };

  const encrypted = await encryptValue(JSON.stringify(stored));
  let storage: StorageKind = 'local';
  if (isDbAvailable()) {
    try {
      writeAppConfigSync(CONFIG_KEY, encrypted);
      storage = 'database';
    } catch {
      // 落库失败时仍保留本地加密副本，保证设置不丢失
    }
  }
  if (storage !== 'database') {
    await writeEncryptedFile(configFilePath(CONFIG_FILE_NAME), JSON.stringify(stored));
  }
  cachedState = { stored, storage, databaseAvailable: storage === 'database' };
  return publicConfig(cachedState, env);
}

/**
 * 重置为「不使用文本模型 / 不使用图片模型」并清空所有模型与密钥。
 * 保留一条显式的 none 配置，避免重置后又回落到 .env 里的旧密钥；
 * 用户配置或导入模型后才会重新可用。
 */
export async function resetModelConfig(env: NodeJS.ProcessEnv = process.env): Promise<PublicModelConfig> {
  const stored: StoredModelConfig = {
    text: {
      provider: 'none',
      arkPlan: 'standard',
      baseUrl: '',
      model: '',
      reasoningEffort: '',
    },
    image: {
      provider: 'none',
      arkPlan: 'standard',
      baseUrl: '',
      model: '',
      resolution: '',
    },
    textProfiles: {},
    imageProfiles: {},
    updatedAt: new Date().toISOString(),
  };
  const encrypted = await encryptValue(JSON.stringify(stored));
  let storage: StorageKind = 'local';
  if (isDbAvailable()) {
    try {
      // 先删旧记录：即使随后写入失败，也不会在下次启动时读回旧密钥。
      deleteAppConfigSync(CONFIG_KEY);
      writeAppConfigSync(CONFIG_KEY, encrypted);
      storage = 'database';
    } catch {
      // 数据库写入失败时仍写本地加密副本
    }
  }
  if (storage === 'database') {
    await rm(configFilePath(CONFIG_FILE_NAME), { force: true }).catch(() => undefined);
  } else {
    await writeEncryptedFile(configFilePath(CONFIG_FILE_NAME), JSON.stringify(stored));
  }
  cachedState = { stored, storage, databaseAvailable: storage === 'database' };
  return publicConfig(cachedState, env);
}

/** 读取当前应用内保存的完整模型配置（含密钥明文），仅供整库备份加密使用，不得下发浏览器。 */
export async function readModelConfigSnapshot(): Promise<StoredModelConfig> {
  const state = await loadState(true);
  if (!state.stored) {
    throw new Error('当前没有应用内保存的模型配置可迁移；请先在设置中保存模型与密钥。');
  }
  return state.stored;
}

/** 校验并归一化整库备份中的模型配置。 */
export function parseModelConfigSnapshot(input: unknown): StoredModelConfig {
  return normalizeStoredConfig(StoredModelConfigSchema.parse(input));
}

/** 用整库备份内容覆盖本地模型配置；数据库可用时写数据库，否则写本地加密文件。 */
export async function writeModelConfigSnapshot(
  input: unknown,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PublicModelConfig> {
  const stored = { ...parseModelConfigSnapshot(input), updatedAt: new Date().toISOString() };
  const encrypted = await encryptValue(JSON.stringify(stored));
  let storage: StorageKind = 'local';
  if (isDbAvailable()) {
    try {
      writeAppConfigSync(CONFIG_KEY, encrypted);
      storage = 'database';
    } catch {
      // 数据库写入失败时回退本地加密文件
    }
  }
  if (storage === 'database') {
    // 避免数据库不可用时旧本地副本重新生效；删除失败不影响已写入数据库的配置。
    await rm(configFilePath(CONFIG_FILE_NAME), { force: true }).catch(() => undefined);
  } else {
    await writeEncryptedFile(configFilePath(CONFIG_FILE_NAME), JSON.stringify(stored));
  }
  cachedState = { stored, storage, databaseAvailable: storage === 'database' };
  return publicConfig(cachedState, env);
}

function setTextEnv(env: NodeJS.ProcessEnv, config: StoredTextConfig): void {
  env.ECOM_LLM_PROVIDER = config.provider;
  if (config.provider === 'none') return;
  const defaults = textProviderDefaults(env, config.provider, config.arkPlan);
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
  // 账单需要用接入方式区分标准价 / Agent Plan AFP / Coding Plan 套餐。
  if (config.provider === 'ark') env.LLM_ARK_PLAN = config.arkPlan;
  else delete env.LLM_ARK_PLAN;
  // 留空表示跟随模型默认，不发送 reasoning_effort；DeepSeek 官方也支持该参数。
  if (!config.reasoningEffort) delete env.LLM_REASONING_EFFORT;
  else env.LLM_REASONING_EFFORT = config.reasoningEffort;
}

function setImageEnv(env: NodeJS.ProcessEnv, config: StoredImageConfig): void {
  env.ECOM_IMAGE_PROVIDER = config.provider;
  if (config.provider === 'none') return;
  const defaults = imageProviderDefaults(env, config.provider, config.arkPlan);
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
  if (config.provider === 'ark') {
    if (config.resolution) env.IMAGE_ARK_SIZE = config.resolution;
    else delete env.IMAGE_ARK_SIZE;
    env.IMAGE_ARK_PLAN = config.arkPlan;
    delete env.IMAGE_TASK_RESOLUTION;
  } else if (config.provider === 'task') {
    if (config.resolution) env.IMAGE_TASK_RESOLUTION = config.resolution;
    else delete env.IMAGE_TASK_RESOLUTION;
    delete env.IMAGE_ARK_SIZE;
    delete env.IMAGE_ARK_PLAN;
  } else {
    delete env.IMAGE_ARK_SIZE;
    delete env.IMAGE_ARK_PLAN;
    delete env.IMAGE_TASK_RESOLUTION;
  }
}

export async function getRuntimeModelEnv(env: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  const state = await loadState();
  const copy: NodeJS.ProcessEnv = { ...env };
  setTextEnv(copy, state.stored?.text ?? defaultTextConfig(env));
  setImageEnv(copy, state.stored?.image ?? defaultImageConfig(env));
  // 网络代理与模型供应商解耦：系统设置保存的直连/手动代理在这里注入或清除。
  applyNetworkEnv(copy, await getEffectiveNetworkConfig(env));
  return copy;
}

export async function resolveRuntimeLlmProvider(env: NodeJS.ProcessEnv = process.env): Promise<LlmProvider | null> {
  const provider = resolveLlmProvider(await getRuntimeModelEnv(env));
  return provider ? withTextUsageMeter(provider) : null;
}

export async function resolveRuntimeImageProvider(env: NodeJS.ProcessEnv = process.env): Promise<ImageProvider> {
  return resolveImageProvider(await getRuntimeModelEnv(env));
}

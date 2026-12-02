/**
 * 网络代理配置（系统设置 → 网络代理）。
 *
 * 只支持直连 / 手动 HTTP(S) 代理；不支持 SOCKS5 / PAC。
 * 存储：DB 的 app_configs(network-config) → config/network.enc → 旧环境变量 → 直连。
 * 保存后立即写入 ECOM_LLM_PROXY / ECOM_IMAGE_PROXY，适配层下一请求生效；
 * 直连模式必须删除这两个变量，避免旧 .env 或父进程环境残留。
 */
import { request as httpRequest } from 'node:http';
import { z } from 'zod';

import { readAppConfigSync, writeAppConfigSync } from '../db/app-config.js';
import { isDbAvailable } from '../db/driver.js';
import {
  configFilePath,
  decryptValue,
  encryptValue,
  readEncryptedFile,
  writeEncryptedFile,
} from './secure-store.js';

const CONFIG_KEY = 'network-config';
const NETWORK_FILE = 'network.enc';
const CONNECT_TIMEOUT_MS = 8000;

const PortSchema = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? undefined : Number(value)),
  z.number().int().min(1).max(65535).optional(),
);

export const SaveNetworkConfigSchema = z
  .object({
    /** 开关；不传时按旧 mode 兼容：manual = 开启，direct = 关闭。 */
    enabled: z.boolean().optional(),
    mode: z.enum(['direct', 'manual']).optional().default('direct'),
    host: z.string().trim().max(255).optional().default(''),
    port: PortSchema,
    username: z.string().trim().max(200).optional().default(''),
    password: z.string().max(500).optional().default(''),
  })
  .superRefine((value, ctx) => {
    if (!isManuallyEnabled(value)) return;
    if (!value.host) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['host'], message: '手动代理需要填写主机名' });
    if (!value.port) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['port'], message: '手动代理需要填写端口' });
  });

function isManuallyEnabled(input: { enabled?: boolean; mode?: 'direct' | 'manual' }): boolean {
  return input.enabled === true || (input.enabled === undefined && input.mode === 'manual');
}

export interface SaveNetworkConfigInput {
  enabled?: boolean;
  mode?: 'direct' | 'manual';
  host?: string;
  port?: number | string;
  username?: string;
  password?: string;
}

const StoredNetworkConfigSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(['direct', 'manual']),
  host: z.string().max(255),
  port: z.number().int().min(1).max(65535).optional(),
  username: z.string().max(200).optional(),
  password: z.string().max(500).optional(),
  updatedAt: z.string().min(1).max(40),
}).strict();

export interface StoredNetworkConfig {
  enabled: boolean;
  mode: 'direct' | 'manual';
  host: string;
  port?: number;
  username?: string;
  password?: string;
  updatedAt: string;
}

export type NetworkConfigSource = 'database' | 'local' | 'env' | 'default';

export interface PublicNetworkConfig {
  enabled: boolean;
  mode: 'direct' | 'manual';
  host: string;
  port: number | null;
  username: string;
  hasPassword: boolean;
  source: NetworkConfigSource;
  databaseAvailable: boolean;
  updatedAt: string | null;
}

export interface NetworkProbeResult {
  target: string;
  reachable: boolean;
  status?: number;
  error?: string;
  elapsedMs: number;
}

export interface NetworkTestResult {
  mode: 'direct' | 'manual';
  results: NetworkProbeResult[];
}

/** 固定测试目标，不接收任意 URL，避免 SSRF。 */
export const NETWORK_TEST_TARGETS = [
  { name: 'OpenAI', host: 'api.openai.com', port: 443, url: 'https://api.openai.com/v1/models' },
  { name: 'DeepSeek', host: 'api.deepseek.com', port: 443, url: 'https://api.deepseek.com/v1/models' },
] as const;

const DIRECT: StoredNetworkConfig = { enabled: false, mode: 'direct', host: '', updatedAt: new Date(0).toISOString() };

function parseStored(raw: string | null): StoredNetworkConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredNetworkConfig>;
    if (parsed.mode !== 'direct' && parsed.mode !== 'manual') return null;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : parsed.mode === 'manual',
      mode: parsed.mode,
      host: typeof parsed.host === 'string' ? parsed.host : '',
      ...(typeof parsed.port === 'number' ? { port: parsed.port } : {}),
      ...(typeof parsed.username === 'string' ? { username: parsed.username } : {}),
      ...(typeof parsed.password === 'string' ? { password: parsed.password } : {}),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function parseProxyUrl(raw: string): StoredNetworkConfig | null {
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`);
    const port = url.port ? Number(url.port) : 80;
    if (!url.hostname || !Number.isFinite(port) || port <= 0) return null;
    return {
      enabled: true,
      mode: 'manual',
      host: url.hostname,
      port,
      ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
      updatedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

interface LoadedNetworkConfig {
  config: StoredNetworkConfig;
  source: NetworkConfigSource;
  databaseAvailable: boolean;
}

async function loadNetworkConfig(env: NodeJS.ProcessEnv): Promise<LoadedNetworkConfig> {
  const databaseAvailable = isDbAvailable();
  if (databaseAvailable) {
    const row = readAppConfigSync(CONFIG_KEY);
    if (row) {
      const plain = await decryptValue(row.valueEncrypted);
      const stored = parseStored(plain);
      if (stored) return { config: stored, source: 'database', databaseAvailable };
    }
  }
  const local = parseStored(await readEncryptedFile(configFilePath(NETWORK_FILE)));
  if (local) return { config: local, source: 'local', databaseAvailable };

  const legacyRaw = env.ECOM_LLM_PROXY || env.ECOM_IMAGE_PROXY;
  if (legacyRaw) {
    const legacy = parseProxyUrl(legacyRaw);
    if (legacy) return { config: legacy, source: 'env', databaseAvailable };
  }
  return { config: DIRECT, source: 'default', databaseAvailable };
}

export function proxyUrl(config: Pick<StoredNetworkConfig, 'host' | 'port' | 'username' | 'password'>): string {
  const auth = config.username
    ? `${encodeURIComponent(config.username)}:${encodeURIComponent(config.password ?? '')}@`
    : '';
  return `http://${auth}${config.host}:${config.port ?? 80}`;
}

/** 把当前配置写入进程环境；直连必须删除旧变量。 */
export function applyNetworkEnv(
  env: NodeJS.ProcessEnv,
  config: StoredNetworkConfig,
): void {
  if (config.enabled && config.mode === 'manual' && config.host) {
    const url = proxyUrl(config);
    env.ECOM_LLM_PROXY = url;
    env.ECOM_IMAGE_PROXY = url;
    return;
  }
  delete env.ECOM_LLM_PROXY;
  delete env.ECOM_IMAGE_PROXY;
}

function publicConfig(loaded: LoadedNetworkConfig): PublicNetworkConfig {
  const { config } = loaded;
  const enabled = config.enabled && config.mode === 'manual';
  return {
    enabled,
    mode: enabled ? 'manual' : 'direct',
    host: enabled ? config.host : '',
    port: enabled ? config.port ?? null : null,
    username: enabled ? config.username ?? '' : '',
    hasPassword: enabled && Boolean(config.password),
    source: loaded.source,
    databaseAvailable: loaded.databaseAvailable,
    updatedAt: loaded.source === 'default' ? null : config.updatedAt,
  };
}

export async function getPublicNetworkConfig(env: NodeJS.ProcessEnv = process.env): Promise<PublicNetworkConfig> {
  return publicConfig(await loadNetworkConfig(env));
}

/** 供 getRuntimeModelEnv() 注入/清除 ECOM_*_PROXY。 */
export async function getEffectiveNetworkConfig(env: NodeJS.ProcessEnv = process.env): Promise<StoredNetworkConfig> {
  return (await loadNetworkConfig(env)).config;
}

/** 读取含密码的完整网络配置，仅供整库备份加密使用，不得下发浏览器。 */
export async function readNetworkConfigSnapshot(env: NodeJS.ProcessEnv = process.env): Promise<StoredNetworkConfig> {
  return (await loadNetworkConfig(env)).config;
}

export function parseNetworkConfigSnapshot(input: unknown): StoredNetworkConfig {
  return StoredNetworkConfigSchema.parse(input);
}

/** 用整库备份内容覆盖网络配置；数据库可用时写数据库，否则写本地加密文件。 */
export async function writeNetworkConfigSnapshot(
  input: unknown,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PublicNetworkConfig> {
  const stored = parseNetworkConfigSnapshot(input);
  const encrypted = await encryptValue(JSON.stringify(stored));
  let storage: 'database' | 'local' = 'local';
  if (isDbAvailable()) {
    try {
      writeAppConfigSync(CONFIG_KEY, encrypted);
      storage = 'database';
    } catch {
      // 数据库不可写时回退本地加密文件
    }
  }
  if (storage !== 'database') {
    await writeEncryptedFile(configFilePath(NETWORK_FILE), JSON.stringify(stored));
  }
  applyNetworkEnv(env, stored);
  return publicConfig({
    config: stored,
    source: storage,
    databaseAvailable: isDbAvailable(),
  });
}

export async function saveNetworkConfig(
  input: SaveNetworkConfigInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PublicNetworkConfig> {
  const parsed = SaveNetworkConfigSchema.parse(input);
  const previous = await loadNetworkConfig(env);
  const manual = isManuallyEnabled(parsed);
  const password = parsed.password.trim() || previous.config.password || '';
  // 关闭时保留代理资料便于下次开启，但不写入环境变量，也不在接口回显。
  const stored: StoredNetworkConfig = manual
    ? {
        enabled: true,
        mode: 'manual',
        host: parsed.host,
        port: parsed.port ?? 80,
        ...(parsed.username ? { username: parsed.username } : {}),
        ...(password ? { password } : {}),
        updatedAt: new Date().toISOString(),
      }
    : {
        enabled: false,
        mode: 'direct',
        host: parsed.host || previous.config.host || '',
        ...(parsed.port ?? previous.config.port ? { port: parsed.port ?? previous.config.port } : {}),
        ...(parsed.username || previous.config.username ? { username: parsed.username || previous.config.username } : {}),
        ...(password ? { password } : {}),
        updatedAt: new Date().toISOString(),
      };

  const encrypted = await encryptValue(JSON.stringify(stored));
  let storage: 'database' | 'local' = 'local';
  if (isDbAvailable()) {
    try {
      writeAppConfigSync(CONFIG_KEY, encrypted);
      storage = 'database';
    } catch {
      // 落库失败时回退本地加密文件，保证设置不丢失
    }
  }
  if (storage !== 'database') {
    await writeEncryptedFile(configFilePath(NETWORK_FILE), JSON.stringify(stored));
  }
  applyNetworkEnv(env, stored);
  return publicConfig({
    config: stored,
    source: storage,
    databaseAvailable: isDbAvailable(),
  });
}

/** 按当前（或待保存）配置探测固定目标；手动模式下只走 CONNECT 隧道，不静默直连。 */
function probeDirect(url: string, fetchImpl: typeof fetch): Promise<NetworkProbeResult> {
  const started = Date.now();
  return fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
    .then((response) => ({
      target: url,
      reachable: true,
      status: response.status,
      elapsedMs: Date.now() - started,
    }))
    .catch((error: unknown) => ({
      target: url,
      reachable: false,
      error: error instanceof Error ? error.message : '网络请求失败',
      elapsedMs: Date.now() - started,
    }));
}

function probeTunnel(
  config: StoredNetworkConfig,
  target: { host: string; port: number },
): Promise<NetworkProbeResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const headers: Record<string, string> = {
      host: `${target.host}:${target.port}`,
    };
    if (config.username) {
      headers['proxy-authorization'] = `Basic ${Buffer.from(
        `${config.username}:${config.password ?? ''}`,
      ).toString('base64')}`;
    }
    const req = httpRequest({
      host: config.host,
      port: config.port ?? 80,
      method: 'CONNECT',
      path: `${target.host}:${target.port}`,
      headers,
      timeout: CONNECT_TIMEOUT_MS,
    });
    const finish = (result: Omit<NetworkProbeResult, 'elapsedMs'>): void => {
      resolve({ ...result, elapsedMs: Date.now() - started });
    };
    req.once('connect', (response, socket) => {
      socket.destroy();
      if (response.statusCode === 200) {
        finish({ target: target.host, reachable: true, status: 200 });
      } else {
        finish({
          target: target.host,
          reachable: false,
          status: response.statusCode,
          error: response.statusCode === 407 ? '代理认证失败' : `代理隧道失败：HTTP ${response.statusCode ?? 0}`,
        });
      }
    });
    req.once('timeout', () => {
      req.destroy();
      finish({ target: target.host, reachable: false, error: '连接代理超时' });
    });
    req.once('error', (error) => {
      finish({ target: target.host, reachable: false, error: error.message });
    });
    req.end();
  });
}

export async function testNetwork(
  input: SaveNetworkConfigInput,
  env: NodeJS.ProcessEnv = process.env,
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<NetworkTestResult> {
  const parsed = SaveNetworkConfigSchema.parse(input);
  if (!isManuallyEnabled(parsed)) {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const results = await Promise.all(
      NETWORK_TEST_TARGETS.map((target) => probeDirect(target.url, fetchImpl)),
    );
    return { mode: 'direct', results };
  }
  // 空密码表示沿用已保存的密码，测试连接不能因为不回显密码而失败。
  const previous = await loadNetworkConfig(env);
  const password = parsed.password || previous.config.password || '';
  const config: StoredNetworkConfig = {
    enabled: true,
    mode: 'manual',
    host: parsed.host,
    port: parsed.port ?? 80,
    ...(parsed.username ? { username: parsed.username } : {}),
    ...(password ? { password } : {}),
    updatedAt: new Date().toISOString(),
  };
  const results = await Promise.all(
    NETWORK_TEST_TARGETS.map((target) =>
      probeTunnel(config, { host: target.host, port: target.port }),
    ),
  );
  return { mode: 'manual', results };
}

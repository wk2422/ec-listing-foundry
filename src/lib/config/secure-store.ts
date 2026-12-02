/**
 * 配置文件加密与密钥管理（AES-256-GCM）。
 *
 * 密钥来源优先级：
 * 1. ECOM_CONFIG_SECRET（桌面版由主进程用 safeStorage 解密 secret.bin 后注入）；
 * 2. 配置目录下的 .secret（0600，系统密钥环不可用时回退）；
 * 3. 首次运行随机生成 .secret。
 *
 * models.enc / network.enc 共用同一份逻辑，避免两套密钥实现漂移。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { getRuntimePaths } from '../runtime/paths.js';

let secretPromise: Promise<Buffer> | null = null;
let secretFromEnvFingerprint: string | null = null;

export function configFilePath(file: string): string {
  return path.join(getRuntimePaths().configDir, file);
}

export function secretFilePath(): string {
  return configFilePath('.secret');
}

/** 仅测试使用：清空密钥缓存，让环境变量或配置目录变化生效。 */
export function resetSecureStore(): void {
  secretPromise = null;
  secretFromEnvFingerprint = null;
}

async function loadSecret(): Promise<Buffer> {
  const envSecret = process.env.ECOM_CONFIG_SECRET;
  if (envSecret) {
    return createHash('sha256').update(envSecret).digest();
  }
  const file = secretFilePath();
  try {
    const existing = await readFile(file);
    if (existing.length >= 32) return createHash('sha256').update(existing).digest();
  } catch {
    // 首次运行时生成
  }
  const secret = randomBytes(32);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, secret, { mode: 0o600 });
  await chmod(file, 0o600).catch(() => undefined);
  return createHash('sha256').update(secret).digest();
}

export async function getConfigSecret(): Promise<Buffer> {
  const envSecret = process.env.ECOM_CONFIG_SECRET;
  if (envSecret) {
    if (secretPromise && secretFromEnvFingerprint === envSecret) return secretPromise;
    secretFromEnvFingerprint = envSecret;
    secretPromise = null;
    return createHash('sha256').update(envSecret).digest();
  }
  if (!secretPromise) {
    secretPromise = loadSecret();
  }
  return secretPromise;
}

export async function encryptValue(value: string): Promise<string> {
  const key = await getConfigSecret();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export async function decryptValue(value: string): Promise<string | null> {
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

/** 读取本地加密配置文件；不存在或密钥不匹配时返回 null。 */
export async function readEncryptedFile(file: string): Promise<string | null> {
  try {
    const encrypted = (await readFile(file, 'utf8')).trim();
    if (!encrypted) return null;
    return await decryptValue(encrypted);
  } catch {
    return null;
  }
}

export async function writeEncryptedFile(file: string, plain: string): Promise<void> {
  const encrypted = await encryptValue(plain);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, encrypted, { mode: 0o600 });
  await chmod(file, 0o600).catch(() => undefined);
}

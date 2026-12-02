/**
 * 整库备份容器：AES-256-GCM 加密 + HMAC-SHA256 签名。
 *
 * 文件布局：
 *   magic("LFBACKUP2") | headerLen(uint32BE) | headerJson | signature(32) | ciphertext
 *
 * 签名覆盖 magic+headerLen+headerJson+ciphertext；恢复时必须先验签，
 * 验签通过后才解密。这样普通改文件、错误文件或非本应用导出的文件不会进入导入流程。
 *
 * 说明：加密与签名密钥是应用级固定材料，用于跨机器可恢复与来源格式校验；
 * 它不是用户口令，备份文件的保管仍需依赖操作系统账户与磁盘安全。
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

const MAGIC = Buffer.from('LFBACKUP2', 'ascii');
const FORMAT_VERSION = 2;
const ALGORITHM = 'aes-256-gcm';
const MAX_HEADER_BYTES = 1_000_000;
const KEY_MATERIAL = 'listingfoundry.backup.aes256.v1:6b1f3c9a7e2d4f80b5a6c1d3e8f90247';
const SIGN_MATERIAL = 'listingfoundry.backup.hmac.v1:9d4a2f7c1b3e5086a7c2d9f4e1b80635';
const ENCRYPTION_KEY = createHash('sha256').update(KEY_MATERIAL).digest();
const SIGNING_KEY = createHash('sha256').update(SIGN_MATERIAL).digest();

export class BackupIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupIntegrityError';
  }
}

function isSafeRelativePath(value: string): boolean {
  if (!value || value.includes('\\') || value.startsWith('/')) return false;
  const segments = value.split('/');
  return segments.every((segment) => segment && segment !== '.' && segment !== '..');
}

const FileEntrySchema = z.object({
  path: z.string().min(1).max(500).refine(isSafeRelativePath, '备份文件路径不合法'),
  size: z.number().int().min(0),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

const HeaderSchema = z.object({
  format: z.literal('listingfoundry-backup'),
  version: z.literal(FORMAT_VERSION),
  createdAt: z.string().min(1).max(40),
  appVersion: z.string().max(40),
  schemaVersion: z.string().min(1).max(100),
  platform: z.string().max(40),
  algorithm: z.literal(ALGORITHM),
  iv: z.string().min(1),
  tag: z.string().min(1),
  files: z.array(FileEntrySchema).min(1),
  configIncluded: z.boolean(),
  uploadsIncluded: z.boolean(),
  included: z.array(z.string()).min(1),
  excluded: z.array(z.string()),
}).strict();

export type BackupFileEntry = z.infer<typeof FileEntrySchema>;
export type BackupArchiveHeader = z.infer<typeof HeaderSchema>;

export interface BackupArchiveInput {
  header: Omit<BackupArchiveHeader, 'algorithm' | 'iv' | 'tag' | 'files'>;
  files: Array<{ path: string; data: Buffer }>;
}

export interface BackupArchiveContents {
  header: BackupArchiveHeader;
  files: Array<{ path: string; data: Buffer }>;
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/** 写入单文件加密备份；返回文件大小与 sha256 方便预览。 */
export async function writeBackupArchive(
  filePath: string,
  input: BackupArchiveInput,
): Promise<{ header: BackupArchiveHeader; bytes: number; sha256: string }> {
  const seen = new Set<string>();
  const entries: BackupFileEntry[] = [];
  const chunks: Buffer[] = [];
  for (const file of input.files) {
    if (!isSafeRelativePath(file.path)) {
      throw new BackupIntegrityError(`备份文件路径不合法：${file.path}`);
    }
    if (seen.has(file.path)) throw new BackupIntegrityError(`备份文件路径重复：${file.path}`);
    seen.add(file.path);
    entries.push({ path: file.path, size: file.data.length, sha256: sha256(file.data) });
    chunks.push(file.data);
  }
  if (!entries.length) throw new BackupIntegrityError('备份至少需要一个文件');

  const payload = Buffer.concat(chunks);
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, ENCRYPTION_KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const header: BackupArchiveHeader = {
    ...input.header,
    algorithm: ALGORITHM,
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    files: entries,
  };
  const headerJson = Buffer.from(JSON.stringify(header), 'utf8');
  const headerLength = Buffer.alloc(4);
  headerLength.writeUInt32BE(headerJson.length, 0);
  const prefix = Buffer.concat([MAGIC, headerLength, headerJson]);
  const signature = createHmac('sha256', SIGNING_KEY).update(prefix).update(ciphertext).digest();
  const file = Buffer.concat([prefix, signature, ciphertext]);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, file, { mode: 0o600 });
  return { header, bytes: file.length, sha256: sha256(file) };
}

/** 读取备份：先验签，再解密，再逐个校验文件大小与 sha256。 */
export async function readBackupArchive(filePath: string): Promise<BackupArchiveContents> {
  const file = await readFile(filePath);
  const fixed = MAGIC.length + 4 + 32;
  if (file.length < fixed) throw new BackupIntegrityError('备份文件不完整。');
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupIntegrityError('备份签名校验失败：文件不是由套图工坊导出。');
  }
  const headerLength = file.readUInt32BE(MAGIC.length);
  const headerStart = MAGIC.length + 4;
  const signatureStart = headerStart + headerLength;
  if (headerLength <= 0 || headerLength > MAX_HEADER_BYTES || signatureStart + 32 > file.length) {
    throw new BackupIntegrityError('备份头长度不合法。');
  }
  const headerJson = file.subarray(headerStart, signatureStart);
  const signature = file.subarray(signatureStart, signatureStart + 32);
  const ciphertext = file.subarray(signatureStart + 32);
  const expected = createHmac('sha256', SIGNING_KEY)
    .update(file.subarray(0, signatureStart))
    .update(ciphertext)
    .digest();
  if (!timingSafeEqual(signature, expected)) {
    throw new BackupIntegrityError('备份签名校验失败：文件不是由套图工坊导出或已被修改。');
  }

  let header: BackupArchiveHeader;
  try {
    header = HeaderSchema.parse(JSON.parse(headerJson.toString('utf8')));
  } catch {
    throw new BackupIntegrityError('备份头格式不正确。');
  }

  let payload: Buffer;
  try {
    const decipher = createDecipheriv(
      ALGORITHM,
      ENCRYPTION_KEY,
      Buffer.from(header.iv, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(header.tag, 'base64url'));
    payload = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new BackupIntegrityError('备份解密失败，文件可能已损坏。');
  }

  const total = header.files.reduce((sum, entry) => sum + entry.size, 0);
  if (payload.length !== total) {
    throw new BackupIntegrityError('备份内容长度与清单不一致。');
  }
  const files: Array<{ path: string; data: Buffer }> = [];
  let offset = 0;
  for (const entry of header.files) {
    const data = payload.subarray(offset, offset + entry.size);
    offset += entry.size;
    if (sha256(data) !== entry.sha256) {
      throw new BackupIntegrityError(`备份文件校验失败：${entry.path}`);
    }
    files.push({ path: entry.path, data });
  }
  return { header, files };
}

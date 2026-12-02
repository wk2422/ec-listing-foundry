/**
 * 生成前磁盘空间预检（方案 §6.7 / §18）。
 *
 * 生成会把成图写入 dataRoot/uploads，空间不足时让模型先跑完再写盘会浪费额度，
 * 因此在创建任务前检查一次；读取失败（平台不支持 statfs）时放行，不阻塞主流程。
 */
import { statfs } from 'node:fs/promises';

/** 无论图位多少，至少预留 512MB，避免刚满盘时写盘失败。 */
export const MIN_FREE_BYTES = 512 * 1024 * 1024;
const PER_IMAGE_BYTES = 8 * 1024 * 1024;
const BASE_BYTES = 64 * 1024 * 1024;

export interface SpaceCheck {
  ok: boolean;
  freeBytes: number;
  requiredBytes: number;
  message: string;
}

export type StatfsLike = (target: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>;

/** 生成所需空间估算：图位数 × 单张估算 + 64MB；高清图按 2 倍体积预留，且不低于 512MB。 */
export function estimateGenerationBytes(promptCount: number, hdImages = false): number {
  const count = Math.max(1, Math.trunc(promptCount) || 1);
  const perImage = hdImages ? PER_IMAGE_BYTES * 2 : PER_IMAGE_BYTES;
  return Math.max(MIN_FREE_BYTES, count * perImage + BASE_BYTES);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** 检查 dir 所在磁盘剩余空间；无法读取时返回 ok=true 并在 message 说明跳过原因。 */
export async function checkFreeSpace(
  dir: string,
  requiredBytes: number,
  statfsImpl: StatfsLike = statfs,
): Promise<SpaceCheck> {
  const required = Math.max(0, Math.trunc(requiredBytes));
  try {
    const stats = await statfsImpl(dir);
    const free = Number(stats.bavail) * Number(stats.bsize);
    if (!Number.isFinite(free) || free <= 0) {
      return { ok: true, freeBytes: 0, requiredBytes: required, message: '无法读取磁盘剩余空间，已跳过预检' };
    }
    if (free >= required) {
      return { ok: true, freeBytes: free, requiredBytes: required, message: `磁盘剩余 ${formatBytes(free)}` };
    }
    return {
      ok: false,
      freeBytes: free,
      requiredBytes: required,
      message: `磁盘剩余空间不足：可用 ${formatBytes(free)}，至少需要 ${formatBytes(required)}，请清理磁盘后重试`,
    };
  } catch {
    return { ok: true, freeBytes: 0, requiredBytes: required, message: '无法读取磁盘剩余空间，已跳过预检' };
  }
}

import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { CompileResult } from '../compile/types.js';

export interface JobRecordItem {
  unitKey: string;
  kind: 'main' | 'detail';
  role: string;
  name: string;
  image?: string;
  error?: string;
  meta?: Record<string, unknown>;
}

export interface JobRecord {
  id: string;
  productName: string;
  provider: string;
  /** 实际使用的图片模型，用于账单归档；旧记录可能没有。 */
  model?: string;
  /** 前端工作流账单号；文本模型用量通过它关联到本任务。 */
  billingId?: string;
  status: 'running' | 'succeeded' | 'partial' | 'failed';
  createdAt: number;
  updatedAt?: number;
  /** 完整编译产物，用于中断后续跑未完成图位。 */
  compiled?: CompileResult;
  items: JobRecordItem[];
}

/** 把任务记录写入磁盘（每个任务一个 JSON 文件）。 */
export async function saveJobRecord(record: JobRecord, dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${record.id}.json`), JSON.stringify(record, null, 2), 'utf8');
}

/** 列出所有任务记录，按创建时间倒序。 */
export async function listJobRecords(dir: string): Promise<JobRecord[]> {
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return [];
  }
  const records: JobRecord[] = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const content = await readFile(path.join(dir, file), 'utf8');
      records.push(JSON.parse(content) as JobRecord);
    } catch {
      // 忽略损坏的记录文件
    }
  }
  return records.sort((a, b) => b.createdAt - a.createdAt);
}

/** 读取单个任务记录；id 不合法或不存在时返回 undefined。 */
export async function loadJobRecord(dir: string, id: string): Promise<JobRecord | undefined> {
  if (!/^[a-zA-Z0-9-]+$/.test(id)) return undefined;
  try {
    const content = await readFile(path.join(dir, `${id}.json`), 'utf8');
    return JSON.parse(content) as JobRecord;
  } catch {
    return undefined;
  }
}

/** 清除全部任务记录文件，返回删除数量。成图文件保留在 uploads 中。 */
export async function clearJobRecords(dir: string): Promise<number> {
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      await unlink(path.join(dir, file));
      removed += 1;
    } catch {
      // 单个文件删除失败不影响其他记录
    }
  }
  return removed;
}

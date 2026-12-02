import type { ImageProvider, ImageRatio } from '../ai/types.js';
import type { CompileResult } from '../compile/types.js';

export type JobStatus = 'succeeded' | 'partial' | 'failed';
export type ItemStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface JobItem {
  unitKey: string;
  kind: 'main' | 'detail';
  role: string;
  name: string;
  ratio: string;
  promptHash: string;
  status: ItemStatus;
  image?: string;
  error?: string;
  /** 生图返回的原始元信息（模型、usage、任务 id 等），用于成本与问题追溯。 */
  meta?: Record<string, unknown>;
}

export type JobEventType = 'job.start' | 'item.start' | 'item.done' | 'item.fail' | 'job.done';

export interface JobEvent {
  seq: number;
  type: JobEventType;
  item?: { unitKey: string };
  data?: Record<string, unknown>;
  at: number;
}

export interface GenerateJobOptions {
  id: string;
  productName: string;
  compiled: CompileResult;
  provider: ImageProvider;
  concurrency?: number;
  /** 单张失败后的重试次数，默认重试 1 次。 */
  retryCount?: number;
  perItemDelayMs?: number;
  referenceImages?: string[];
  /** 图位确认页「高清图片」开关；由具体生图提供方决定是否使用高清尺寸。 */
  hdImages?: boolean;
  /** 可选：把每张成图的 data URL 落盘并返回可访问 URL；不传则保留 data URL。 */
  saveImage?: (dataUrl: string) => Promise<string>;
  /** 可选：已完成图位的成图 URL（unitKey → url），用于中断续跑时跳过已生成项。 */
  completed?: Record<string, string>;
  onEvent?: (event: JobEvent) => void;
}

export interface GenerateJobResult {
  id: string;
  provider: string;
  status: JobStatus;
  total: number;
  done: number;
  failed: number;
  items: JobItem[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 按并发度逐图调用生图提供方，并通过 onEvent 上报进度。 */
export async function runGenerateJob(options: GenerateJobOptions): Promise<GenerateJobResult> {
  const {
    id,
    productName,
    compiled,
    provider,
    concurrency = 4,
    retryCount = 1,
    perItemDelayMs = 0,
    onEvent,
  } = options;
  let seq = 0;
  const emit = (type: JobEventType, item?: { unitKey: string }, data?: Record<string, unknown>): void => {
    onEvent?.({ seq: seq++, type, ...(item ? { item } : {}), ...(data ? { data } : {}), at: Date.now() });
  };

  const completed = options.completed ?? {};
  const items: JobItem[] = compiled.prompts.map((prompt) => {
    const existing = completed[prompt.unitKey];
    return {
      unitKey: prompt.unitKey,
      kind: prompt.kind,
      role: prompt.role,
      name: prompt.name,
      ratio: prompt.ratio,
      promptHash: prompt.promptHash,
      status: existing ? 'succeeded' : 'queued',
      ...(existing ? { image: existing } : {}),
    };
  });

  const alreadyDone = items.filter((item) => item.status === 'succeeded').length;
  emit('job.start', undefined, { provider: provider.id, total: items.length, alreadyDone });

  const queue = items.filter((item) => item.status !== 'succeeded');
  let done = alreadyDone;
  let failed = 0;

  const worker = async (): Promise<void> => {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) break;
      item.status = 'running';
      emit('item.start', { unitKey: item.unitKey });
      const prompt = compiled.prompts.find((p) => p.unitKey === item.unitKey);
      let lastError = '生成失败';
      for (let attempt = 0; attempt <= retryCount; attempt += 1) {
        try {
          if (!prompt) throw new Error(`找不到提示词：${item.unitKey}`);
          if (perItemDelayMs > 0) await sleep(perItemDelayMs);
          const result = await provider.generate({
            prompt: prompt.prompt,
            negativePrompt: prompt.negativePrompt,
            ratio: prompt.ratio as ImageRatio,
            hdImages: options.hdImages,
            unit: { role: prompt.role, name: prompt.name },
            visual: compiled.globalVisual,
            productName,
            referenceImages: options.referenceImages,
          });
          item.meta = result.meta;
          item.image = `data:${result.mime};base64,${result.image.toString('base64')}`;
          if (options.saveImage) {
            try {
              item.image = await options.saveImage(item.image);
            } catch {
              // 落盘失败时保留 data URL，不阻断生成结果
            }
          }
          item.status = 'succeeded';
          done += 1;
          emit('item.done', { unitKey: item.unitKey }, { image: item.image });
          lastError = '';
          break;
        } catch (error) {
          lastError = error instanceof Error ? error.message : '生成失败';
          if (attempt < retryCount) emit('item.start', { unitKey: item.unitKey }, { retry: attempt + 1 });
        }
      }
      if (lastError) {
        item.status = 'failed';
        item.error = lastError;
        failed += 1;
        emit('item.fail', { unitKey: item.unitKey }, { error: item.error });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()));

  const status: JobStatus = failed === 0 ? 'succeeded' : done === 0 ? 'failed' : 'partial';
  emit('job.done', undefined, { status, done, failed, total: items.length });

  return { id, provider: provider.id, status, total: items.length, done, failed, items };
}

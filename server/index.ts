/**
 * M0 本地骨架服务器：零外部依赖，复用 src/lib 的数据层与计划解析器。
 * 浏览器状态只在当前会话内；M1 再接 Prisma / 对象存储。
 */
import 'dotenv/config';

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  getPublicModelConfig,
  resolveRuntimeImageProvider,
  resolveRuntimeLlmProvider,
  SaveModelConfigSchema,
  saveModelConfig,
} from '../src/lib/config/model-config.js';
import type { ImageProvider, ImageRatio } from '../src/lib/ai/types.js';
import type { CompileResult } from '../src/lib/compile/types.js';
import { runGenerateJob, type JobEvent } from '../src/lib/job/queue.js';
import { selectGenerationScope } from '../src/lib/job/scope.js';
import { clearJobRecords, listJobRecords, loadJobRecord, saveJobRecord, type JobRecord } from '../src/lib/job/store.js';
import { loadCatalog, type Catalog } from '../src/lib/data/catalog.js';

import { buildBillingResponse } from '../src/lib/billing/bill.js';
import { getUsdCnyRate } from '../src/lib/billing/rate.js';
import { getBillingId, readTextUsage, runWithBillingId } from '../src/lib/billing/usage.js';
import { createZip } from '../src/lib/export/zip.js';
import { describeProduct } from '../src/lib/llm/describe.js';
import { withRateLimitRetry } from '../src/lib/llm/retry.js';
import { generateSellingCandidates } from '../src/lib/llm/selling.js';
import { renderOverlaySvg } from '../src/lib/render/overlay.js';
import { saveDataUrl } from '../src/lib/storage/local.js';
import {
  persistGenerationJob,
  persistProduct,
  persistSellingPoints,
  persistSuite,
  updateMarketingCopy,
  updatePromptDocs,
} from '../src/lib/db/persist.js';
import { summarizeCatalog } from '../src/lib/workflow/catalog-summary.js';
import {
  createMarketing,
  createPrompts,
  createRuleDraft,
  createStrategy,
  PlanRequestError,
} from '../src/lib/workflow/plan.js';
import {
  ComposeRequestSchema,
  DescribeRequestSchema,
  ExportRequestSchema,
  GenerateRequestSchema,
  ImageUploadSchema,
  MarketingRequestSchema,
  PromptRequestSchema,
  RuleDraftRequestSchema,
  SellingRequestSchema,
  StrategyRequestSchema,
  type ExportMarketing,
} from '../src/lib/workflow/schemas.js';

const WEB_DIR = path.resolve(process.cwd(), 'web');
const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
const JOBS_DIR = path.resolve(process.cwd(), 'data', 'jobs');
const LOGS_DIR = path.resolve(process.cwd(), 'data', 'logs');
const UPLOADS_PREFIX = '/uploads';
const PORT = Number.parseInt(process.env.PORT ?? '4173', 10);
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const SERVER_STARTED_AT = Date.now();

/** 重启时用同一套 node / tsx 参数拉起新进程，旧进程退出后端口由新进程接管。 */
function relaunchProcess(): void {
  let stdio: 'ignore' | Array<'ignore' | number> = 'ignore';
  try {
    mkdirSync(LOGS_DIR, { recursive: true });
    const fd = openSync(path.join(LOGS_DIR, 'server.log'), 'a');
    stdio = ['ignore', fd, fd];
  } catch {
    // 日志文件不可写时退回静默模式
  }
  const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
    cwd: process.cwd(),
    env: process.env,
    detached: true,
    stdio,
  });
  child.unref();
}

/** 导出包里的营销文案用 Markdown，方便直接复制到平台后台。 */
function marketingMarkdown(marketing: ExportMarketing, productName: string): string {
  const lines = [
    `# ${productName} · 营销文案`,
    '',
    '## 商品标题',
    marketing.title || '—',
    '',
    '## 短描述',
    marketing.shortDescription || '—',
    '',
    '## 核心卖点',
    ...(marketing.bullets.length ? marketing.bullets.map((item) => `- ${item}`) : ['- —']),
    '',
    '## 价格 / 促销',
    marketing.promo || '未提供',
    '',
    '## 详情引导',
    marketing.detailIntro || '—',
    '',
    '## 关键词',
    marketing.keywords.join('、') || '—',
    '',
    '## 语气',
    marketing.tone || '—',
  ];
  const flags = marketing.compliance?.flags ?? [];
  if (flags.length) {
    lines.push('', '## 合规改写', ...flags.map((item) => `- ${item}`));
  }
  return `${lines.join('\n')}\n`;
}

let catalogPromise: Promise<Catalog> | undefined;
function getCatalog(): Promise<Catalog> {
  catalogPromise ??= loadCatalog();
  return catalogPromise;
}

interface JobState {
  events: JobEvent[];
  done: boolean;
  error?: string;
}
const jobStates = new Map<string, JobState>();

// 每个任务的写入串行化，避免 patchJobItem 与最终记录并发覆盖
const jobWriteQueues = new Map<string, Promise<void>>();
function enqueueJobWrite(jobId: string, write: () => Promise<void>): void {
  const prev = jobWriteQueues.get(jobId) ?? Promise.resolve();
  const next = prev.then(write).catch(() => {});
  jobWriteQueues.set(jobId, next);
}

function buildJobRecord(
  id: string,
  productName: string,
  providerId: string,
  status: JobRecord['status'],
  compiled: CompileResult,
  items: JobRecord['items'],
  billingId?: string,
  model?: string,
): JobRecord {
  return {
    id,
    productName,
    provider: providerId,
    status,
    createdAt: Date.now(),
    compiled,
    items,
    ...(billingId ? { billingId } : {}),
    ...(model ? { model } : {}),
  };
}

function patchJobItem(jobId: string, unitKey: string, image: string): void {
  enqueueJobWrite(jobId, async () => {
    const record = await loadJobRecord(JOBS_DIR, jobId);
    if (!record) return;
    const item = record.items.find((entry) => entry.unitKey === unitKey);
    if (item) item.image = image;
    record.updatedAt = Date.now();
    await saveJobRecord(record, JOBS_DIR);
  });
}

function launchJob(options: {
  jobId: string;
  productName: string;
  provider: ImageProvider;
  compiled: CompileResult;
  referenceImages: string[];
  completed?: Record<string, string>;
  suiteId?: string;
  billingId?: string;
}): void {
  const state: JobState = { events: [], done: false };
  jobStates.set(options.jobId, state);

  void runGenerateJob({
    id: options.jobId,
    productName: options.productName,
    compiled: options.compiled,
    provider: options.provider,
    concurrency: 4,
    perItemDelayMs: options.provider.simulatedDelayMs ?? 0,
    referenceImages: options.referenceImages,
    saveImage: (dataUrl) => saveDataUrl(dataUrl, UPLOADS_DIR, UPLOADS_PREFIX).then((stored) => stored.url),
    completed: options.completed,
    onEvent: (event) => {
      state.events.push(event);
      if (event.type === 'item.done' && event.item && typeof event.data?.image === 'string') {
        patchJobItem(options.jobId, event.item.unitKey, event.data.image);
      }
    },
  })
    .then((result) => {
      state.done = true;
      if (options.suiteId) {
        void persistGenerationJob({
          suiteId: options.suiteId,
          jobId: options.jobId,
          provider: options.provider.id,
          model: options.provider.model ?? null,
          status: result.status === 'succeeded' ? 'SUCCEEDED' : result.status === 'partial' ? 'PARTIAL' : 'FAILED',
          total: result.total,
          done: result.done,
          failed: result.failed,
          items: result.items.map((item) => ({
            unitKey: item.unitKey,
            role: item.role,
            status: item.status === 'succeeded' ? 'SUCCEEDED' : 'FAILED',
            image: item.image,
            error: item.error,
          })),
        }).catch((persistError: unknown) => {
          console.error('生成任务落库失败：', persistError instanceof Error ? persistError.message : persistError);
        });
      }
      enqueueJobWrite(options.jobId, async () => {
        await saveJobRecord(
          buildJobRecord(
            options.jobId,
            options.productName,
            options.provider.id,
            result.status,
            options.compiled,
            result.items.map((item) => ({
              unitKey: item.unitKey,
              kind: item.kind,
              role: item.role,
              name: item.name,
              image: item.image,
              error: item.error,
              meta: item.meta,
              })),
            options.billingId,
            options.provider.model,
          ),
          JOBS_DIR,
        );
      });
    })
    .catch((error: unknown) => {
      state.error = error instanceof Error ? error.message : '生成失败';
      state.done = true;
    });
}

async function persistRunningJob(
  jobId: string,
  productName: string,
  providerId: string,
  compiled: CompileResult,
  billingId?: string,
  model?: string,
): Promise<void> {
  await saveJobRecord(
    buildJobRecord(
      jobId,
      productName,
      providerId,
      'running',
      compiled,
      compiled.prompts.map((prompt) => ({
        unitKey: prompt.unitKey,
        kind: prompt.kind,
        role: prompt.role,
        name: prompt.name,
      })),
      billingId,
      model,
    ),
    JOBS_DIR,
  );
}

async function resumeIncompleteJobs(): Promise<void> {
  const records = await listJobRecords(JOBS_DIR);
  for (const record of records) {
    if (record.status !== 'running' || !record.compiled) continue;
    const completed: Record<string, string> = {};
    for (const item of record.items) {
      if (item.image) completed[item.unitKey] = item.image;
    }
    const provider = await resolveRuntimeImageProvider();
    launchJob({
      jobId: record.id,
      productName: record.productName,
      provider,
      compiled: record.compiled,
      referenceImages: [],
      completed,
      billingId: record.billingId,
    });
    console.log(`续跑未完成任务：${record.id}（已完成 ${Object.keys(completed).length}/${record.items.length} 项）`);
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, status: number, code: string, message: string, details?: string[]): void {
  sendJson(res, status, { code, message, ...(details ? { details } : {}) });
}

function formatIssues(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string[] {
  return error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大');
    chunks.push(buffer);
  }
  if (!chunks.length) throw new Error('请求体为空');
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(WEB_DIR, relative);
  if (!filePath.startsWith(`${WEB_DIR}${path.sep}`)) {
    sendError(res, 403, 'FORBIDDEN', '路径不在可访问目录内');
    return;
  }
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(body);
  } catch {
    sendError(res, 404, 'NOT_FOUND', '文件不存在');
  }
}

const EXPORT_IMAGE_EXT: Record<string, string> = {
  png: 'png',
  jpeg: 'jpg',
  jpg: 'jpg',
  webp: 'webp',
  'svg+xml': 'svg',
};

async function readExportImage(image: string): Promise<{ buffer: Buffer; ext: string }> {
  if (image.startsWith('/uploads/')) {
    const relative = image.slice('/uploads/'.length);
    const filePath = path.resolve(UPLOADS_DIR, relative);
    if (!filePath.startsWith(`${UPLOADS_DIR}${path.sep}`)) throw new Error('导出图片路径不合法');
    const buffer = await readFile(filePath);
    const ext = path.extname(filePath).slice(1).toLowerCase() || 'png';
    return { buffer, ext };
  }

  const match = /^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,([A-Za-z0-9+/=\s]+)$/i.exec(image);
  if (!match) throw new Error('只支持导出本地成图或 data URL 图片');
  return {
    buffer: Buffer.from(match[2]!.replace(/\s+/g, ''), 'base64'),
    ext: EXPORT_IMAGE_EXT[match[1]!.toLowerCase()] ?? 'png',
  };
}

function safeExportName(name: string, index: number): string {
  const base = name.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `${String(index + 1).padStart(2, '0')}-${base || `image-${index + 1}`}`;
}

async function serveUpload(pathname: string, res: ServerResponse): Promise<void> {
  const relative = pathname.replace(/^\/uploads\//, '');
  const filePath = path.resolve(UPLOADS_DIR, relative);
  if (!filePath.startsWith(`${UPLOADS_DIR}${path.sep}`)) {
    sendError(res, 403, 'FORBIDDEN', '路径不在可访问目录内');
    return;
  }
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream',
      'cache-control': 'public, max-age=31536000, immutable',
    });
    res.end(body);
  } catch {
    sendError(res, 404, 'NOT_FOUND', '文件不存在');
  }
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    sendError(res, 400, 'BAD_PATH', '路径格式错误');
    return;
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      pid: process.pid,
      startedAt: SERVER_STARTED_AT,
      uptimeMs: Date.now() - SERVER_STARTED_AT,
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/restart') {
    sendJson(res, 202, { ok: true, message: '服务正在重启', pid: process.pid });
    let restarted = false;
    const doRestart = (): void => {
      if (restarted) return;
      restarted = true;
      try {
        relaunchProcess();
      } catch (error) {
        console.error('重启失败：', error instanceof Error ? error.message : error);
      }
      process.exit(0);
    };
    // 先把响应发出去，再停止监听、释放端口，避免新进程启动时端口被占用。
    setTimeout(() => {
      server.close(() => doRestart());
      setTimeout(() => server.closeAllConnections?.(), 150);
      setTimeout(doRestart, 2000);
    }, 300);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/catalog') {
    try {
      const production = process.env.ECOM_ENV === 'production' || process.env.NODE_ENV === 'production';
      const maxMain = Math.max(1, Number(process.env.ECOM_DEV_MAX_MAIN ?? 3) || 3);
      const maxDetail = Math.max(1, Number(process.env.ECOM_DEV_MAX_DETAIL ?? 3) || 3);
      sendJson(res, 200, {
        ...summarizeCatalog(await getCatalog()),
        runtime: { production, maxMain, maxDetail },
      });
    } catch (error) {
      sendError(res, 500, 'CATALOG_LOAD_FAILED', error instanceof Error ? error.message : '目录加载失败');
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/settings/models') {
    try {
      sendJson(res, 200, await getPublicModelConfig(process.env));
    } catch {
      sendError(res, 500, 'MODEL_CONFIG_READ_FAILED', '读取模型配置失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/settings/models') {
    try {
      const parsed = SaveModelConfigSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_MODEL_CONFIG', '模型配置不合法', formatIssues(parsed.error));
        return;
      }
      const publicConfig = await saveModelConfig(parsed.data, process.env);
      sendJson(res, 200, publicConfig);
    } catch (error) {
      sendError(res, 500, 'MODEL_CONFIG_SAVE_FAILED', error instanceof Error ? error.message : '保存模型配置失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/describe') {
    try {
      const parsed = DescribeRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_DESCRIBE_REQUEST', '识图描述请求不合法', formatIssues(parsed.error));
        return;
      }
      const catalog = await getCatalog();
      const entry = catalog.categoryPacks.get(parsed.data.product.categoryKey);
      if (!entry) {
        sendError(res, 400, 'UNKNOWN_CATEGORY', '品类不存在');
        return;
      }
      const platform = catalog.platformRules.get(parsed.data.product.platformKey);
      const provider = await resolveRuntimeLlmProvider();
      if (!provider) {
        sendError(
          res,
          503,
          'AI_UNAVAILABLE',
          '未配置支持识图的文本模型，无法自动生成商品描述。你可以关闭 AI 描述并手动填写。',
        );
        return;
      }
      const description = await describeProduct(provider, {
        productName: parsed.data.product.name,
        categoryName: entry.pack.name,
        platformName: platform?.rule.name ?? parsed.data.product.platformKey,
        images: parsed.data.images,
      });
      res.setHeader('x-describe-provider', provider.id);
      sendJson(res, 200, { description, provider: provider.id });
    } catch (error) {
      sendError(res, 502, 'DESCRIBE_FAILED', error instanceof Error ? error.message : '识图描述失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/selling') {
    try {
      const parsed = SellingRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_SELLING_REQUEST', '卖点请求不合法', formatIssues(parsed.error));
        return;
      }
      const catalog = await getCatalog();
      const entry = catalog.categoryPacks.get(parsed.data.brief.categoryKey);
      if (!entry) {
        sendError(res, 400, 'UNKNOWN_CATEGORY', '品类不存在');
        return;
      }
      const provider = await resolveRuntimeLlmProvider();
      if (!provider) {
        sendError(
          res,
          503,
          'AI_UNAVAILABLE',
          '未配置文本模型，无法生成卖点候选。你可以在下一步手动添加卖点。',
        );
        return;
      }
      let candidates = await withRateLimitRetry(
        () =>
          generateSellingCandidates(provider, entry.pack, parsed.data.brief, {
            categoryName: entry.pack.name,
            variation: parsed.data.variation,
            excludeTexts: parsed.data.excludeTexts,
          }),
        '生成卖点候选',
      );
      const targetCount = Math.min(6, entry.pack.sellingDimensions.length);
      const missingKeys = entry.pack.sellingDimensions
        .map((dimension) => dimension.key)
        .filter((key) => !candidates.some((candidate) => candidate.dimensionKey === key));
      if (candidates.length < targetCount && missingKeys.length) {
        try {
          const extra = await withRateLimitRetry(
            () =>
              generateSellingCandidates(provider, entry.pack, parsed.data.brief, {
                categoryName: entry.pack.name,
                variation: parsed.data.variation + 1,
                excludeTexts: [...parsed.data.excludeTexts, ...candidates.map((candidate) => candidate.text)],
                dimensionKeys: missingKeys,
              }),
            '补充卖点维度',
          );
          const seen = new Set(candidates.map((candidate) => candidate.text));
          candidates = [...candidates, ...extra.filter((candidate) => !seen.has(candidate.text))];
        } catch {
          // 补维度失败时保留已有候选
        }
      }
      const deduped = candidates.slice(0, 12).map((candidate, index) => ({ ...candidate, sort: index }));
      res.setHeader('x-selling-provider', provider.id);
      sendJson(res, 200, { selling: deduped, provider: provider.id });
    } catch (error) {
      sendError(res, 502, 'SELLING_FAILED', error instanceof Error ? error.message : '卖点生成失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/strategy') {
    try {
      const input = await readJson(req);
      const parsed = StrategyRequestSchema.safeParse(input);
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_STRATEGY_REQUEST', '视觉策略请求不合法', formatIssues(parsed.error));
        return;
      }
      const provider = await resolveRuntimeLlmProvider();
      const catalog = await getCatalog();
      const result = await withRateLimitRetry(
        () => createStrategy(catalog, parsed.data, { llmProvider: provider }),
        '生成视觉策略',
      );
      sendJson(res, 200, {
        plan: result.plan,
        strategy: result.strategy,
        gate: result.gate,
        issues: result.issues,
      });
    } catch (error) {
      if (error instanceof PlanRequestError) {
        const status =
          error.code === 'GATE_BLOCKED'
            ? 422
            : error.code === 'AI_UNAVAILABLE'
              ? 503
              : error.code === 'STRATEGY_FAILED'
                ? 502
                : 400;
        sendError(res, status, error.code, error.message, error.issues);
        return;
      }
      sendError(res, 502, 'STRATEGY_FAILED', error instanceof Error ? error.message : '视觉策略生成失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/prompts') {
    try {
      const parsed = PromptRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_PROMPT_REQUEST', '提示词请求不合法', formatIssues(parsed.error));
        return;
      }
      const provider = await resolveRuntimeLlmProvider();
      const catalog = await getCatalog();
      const result = await withRateLimitRetry(
        () => createPrompts(catalog, parsed.data, { llmProvider: provider }),
        '生成逐图提示词',
      );

      let suiteId: string | undefined;
      try {
        const request = parsed.data;
        const productId = await persistProduct({
          name: request.brief.name,
          categoryKey: request.brief.categoryKey,
          platformKey: request.brief.platformKey,
          priceText: request.brief.priceText,
          promoText: request.brief.promoText,
          rawInput: {
            description: request.brief.description,
            stylePreference: request.brief.stylePreference,
          },
        });
        await persistSellingPoints(
          productId,
          request.selectedSellingPoints.map((point, index) => ({
            text: point.text,
            dimension: point.dimensionKey,
            evidenceIds: point.evidenceIds,
            selected: true,
            sort: index,
          })),
        );
        const suite = await persistSuite({
          catalog,
          productId,
          request: {
            name: request.brief.name,
            categoryKey: request.brief.categoryKey,
            platformKey: request.brief.platformKey,
            templateId: request.templateId,
            subCategory: request.subCategory,
          },
          plan: result.plan,
          strategy: result.strategy,
          compiled: result.compiled,
          brief: request.brief,
          selectedSellingPoints: request.selectedSellingPoints,
          contents: result.contents,
          gate: result.gate,
          issues: result.issues,
          provider: provider ? { id: provider.id, model: provider.model ?? null } : null,
        });
        suiteId = suite.suiteId;
      } catch (persistError) {
        console.error('落库失败：', persistError instanceof Error ? persistError.message : persistError);
      }

      sendJson(res, 200, { ...result, suiteId });
    } catch (error) {
      if (error instanceof PlanRequestError) {
        const status =
          error.code === 'GATE_BLOCKED'
            ? 422
            : error.code === 'AI_UNAVAILABLE'
              ? 503
              : error.code === 'PROMPT_FAILED' || error.code === 'COMPILE_FAILED'
                ? 502
                : 400;
        sendError(res, status, error.code, error.message, error.issues);
        return;
      }
      sendError(res, 502, 'PROMPT_FAILED', error instanceof Error ? error.message : '提示词生成失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/marketing') {
    try {
      const parsed = MarketingRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_MARKETING_REQUEST', '营销文案请求不合法', formatIssues(parsed.error));
        return;
      }
      const catalog = await getCatalog();
      const provider = await resolveRuntimeLlmProvider();
      const marketing = await withRateLimitRetry(
        () => createMarketing(catalog, parsed.data, { llmProvider: provider }),
        '重新生成营销文案',
      );

      if (parsed.data.suiteId) {
        try {
          await updateMarketingCopy(parsed.data.suiteId, marketing);
        } catch (persistError) {
          console.error('营销文案回写失败：', persistError instanceof Error ? persistError.message : persistError);
        }
      }

      sendJson(res, 200, { marketing });
    } catch (error) {
      if (error instanceof PlanRequestError) {
        const status =
          error.code === 'AI_UNAVAILABLE'
            ? 503
            : error.code === 'MARKETING_FAILED'
              ? 502
              : 400;
        sendError(res, status, error.code, error.message, error.issues);
        return;
      }
      sendError(res, 502, 'MARKETING_FAILED', error instanceof Error ? error.message : '营销文案生成失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/rule-draft') {
    try {
      const parsed = RuleDraftRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_RULE_DRAFT_REQUEST', '规则草稿请求不合法', formatIssues(parsed.error));
        return;
      }
      const catalog = await getCatalog();
      const result = await createRuleDraft(catalog, parsed.data);

      let suiteId: string | undefined;
      try {
        const request = parsed.data;
        const productId = await persistProduct({
          name: request.brief.name,
          categoryKey: request.brief.categoryKey,
          platformKey: request.brief.platformKey,
          priceText: request.brief.priceText,
          promoText: request.brief.promoText,
          rawInput: {
            description: request.brief.description,
            stylePreference: request.brief.stylePreference,
            ruleDraft: true,
          },
        });
        await persistSellingPoints(
          productId,
          request.selectedSellingPoints.map((point, index) => ({
            text: point.text,
            dimension: point.dimensionKey,
            evidenceIds: point.evidenceIds,
            selected: true,
            sort: index,
          })),
        );
        const suite = await persistSuite({
          catalog,
          productId,
          request: {
            name: request.brief.name,
            categoryKey: request.brief.categoryKey,
            platformKey: request.brief.platformKey,
            templateId: request.templateId,
            subCategory: request.subCategory,
          },
          plan: result.plan,
          strategy: result.strategy,
          compiled: result.compiled,
          brief: request.brief,
          selectedSellingPoints: request.selectedSellingPoints,
          contents: result.contents,
          gate: result.gate,
          issues: result.issues,
          provider: null,
        });
        suiteId = suite.suiteId;
      } catch (persistError) {
        console.error('规则草稿落库失败：', persistError instanceof Error ? persistError.message : persistError);
      }

      sendJson(res, 200, { ...result, suiteId, ruleDraft: true });
    } catch (error) {
      if (error instanceof PlanRequestError) {
        const status = error.code === 'GATE_BLOCKED' ? 422 : 400;
        sendError(res, status, error.code, error.message, error.issues);
        return;
      }
      sendError(res, 500, 'RULE_DRAFT_FAILED', error instanceof Error ? error.message : '规则草稿生成失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/generate') {
    try {
      const parsed = GenerateRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_GENERATE_REQUEST', '生成请求不合法', formatIssues(parsed.error));
        return;
      }
      const compiled = parsed.data.compiled as unknown as CompileResult;
      if (parsed.data.suiteId) {
        await updatePromptDocs(parsed.data.suiteId, compiled.prompts).catch((persistError: unknown) => {
          console.error('提示词回写失败：', persistError instanceof Error ? persistError.message : persistError);
        });
      }
      const provider = await resolveRuntimeImageProvider();
      const scope = selectGenerationScope(compiled, process.env, parsed.data.limits, parsed.data.selectedUnitKeys);
      const items = [];
      for (const prompt of scope.prompts) {
        const result = await provider.generate({
          prompt: prompt.prompt,
          negativePrompt: prompt.negativePrompt,
          ratio: prompt.ratio as ImageRatio,
          unit: { role: prompt.role, name: prompt.name },
          visual: compiled.globalVisual,
          productName: parsed.data.productName,
          referenceImages: parsed.data.referenceImages,
        });
        items.push({
          unitKey: prompt.unitKey,
          kind: prompt.kind,
          role: prompt.role,
          name: prompt.name,
          ratio: prompt.ratio,
          promptHash: prompt.promptHash,
          image: `data:${result.mime};base64,${result.image.toString('base64')}`,
        });
      }
      sendJson(res, 200, {
        items,
        provider: provider.id,
        scope: {
          enabled: scope.enabled,
          maxMain: scope.maxMain,
          maxDetail: scope.maxDetail,
          generated: scope.prompts.length,
          skipped: scope.skipped.length,
        },
      });
    } catch (error) {
      const status = error instanceof Error && error.message.includes('生产环境') ? 503 : 502;
      sendError(res, status, 'GENERATE_FAILED', error instanceof Error ? error.message : '生成失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/jobs') {
    try {
      const parsed = GenerateRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_JOB_REQUEST', '任务请求不合法', formatIssues(parsed.error));
        return;
      }
      const fullCompiled = parsed.data.compiled as unknown as CompileResult;
      const provider = await resolveRuntimeImageProvider();
      const scope = selectGenerationScope(fullCompiled, process.env, parsed.data.limits, parsed.data.selectedUnitKeys);
      const compiled: CompileResult = { ...fullCompiled, prompts: scope.prompts };
      if (parsed.data.suiteId) {
        await updatePromptDocs(parsed.data.suiteId, compiled.prompts).catch((persistError: unknown) => {
          console.error('提示词回写失败：', persistError instanceof Error ? persistError.message : persistError);
        });
      }
      const jobId = randomUUID();
      const billingId = getBillingId();
      await persistRunningJob(jobId, parsed.data.productName, provider.id, compiled, billingId, provider.model);
      launchJob({
        jobId,
        productName: parsed.data.productName,
        provider,
        compiled,
        referenceImages: parsed.data.referenceImages ?? [],
        suiteId: parsed.data.suiteId,
        billingId,
      });

      sendJson(res, 202, {
        jobId,
        provider: provider.id,
        scope: {
          enabled: scope.enabled,
          maxMain: scope.maxMain,
          maxDetail: scope.maxDetail,
          generated: scope.prompts.length,
          skipped: scope.skipped.length,
        },
      });
    } catch (error) {
      sendError(res, 400, 'JOB_CREATE_FAILED', error instanceof Error ? error.message : '任务创建失败');
    }
    return;
  }

  if (req.method === 'POST' && /^\/api\/jobs\/[^/]+\/regenerate$/.test(pathname)) {
    try {
      const jobId = pathname.split('/')[3]!;
      const body = (await readJson(req)) as {
        unitKey?: string;
        prompt?: string;
        negativePrompt?: string;
        referenceImages?: unknown;
      };
      const record = await loadJobRecord(JOBS_DIR, jobId);
      if (!record?.compiled) {
        sendError(res, 404, 'JOB_NOT_FOUND', '任务记录不存在或未保存提示词');
        return;
      }
      const target = record.compiled.prompts.find((prompt) => prompt.unitKey === body.unitKey);
      if (!target) {
        sendError(res, 404, 'UNIT_NOT_FOUND', '图位不存在');
        return;
      }
      const prompt = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt : target.prompt;
      const negativePrompt = typeof body.negativePrompt === 'string'
        ? body.negativePrompt.trim()
        : target.negativePrompt;
      const provider = await resolveRuntimeImageProvider();
      const result = await provider.generate({
        prompt,
        negativePrompt,
        ratio: target.ratio as ImageRatio,
        unit: { role: target.role, name: target.name },
        visual: record.compiled.globalVisual,
        productName: record.productName,
        referenceImages: Array.isArray(body.referenceImages)
          ? body.referenceImages.filter((url): url is string => typeof url === 'string').slice(0, 3)
          : undefined,
      });
      const saved = await saveDataUrl(
        `data:${result.mime};base64,${result.image.toString('base64')}`,
        UPLOADS_DIR,
        UPLOADS_PREFIX,
      );
      const item = record.items.find((entry) => entry.unitKey === target.unitKey);
      if (item) {
        item.image = saved.url;
        item.meta = result.meta;
        delete item.error;
      }
      record.updatedAt = Date.now();
      await saveJobRecord(record, JOBS_DIR);
      sendJson(res, 200, { unitKey: target.unitKey, image: saved.url, provider: provider.id });
    } catch (error) {
      sendError(res, 502, 'REGENERATE_FAILED', error instanceof Error ? error.message : '单张重生失败');
    }
    return;
  }

  if (req.method === 'DELETE' && pathname === '/api/jobs') {
    try {
      const removed = await clearJobRecords(JOBS_DIR);
      sendJson(res, 200, { removed });
    } catch (error) {
      sendError(res, 500, 'JOBS_CLEAR_FAILED', error instanceof Error ? error.message : '清除历史记录失败');
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/exchange-rate') {
    try {
      sendJson(res, 200, await getUsdCnyRate());
    } catch (error) {
      sendError(res, 500, 'EXCHANGE_RATE_FAILED', error instanceof Error ? error.message : '读取汇率失败');
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/billing') {
    try {
      const records = await listJobRecords(JOBS_DIR);
      const usage = await Promise.all(records.map((record) => readTextUsage(record.billingId)));
      const rate = await getUsdCnyRate();
      sendJson(res, 200, buildBillingResponse(records, usage, rate));
    } catch (error) {
      sendError(res, 500, 'BILLING_FAILED', error instanceof Error ? error.message : '读取账单失败');
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/jobs') {
    try {
      sendJson(res, 200, await listJobRecords(JOBS_DIR));
    } catch (error) {
      sendError(res, 500, 'JOBS_LIST_FAILED', error instanceof Error ? error.message : '读取任务记录失败');
    }
    return;
  }

  if (req.method === 'GET' && /^\/api\/jobs\/[^/]+$/.test(pathname)) {
    const record = await loadJobRecord(JOBS_DIR, pathname.split('/')[3]!);
    if (!record) {
      sendError(res, 404, 'JOB_NOT_FOUND', '任务记录不存在');
      return;
    }
    sendJson(res, 200, record);
    return;
  }

  if (req.method === 'GET' && /^\/api\/jobs\/[^/]+\/events$/.test(pathname)) {
    const jobId = pathname.split('/')[3]!;
    const state = jobStates.get(jobId);
    if (!state) {
      sendError(res, 404, 'JOB_NOT_FOUND', '任务不存在');
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    res.write(':ok\n\n');
    let cursor = -1;
    const lastEventId = req.headers['last-event-id'];
    if (typeof lastEventId === 'string' && /^\d+$/.test(lastEventId)) cursor = Number(lastEventId);

    const timer = setInterval(() => {
      for (const event of state.events) {
        if (event.seq > cursor) {
          res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
          cursor = event.seq;
        }
      }
      if (state.done) {
        clearInterval(timer);
        res.end();
      }
    }, 100);

    req.on('close', () => clearInterval(timer));
    return;
  }

  if (req.method === 'POST' && pathname === '/api/export') {
    try {
      const parsed = ExportRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_EXPORT_REQUEST', '导出请求不合法', formatIssues(parsed.error));
        return;
      }
      const files = [];
      for (const [index, file] of parsed.data.files.entries()) {
        const image = await readExportImage(file.image);
        files.push({
          name: `${safeExportName(file.name, index)}.${image.ext}`,
          data: image.buffer,
        });
      }
      const manifest = Buffer.from(
        JSON.stringify(
          {
            productName: parsed.data.productName,
            exportedAt: new Date().toISOString(),
            files: parsed.data.files.map((file) => ({
              unitKey: file.unitKey,
              name: file.name,
              kind: file.kind,
              prompt: file.prompt ?? '',
            })),
          },
          null,
          2,
        ),
        'utf8',
      );
      const extraFiles = parsed.data.marketing
        ? [
            {
              name: '营销文案.md',
              data: Buffer.from(
                marketingMarkdown(parsed.data.marketing, parsed.data.productName),
                'utf8',
              ),
            },
          ]
        : [];
      const zip = createZip([{ name: 'manifest.json', data: manifest }, ...extraFiles, ...files]);
      const filename = `${parsed.data.productName.replace(/[\\/:*?"<>|]/g, '-').slice(0, 40) || 'listingfoundry'}-套图.zip`;
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="listingfoundry-suite.zip"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'content-length': zip.length,
      });
      res.end(zip);
    } catch (error) {
      sendError(res, 400, 'EXPORT_FAILED', error instanceof Error ? error.message : '导出失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/compose') {
    try {
      const parsed = ComposeRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_COMPOSE_REQUEST', '合成请求不合法', formatIssues(parsed.error));
        return;
      }
      const { image, copy, globalVisual, ratio, layout } = parsed.data;
      let imageDataUrl = image;
      if (!image.startsWith('data:image/')) {
        const name = path.basename(image).replace(/[^a-zA-Z0-9._-]/g, '');
        if (!/^[a-f0-9-]+\.(png|jpe?g|webp|svg)$/i.test(name)) {
          sendError(res, 400, 'INVALID_IMAGE', '图片地址不合法');
          return;
        }
        const buffer = await readFile(path.join(UPLOADS_DIR, name));
        const mime = name.endsWith('.png') ? 'image/png' : name.endsWith('.svg') ? 'image/svg+xml' : 'image/jpeg';
        imageDataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
      }
      const svg = renderOverlaySvg({
        imageDataUrl,
        copy,
        visual: globalVisual,
        ...(ratio ? { ratio } : {}),
        ...(layout ? { layout } : {}),
      });
      const stored = await saveDataUrl(`data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`, UPLOADS_DIR, UPLOADS_PREFIX);
      sendJson(res, 201, { ...stored, copy: copy.headline || copy.subhead || copy.bullets.length > 0 });
    } catch (error) {
      sendError(res, 502, 'COMPOSE_FAILED', error instanceof Error ? error.message : '文案合成失败');
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/images') {
    try {
      const parsed = ImageUploadSchema.safeParse(await readJson(req));
      if (!parsed.success) {
        sendError(res, 400, 'INVALID_IMAGE_UPLOAD', '上传请求不合法', formatIssues(parsed.error));
        return;
      }
      const stored = await saveDataUrl(parsed.data.dataUrl, UPLOADS_DIR, UPLOADS_PREFIX);
      sendJson(res, 201, stored);
    } catch (error) {
      sendError(res, 400, 'IMAGE_UPLOAD_FAILED', error instanceof Error ? error.message : '图片保存失败');
    }
    return;
  }

  if (req.method === 'GET' && pathname.startsWith('/uploads/')) {
    await serveUpload(pathname, res);
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    await serveStatic(pathname, res);
    return;
  }

  sendError(res, 405, 'METHOD_NOT_ALLOWED', '不支持的方法');
}

const server = createServer((req, res) => {
  const billingHeader = req.headers['x-billing-id'];
  const billingId = Array.isArray(billingHeader) ? billingHeader[0] : billingHeader;
  void runWithBillingId(billingId, () => handle(req, res)).catch((error: unknown) => {
    if (!res.headersSent) {
      sendError(res, 500, 'INTERNAL_ERROR', error instanceof Error ? error.message : '服务内部错误');
    } else {
      res.end();
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`套图工坊 · ListingFoundry 已启动：http://localhost:${PORT}`);
  void resumeIncompleteJobs().catch((error: unknown) => {
    console.error('续跑任务失败：', error instanceof Error ? error.message : error);
  });
});

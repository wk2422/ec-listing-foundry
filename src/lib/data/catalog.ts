/**
 * data/ 加载器：
 * 1. 读 manifest；
 * 2. 校验文件 sha256，防止“manifest 指向旧文件”；
 * 3. 用 Zod parse，脏数据在进数据库前就失败；
 * 4. 返回强类型 Catalog，供 seed / 解析器 / API 共用。
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import {
  CategoryPackSchema,
  ManifestSchema,
  PlatformRuleSchema,
  TemplateSchema,
  type CategoryPack,
  type Manifest,
  type ManifestCategory,
  type ManifestPlatform,
  type ManifestTemplate,
  type PlatformRule,
  type Template,
} from './schemas.js';

import { getRuntimePaths } from '../runtime/paths.js';

/** 资源目录（品类包/模板/规则/schemas/manifest）在调用时解析，不固化 cwd。 */
export function defaultCatalogDir(): string {
  return getRuntimePaths().assetsRoot;
}

export interface LoadedCategoryPack {
  entry: ManifestCategory;
  pack: CategoryPack;
  file: string;
  sha256: string;
}

export interface LoadedTemplate {
  entry: ManifestTemplate;
  template: Template;
  file: string;
  sha256: string;
}

export interface LoadedPlatformRule {
  entry: ManifestPlatform;
  rule: PlatformRule;
  file: string;
  sha256: string;
}

export interface Catalog {
  root: string;
  manifest: Manifest;
  categoryPacks: Map<string, LoadedCategoryPack>;
  templates: Map<string, LoadedTemplate>;
  platformRules: Map<string, LoadedPlatformRule>;
}

export class DataValidationError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[] = []) {
    super(issues.length ? `${message}\n- ${issues.join('\n- ')}` : message);
    this.name = 'DataValidationError';
    this.issues = issues;
  }
}

function formatZodError(label: string, error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const location = issue.path.length ? issue.path.join('.') : '<root>';
    return `${label} [${location}]: ${issue.message}`;
  });
}

function parseWith<T extends z.ZodTypeAny>(schema: T, value: unknown, label: string): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new DataValidationError(`Zod 校验失败：${label}`, formatZodError(label, result.error));
  }
  return result.data;
}

function resolveInsideRoot(root: string, relativeFile: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, relativeFile);
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new DataValidationError(`非法数据文件路径：${relativeFile}`);
  }
  return resolved;
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

async function readJsonFile(file: string, label: string): Promise<{ value: unknown; buffer: Buffer; sha256: string }> {
  let buffer: Buffer;
  try {
    buffer = await readFile(file);
  } catch (error) {
    throw new DataValidationError(`读不到数据文件：${label} (${file})`, [
      error instanceof Error ? error.message : String(error),
    ]);
  }
  let value: unknown;
  try {
    value = JSON.parse(buffer.toString('utf8'));
  } catch (error) {
    throw new DataValidationError(`JSON 解析失败：${label} (${file})`, [
      error instanceof Error ? error.message : String(error),
    ]);
  }
  return { value, buffer, sha256: sha256(buffer) };
}

function assertUnique<T>(items: T[], key: (item: T) => string, label: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    const value = key(item);
    if (seen.has(value)) {
      throw new DataValidationError(`${label} 存在重复项：${value}`);
    }
    seen.add(value);
  }
}

function assertManifestCounts(loaded: LoadedCategoryPack): string[] {
  const issues: string[] = [];
  const { entry, pack } = loaded;
  if (entry.defaultDetailOrder.join(',') !== pack.detailRecipe.defaultOrder.join(',')) {
    issues.push(`${entry.key}: defaultDetailOrder 与 pack.detailRecipe.defaultOrder 不一致`);
  }
  if (entry.screenRange[0] !== pack.detailRecipe.minScreens || entry.screenRange[1] !== pack.detailRecipe.maxScreens) {
    issues.push(`${entry.key}: screenRange 与 pack.detailRecipe 不一致`);
  }
  return issues;
}

export async function loadCatalog(dataDir = defaultCatalogDir()): Promise<Catalog> {
  const root = path.resolve(dataDir);
  const manifestFile = resolveInsideRoot(root, 'manifest.json');
  const manifestRead = await readJsonFile(manifestFile, 'manifest');
  const manifest = parseWith(ManifestSchema, manifestRead.value, 'manifest');

  assertUnique(manifest.categoryPacks, (item) => item.key, 'manifest.categoryPacks');
  assertUnique(manifest.templates, (item) => item.id, 'manifest.templates');
  assertUnique(manifest.platformRules, (item) => item.key, 'manifest.platformRules');

  const categoryPacks = new Map<string, LoadedCategoryPack>();
  const templates = new Map<string, LoadedTemplate>();
  const platformRules = new Map<string, LoadedPlatformRule>();
  const issues: string[] = [];

  for (const entry of manifest.categoryPacks) {
    const file = resolveInsideRoot(root, entry.file);
    const read = await readJsonFile(file, `category-pack:${entry.key}`);
    if (read.sha256 !== entry.sha256) {
      issues.push(`${entry.file}: sha256 与 manifest 不一致；文件已改动，请重新生成 manifest`);
    }
    const pack = parseWith(CategoryPackSchema, read.value, `category-pack:${entry.key}`);
    if (pack.key !== entry.key || pack.version !== entry.version) {
      issues.push(`${entry.file}: key/version 与 manifest 不一致`);
    }
    if (pack.name !== entry.name || pack.status !== entry.status || pack.maturity !== entry.maturity) {
      issues.push(`${entry.file}: name/status/maturity 与 manifest 不一致`);
    }
    const loaded: LoadedCategoryPack = { entry, pack, file, sha256: read.sha256 };
    issues.push(...assertManifestCounts(loaded));
    categoryPacks.set(entry.key, loaded);
  }

  for (const entry of manifest.templates) {
    const file = resolveInsideRoot(root, entry.file);
    const read = await readJsonFile(file, `template:${entry.id}`);
    if (read.sha256 !== entry.sha256) {
      issues.push(`${entry.file}: sha256 与 manifest 不一致；文件已改动，请重新生成 manifest`);
    }
    const template = parseWith(TemplateSchema, read.value, `template:${entry.id}`);
    if (template.meta.id !== entry.id || template.meta.version !== entry.version) {
      issues.push(`${entry.file}: meta.id/version 与 manifest 不一致`);
    }
    if (template.meta.name !== entry.name || template.meta.categoryKey !== entry.categoryKey) {
      issues.push(`${entry.file}: meta.name/categoryKey 与 manifest 不一致`);
    }
    templates.set(entry.id, { entry, template, file, sha256: read.sha256 });
  }

  for (const entry of manifest.platformRules) {
    const file = resolveInsideRoot(root, entry.file);
    const read = await readJsonFile(file, `platform-rule:${entry.key}`);
    if (read.sha256 !== entry.sha256) {
      issues.push(`${entry.file}: sha256 与 manifest 不一致；文件已改动，请重新生成 manifest`);
    }
    const rule = parseWith(PlatformRuleSchema, read.value, `platform-rule:${entry.key}`);
    if (rule.key !== entry.key || rule.version !== entry.version || rule.name !== entry.name) {
      issues.push(`${entry.file}: key/name/version 与 manifest 不一致`);
    }
    platformRules.set(entry.key, { entry, rule, file, sha256: read.sha256 });
  }

  if (issues.length) {
    throw new DataValidationError('数据文件与 manifest 不一致', issues);
  }

  return { root, manifest, categoryPacks, templates, platformRules };
}

export function requireCategoryPack(catalog: Catalog, key: string): LoadedCategoryPack {
  const loaded = catalog.categoryPacks.get(key);
  if (!loaded) {
    throw new DataValidationError(`未知品类包：${key}`, [
      `可用：${[...catalog.categoryPacks.keys()].sort().join(', ')}`,
    ]);
  }
  return loaded;
}

export function requireTemplate(catalog: Catalog, id: string): LoadedTemplate {
  const loaded = catalog.templates.get(id);
  if (!loaded) {
    throw new DataValidationError(`未知模板：${id}`, [
      `可用：${[...catalog.templates.keys()].sort().join(', ')}`,
    ]);
  }
  return loaded;
}

export function requirePlatformRule(catalog: Catalog, key: string): LoadedPlatformRule {
  const loaded = catalog.platformRules.get(key);
  if (!loaded) {
    throw new DataValidationError(`未知平台规则：${key}`, [
      `可用：${[...catalog.platformRules.keys()].sort().join(', ')}`,
    ]);
  }
  return loaded;
}

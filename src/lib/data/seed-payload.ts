/**
 * 把已校验的 Catalog 转成幂等的 seed 记录。
 *
 * 这一层不依赖 Prisma Client，方便 dry-run 与单测：
 * - 模板 id 使用模板自身的 tpl_*，保证跨环境稳定；
 * - 品类包/平台规则使用 key@version 派生 id；
 * - configJson 保存原始配置，策略解析仍以版本化 JSON 为准。
 */
import type { Catalog } from './catalog.js';

export type SeedStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';

export interface SeedTemplateVersion {
  id: string;
  version: string;
  configJson: unknown;
  changelog: string;
}

export interface SeedTemplate {
  id: string;
  name: string;
  categoryKey: string;
  platformKeys: string[];
  status: SeedStatus;
  currentVersion: SeedTemplateVersion;
}

export interface SeedCategoryPack {
  id: string;
  key: string;
  name: string;
  parentKey: string | null;
  configJson: unknown;
  version: string;
  status: SeedStatus;
  maturity: string | null;
  publishedAt: Date | null;
  sourceSha256: string;
}

export interface SeedPlatformRule {
  id: string;
  key: string;
  name: string;
  configJson: unknown;
  version: string;
  status: SeedStatus;
  publishedAt: Date | null;
  sourceSha256: string;
}

export interface SeedPayload {
  manifestVersion: string;
  categories: SeedCategoryPack[];
  templates: SeedTemplate[];
  platformRules: SeedPlatformRule[];
}

function toSeedStatus(status: 'draft' | 'active' | 'archived'): SeedStatus {
  return status.toUpperCase() as SeedStatus;
}

function versionedId(prefix: string, key: string, version: string): string {
  return `${prefix}_${key}_${version.replace(/[^a-zA-Z0-9]+/g, '_')}`.toLowerCase();
}

export function buildSeedPayload(catalog: Catalog, now = new Date(catalog.manifest.generatedAt)): SeedPayload {
  const changelog = `seeded from data manifest v${catalog.manifest.version}`;
  // 默认用 manifest.generatedAt，而不是进程启动时间：重跑 seed 不会无意义地改 publishedAt。
  const publishedAt = new Date(now);

  const categories = [...catalog.categoryPacks.values()]
    .sort((a, b) => a.entry.key.localeCompare(b.entry.key))
    .map<SeedCategoryPack>(({ entry, pack, sha256 }) => ({
      id: versionedId('cp', pack.key, pack.version),
      key: pack.key,
      name: pack.name,
      parentKey: pack.parentKey ?? null,
      configJson: pack,
      version: pack.version,
      status: toSeedStatus(pack.status),
      maturity: pack.maturity,
      publishedAt: pack.status === 'active' ? publishedAt : null,
      sourceSha256: sha256,
    }));

  const templates = [...catalog.templates.values()]
    .sort((a, b) => a.entry.id.localeCompare(b.entry.id))
    .map<SeedTemplate>(({ template, sha256 }) => ({
      id: template.meta.id,
      name: template.meta.name,
      categoryKey: template.meta.categoryKey,
      platformKeys: template.meta.platformKeys,
      status: toSeedStatus(template.meta.status),
      currentVersion: {
        id: versionedId('tv', template.meta.id, template.meta.version),
        version: template.meta.version,
        configJson: template,
        changelog: `${changelog}; sha256=${sha256}`,
      },
    }));

  const platformRules = [...catalog.platformRules.values()]
    .sort((a, b) => a.entry.key.localeCompare(b.entry.key))
    .map<SeedPlatformRule>(({ entry, rule, sha256 }) => ({
      id: versionedId('pr', rule.key, rule.version),
      key: rule.key,
      name: rule.name,
      configJson: rule,
      version: rule.version,
      status: toSeedStatus(rule.status),
      publishedAt: rule.status === 'active' ? publishedAt : null,
      sourceSha256: sha256,
    }));

  return {
    manifestVersion: catalog.manifest.version,
    categories,
    templates,
    platformRules,
  };
}

export function describeSeedPayload(payload: SeedPayload): string[] {
  return [
    `manifest v${payload.manifestVersion}`,
    `category packs: ${payload.categories.length}`,
    `templates: ${payload.templates.length}`,
    `platform rules: ${payload.platformRules.length}`,
    `category keys: ${payload.categories.map((item) => item.key).join(', ')}`,
  ];
}

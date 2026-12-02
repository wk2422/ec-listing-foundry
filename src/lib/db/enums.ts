/**
 * SQLite 中 enum 落库为 TEXT；这里用 TypeScript 联合类型 + 常量替代 @prisma/client 的 enum。
 * 与 prisma/schema.prisma 的 10 个 enum 保持一一对应，repository 写入前按此校验。
 */

export const ASSET_KIND = {
  ORIGINAL: 'ORIGINAL', GENERATED: 'GENERATED', COMPOSITE: 'COMPOSITE', EXPORT: 'EXPORT', REFERENCE: 'REFERENCE',
} as const;
export type AssetKind = (typeof ASSET_KIND)[keyof typeof ASSET_KIND];

export const PRODUCT_STATUS = {
  DRAFT: 'DRAFT', ANALYZING: 'ANALYZING', READY: 'READY', GENERATING: 'GENERATING',
  COMPLETED: 'COMPLETED', FAILED: 'FAILED', ARCHIVED: 'ARCHIVED',
} as const;
export type ProductStatus = (typeof PRODUCT_STATUS)[keyof typeof PRODUCT_STATUS];

export const PACK_STATUS = { DRAFT: 'DRAFT', ACTIVE: 'ACTIVE', ARCHIVED: 'ARCHIVED' } as const;
export type PackStatus = (typeof PACK_STATUS)[keyof typeof PACK_STATUS];

export const TEMPLATE_STATUS = { DRAFT: 'DRAFT', ACTIVE: 'ACTIVE', ARCHIVED: 'ARCHIVED' } as const;
export type TemplateStatus = (typeof TEMPLATE_STATUS)[keyof typeof TEMPLATE_STATUS];

export const RULE_STATUS = { DRAFT: 'DRAFT', ACTIVE: 'ACTIVE', ARCHIVED: 'ARCHIVED' } as const;
export type RuleStatus = (typeof RULE_STATUS)[keyof typeof RULE_STATUS];

export const SUITE_STATUS = {
  DRAFT: 'DRAFT', READY: 'READY', GENERATING: 'GENERATING', COMPLETED: 'COMPLETED',
  FAILED: 'FAILED', ARCHIVED: 'ARCHIVED',
} as const;
export type SuiteStatus = (typeof SUITE_STATUS)[keyof typeof SUITE_STATUS];

export const PLAN_KIND = { MAIN: 'MAIN', DETAIL: 'DETAIL' } as const;
export type PlanKind = (typeof PLAN_KIND)[keyof typeof PLAN_KIND];

export const JOB_STATUS = {
  QUEUED: 'QUEUED', RUNNING: 'RUNNING', SUCCEEDED: 'SUCCEEDED', PARTIAL: 'PARTIAL',
  FAILED: 'FAILED', CANCELED: 'CANCELED',
} as const;
export type JobStatus = (typeof JOB_STATUS)[keyof typeof JOB_STATUS];

export const ITEM_STATUS = {
  QUEUED: 'QUEUED', RUNNING: 'RUNNING', SUCCEEDED: 'SUCCEEDED', FAILED: 'FAILED',
  SKIPPED: 'SKIPPED', CANCELED: 'CANCELED',
} as const;
export type ItemStatus = (typeof ITEM_STATUS)[keyof typeof ITEM_STATUS];

export const FEEDBACK_ACTION = { ACCEPT: 'ACCEPT', REJECT: 'REJECT', REGENERATE: 'REGENERATE' } as const;
export type FeedbackAction = (typeof FEEDBACK_ACTION)[keyof typeof FEEDBACK_ACTION];

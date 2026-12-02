import type { Catalog } from '../data/catalog.js';
import type { DimensionDef } from '../data/schemas.js';
import { APP_VERSION } from '../version.js';

export interface CatalogSummary {
  /** 应用（系统）版本号，与 package.json 保持一致。 */
  appVersion: string;
  manifestVersion: string;
  generatedAt: string;
  template: {
    id: string;
    name: string;
    version: string;
  };
  categories: Array<{
    key: string;
    name: string;
    version: string;
    maturity: string;
    subCategories: string[];
    sellingDimensions: DimensionDef[];
  }>;
  platforms: Array<{
    key: string;
    name: string;
    version: string;
    status: string;
    mainImages: {
      minCount: number;
      maxCount: number;
      ratio: string[];
      minSize: number;
      whiteBgIndex?: number;
      whiteBgRequired: boolean;
      productFill?: [number, number];
      textAllowedOnMain: boolean;
      textAllowedOnFirst: boolean;
      preferredSlotOrder?: string[];
      allowedOptionalSlots?: string[];
    };
    detail: { width: number; ratio: string[]; maxModules: number; longImage: boolean };
    copy: { headlineMax: number; subheadMax: number; bulletMax: number; bannedWords: string[] };
    notes: string[];
  }>;
}

/** 给浏览器用的只读目录摘要，不暴露配置全文。 */
export function summarizeCatalog(catalog: Catalog): CatalogSummary {
  const templateEntry = catalog.templates.values().next().value;
  if (!templateEntry) {
    throw new Error('目录里没有可用模板');
  }
  const { template } = templateEntry;

  return {
    appVersion: APP_VERSION,
    manifestVersion: catalog.manifest.version,
    generatedAt: catalog.manifest.generatedAt,
    template: {
      id: template.meta.id,
      name: template.meta.name,
      version: template.meta.version,
    },
    categories: [...catalog.categoryPacks.values()]
      .map(({ pack }) => ({
        key: pack.key,
        name: pack.name,
        version: pack.version,
        maturity: pack.maturity,
        subCategories: (pack.subOverrides ?? []).map((item) => item.subCategory),
        sellingDimensions: pack.sellingDimensions,
      }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    platforms: [...catalog.platformRules.values()]
      .map(({ rule }) => ({
        key: rule.key,
        name: rule.name,
        version: rule.version,
        status: rule.status,
        mainImages: {
          minCount: rule.mainImages.minCount,
          maxCount: rule.mainImages.maxCount,
          ratio: rule.mainImages.ratio,
          minSize: rule.mainImages.minSize,
          ...(rule.mainImages.whiteBgIndex === undefined ? {} : { whiteBgIndex: rule.mainImages.whiteBgIndex }),
          whiteBgRequired: rule.mainImages.whiteBgRequired,
          ...(rule.mainImages.productFill === undefined ? {} : { productFill: rule.mainImages.productFill }),
          textAllowedOnMain: rule.mainImages.textAllowedOnMain,
          textAllowedOnFirst: rule.mainImages.textAllowedOnFirst,
          ...(rule.mainImages.preferredSlotOrder === undefined
            ? {}
            : { preferredSlotOrder: rule.mainImages.preferredSlotOrder }),
          ...(rule.mainImages.allowedOptionalSlots === undefined
            ? {}
            : { allowedOptionalSlots: rule.mainImages.allowedOptionalSlots }),
        },
        detail: {
          width: rule.detail.width,
          ratio: rule.detail.ratio,
          maxModules: rule.detail.maxModules,
          longImage: rule.detail.longImage,
        },
        copy: {
          headlineMax: rule.copy.headlineMax,
          subheadMax: rule.copy.subheadMax,
          bulletMax: rule.copy.bulletMax,
          bannedWords: rule.copy.bannedWords,
        },
        notes: rule.notes,
      }))
      .sort((a, b) => a.key.localeCompare(b.key)),
  };
}

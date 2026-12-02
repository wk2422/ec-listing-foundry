-- CreateTable
CREATE TABLE "app_configs" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "valueEncrypted" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT,
    "name" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "assets" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "sha256" TEXT,
    "metaJson" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "brand" TEXT,
    "categoryKey" TEXT,
    "platformKey" TEXT,
    "language" TEXT NOT NULL DEFAULT 'zh-CN',
    "priceText" TEXT,
    "promoText" TEXT,
    "audience" TEXT,
    "rawInput" JSONB,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "deletedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "product_images" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'gallery',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "visionJson" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "product_images_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "product_images_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "assets" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "selling_points" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "evidenceIds" TEXT NOT NULL DEFAULT '[]',
    "source" TEXT NOT NULL DEFAULT 'ai',
    "confidence" REAL,
    "risk" TEXT,
    "selected" BOOLEAN NOT NULL DEFAULT false,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "selling_points_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "category_packs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parentKey" TEXT,
    "configJson" JSONB NOT NULL,
    "version" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "maturity" TEXT,
    "publishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "platform_rules" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "configJson" JSONB NOT NULL,
    "version" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "publishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "templates" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT,
    "name" TEXT NOT NULL,
    "categoryKey" TEXT NOT NULL,
    "platformKeys" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "currentVersionId" TEXT,
    "deletedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "templates_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "templates_currentVersionId_fkey" FOREIGN KEY ("currentVersionId") REFERENCES "template_versions" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "template_versions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "templateId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "configJson" JSONB NOT NULL,
    "changelog" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "template_versions_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "templates" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "suites" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "templateVersionId" TEXT NOT NULL,
    "categoryPackId" TEXT NOT NULL,
    "platformRuleId" TEXT NOT NULL,
    "ownerId" TEXT,
    "name" TEXT NOT NULL,
    "styleJson" JSONB,
    "snapshotJson" JSONB,
    "seed" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "deletedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "suites_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "suites_templateVersionId_fkey" FOREIGN KEY ("templateVersionId") REFERENCES "template_versions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "suites_categoryPackId_fkey" FOREIGN KEY ("categoryPackId") REFERENCES "category_packs" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "suites_platformRuleId_fkey" FOREIGN KEY ("platformRuleId") REFERENCES "platform_rules" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "suites_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "plans" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "suiteId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "strategyJson" JSONB NOT NULL,
    "recipeJson" JSONB,
    "slotOrderJson" JSONB,
    "model" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "plans_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "suites" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "prompt_docs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "suiteId" TEXT NOT NULL,
    "unitKey" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "negativePrompt" TEXT,
    "paramsJson" JSONB,
    "referencePlanJson" JSONB,
    "copyAnchorsJson" JSONB,
    "templateVersionId" TEXT NOT NULL,
    "compilerVersion" TEXT NOT NULL,
    "promptHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "prompt_docs_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "suites" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "prompt_docs_templateVersionId_fkey" FOREIGN KEY ("templateVersionId") REFERENCES "template_versions" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "copy_docs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "suiteId" TEXT NOT NULL,
    "unitKey" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "headline" TEXT,
    "subhead" TEXT,
    "bulletsJson" JSONB,
    "cta" TEXT,
    "priceText" TEXT,
    "layoutJson" JSONB,
    "qaJson" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "copy_docs_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "suites" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "marketing_copies" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "suiteId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "shortDescription" TEXT,
    "bulletsJson" JSONB NOT NULL,
    "detailIntro" TEXT,
    "keywordsJson" JSONB,
    "promo" TEXT,
    "tone" TEXT,
    "complianceJson" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "marketing_copies_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "suites" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "generation_jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "suiteId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "total" INTEGER NOT NULL DEFAULT 0,
    "done" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "costEstimate" DECIMAL,
    "provider" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    CONSTRAINT "generation_jobs_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "suites" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "generation_items" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT NOT NULL,
    "suiteId" TEXT NOT NULL,
    "unitKey" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "model" TEXT,
    "seed" BIGINT,
    "promptDocId" TEXT,
    "promptHash" TEXT,
    "assetId" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "cost" DECIMAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "generation_items_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "generation_jobs" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "generation_items_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "suites" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "generation_items_promptDocId_fkey" FOREIGN KEY ("promptDocId") REFERENCES "prompt_docs" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "generation_items_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "assets" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "job_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT NOT NULL,
    "itemId" TEXT,
    "level" TEXT NOT NULL DEFAULT 'info',
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "metaJson" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "job_events_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "generation_jobs" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "job_events_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "generation_items" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "export_packages" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "suiteId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "assetIdsJson" JSONB NOT NULL,
    "manifestJson" JSONB NOT NULL,
    "storageKey" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "export_packages_suiteId_fkey" FOREIGN KEY ("suiteId") REFERENCES "suites" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "cost_ledger" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT,
    "itemId" TEXT,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "taskType" TEXT NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "imageCount" INTEGER,
    "amount" DECIMAL NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cost_ledger_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "generation_jobs" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "cost_ledger_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "generation_items" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "feedback" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "reason" TEXT,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "feedback_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "generation_items" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "assets_storageKey_key" ON "assets"("storageKey");

-- CreateIndex
CREATE INDEX "assets_sha256_idx" ON "assets"("sha256");

-- CreateIndex
CREATE INDEX "assets_kind_createdAt_idx" ON "assets"("kind", "createdAt");

-- CreateIndex
CREATE INDEX "products_categoryKey_status_idx" ON "products"("categoryKey", "status");

-- CreateIndex
CREATE INDEX "products_platformKey_idx" ON "products"("platformKey");

-- CreateIndex
CREATE INDEX "product_images_productId_sort_idx" ON "product_images"("productId", "sort");

-- CreateIndex
CREATE INDEX "selling_points_productId_selected_sort_idx" ON "selling_points"("productId", "selected", "sort");

-- CreateIndex
CREATE INDEX "category_packs_key_status_idx" ON "category_packs"("key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "category_packs_key_version_key" ON "category_packs"("key", "version");

-- CreateIndex
CREATE INDEX "platform_rules_key_status_idx" ON "platform_rules"("key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "platform_rules_key_version_key" ON "platform_rules"("key", "version");

-- CreateIndex
CREATE UNIQUE INDEX "templates_currentVersionId_key" ON "templates"("currentVersionId");

-- CreateIndex
CREATE INDEX "templates_ownerId_status_idx" ON "templates"("ownerId", "status");

-- CreateIndex
CREATE INDEX "templates_categoryKey_idx" ON "templates"("categoryKey");

-- CreateIndex
CREATE UNIQUE INDEX "template_versions_templateId_version_key" ON "template_versions"("templateId", "version");

-- CreateIndex
CREATE INDEX "suites_productId_status_idx" ON "suites"("productId", "status");

-- CreateIndex
CREATE INDEX "suites_templateVersionId_idx" ON "suites"("templateVersionId");

-- CreateIndex
CREATE INDEX "suites_categoryPackId_idx" ON "suites"("categoryPackId");

-- CreateIndex
CREATE INDEX "suites_platformRuleId_idx" ON "suites"("platformRuleId");

-- CreateIndex
CREATE UNIQUE INDEX "plans_suiteId_kind_version_key" ON "plans"("suiteId", "kind", "version");

-- CreateIndex
CREATE INDEX "prompt_docs_suiteId_unitKey_idx" ON "prompt_docs"("suiteId", "unitKey");

-- CreateIndex
CREATE INDEX "prompt_docs_promptHash_idx" ON "prompt_docs"("promptHash");

-- CreateIndex
CREATE INDEX "copy_docs_suiteId_role_idx" ON "copy_docs"("suiteId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "copy_docs_suiteId_unitKey_version_key" ON "copy_docs"("suiteId", "unitKey", "version");

-- CreateIndex
CREATE UNIQUE INDEX "marketing_copies_suiteId_key" ON "marketing_copies"("suiteId");

-- CreateIndex
CREATE INDEX "generation_jobs_suiteId_status_idx" ON "generation_jobs"("suiteId", "status");

-- CreateIndex
CREATE INDEX "generation_items_suiteId_status_idx" ON "generation_items"("suiteId", "status");

-- CreateIndex
CREATE INDEX "generation_items_role_idx" ON "generation_items"("role");

-- CreateIndex
CREATE INDEX "generation_items_promptHash_idx" ON "generation_items"("promptHash");

-- CreateIndex
CREATE UNIQUE INDEX "generation_items_jobId_unitKey_key" ON "generation_items"("jobId", "unitKey");

-- CreateIndex
CREATE INDEX "job_events_jobId_createdAt_idx" ON "job_events"("jobId", "createdAt");

-- CreateIndex
CREATE INDEX "job_events_itemId_idx" ON "job_events"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "export_packages_storageKey_key" ON "export_packages"("storageKey");

-- CreateIndex
CREATE INDEX "export_packages_suiteId_platform_idx" ON "export_packages"("suiteId", "platform");

-- CreateIndex
CREATE INDEX "cost_ledger_jobId_idx" ON "cost_ledger"("jobId");

-- CreateIndex
CREATE INDEX "cost_ledger_createdAt_idx" ON "cost_ledger"("createdAt");

-- CreateIndex
CREATE INDEX "feedback_itemId_action_idx" ON "feedback"("itemId", "action");

-- CreateIndex
CREATE INDEX "feedback_createdAt_idx" ON "feedback"("createdAt");


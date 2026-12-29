-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "CategoryType" AS ENUM ('income', 'expense', 'transfer');

-- CreateEnum
CREATE TYPE "FlexBucket" AS ENUM ('fixed', 'non_monthly', 'flexible');

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('checking', 'savings', 'credit_card', 'loan', 'investment', 'retirement', 'real_estate', 'vehicle', 'cash', 'other');

-- CreateEnum
CREATE TYPE "SyncConnectionStatus" AS ENUM ('active', 'degraded', 'disconnected', 'archived');

-- CreateEnum
CREATE TYPE "DriftSeverity" AS ENUM ('info', 'warning', 'error', 'critical');

-- CreateEnum
CREATE TYPE "RecurringCadence" AS ENUM ('weekly', 'biweekly', 'monthly', 'quarterly', 'annual');

-- CreateEnum
CREATE TYPE "LoanType" AS ENUM ('auto', 'student', 'mortgage', 'personal');

-- CreateEnum
CREATE TYPE "EquityGrantType" AS ENUM ('rsu', 'iso', 'nso', 'espp');

-- CreateEnum
CREATE TYPE "EquityVestStatus" AS ENUM ('scheduled', 'vested', 'cancelled');

-- CreateTable
CREATE TABLE "sync_connections" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "institution_name" TEXT,
    "external_id" TEXT,
    "status" "SyncConnectionStatus" NOT NULL DEFAULT 'active',
    "credentials_ref" TEXT,
    "last_synced_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sync_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connector_drift_events" (
    "id" TEXT NOT NULL,
    "connection_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "severity" "DriftSeverity" NOT NULL DEFAULT 'warning',
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connector_drift_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" TEXT NOT NULL,
    "connection_id" TEXT,
    "name" TEXT NOT NULL,
    "official_name" TEXT,
    "institution_name" TEXT,
    "mask" TEXT,
    "type" "AccountType" NOT NULL DEFAULT 'other',
    "subtype" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "balance_cents" BIGINT NOT NULL DEFAULT 0,
    "available_cents" BIGINT,
    "credit_limit_cents" BIGINT,
    "is_asset" BOOLEAN NOT NULL DEFAULT true,
    "is_hidden" BOOLEAN NOT NULL DEFAULT false,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "external_id" TEXT,
    "external_refs" JSONB NOT NULL DEFAULT '{}',
    "last_activity_at" TIMESTAMPTZ(6),
    "last_synced_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "balance_snapshots" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "as_of_date" DATE NOT NULL,
    "balance_cents" BIGINT NOT NULL,
    "available_cents" BIGINT,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "balance_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "category_groups" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "CategoryType" NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_hidden" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "category_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "icon" TEXT,
    "type" "CategoryType" NOT NULL,
    "flex_bucket" "FlexBucket" NOT NULL DEFAULT 'flexible',
    "is_rollover" BOOLEAN NOT NULL DEFAULT false,
    "rollover_start_month" TEXT,
    "is_hidden" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "merchants" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalized_name" TEXT NOT NULL,
    "default_category_id" TEXT,
    "logo_url" TEXT,
    "is_subscription" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "merchants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categorization_rules" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "match_field" TEXT NOT NULL,
    "match_operator" TEXT NOT NULL,
    "match_pattern" TEXT NOT NULL,
    "min_amount_cents" BIGINT,
    "max_amount_cents" BIGINT,
    "target_category_id" TEXT,
    "target_merchant_name" TEXT,
    "add_tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "set_needs_review" BOOLEAN,
    "source" TEXT NOT NULL DEFAULT 'user',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "categorization_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transactions" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "category_id" TEXT,
    "merchant_id" TEXT,
    "parent_transaction_id" TEXT,
    "recurring_series_id" TEXT,
    "date" DATE NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "merchant_name" TEXT NOT NULL,
    "original_statement" TEXT,
    "notes" TEXT,
    "owner" TEXT,
    "pending" BOOLEAN NOT NULL DEFAULT false,
    "is_transfer" BOOLEAN NOT NULL DEFAULT false,
    "is_hidden" BOOLEAN NOT NULL DEFAULT false,
    "is_split_parent" BOOLEAN NOT NULL DEFAULT false,
    "needs_review" BOOLEAN NOT NULL DEFAULT false,
    "reviewed_at" TIMESTAMPTZ(6),
    "reviewed_by" TEXT,
    "dedup_hash" TEXT NOT NULL,
    "external_refs" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tags" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transaction_tags" (
    "transaction_id" TEXT NOT NULL,
    "tag_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transaction_tags_pkey" PRIMARY KEY ("transaction_id","tag_id")
);

-- CreateTable
CREATE TABLE "transaction_enrichments" (
    "id" TEXT NOT NULL,
    "transaction_id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "external_ref" TEXT,
    "line_items" JSONB NOT NULL DEFAULT '[]',
    "raw_payload" JSONB NOT NULL DEFAULT '{}',
    "confidence_bps" INTEGER,
    "applied_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "transaction_enrichments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "budget_allocations" (
    "id" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "planned_cents" BIGINT NOT NULL,
    "rollover_adjustment_cents" BIGINT NOT NULL DEFAULT 0,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "budget_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recurring_series" (
    "id" TEXT NOT NULL,
    "account_id" TEXT,
    "category_id" TEXT,
    "merchant_id" TEXT,
    "name" TEXT NOT NULL,
    "cadence" "RecurringCadence" NOT NULL,
    "expected_amount_cents" BIGINT NOT NULL,
    "last_amount_cents" BIGINT,
    "next_due_date" DATE,
    "last_seen_date" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_auto_detected" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "recurring_series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "securities" (
    "id" TEXT NOT NULL,
    "ticker" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "asset_class" TEXT NOT NULL DEFAULT 'equity',
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "cusip" TEXT,
    "isin" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "securities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_prices" (
    "id" TEXT NOT NULL,
    "security_id" TEXT NOT NULL,
    "as_of_date" DATE NOT NULL,
    "price_cents" BIGINT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "holdings" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "security_id" TEXT NOT NULL,
    "as_of_date" DATE NOT NULL,
    "quantity" DECIMAL(20,8) NOT NULL,
    "cost_basis_cents" BIGINT,
    "market_value_cents" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "holdings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_profiles" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "lender" TEXT NOT NULL,
    "loan_type" "LoanType" NOT NULL,
    "original_principal_cents" BIGINT NOT NULL,
    "current_principal_cents" BIGINT NOT NULL,
    "apr_bps" INTEGER NOT NULL,
    "term_months" INTEGER NOT NULL,
    "monthly_payment_cents" BIGINT NOT NULL,
    "escrow_cents" BIGINT NOT NULL DEFAULT 0,
    "extra_monthly_cents" BIGINT NOT NULL DEFAULT 0,
    "origination_date" DATE NOT NULL,
    "maturity_date" DATE,
    "next_payment_date" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "loan_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payslips" (
    "id" TEXT NOT NULL,
    "employer" TEXT NOT NULL,
    "pay_date" DATE NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "gross_pay_cents" BIGINT NOT NULL,
    "net_pay_cents" BIGINT NOT NULL,
    "federal_tax_cents" BIGINT NOT NULL DEFAULT 0,
    "state_tax_cents" BIGINT NOT NULL DEFAULT 0,
    "fica_tax_cents" BIGINT NOT NULL DEFAULT 0,
    "retirement_401k_cents" BIGINT NOT NULL DEFAULT 0,
    "employer_match_cents" BIGINT NOT NULL DEFAULT 0,
    "hsa_cents" BIGINT NOT NULL DEFAULT 0,
    "health_insurance_cents" BIGINT NOT NULL DEFAULT 0,
    "other_deductions_cents" BIGINT NOT NULL DEFAULT 0,
    "line_items" JSONB NOT NULL DEFAULT '[]',
    "document_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payslips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "equity_grants" (
    "id" TEXT NOT NULL,
    "employer" TEXT NOT NULL,
    "grant_number" TEXT NOT NULL,
    "grant_type" "EquityGrantType" NOT NULL,
    "security_id" TEXT,
    "grant_date" DATE NOT NULL,
    "total_shares" DECIMAL(20,6) NOT NULL,
    "grant_price_cents" BIGINT,
    "vesting_schedule" JSONB NOT NULL DEFAULT '{}',
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "equity_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "equity_vests" (
    "id" TEXT NOT NULL,
    "grant_id" TEXT NOT NULL,
    "vest_date" DATE NOT NULL,
    "shares" DECIMAL(20,6) NOT NULL,
    "fmv_price_cents" BIGINT,
    "gross_value_cents" BIGINT,
    "withheld_tax_cents" BIGINT,
    "net_shares" DECIMAL(20,6),
    "status" "EquityVestStatus" NOT NULL DEFAULT 'scheduled',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "equity_vests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "archived_documents" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "document_date" DATE,
    "supersedes_id" TEXT,
    "transaction_id" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "archived_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_email_refs" (
    "id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "thread_id" TEXT,
    "from_address" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "kind" TEXT NOT NULL,
    "transaction_id" TEXT,
    "extracted_data" JSONB NOT NULL DEFAULT '{}',
    "processed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_email_refs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_events" (
    "id" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sync_connections_provider_status_idx" ON "sync_connections"("provider", "status");

-- CreateIndex
CREATE INDEX "connector_drift_events_connection_id_created_at_idx" ON "connector_drift_events"("connection_id", "created_at");

-- CreateIndex
CREATE INDEX "connector_drift_events_resolved_at_idx" ON "connector_drift_events"("resolved_at");

-- CreateIndex
CREATE INDEX "accounts_connection_id_idx" ON "accounts"("connection_id");

-- CreateIndex
CREATE INDEX "accounts_name_idx" ON "accounts"("name");

-- CreateIndex
CREATE INDEX "accounts_type_is_archived_idx" ON "accounts"("type", "is_archived");

-- CreateIndex
CREATE INDEX "accounts_external_id_idx" ON "accounts"("external_id");

-- CreateIndex
CREATE INDEX "balance_snapshots_as_of_date_idx" ON "balance_snapshots"("as_of_date");

-- CreateIndex
CREATE UNIQUE INDEX "balance_snapshots_account_id_as_of_date_key" ON "balance_snapshots"("account_id", "as_of_date");

-- CreateIndex
CREATE UNIQUE INDEX "category_groups_name_key" ON "category_groups"("name");

-- CreateIndex
CREATE UNIQUE INDEX "categories_name_key" ON "categories"("name");

-- CreateIndex
CREATE INDEX "categories_group_id_idx" ON "categories"("group_id");

-- CreateIndex
CREATE INDEX "categories_type_idx" ON "categories"("type");

-- CreateIndex
CREATE INDEX "categories_flex_bucket_idx" ON "categories"("flex_bucket");

-- CreateIndex
CREATE UNIQUE INDEX "merchants_name_key" ON "merchants"("name");

-- CreateIndex
CREATE UNIQUE INDEX "merchants_normalized_name_key" ON "merchants"("normalized_name");

-- CreateIndex
CREATE INDEX "categorization_rules_is_enabled_priority_idx" ON "categorization_rules"("is_enabled", "priority");

-- CreateIndex
CREATE INDEX "categorization_rules_target_category_id_idx" ON "categorization_rules"("target_category_id");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_dedup_hash_key" ON "transactions"("dedup_hash");

-- CreateIndex
CREATE INDEX "transactions_account_id_date_idx" ON "transactions"("account_id", "date");

-- CreateIndex
CREATE INDEX "transactions_date_idx" ON "transactions"("date");

-- CreateIndex
CREATE INDEX "transactions_category_id_date_idx" ON "transactions"("category_id", "date");

-- CreateIndex
CREATE INDEX "transactions_merchant_id_idx" ON "transactions"("merchant_id");

-- CreateIndex
CREATE INDEX "transactions_parent_transaction_id_idx" ON "transactions"("parent_transaction_id");

-- CreateIndex
CREATE INDEX "transactions_recurring_series_id_idx" ON "transactions"("recurring_series_id");

-- CreateIndex
CREATE INDEX "transactions_needs_review_idx" ON "transactions"("needs_review");

-- CreateIndex
CREATE INDEX "transactions_is_transfer_idx" ON "transactions"("is_transfer");

-- CreateIndex
CREATE INDEX "transactions_pending_idx" ON "transactions"("pending");

-- CreateIndex
CREATE INDEX "transactions_dedup_hash_idx" ON "transactions"("dedup_hash");

-- CreateIndex
CREATE UNIQUE INDEX "tags_name_key" ON "tags"("name");

-- CreateIndex
CREATE INDEX "transaction_tags_tag_id_idx" ON "transaction_tags"("tag_id");

-- CreateIndex
CREATE INDEX "transaction_enrichments_transaction_id_idx" ON "transaction_enrichments"("transaction_id");

-- CreateIndex
CREATE INDEX "transaction_enrichments_source_external_ref_idx" ON "transaction_enrichments"("source", "external_ref");

-- CreateIndex
CREATE INDEX "budget_allocations_month_idx" ON "budget_allocations"("month");

-- CreateIndex
CREATE UNIQUE INDEX "budget_allocations_category_id_month_key" ON "budget_allocations"("category_id", "month");

-- CreateIndex
CREATE INDEX "recurring_series_is_active_next_due_date_idx" ON "recurring_series"("is_active", "next_due_date");

-- CreateIndex
CREATE INDEX "recurring_series_merchant_id_idx" ON "recurring_series"("merchant_id");

-- CreateIndex
CREATE UNIQUE INDEX "securities_ticker_key" ON "securities"("ticker");

-- CreateIndex
CREATE INDEX "security_prices_as_of_date_idx" ON "security_prices"("as_of_date");

-- CreateIndex
CREATE UNIQUE INDEX "security_prices_security_id_as_of_date_key" ON "security_prices"("security_id", "as_of_date");

-- CreateIndex
CREATE INDEX "holdings_account_id_as_of_date_idx" ON "holdings"("account_id", "as_of_date");

-- CreateIndex
CREATE UNIQUE INDEX "holdings_account_id_security_id_as_of_date_key" ON "holdings"("account_id", "security_id", "as_of_date");

-- CreateIndex
CREATE UNIQUE INDEX "loan_profiles_account_id_key" ON "loan_profiles"("account_id");

-- CreateIndex
CREATE INDEX "payslips_pay_date_idx" ON "payslips"("pay_date");

-- CreateIndex
CREATE UNIQUE INDEX "payslips_employer_pay_date_period_start_period_end_key" ON "payslips"("employer", "pay_date", "period_start", "period_end");

-- CreateIndex
CREATE UNIQUE INDEX "equity_grants_grant_number_key" ON "equity_grants"("grant_number");

-- CreateIndex
CREATE INDEX "equity_vests_grant_id_vest_date_idx" ON "equity_vests"("grant_id", "vest_date");

-- CreateIndex
CREATE INDEX "equity_vests_status_vest_date_idx" ON "equity_vests"("status", "vest_date");

-- CreateIndex
CREATE UNIQUE INDEX "archived_documents_storage_key_key" ON "archived_documents"("storage_key");

-- CreateIndex
CREATE INDEX "archived_documents_kind_document_date_idx" ON "archived_documents"("kind", "document_date");

-- CreateIndex
CREATE INDEX "archived_documents_sha256_idx" ON "archived_documents"("sha256");

-- CreateIndex
CREATE INDEX "archived_documents_supersedes_id_idx" ON "archived_documents"("supersedes_id");

-- CreateIndex
CREATE INDEX "archived_documents_transaction_id_idx" ON "archived_documents"("transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_email_refs_message_id_key" ON "finance_email_refs"("message_id");

-- CreateIndex
CREATE INDEX "finance_email_refs_received_at_idx" ON "finance_email_refs"("received_at");

-- CreateIndex
CREATE INDEX "finance_email_refs_transaction_id_idx" ON "finance_email_refs"("transaction_id");

-- CreateIndex
CREATE INDEX "finance_email_refs_kind_idx" ON "finance_email_refs"("kind");

-- CreateIndex
CREATE INDEX "audit_events_entity_type_entity_id_created_at_idx" ON "audit_events"("entity_type", "entity_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_events_created_at_idx" ON "audit_events"("created_at");

-- AddForeignKey
ALTER TABLE "connector_drift_events" ADD CONSTRAINT "connector_drift_events_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "sync_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "sync_connections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "balance_snapshots" ADD CONSTRAINT "balance_snapshots_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "category_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categorization_rules" ADD CONSTRAINT "categorization_rules_target_category_id_fkey" FOREIGN KEY ("target_category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_parent_transaction_id_fkey" FOREIGN KEY ("parent_transaction_id") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_recurring_series_id_fkey" FOREIGN KEY ("recurring_series_id") REFERENCES "recurring_series"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_tags" ADD CONSTRAINT "transaction_tags_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_tags" ADD CONSTRAINT "transaction_tags_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "tags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_enrichments" ADD CONSTRAINT "transaction_enrichments_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budget_allocations" ADD CONSTRAINT "budget_allocations_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_series" ADD CONSTRAINT "recurring_series_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_series" ADD CONSTRAINT "recurring_series_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_series" ADD CONSTRAINT "recurring_series_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_prices" ADD CONSTRAINT "security_prices_security_id_fkey" FOREIGN KEY ("security_id") REFERENCES "securities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_security_id_fkey" FOREIGN KEY ("security_id") REFERENCES "securities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_profiles" ADD CONSTRAINT "loan_profiles_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "archived_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "equity_grants" ADD CONSTRAINT "equity_grants_security_id_fkey" FOREIGN KEY ("security_id") REFERENCES "securities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "equity_vests" ADD CONSTRAINT "equity_vests_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "equity_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "archived_documents" ADD CONSTRAINT "archived_documents_supersedes_id_fkey" FOREIGN KEY ("supersedes_id") REFERENCES "archived_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "archived_documents" ADD CONSTRAINT "archived_documents_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_email_refs" ADD CONSTRAINT "finance_email_refs_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE SET NULL ON UPDATE CASCADE;


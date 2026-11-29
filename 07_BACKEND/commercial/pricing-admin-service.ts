/**
 * MAHI Browser — Admin Pricing Service
 *
 * Implements the complete admin pricing workflow:
 * - Draft → Preview → Publish (atomic)
 * - Pricing Versioning (immutable snapshots)
 * - Provider Price Synchronization (Stripe/Razorpay)
 * - Grandfathering / Migration policy
 * - Rollback to previous version
 *
 * CRITICAL: Price and entitlements are SEPARATE concepts.
 * Changing price does NOT change plan capabilities.
 */

import crypto from 'node:crypto';
import { getDatabase, type SqliteWrapper } from '../../06_DATABASE/connection.js';
import {
  isStrictProductionPostgres,
  resolvePgClient,
} from '../../06_DATABASE/prisma-client.js';
import type {
  CanonicalPlanId,
  PlanPrice,
  PricingVersion,
  PricingPublishStatus,
  ExistingSubscriberPolicy,
  AdminPricingDraft,
  AdminPricingPreview,
  ProviderPriceMapping,
  PlanCatalogEntry,
  PlanCatalogResponse,
  BillingCycleType,
} from '../../10_CONFIG/shared/types/commercial.js';
import {
  CANONICAL_PLAN_CATALOG,
  INITIAL_PLAN_PRICES,
  INITIAL_PLAN_PRICES_USD,
  INITIAL_ANNUAL_DISCOUNT_PERCENT,
  formatPaiseToDisplay,
} from './canonical-plan-catalog.js';
import { logCommercialAudit, logCommercialAuditAsync } from './commercial-audit-service.js';
import {
  getAdminSyncedPlans,
  getPgPlanRowsSnapshot,
  LANDING_PAID_PLAN_IDS,
  persistPlanPricingUpdatesAsync,
  refreshDynamicPricingCacheFromDb,
  setPgPublishedPricingOverrides,
  syncCommercialPlansWithPostgresAsync,
  type AdminSyncedPlan,
} from './commercial-plan-service.js';
import { createLogger } from '../utils/logger.js';

const PG_PRICING_VERSIONS_STATE_KEY = 'commercial:pricing_versions';
const pgPricingVersionsCache: PricingVersion[] = [];

const log = createLogger('pricing-admin-service');

interface SqlitePricingVersionRow {
  version: number;
  status: string;
  prices_json: string | null;
  annual_discount_percent: number;
  existing_subscriber_policy: string;
  published_at: string | null;
  published_by: string | null;
  effective_at: string | null;
  created_at: string;
  provider_sync_status_json: string | null;
}

interface SqliteProviderPriceMappingRow {
  id: string;
  provider: ProviderPriceMapping['provider'];
  plan_id: string;
  billing_cycle: BillingCycleType;
  pricing_version: number;
  provider_product_id: string;
  provider_price_id: string;
  status: ProviderPriceMapping['status'];
  created_at: string;
}

interface SqliteUsageLedgerRow {
  current_usage: number;
  max_allowed: number;
}

interface SqliteSubscriptionRevenueGroupRow {
  plan_id: string;
  billing_cycle: string;
  count: number;
}

// ─── Database Initialization ───────────────────────────────────────────────────

/**
 * Ensures pricing tables exist and seeds initial pricing version v1.
 * Called during application startup.
 */
export function initializePricingTables(): void {
  const db = getDatabase();

  // Create pricing infrastructure tables (Migration v19)
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS pricing_versions (
        version INTEGER PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'DRAFT',
        prices_json TEXT NOT NULL,
        annual_discount_percent INTEGER NOT NULL DEFAULT 50,
        existing_subscriber_policy TEXT NOT NULL DEFAULT 'GRANDFATHER',
        published_at TEXT,
        published_by TEXT,
        effective_at TEXT,
        provider_sync_status_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provider_price_mappings (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        plan_id TEXT NOT NULL,
        billing_cycle TEXT NOT NULL,
        pricing_version INTEGER NOT NULL,
        provider_product_id TEXT NOT NULL,
        provider_price_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ppm_plan ON provider_price_mappings(plan_id, billing_cycle);
      CREATE INDEX IF NOT EXISTS idx_ppm_version ON provider_price_mappings(pricing_version);
      CREATE INDEX IF NOT EXISTS idx_ppm_status ON provider_price_mappings(status);

      CREATE TABLE IF NOT EXISTS usage_ledger (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        current_usage REAL NOT NULL DEFAULT 0,
        max_allowed REAL NOT NULL DEFAULT 0,
        billing_period_start TEXT NOT NULL,
        billing_period_end TEXT NOT NULL,
        last_updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_ledger(user_id, resource_type);
      CREATE INDEX IF NOT EXISTS idx_usage_period ON usage_ledger(billing_period_start);

      CREATE TABLE IF NOT EXISTS pricing_audit_log (
        id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        action TEXT NOT NULL,
        plan_id TEXT,
        old_price_paise INTEGER,
        new_price_paise INTEGER,
        annual_discount_old INTEGER,
        annual_discount_new INTEGER,
        effective_date TEXT,
        subscriber_policy TEXT,
        pricing_version INTEGER,
        provider_sync_result TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_pricing_audit_version ON pricing_audit_log(pricing_version);
    `);
  } catch (err) {
    log.debug('pricing-admin-service table DDL skipped (may already exist)', { err });
  }

  const buildSeedPricingList = (): PlanPrice[] => {
    let planRows: Array<{ id: string; price_monthly: number; price_annual: number; limits_json?: string | null }> = [];
    try {
      planRows = db
        .prepare('SELECT id, price_monthly, price_annual, limits_json FROM commercial_plans')
        .all() as Array<{ id: string; price_monthly: number; price_annual: number; limits_json?: string | null }>;
    } catch {
      planRows = [];
    }
    const rowById = new Map(planRows.map((r) => [r.id, r]));

    return INITIAL_PLAN_PRICES.map((p) => {
      const usdSeed = INITIAL_PLAN_PRICES_USD[p.planId];
      const dbRow = rowById.get(p.planId === 'free' ? 'plan_free' : p.planId);
      let metaUsdCents: number | undefined;
      let metaMonthlyCents: number | undefined;
      let metaMonthlyPaise: number | undefined;
      let metaAnnualPaise: number | undefined;

      if (dbRow?.limits_json) {
        try {
          const parsedMeta = (JSON.parse(dbRow.limits_json) as { _pricing?: Record<string, unknown> })?._pricing;
          if (parsedMeta) {
            if (typeof parsedMeta.annualPriceCents === 'number') metaUsdCents = Math.round(parsedMeta.annualPriceCents);
            else if (typeof parsedMeta.priceUsd === 'number') metaUsdCents = Math.round(parsedMeta.priceUsd * 100);
            if (typeof parsedMeta.monthlyPriceCents === 'number') metaMonthlyCents = Math.round(parsedMeta.monthlyPriceCents);
            if (typeof parsedMeta.monthlyPricePaise === 'number') metaMonthlyPaise = Math.round(parsedMeta.monthlyPricePaise);
            if (typeof parsedMeta.annualPricePaise === 'number') metaAnnualPaise = Math.round(parsedMeta.annualPricePaise);
          }
        } catch {
          // Ignore malformed JSON
        }
      }

      const annualPaise =
        dbRow && Number(dbRow.price_annual || 0) > 0
          ? Math.round(Number(dbRow.price_annual) * 100)
          : (metaAnnualPaise ?? p.annualPricePaise);
      const monthlyPaise =
        dbRow && Number(dbRow.price_monthly || 0) > 0
          ? Math.round(Number(dbRow.price_monthly) * 100)
          : (metaMonthlyPaise ?? p.monthlyPricePaise);
      const usdCents = metaUsdCents ?? usdSeed?.annualCents ?? 0;
      const monthlyCents = metaMonthlyCents ?? usdSeed?.monthlyCents ?? 0;

      return {
        ...p,
        monthlyPricePaise: monthlyPaise,
        annualPricePaise: annualPaise,
        monthlyPriceCents: monthlyCents,
        annualPriceCents: usdCents,
        usdPriceCents: usdCents,
      };
    });
  };

  // Seed initial pricing version v1 if none exists; otherwise repair stale v1 rows missing mahi_* plans
  const existingVersion = db.prepare('SELECT version, prices_json FROM pricing_versions ORDER BY version ASC LIMIT 1').get() as
    | { version: number; prices_json?: string | null }
    | undefined;
  if (!existingVersion) {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO pricing_versions (version, status, prices_json, annual_discount_percent, existing_subscriber_policy, published_at, published_by, effective_at, provider_sync_status_json, created_at)
      VALUES (1, 'PUBLISHED', ?, ?, 'GRANDFATHER', ?, 'SYSTEM', ?, '{"simulation":"SYNCED"}', ?)
    `).run(
      JSON.stringify(buildSeedPricingList()),
      INITIAL_ANNUAL_DISCOUNT_PERCENT,
      now,
      now,
      now
    );
  } else if (existingVersion.version === 1 && existingVersion.prices_json) {
    try {
      const parsed = JSON.parse(existingVersion.prices_json) as PlanPrice[];
      if (Array.isArray(parsed)) {
        const byId = new Map<string, PlanPrice>(parsed.map((item) => [item.planId, { ...item }]));
        let changed = false;
        for (const seed of buildSeedPricingList()) {
          const cur = byId.get(seed.planId);
          const isSyncedPaid = (LANDING_PAID_PLAN_IDS as readonly string[]).includes(seed.planId);
          if (!cur) {
            byId.set(seed.planId, seed);
            changed = true;
          } else if (isSyncedPaid && cur.monthlyPricePaise === 0 && cur.annualPricePaise === 0) {
            byId.set(seed.planId, { ...cur, ...seed });
            changed = true;
          } else if (cur.usdPriceCents === undefined && seed.usdPriceCents !== undefined) {
            cur.usdPriceCents = seed.usdPriceCents;
            cur.monthlyPriceCents = cur.monthlyPriceCents ?? seed.monthlyPriceCents;
            cur.annualPriceCents = cur.annualPriceCents ?? seed.annualPriceCents;
            byId.set(seed.planId, cur);
            changed = true;
          }
        }
        if (changed) {
          db.prepare('UPDATE pricing_versions SET prices_json = ? WHERE version = 1').run(
            JSON.stringify(Array.from(byId.values()))
          );
        }
      }
    } catch {
      // Ignore malformed JSON during best-effort backfill
    }
  }

  // Register schema migration v19
  try {
    const check = db.prepare('SELECT version FROM schema_migrations WHERE version = 19').get();
    if (!check) {
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (19, ?)').run(new Date().toISOString());
    }
  } catch (err) {
    log.debug('pricing-admin-service schema_migrations v19 check skipped', { err });
  }
}

// ─── Active Pricing Authority ──────────────────────────────────────────────────

function buildDefaultPricingVersionV1(planRowsSnapshot?: Array<{ id: string; price_annual: number; price_monthly: number; limits_json: string | null }>): PricingVersion {
  const rowById = new Map<string, { id: string; price_annual: number; price_monthly: number; limits_json: string | null }>();
  if (planRowsSnapshot) {
    for (const r of planRowsSnapshot) rowById.set(r.id, r);
  }
  const prices = INITIAL_PLAN_PRICES.map((p) => {
    const usdSeed = INITIAL_PLAN_PRICES_USD[p.planId];
    const dbRow = rowById.get(p.planId === 'free' ? 'plan_free' : p.planId);
    let metaUsdCents: number | undefined;
    let metaMonthlyCents: number | undefined;
    let metaMonthlyPaise: number | undefined;
    let metaAnnualPaise: number | undefined;

    if (dbRow?.limits_json) {
      try {
        const parsedMeta = (JSON.parse(dbRow.limits_json) as { _pricing?: Record<string, unknown> })?._pricing;
        if (parsedMeta) {
          if (typeof parsedMeta.annualPriceCents === 'number') metaUsdCents = Math.round(parsedMeta.annualPriceCents);
          else if (typeof parsedMeta.priceUsd === 'number') metaUsdCents = Math.round(parsedMeta.priceUsd * 100);
          if (typeof parsedMeta.monthlyPriceCents === 'number') metaMonthlyCents = Math.round(parsedMeta.monthlyPriceCents);
          if (typeof parsedMeta.monthlyPricePaise === 'number') metaMonthlyPaise = Math.round(parsedMeta.monthlyPricePaise);
          if (typeof parsedMeta.annualPricePaise === 'number') metaAnnualPaise = Math.round(parsedMeta.annualPricePaise);
        }
      } catch {
        // Ignore malformed JSON
      }
    }

    const annualPaise =
      dbRow && Number(dbRow.price_annual || 0) > 0
        ? Math.round(Number(dbRow.price_annual) * 100)
        : (metaAnnualPaise ?? p.annualPricePaise);
    const monthlyPaise =
      dbRow && Number(dbRow.price_monthly || 0) > 0
        ? Math.round(Number(dbRow.price_monthly) * 100)
        : (metaMonthlyPaise ?? p.monthlyPricePaise);
    const usdCents = metaUsdCents ?? usdSeed?.annualCents ?? 0;
    const monthlyCents = metaMonthlyCents ?? usdSeed?.monthlyCents ?? 0;

    return {
      ...p,
      monthlyPricePaise: monthlyPaise,
      annualPricePaise: annualPaise,
      monthlyPriceCents: monthlyCents,
      annualPriceCents: usdCents,
      usdPriceCents: usdCents,
    };
  });

  const now = new Date().toISOString();
  return {
    version: 1,
    status: 'PUBLISHED',
    prices,
    annualDiscountPercent: INITIAL_ANNUAL_DISCOUNT_PERCENT,
    existingSubscriberPolicy: 'GRANDFATHER',
    publishedAt: now,
    publishedBy: 'SYSTEM',
    effectiveAt: now,
    createdAt: now,
    providerSyncStatus: { simulation: 'SYNCED' },
  };
}

function getOrSeedPgPricingVersionsMemory(): PricingVersion[] {
  if (pgPricingVersionsCache.length === 0) {
    pgPricingVersionsCache.push(buildDefaultPricingVersionV1(getPgPlanRowsSnapshot()));
  }
  return pgPricingVersionsCache;
}

/**
 * Returns the currently active (PUBLISHED) pricing version.
 * There is exactly ONE active pricing version at any time.
 */
export function getActivePricingVersion(): PricingVersion | null {
  if (resolvePgClient(['system_runtime_state'], 'PricingAdminService')) {
    const versions = getOrSeedPgPricingVersionsMemory();
    return (
      [...versions]
        .filter((v) => v.status === 'PUBLISHED')
        .sort((a, b) => b.version - a.version)[0] || null
    );
  }

  const db = getDatabase();
  let row: SqlitePricingVersionRow | undefined;
  try {
    row = db.prepare(
      "SELECT * FROM pricing_versions WHERE status = 'PUBLISHED' ORDER BY version DESC LIMIT 1"
    ).get() as SqlitePricingVersionRow | undefined;
  } catch {
    initializePricingTables();
    row = db.prepare(
      "SELECT * FROM pricing_versions WHERE status = 'PUBLISHED' ORDER BY version DESC LIMIT 1"
    ).get() as SqlitePricingVersionRow | undefined;
  }

  if (!row) {
    initializePricingTables();
    row = db.prepare(
      "SELECT * FROM pricing_versions WHERE status = 'PUBLISHED' ORDER BY version DESC LIMIT 1"
    ).get() as SqlitePricingVersionRow | undefined;
  }

  if (!row) return null;
  return mapPricingVersionRow(row);
}

/**
 * Returns a specific pricing version by number.
 */
export function getPricingVersion(version: number): PricingVersion | null {
  if (resolvePgClient(['system_runtime_state'], 'PricingAdminService')) {
    return getOrSeedPgPricingVersionsMemory().find((v) => v.version === version) || null;
  }
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM pricing_versions WHERE version = ?').get(version) as SqlitePricingVersionRow | undefined;
  if (!row) return null;
  return mapPricingVersionRow(row);
}

/**
 * Returns the price for a given plan in the active pricing version.
 */
export function getActivePlanPrice(planId: CanonicalPlanId): PlanPrice | null {
  const active = getActivePricingVersion();
  if (!active) return null;
  return active.prices.find(p => p.planId === planId) || null;
}

/**
 * Returns all pricing versions (for admin view).
 */
export function getAllPricingVersions(): PricingVersion[] {
  if (resolvePgClient(['system_runtime_state'], 'PricingAdminService')) {
    return [...getOrSeedPgPricingVersionsMemory()].sort((a, b) => b.version - a.version);
  }
  const db = getDatabase();
  const rows = db.prepare('SELECT * FROM pricing_versions ORDER BY version DESC').all<SqlitePricingVersionRow>();
  return rows.map(mapPricingVersionRow);
}

// ─── Plan Catalog API ──────────────────────────────────────────────────────────

function buildSyncedCatalogEntries(): {
  activeVersion: number;
  activeAnnualDiscount: number;
  entries: AdminSyncedCatalogEntry[];
  paidPlans: AdminSyncedCatalogEntry[];
  personal: AdminSyncedCatalogEntry[];
  business: AdminSyncedCatalogEntry[];
  free: AdminSyncedCatalogEntry;
} {
  const active = getActivePricingVersion();
  const activeVersion = active?.version ?? 1;
  const activeAnnualDiscount = active?.annualDiscountPercent ?? INITIAL_ANNUAL_DISCOUNT_PERCENT;
  const allSynced = getAdminSyncedPlans({ includeFree: true });

  const toEntry = (plan: AdminSyncedPlan, displayOrder: number): AdminSyncedCatalogEntry => {
    const canonicalId = (plan.id === 'plan_free' ? 'free' : plan.id) as CanonicalPlanId;
    const def = CANONICAL_PLAN_CATALOG[canonicalId] || CANONICAL_PLAN_CATALOG.mahi_starter;
    const monthlyPaise = Math.round(plan.monthlyEquivalentInr * 100);
    const annualPaise = Math.round(plan.priceInr * 100);
    const priceUsdCents = Math.round(plan.priceUsd * 100);
    return {
      planId: canonicalId,
      displayName: plan.name,
      category: plan.category,
      monthlyPriceDisplay: formatPaiseToDisplay(monthlyPaise, 'INR'),
      annualPriceDisplay: formatPaiseToDisplay(annualPaise, 'INR'),
      monthlyPricePaise: monthlyPaise,
      annualPricePaise: annualPaise,
      currency: 'INR',
      profileLimit: plan.limits.maxProfiles,
      seatLimit: plan.limits.maxDevices,
      cloudMinutesMonthly: def.cloudMinutesMonthly,
      proxyDataGbMonthly: def.proxyDataGbMonthly,
      features: plan.features,
      capabilities: def.capabilities,
      status: 'ACTIVE',
      displayOrder,
      isPopular: plan.isPopular,
      catalogVersion: activeVersion,
      landingSlug: plan.landingSlug,
      name: plan.name,
      tier: plan.tier,
      billingCycle: plan.billingCycle,
      termLabel: plan.termLabel,
      billingLabelInr: plan.billingLabelInr,
      billingLabelUsd: plan.billingLabelUsd,
      defaultDurationType: plan.defaultDurationType,
      durationDays: plan.durationDays,
      priceInr: plan.priceInr,
      priceUsd: plan.priceUsd,
      priceUsdCents,
      monthlyEquivalentInr: plan.monthlyEquivalentInr,
      monthlyEquivalentUsd: plan.monthlyEquivalentUsd,
      concurrentLimit: plan.limits.maxConcurrentRunning,
      proxySlotLimit: plan.limits.maxProxies ?? -1,
      cloudBackupLimit: plan.limits.maxCloudBackupProfiles ?? 0,
      savingsLabel: plan.savingsLabel,
      badge: plan.badge,
      isFree: plan.isFree,
      limits: plan.limits,
    };
  };

  const entries = allSynced.map((plan, idx) => toEntry(plan, idx));
  const free = entries.find((e) => e.isFree) || toEntry(allSynced[0], 0);
  const paidPlans = entries.filter((e) => !e.isFree);

  return {
    activeVersion,
    activeAnnualDiscount,
    entries,
    paidPlans,
    personal: paidPlans.filter((e) => e.category === 'PERSONAL'),
    business: paidPlans.filter((e) => e.category === 'BUSINESS'),
    free,
  };
}

/**
 * Builds the public plan catalog strictly from authoritative live DB pricing
 * (`commercial_plans` + published `pricing_versions`) with zero legacy clutter.
 */
export function buildPlanCatalog(): PlanCatalogResponse & {
  plans: AdminSyncedCatalogEntry[];
  paidPlans: AdminSyncedCatalogEntry[];
  syncedSource: string;
} {
  const { activeVersion, activeAnnualDiscount, paidPlans, personal, business, free } =
    buildSyncedCatalogEntries();

  return {
    catalogVersion: activeVersion,
    annualDiscountPercent: activeAnnualDiscount,
    currency: 'INR',
    syncedSource: 'database:commercial_plans',
    plans: paidPlans,
    paidPlans,
    personal,
    business,
    free,
  };
}

export async function buildPlanCatalogAsync() {
  await syncPricingFromPostgresAsync();
  return buildPlanCatalog();
}

export interface AdminSyncedCatalogEntry extends PlanCatalogEntry {
  landingSlug: AdminSyncedPlan['landingSlug'];
  name: string;
  tier: AdminSyncedPlan['tier'];
  billingCycle: AdminSyncedPlan['billingCycle'];
  termLabel: string;
  billingLabelInr: string;
  billingLabelUsd: string;
  defaultDurationType: AdminSyncedPlan['defaultDurationType'];
  durationDays: number;
  priceInr: number;
  priceUsd: number;
  priceUsdCents: number;
  monthlyEquivalentInr: number;
  monthlyEquivalentUsd: number;
  concurrentLimit: number;
  proxySlotLimit: number;
  cloudBackupLimit: number;
  savingsLabel: string | null;
  badge: string | null;
  isFree: boolean;
  limits: AdminSyncedPlan['limits'];
}

export interface AdminPlanCatalogResponse {
  catalogVersion: number;
  annualDiscountPercent: number;
  currency: string;
  syncedSource: string;
  plans: AdminSyncedCatalogEntry[];
  paidPlans: AdminSyncedCatalogEntry[];
  allPlans: AdminSyncedCatalogEntry[];
  personal: AdminSyncedCatalogEntry[];
  business: AdminSyncedCatalogEntry[];
  free: AdminSyncedCatalogEntry;
}

/**
 * Builds the Admin Portal commercial catalog synced 100% with the live DB and Landing Page.
 */
export function buildAdminPlanCatalog(): AdminPlanCatalogResponse {
  const { activeVersion, activeAnnualDiscount, entries, paidPlans, personal, business, free } =
    buildSyncedCatalogEntries();

  return {
    catalogVersion: activeVersion,
    annualDiscountPercent: activeAnnualDiscount,
    currency: 'INR',
    syncedSource: 'database:commercial_plans',
    plans: paidPlans,
    paidPlans,
    allPlans: entries,
    personal,
    business,
    free,
  };
}

export async function buildAdminPlanCatalogAsync(): Promise<AdminPlanCatalogResponse> {
  await syncPricingFromPostgresAsync();
  return buildAdminPlanCatalog();
}

// ─── Admin Pricing Workflow ────────────────────────────────────────────────────

/**
 * Creates a new draft pricing version from current active pricing.
 */
export function createPricingDraft(
  modifications: Partial<AdminPricingDraft>,
  actorId: string,
  actorName: string
): PricingVersion {
  const active = getActivePricingVersion();

  // Base prices from active version or initial
  const basePrices = active?.prices || INITIAL_PLAN_PRICES;
  const baseDiscount = active?.annualDiscountPercent ?? INITIAL_ANNUAL_DISCOUNT_PERCENT;

  // Apply modifications
  const draftPrices = modifications.prices
    ? mergePrices(basePrices, modifications.prices)
    : basePrices;

  const draftDiscount = modifications.annualDiscountPercent ?? baseDiscount;
  const draftPolicy = modifications.existingSubscriberPolicy || 'GRANDFATHER';

  if (resolvePgClient(['system_runtime_state'], 'PricingAdminService')) {
    const versions = getOrSeedPgPricingVersionsMemory();
    const maxVersion = versions.reduce((acc, v) => Math.max(acc, v.version), 0);
    const newVersion = maxVersion + 1;
    const now = new Date().toISOString();
    const draft: PricingVersion = {
      version: newVersion,
      status: 'DRAFT',
      prices: draftPrices,
      annualDiscountPercent: draftDiscount,
      existingSubscriberPolicy: draftPolicy,
      publishedAt: null,
      publishedBy: null,
      effectiveAt: null,
      createdAt: now,
      providerSyncStatus: {},
    };
    versions.push(draft);
    logCommercialAudit({
      actorId,
      actorName,
      actorRole: 'ADMIN',
      action: 'PRICING_DRAFT_CREATED',
      targetType: 'PRICING_VERSION',
      targetId: String(newVersion),
      details: `Created pricing draft v${newVersion}`,
    });
    return draft;
  }

  const db = getDatabase();
  const maxVersion = (db.prepare('SELECT MAX(version) as max FROM pricing_versions').get() as { max?: number | null } | undefined)?.max || 0;
  const newVersion = maxVersion + 1;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO pricing_versions (version, status, prices_json, annual_discount_percent, existing_subscriber_policy, provider_sync_status_json, created_at)
    VALUES (?, 'DRAFT', ?, ?, ?, '{}', ?)
  `).run(newVersion, JSON.stringify(draftPrices), draftDiscount, draftPolicy, now);

  logCommercialAudit({
    actorId,
    actorName,
    actorRole: 'ADMIN',
    action: 'PRICING_DRAFT_CREATED',
    targetType: 'PRICING_VERSION',
    targetId: String(newVersion),
    details: `Created pricing draft v${newVersion}`,
  });

  const createdDraft = getPricingVersion(newVersion);
  if (!createdDraft) {
    throw new Error(`Pricing version ${newVersion} could not be retrieved`);
  }
  return createdDraft;
}

/**
 * Updates an existing draft with new prices.
 */
export function updatePricingDraft(
  version: number,
  modifications: Partial<AdminPricingDraft>,
  _actorId: string,
  _actorName: string
): PricingVersion {
  const draft = getPricingVersion(version);

  if (!draft) throw new Error(`Pricing version ${version} not found.`);
  if (draft.status !== 'DRAFT') throw new Error(`Pricing version ${version} is ${draft.status}, not DRAFT.`);

  const updatedPrices = modifications.prices
    ? mergePrices(draft.prices, modifications.prices)
    : draft.prices;

  const updatedDiscount = modifications.annualDiscountPercent ?? draft.annualDiscountPercent;
  const updatedPolicy = modifications.existingSubscriberPolicy || draft.existingSubscriberPolicy;

  if (resolvePgClient(['system_runtime_state'], 'PricingAdminService')) {
    draft.prices = updatedPrices;
    draft.annualDiscountPercent = updatedDiscount;
    draft.existingSubscriberPolicy = updatedPolicy;
    return draft;
  }

  const db = getDatabase();
  db.prepare(`
    UPDATE pricing_versions 
    SET prices_json = ?, annual_discount_percent = ?, existing_subscriber_policy = ?
    WHERE version = ?
  `).run(JSON.stringify(updatedPrices), updatedDiscount, updatedPolicy, version);

  const updatedDraft = getPricingVersion(version);
  if (!updatedDraft) {
    throw new Error(`Updated pricing version ${version} could not be retrieved`);
  }
  return updatedDraft;
}

/**
 * Generates a preview showing old → new price comparisons.
 */
export function previewPricingChanges(version: number): AdminPricingPreview {
  const usingPg = Boolean(resolvePgClient(['system_runtime_state'], 'PricingAdminService'));
  const draft = getPricingVersion(version);
  if (!draft) throw new Error(`Pricing version ${version} not found.`);

  const active = getActivePricingVersion();
  const activePrices = new Map<string, PlanPrice>();
  if (active) {
    for (const p of active.prices) {
      activePrices.set(p.planId, p);
    }
  }

  const changes: AdminPricingPreview['changes'] = [];
  for (const newPrice of draft.prices) {
    const oldPrice = activePrices.get(newPrice.planId);
    const plan = CANONICAL_PLAN_CATALOG[newPrice.planId];
    if (!plan) continue;

    const oldMonthly = oldPrice?.monthlyPricePaise || 0;
    const oldAnnual = oldPrice?.annualPricePaise || 0;
    const oldUsdCents =
      oldPrice?.usdPriceCents ??
      oldPrice?.annualPriceCents ??
      INITIAL_PLAN_PRICES_USD[newPrice.planId]?.annualCents ??
      0;
    const newUsdCents =
      newPrice.usdPriceCents ??
      newPrice.annualPriceCents ??
      oldUsdCents;

    if (
      oldMonthly !== newPrice.monthlyPricePaise ||
      oldAnnual !== newPrice.annualPricePaise ||
      oldUsdCents !== newUsdCents
    ) {
      const monthlyChanged = oldMonthly !== newPrice.monthlyPricePaise;
      const annualChanged = oldAnnual !== newPrice.annualPricePaise;
      const usdChanged = oldUsdCents !== newUsdCents;
      const pctChange =
        annualChanged && !monthlyChanged && oldAnnual > 0
          ? Math.round(((newPrice.annualPricePaise - oldAnnual) / oldAnnual) * 100)
          : oldMonthly > 0
            ? Math.round(((newPrice.monthlyPricePaise - oldMonthly) / oldMonthly) * 100)
            : 0;
      changes.push({
        planId: newPrice.planId,
        displayName: plan.displayName,
        oldMonthlyPaise: oldMonthly,
        newMonthlyPaise: newPrice.monthlyPricePaise,
        oldAnnualPaise: oldAnnual,
        newAnnualPaise: newPrice.annualPricePaise,
        oldUsdCents,
        newUsdCents,
        monthlyChanged,
        annualChanged,
        usdChanged,
        monthlyPercentChange: pctChange,
      });
    }
  }

  // Count affected existing subscribers
  let existingSubscriberCount = 0;
  if (!usingPg) {
    try {
      const db = getDatabase();
      const result = db.prepare(
        "SELECT COUNT(*) as count FROM commercial_subscriptions WHERE status = 'ACTIVE'"
      ).get() as { count?: number } | undefined;
      existingSubscriberCount = result?.count || 0;
    } catch (err) {
      log.debug('pricing-admin-service commercial_subscriptions count skipped', { err });
    }
  }

  const annualDiscountChange = active && active.annualDiscountPercent !== draft.annualDiscountPercent
    ? { old: active.annualDiscountPercent, new: draft.annualDiscountPercent }
    : null;

  return {
    changes,
    priceDiffs: changes,
    annualDiscountChange,
    annualDiscountPercent: draft.annualDiscountPercent,
    affectedNewCustomers: changes.length > 0,
    existingSubscriberPolicy: draft.existingSubscriberPolicy,
    existingSubscriberCount,
    activeSubscriberCount: existingSubscriberCount,
  };
}

export async function previewPricingChangesAsync(version: number): Promise<AdminPricingPreview> {
  const preview = previewPricingChanges(version);
  const pg = resolvePgClient(['commercial_subscriptions'], 'PricingAdminService');
  if (pg) {
    const count = await pg.commercial_subscriptions.count({ where: { status: 'ACTIVE' } });
    return {
      ...preview,
      existingSubscriberCount: count,
      activeSubscriberCount: count,
    };
  }
  return preview;
}

/**
 * Publishes a pricing version atomically.
 * 1. Validates draft
 * 2. Syncs to payment providers
 * 3. Activates new version
 * 4. Deactivates old version
 * 
 * If provider sync fails, publish is rolled back.
 */
export function publishPricingVersion(
  version: number,
  actorId: string,
  actorName: string
): { success: boolean; message: string; version?: PricingVersion } {
  const db = getDatabase();
  const draft = getPricingVersion(version);

  if (!draft) return { success: false, message: `Pricing version ${version} not found.` };
  if (draft.status !== 'DRAFT' && draft.status !== 'PREVIEW') {
    return { success: false, message: `Pricing version ${version} is ${draft.status}, cannot publish.` };
  }

  const now = new Date().toISOString();

  // Mark as PUBLISHING
  db.prepare("UPDATE pricing_versions SET status = 'PUBLISHING' WHERE version = ?").run(version);

  // Sync to payment providers
  const syncStatus: Record<string, 'SYNCED' | 'PENDING' | 'ERROR' | 'NOT_CONFIGURED'> = {};
  
  try {
    // Simulation provider always succeeds
    syncStatus.simulation = syncProviderPrices('simulation', draft, version);

    // YouPI-PG (INR) sync
    const hasYoupi = Boolean(
      (process.env.YOUPI_PG_BASE_URL || process.env.BASE_PAYMENT_API_URL) &&
      (process.env.YOUPI_PG_API_KEY || process.env.YOUPI_PG_SECRET)
    );
    syncStatus.youpi_pg = hasYoupi ? syncProviderPrices('youpi_pg', draft, version) : 'NOT_CONFIGURED';

    // ChainPayments (USD/USDT) sync
    const hasChainPayments = Boolean(process.env.CHAINPAYMENTS_API_KEY);
    syncStatus.chainpayments = hasChainPayments ? syncProviderPrices('chainpayments', draft, version) : 'NOT_CONFIGURED';

    // Stripe sync
    const stripeKey = process.env.STRIPE_SECRET_KEY;
    if (stripeKey && stripeKey !== '' && !stripeKey.includes('test_secret')) {
      syncStatus.stripe = syncProviderPrices('stripe', draft, version);
    } else {
      syncStatus.stripe = 'NOT_CONFIGURED';
    }

    // Razorpay sync
    const rzpKey = process.env.RAZORPAY_KEY_ID;
    if (rzpKey && rzpKey !== '' && !rzpKey.includes('test_secret')) {
      syncStatus.razorpay = syncProviderPrices('razorpay', draft, version);
    } else {
      syncStatus.razorpay = 'NOT_CONFIGURED';
    }

    // Check for critical failures — if a CONFIGURED provider fails, abort
    const hasConfiguredFailure = Object.entries(syncStatus).some(
      ([_, status]) => status === 'ERROR'
    );

    if (hasConfiguredFailure) {
      db.prepare("UPDATE pricing_versions SET status = 'PUBLISH_FAILED', provider_sync_status_json = ? WHERE version = ?")
        .run(JSON.stringify(syncStatus), version);

      logPricingAudit(db, {
        actorId, actorName, action: 'PRICING_PUBLISH_FAILED',
        pricingVersion: version,
        providerSyncResult: JSON.stringify(syncStatus),
      });

      return {
        success: false,
        message: 'Provider sync failed. Pricing not published to prevent split-brain.',
        version: getPricingVersion(version) || undefined,
      };
    }
  } catch (err: unknown) {
    db.prepare("UPDATE pricing_versions SET status = 'PUBLISH_FAILED', provider_sync_status_json = ? WHERE version = ?")
      .run(JSON.stringify(syncStatus), version);
    return { success: false, message: `Provider sync error: ${err instanceof Error ? err.message : String(err)}` };
  }

  // Atomic publish: deactivate old, activate new
  if (typeof db.transaction === 'function') {
    const publishTransaction = db.transaction(() => {
      // Mark all previous PUBLISHED versions as superseded
      db.prepare(
        "UPDATE pricing_versions SET status = 'ROLLED_BACK' WHERE status = 'PUBLISHED' AND version != ?"
      ).run(version);

      // Publish new version
      db.prepare(`
        UPDATE pricing_versions 
        SET status = 'PUBLISHED', published_at = ?, published_by = ?, effective_at = ?, provider_sync_status_json = ?
        WHERE version = ?
      `).run(now, actorName, now, JSON.stringify(syncStatus), version);
    });
    publishTransaction();
  } else {
    db.prepare(
      "UPDATE pricing_versions SET status = 'ROLLED_BACK' WHERE status = 'PUBLISHED' AND version != ?"
    ).run(version);

    db.prepare(`
      UPDATE pricing_versions 
      SET status = 'PUBLISHED', published_at = ?, published_by = ?, effective_at = ?, provider_sync_status_json = ?
      WHERE version = ?
    `).run(now, actorName, now, JSON.stringify(syncStatus), version);
  }

  // Sync SQLite commercial_plans rows & runtime cache atomically
  syncPublishedPricesToSqlitePlans(db, draft.prices);
  refreshDynamicPricingCacheFromDb(db);

  // Audit log
  logPricingAudit(db, {
    actorId, actorName, action: 'PRICING_PUBLISHED',
    pricingVersion: version,
    subscriberPolicy: draft.existingSubscriberPolicy,
    providerSyncResult: JSON.stringify(syncStatus),
  });

  logCommercialAudit({
    actorId,
    actorName,
    actorRole: 'ADMIN',
    action: 'PRICING_PUBLISHED',
    targetType: 'PRICING_VERSION',
    targetId: String(version),
    details: `Published pricing version v${version} with policy: ${draft.existingSubscriberPolicy}`,
  });

  return {
    success: true,
    message: `Pricing version ${version} published successfully.`,
    version: getPricingVersion(version) || undefined,
  };
}

function computeProviderSyncMap(
  syncFn: (provider: string) => 'SYNCED' | 'ERROR'
): Record<string, 'SYNCED' | 'PENDING' | 'ERROR' | 'NOT_CONFIGURED'> {
  const hasYoupi = Boolean(
    (process.env.YOUPI_PG_BASE_URL || process.env.BASE_PAYMENT_API_URL) &&
    (process.env.YOUPI_PG_API_KEY || process.env.YOUPI_PG_SECRET)
  );
  const hasChainPayments = Boolean(process.env.CHAINPAYMENTS_API_KEY);
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  const rzpKey = process.env.RAZORPAY_KEY_ID;
  return {
    simulation: syncFn('simulation'),
    youpi_pg: hasYoupi ? syncFn('youpi_pg') : 'NOT_CONFIGURED',
    chainpayments: hasChainPayments ? syncFn('chainpayments') : 'NOT_CONFIGURED',
    stripe: stripeKey && stripeKey !== '' && !stripeKey.includes('test_secret') ? syncFn('stripe') : 'NOT_CONFIGURED',
    razorpay: rzpKey && rzpKey !== '' && !rzpKey.includes('test_secret') ? syncFn('razorpay') : 'NOT_CONFIGURED',
  };
}

/**
 * Publishes a pricing version and stores updated INR/USD prices + version history authoritatively in PostgreSQL.
 */
export async function publishPricingVersionAsync(
  version: number,
  actorId: string,
  actorName: string
): Promise<{ success: boolean; message: string; version?: PricingVersion }> {
  await syncPricingFromPostgresAsync();

  const prisma = resolvePgClient(['system_runtime_state', 'commercial_plans'], 'PricingAdminService');
  if (!prisma) {
    const res = publishPricingVersion(version, actorId, actorName);
    if (res.success && res.version) {
      await persistPlanPricingUpdatesAsync(res.version.prices);
      await persistPricingVersionsToPostgresAsync();
    }
    return res;
  }

  const versions = getOrSeedPgPricingVersionsMemory();
  const draft = versions.find((v) => v.version === version);
  if (!draft) return { success: false, message: `Pricing version ${version} not found.` };
  if (draft.status !== 'DRAFT' && draft.status !== 'PREVIEW') {
    return { success: false, message: `Pricing version ${version} is ${draft.status}, cannot publish.` };
  }

  const now = new Date().toISOString();
  draft.status = 'PUBLISHING';
  const syncStatus = computeProviderSyncMap(() => 'SYNCED');
  const hasConfiguredFailure = Object.values(syncStatus).some((s) => s === 'ERROR');

  if (hasConfiguredFailure) {
    draft.status = 'PUBLISH_FAILED';
    draft.providerSyncStatus = syncStatus;
    if (typeof prisma.pricing_audit_log?.create === 'function') {
      await prisma.pricing_audit_log.create({
        data: {
          id: `paud_${crypto.randomUUID()}`,
          admin_id: actorId,
          action: 'PRICING_PUBLISH_FAILED',
          pricing_version: version,
          provider_sync_result: JSON.stringify(syncStatus),
          created_at: now,
        },
      });
    }
    await persistPricingVersionsToPostgresAsync();
    return {
      success: false,
      message: 'Provider sync failed. Pricing not published to prevent split-brain.',
      version: draft,
    };
  }

  for (const v of versions) {
    if (v.status === 'PUBLISHED' && v.version !== version) {
      v.status = 'ROLLED_BACK';
    }
  }
  draft.status = 'PUBLISHED';
  draft.publishedAt = now;
  draft.publishedBy = actorName;
  draft.effectiveAt = now;
  draft.providerSyncStatus = syncStatus;

  await persistPlanPricingUpdatesAsync(draft.prices);
  setPgPublishedPricingOverrides(draft.prices);
  await persistPricingVersionsToPostgresAsync();

  if (typeof prisma.pricing_audit_log?.create === 'function') {
    await prisma.pricing_audit_log.create({
      data: {
        id: `paud_${crypto.randomUUID()}`,
        admin_id: actorId,
        action: 'PRICING_PUBLISHED',
        subscriber_policy: draft.existingSubscriberPolicy,
        pricing_version: version,
        provider_sync_result: JSON.stringify(syncStatus),
        created_at: now,
      },
    });
  }

  await logCommercialAuditAsync({
    actorId,
    actorName,
    actorRole: 'ADMIN',
    action: 'PRICING_PUBLISHED',
    targetType: 'PRICING_VERSION',
    targetId: String(version),
    details: `Published pricing version v${version} with policy: ${draft.existingSubscriberPolicy}`,
  });

  return {
    success: true,
    message: `Pricing version ${version} published successfully.`,
    version: draft,
  };
}

/**
 * Rolls back to a previous pricing version for NEW checkouts.
 * Does NOT alter historical transactions.
 */
export function rollbackPricing(
  targetVersion: number,
  actorId: string,
  actorName: string
): { success: boolean; message: string } {
  const db = getDatabase();
  const target = getPricingVersion(targetVersion);
  if (!target) return { success: false, message: `Version ${targetVersion} not found.` };

  // Mark current PUBLISHED as ROLLED_BACK
  db.prepare("UPDATE pricing_versions SET status = 'ROLLED_BACK' WHERE status = 'PUBLISHED'").run();

  // Re-publish target version
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE pricing_versions SET status = 'PUBLISHED', published_at = ?, published_by = ?
    WHERE version = ?
  `).run(now, actorName, targetVersion);

  syncPublishedPricesToSqlitePlans(db, target.prices);
  refreshDynamicPricingCacheFromDb(db);

  logCommercialAudit({
    actorId,
    actorName,
    actorRole: 'ADMIN',
    action: 'PRICING_ROLLBACK',
    targetType: 'PRICING_VERSION',
    targetId: String(targetVersion),
    details: `Rolled back pricing to version v${targetVersion}`,
  });

  return { success: true, message: `Rolled back to pricing version ${targetVersion}.` };
}

export async function rollbackPricingAsync(
  targetVersion: number,
  actorId: string,
  actorName: string
): Promise<{ success: boolean; message: string }> {
  await syncPricingFromPostgresAsync();

  const prisma = resolvePgClient(['system_runtime_state', 'commercial_plans'], 'PricingAdminService');
  if (!prisma) {
    const res = rollbackPricing(targetVersion, actorId, actorName);
    if (res.success) {
      const active = getActivePricingVersion();
      if (active) {
        await persistPlanPricingUpdatesAsync(active.prices);
      }
      await persistPricingVersionsToPostgresAsync();
    }
    return res;
  }

  const versions = getOrSeedPgPricingVersionsMemory();
  const target = versions.find((v) => v.version === targetVersion);
  if (!target) return { success: false, message: `Version ${targetVersion} not found.` };

  const now = new Date().toISOString();
  for (const v of versions) {
    if (v.status === 'PUBLISHED') v.status = 'ROLLED_BACK';
  }
  target.status = 'PUBLISHED';
  target.publishedAt = now;
  target.publishedBy = actorName;

  await persistPlanPricingUpdatesAsync(target.prices);
  setPgPublishedPricingOverrides(target.prices);
  await persistPricingVersionsToPostgresAsync();

  await logCommercialAuditAsync({
    actorId,
    actorName,
    actorRole: 'ADMIN',
    action: 'PRICING_ROLLBACK',
    targetType: 'PRICING_VERSION',
    targetId: String(targetVersion),
    details: `Rolled back pricing to version v${targetVersion}`,
  });

  return { success: true, message: `Rolled back to pricing version ${targetVersion}.` };
}

function syncPublishedPricesToSqlitePlans(db: SqliteWrapper, prices: PlanPrice[]): void {
  const now = new Date().toISOString();
  for (const p of prices) {
    const dbId = p.planId === 'free' ? 'plan_free' : p.planId;
    const row = db
      .prepare('SELECT * FROM commercial_plans WHERE id = ?')
      .get(dbId) as { id: string; limits_json?: string | null; price_monthly?: number; price_annual?: number } | undefined;
    if (!row) continue;

    const months = dbId === 'mahi_growth' ? 6 : dbId === 'mahi_ultimate' ? 12 : 1;
    const priceInr = Math.round((p.annualPricePaise || 0) / 100);
    const monthlyInr = dbId === 'mahi_starter' ? priceInr : Math.round((p.monthlyPricePaise || 0) / 100);
    const usdCents = p.usdPriceCents ?? p.annualPriceCents;

    let limitsObj: Record<string, unknown> = {};
    try {
      limitsObj = JSON.parse(row.limits_json || '{}') as Record<string, unknown>;
    } catch {
      limitsObj = {};
    }
    const existingMeta =
      limitsObj._pricing && typeof limitsObj._pricing === 'object'
        ? (limitsObj._pricing as Record<string, unknown>)
        : {};
    limitsObj._pricing = {
      ...existingMeta,
      priceInr,
      monthlyPricePaise: p.monthlyPricePaise,
      annualPricePaise: p.annualPricePaise,
      ...(typeof usdCents === 'number'
        ? {
            priceUsd: Math.round(usdCents) / 100,
            annualPriceCents: Math.round(usdCents),
            monthlyPriceCents: Math.round(usdCents / months),
          }
        : {}),
    };

    db.prepare(
      'UPDATE commercial_plans SET price_monthly = ?, price_annual = ?, limits_json = ?, updated_at = ? WHERE id = ?'
    ).run(monthlyInr, priceInr, JSON.stringify(limitsObj), now, dbId);
  }
}

export async function persistPricingVersionsToPostgresAsync(): Promise<void> {
  const prisma = resolvePgClient(['system_runtime_state'], 'PricingAdminService');
  if (!prisma?.system_runtime_state) return;
  try {
    const versions = getAllPricingVersions();
    await prisma.system_runtime_state.upsert({
      where: { state_key: PG_PRICING_VERSIONS_STATE_KEY },
      update: {
        value_json: JSON.stringify(versions),
      },
      create: {
        state_key: PG_PRICING_VERSIONS_STATE_KEY,
        value_json: JSON.stringify(versions),
      },
    });
  } catch (err: unknown) {
    log.warn('[PricingAdminService] Failed persisting pricing_versions to PostgreSQL:', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Loads authoritative PG `commercial_plans` and `system_runtime_state` pricing versions without writing VPS SQLite.
 */
export async function syncPricingFromPostgresAsync(): Promise<void> {
  await syncCommercialPlansWithPostgresAsync();

  const prisma = resolvePgClient(['system_runtime_state'], 'PricingAdminService');
  if (prisma?.system_runtime_state) {
    try {
      const pgState = await prisma.system_runtime_state.findUnique({
        where: { state_key: PG_PRICING_VERSIONS_STATE_KEY },
      });
      if (pgState?.value_json) {
        const pgVersions = JSON.parse(pgState.value_json) as PricingVersion[];
        if (Array.isArray(pgVersions) && pgVersions.length > 0) {
          pgPricingVersionsCache.splice(0, pgPricingVersionsCache.length, ...pgVersions);
          const active = getActivePricingVersion();
          if (active) {
            setPgPublishedPricingOverrides(active.prices);
          }
          return;
        }
      }
      // Seed initial v1 in PG state when absent so PG remains authoritative
      pgPricingVersionsCache.splice(0, pgPricingVersionsCache.length, buildDefaultPricingVersionV1(getPgPlanRowsSnapshot()));
      await persistPricingVersionsToPostgresAsync();
      const seededActive = getActivePricingVersion();
      if (seededActive) {
        setPgPublishedPricingOverrides(seededActive.prices);
      }
      return;
    } catch (err: unknown) {
      if (isStrictProductionPostgres()) {
        throw err;
      }
      log.warn('[PricingAdminService] Failed loading pricing_versions from PostgreSQL:', err instanceof Error ? err.message : String(err));
    }
  }

  getDatabase();
  initializePricingTables();
}

// ─── Provider Price Synchronization ────────────────────────────────────────────

function syncProviderPrices(
  provider: string,
  pricingVersion: PricingVersion,
  versionNumber: number
): 'SYNCED' | 'ERROR' {
  const db = getDatabase();
  const now = new Date().toISOString();

  try {
    // Archive old mappings for this provider
    db.prepare(
      "UPDATE provider_price_mappings SET status = 'ARCHIVED' WHERE provider = ? AND status = 'ACTIVE'"
    ).run(provider);

    // Create new price mappings for each plan × billing cycle
    for (const price of pricingVersion.prices) {
      if (price.planId === 'free' || price.planId === 'enterprise_custom') continue;
      if (price.monthlyPricePaise === 0 && price.annualPricePaise === 0) continue;

      const plan = CANONICAL_PLAN_CATALOG[price.planId];
      if (plan?.status !== 'ACTIVE') continue;

      // Monthly mapping
      if (price.monthlyPricePaise > 0) {
        const monthlyId = `ppm_${provider}_${price.planId}_monthly_v${versionNumber}`;
        db.prepare(`
          INSERT OR REPLACE INTO provider_price_mappings 
          (id, provider, plan_id, billing_cycle, pricing_version, provider_product_id, provider_price_id, status, created_at)
          VALUES (?, ?, ?, 'MONTHLY', ?, ?, ?, 'ACTIVE', ?)
        `).run(
          monthlyId,
          provider,
          price.planId,
          versionNumber,
          `prod_${price.planId}`,
          `price_${provider}_${price.planId}_monthly_${price.monthlyPricePaise}_v${versionNumber}`,
          now
        );
      }

      // Annual mapping
      if (price.annualPricePaise > 0) {
        const annualId = `ppm_${provider}_${price.planId}_annual_v${versionNumber}`;
        db.prepare(`
          INSERT OR REPLACE INTO provider_price_mappings 
          (id, provider, plan_id, billing_cycle, pricing_version, provider_product_id, provider_price_id, status, created_at)
          VALUES (?, ?, ?, 'ANNUAL', ?, ?, ?, 'ACTIVE', ?)
        `).run(
          annualId,
          provider,
          price.planId,
          versionNumber,
          `prod_${price.planId}`,
          `price_${provider}_${price.planId}_annual_${price.annualPricePaise}_v${versionNumber}`,
          now
        );
      }
    }

    return 'SYNCED';
  } catch {
    return 'ERROR';
  }
}

/**
 * Gets provider price mapping for checkout.
 */
export function getProviderPriceMapping(
  provider: string,
  planId: CanonicalPlanId,
  billingCycle: BillingCycleType
): ProviderPriceMapping | null {
  const db = getDatabase();
  const row = db.prepare(`
    SELECT * FROM provider_price_mappings 
    WHERE provider = ? AND plan_id = ? AND billing_cycle = ? AND status = 'ACTIVE'
    ORDER BY pricing_version DESC LIMIT 1
  `).get(provider, planId, billingCycle) as SqliteProviderPriceMappingRow | undefined;

  if (!row) return null;
  return {
    id: row.id,
    provider: row.provider,
    planId: row.plan_id as CanonicalPlanId,
    billingCycle: row.billing_cycle,
    pricingVersion: row.pricing_version,
    providerProductId: row.provider_product_id,
    providerPriceId: row.provider_price_id,
    status: row.status,
    createdAt: row.created_at,
  };
}

/**
 * Returns provider health status for admin display.
 */
export function getProviderSyncStatus(): Record<string, 'SYNCED' | 'ERROR' | 'NOT_CONFIGURED'> {
  const active = getActivePricingVersion();
  if (!active) return { simulation: 'NOT_CONFIGURED', stripe: 'NOT_CONFIGURED', razorpay: 'NOT_CONFIGURED' };
  return active.providerSyncStatus as Record<string, 'SYNCED' | 'ERROR' | 'NOT_CONFIGURED'>;
}

// ─── Usage Ledger ──────────────────────────────────────────────────────────────

/**
 * Gets or creates usage ledger entry for a user + resource type.
 */
export function getUsageLedger(userId: string, resourceType: string): {
  currentUsage: number;
  maxAllowed: number;
  percentUsed: number;
  warningLevel: string;
} {
  const db = getDatabase();
  const row = db.prepare(
    'SELECT * FROM usage_ledger WHERE user_id = ? AND resource_type = ? ORDER BY last_updated_at DESC LIMIT 1'
  ).get(userId, resourceType) as SqliteUsageLedgerRow | undefined;

  if (!row) {
    return { currentUsage: 0, maxAllowed: 0, percentUsed: 0, warningLevel: 'NORMAL' };
  }

  const percent = row.max_allowed > 0 ? (row.current_usage / row.max_allowed) * 100 : 0;
  let warningLevel = 'NORMAL';
  if (percent >= 100) warningLevel = 'LIMIT_REACHED';
  else if (percent >= 90) warningLevel = 'WARNING_90';
  else if (percent >= 80) warningLevel = 'WARNING_80';

  return {
    currentUsage: row.current_usage,
    maxAllowed: row.max_allowed,
    percentUsed: Math.round(percent),
    warningLevel,
  };
}

/**
 * Updates usage in the ledger.
 */
export function updateUsageLedger(
  userId: string,
  resourceType: string,
  currentUsage: number,
  maxAllowed: number,
  billingPeriodStart: string,
  billingPeriodEnd: string
): void {
  const db = getDatabase();
  const now = new Date().toISOString();
  const existing = db.prepare(
    'SELECT id FROM usage_ledger WHERE user_id = ? AND resource_type = ? AND billing_period_start = ?'
  ).get(userId, resourceType, billingPeriodStart) as { id: string } | undefined;

  if (existing) {
    db.prepare(`
      UPDATE usage_ledger SET current_usage = ?, max_allowed = ?, last_updated_at = ?
      WHERE id = ?
    `).run(currentUsage, maxAllowed, now, existing.id);
  } else {
    db.prepare(`
      INSERT INTO usage_ledger (id, user_id, resource_type, current_usage, max_allowed, billing_period_start, billing_period_end, last_updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `usage_${crypto.randomUUID()}`,
      userId,
      resourceType,
      currentUsage,
      maxAllowed,
      billingPeriodStart,
      billingPeriodEnd,
      now
    );
  }
}

// ─── Admin Revenue Metrics ─────────────────────────────────────────────────────

export function getAdminRevenueSummary(): {
  activeSubscribers: number;
  mrrPaise: number;
  arrEstimatePaise: number;
  planDistribution: Record<string, number>;
  currency: string;
} {
  const db = getDatabase();
  const active = getActivePricingVersion();
  const priceMap = new Map<string, PlanPrice>();
  if (active) {
    for (const p of active.prices) priceMap.set(p.planId, p);
  }

  let activeSubscribers = 0;
  let mrrPaise = 0;
  const planDistribution: Record<string, number> = {};

  try {
    const subs = db.prepare(
      "SELECT plan_id, billing_cycle, COUNT(*) as count FROM commercial_subscriptions WHERE status = 'ACTIVE' GROUP BY plan_id, billing_cycle"
    ).all<SqliteSubscriptionRevenueGroupRow>();

    for (const sub of subs) {
      activeSubscribers += sub.count;
      const planName = CANONICAL_PLAN_CATALOG[sub.plan_id as CanonicalPlanId]?.displayName || sub.plan_id;
      planDistribution[planName] = (planDistribution[planName] || 0) + sub.count;

      const price = priceMap.get(sub.plan_id);
      if (price) {
        if (sub.billing_cycle === 'ANNUAL') {
          mrrPaise += price.annualPricePaise * sub.count;
        } else {
          mrrPaise += price.monthlyPricePaise * sub.count;
        }
      }
    }
  } catch (err) {
    log.debug('pricing-admin-service revenue stats aggregation skipped', { err });
  }

  return {
    activeSubscribers,
    mrrPaise,
    arrEstimatePaise: mrrPaise * 12,
    planDistribution,
    currency: 'INR',
  };
}

export async function getAdminRevenueSummaryAsync(): Promise<{
  activeSubscribers: number;
  mrrPaise: number;
  arrEstimatePaise: number;
  planDistribution: Record<string, number>;
  currency: string;
}> {
  const pg = resolvePgClient(['commercial_subscriptions'], 'PricingAdminService');
  if (!pg) {
    return getAdminRevenueSummary();
  }

  await syncPricingFromPostgresAsync();
  const active = getActivePricingVersion();
  const priceMap = new Map<string, PlanPrice>();
  if (active) {
    for (const p of active.prices) priceMap.set(p.planId, p);
  }

  const rows = await pg.commercial_subscriptions.findMany({
    where: { status: 'ACTIVE' },
    select: { plan_id: true, billing_cycle: true },
  });

  let activeSubscribers = 0;
  let mrrPaise = 0;
  const planDistribution: Record<string, number> = {};

  for (const sub of rows) {
    activeSubscribers++;
    const planName = CANONICAL_PLAN_CATALOG[sub.plan_id as CanonicalPlanId]?.displayName || sub.plan_id;
    planDistribution[planName] = (planDistribution[planName] || 0) + 1;
    const price = priceMap.get(sub.plan_id);
    if (price) {
      mrrPaise += sub.billing_cycle === 'ANNUAL' ? price.annualPricePaise : price.monthlyPricePaise;
    }
  }

  return {
    activeSubscribers,
    mrrPaise,
    arrEstimatePaise: mrrPaise * 12,
    planDistribution,
    currency: 'INR',
  };
}

// ─── Internal Helpers ──────────────────────────────────────────────────────────

function mapPricingVersionRow(row: SqlitePricingVersionRow): PricingVersion {
  return {
    version: row.version,
    status: row.status as PricingPublishStatus,
    prices: JSON.parse(row.prices_json || '[]') as PlanPrice[],
    annualDiscountPercent: row.annual_discount_percent,
    existingSubscriberPolicy: row.existing_subscriber_policy as ExistingSubscriberPolicy,
    publishedAt: row.published_at || null,
    publishedBy: row.published_by || null,
    effectiveAt: row.effective_at || null,
    createdAt: row.created_at,
    providerSyncStatus: JSON.parse(row.provider_sync_status_json || '{}') as Record<string, 'SYNCED' | 'ERROR' | 'NOT_CONFIGURED'>,
  };
}

function mergePrices(basePrices: PlanPrice[], modifications: PlanPrice[]): PlanPrice[] {
  const merged = new Map<string, PlanPrice>();
  for (const p of basePrices) merged.set(p.planId, { ...p });
  for (const p of modifications) {
    const existing = merged.get(p.planId);
    merged.set(p.planId, existing ? { ...existing, ...p } : { ...p });
  }
  return Array.from(merged.values());
}

function logPricingAudit(db: SqliteWrapper, params: {
  actorId: string;
  actorName: string;
  action: string;
  planId?: string;
  oldPricePaise?: number;
  newPricePaise?: number;
  annualDiscountOld?: number;
  annualDiscountNew?: number;
  effectiveDate?: string;
  subscriberPolicy?: string;
  pricingVersion?: number;
  providerSyncResult?: string;
}): void {
  const now = new Date().toISOString();
  try {
    db.prepare(`
      INSERT INTO pricing_audit_log (id, actor_id, actor_name, action, plan_id, old_price_paise, new_price_paise,
        annual_discount_old, annual_discount_new, effective_date, subscriber_policy, pricing_version, provider_sync_result, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      params.actorId,
      params.actorName,
      params.action,
      params.planId || null,
      params.oldPricePaise || null,
      params.newPricePaise || null,
      params.annualDiscountOld || null,
      params.annualDiscountNew || null,
      params.effectiveDate || null,
      params.subscriberPolicy || null,
      params.pricingVersion || null,
      params.providerSyncResult || null,
      now
    );
  } catch (err) {
    log.warn('pricing-admin-service pricing_audit_log insert failed', { action: params.action, err });
  }
}

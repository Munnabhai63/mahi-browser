import { getDatabase } from '../../06_DATABASE/connection.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import type { CanonicalPlanId, CommercialPlan, CommercialPlanLimits, CommercialPlanTier, CommercialRole } from '../../10_CONFIG/shared/types/commercial.js';
import { logCommercialAudit, logCommercialAuditAsync } from './commercial-audit-service.js';
import {
  CANONICAL_PLAN_CATALOG,
  INITIAL_PLAN_PRICES,
  INITIAL_PLAN_PRICES_USD,
  legacyPlanIdToCanonical,
  calculateAuthoritativeOrderTotal,
  registerDbPricingResolver,
  setDynamicPlanPrices,
  type DynamicPlanPriceOverride,
} from './canonical-plan-catalog.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('commercial-plan-service');

const COMMERCIAL_PLANS_SYNC_TTL_MS = 15_000;
let lastCommercialPlansSyncAtMs = 0;
let commercialPlansSyncInFlight: Promise<void> | null = null;

const pgPlansCache = new Map<string, SqliteCommercialPlanRow>();
const pgPublishedOverridesCache = new Map<string, EffectivePlanPricingSnapshot>();

interface SqliteCommercialPlanRow {
  id: string;
  name: string;
  tier: string;
  price_monthly: number;
  price_annual: number;
  limits_json: string | null;
  is_active: number;
  created_at: string;
  updated_at?: string | null;
}

export interface StoredPlanPricingMeta {
  priceInr?: number;
  monthlyPricePaise?: number;
  annualPricePaise?: number;
  priceUsd?: number;
  monthlyPriceCents?: number;
  annualPriceCents?: number;
}

export interface EffectivePlanPricingSnapshot {
  monthlyPricePaise: number;
  annualPricePaise: number;
  monthlyPriceCents: number;
  annualPriceCents: number;
  currency: string;
}

function getCanonicalPlanSpec(canonicalId: string | null) {
  if (!canonicalId) return null;
  return (CANONICAL_PLAN_CATALOG as Record<string, (typeof CANONICAL_PLAN_CATALOG)[keyof typeof CANONICAL_PLAN_CATALOG]>)[canonicalId] || null;
}

export const LANDING_PAID_PLAN_IDS = ['mahi_starter', 'mahi_growth', 'mahi_ultimate'] as const;
export const LANDING_SYNCED_PLAN_IDS = ['plan_free', 'mahi_starter', 'mahi_growth', 'mahi_ultimate'] as const;

export interface LandingSyncedPlanSpec {
  id: (typeof LANDING_SYNCED_PLAN_IDS)[number];
  landingSlug: 'free' | 'starter' | 'growth' | 'ultimate';
  name: string;
  tier: CommercialPlanTier;
  category: 'PERSONAL' | 'BUSINESS';
  billingCycle: 'FREE' | 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL';
  termLabel: string;
  billingLabelInr: string;
  billingLabelUsd: string;
  defaultDurationType: '30_DAYS' | '180_DAYS' | '1_YEAR';
  durationDays: number;
  priceInr: number;
  priceUsd: number;
  monthlyEquivalentInr: number;
  monthlyEquivalentUsd: number;
  savingsLabel: string | null;
  badge: string | null;
  isPopular: boolean;
  isFree: boolean;
  features: string[];
}

export const LANDING_SYNCED_PLAN_SPECS: Record<(typeof LANDING_SYNCED_PLAN_IDS)[number], LandingSyncedPlanSpec> = {
  plan_free: {
    id: 'plan_free',
    landingSlug: 'free',
    name: 'Free Trial',
    tier: 'FREE',
    category: 'PERSONAL',
    billingCycle: 'FREE',
    termLabel: 'Free Forever',
    billingLabelInr: 'FREE FOREVER • ₹0 / MO',
    billingLabelUsd: 'FREE FOREVER • $0 / MO',
    defaultDurationType: '30_DAYS',
    durationDays: 0,
    priceInr: 0,
    priceUsd: 0,
    monthlyEquivalentInr: 0,
    monthlyEquivalentUsd: 0,
    savingsLabel: null,
    badge: 'Free Tier',
    isPopular: false,
    isFree: true,
    features: [
      '15 Air-Gapped Profiles (Offline SQLite)',
      'Dual Engine (Chromium 138 + Camoufox)',
      '15 Custom Proxy Slots (HTTP/SOCKS5)',
      '1 Active Device Seat · 2 Concurrent Windows',
    ],
  },
  mahi_starter: {
    id: 'mahi_starter',
    landingSlug: 'starter',
    name: 'Starter',
    tier: 'PRO',
    category: 'PERSONAL',
    billingCycle: 'MONTHLY',
    termLabel: '1 Month',
    billingLabelInr: '1 MONTH ACCESS • ₹599 / MO',
    billingLabelUsd: '1 MONTH ACCESS • $9 / MO',
    defaultDurationType: '30_DAYS',
    durationDays: 30,
    priceInr: 599,
    priceUsd: 9,
    monthlyEquivalentInr: 599,
    monthlyEquivalentUsd: 9,
    savingsLabel: null,
    badge: null,
    isPopular: false,
    isFree: false,
    features: [
      '25 Air-Gapped Profiles (Offline SQLite)',
      'Dual Engine (Chromium 138 + Camoufox)',
      '25 Custom Proxy Slots (HTTP/SOCKS5)',
      '1 Active Device Seat · 3 Concurrent Windows',
      'Basic Visual RPA & Bezier Humanizer',
    ],
  },
  mahi_growth: {
    id: 'mahi_growth',
    landingSlug: 'growth',
    name: 'Growth',
    tier: 'PRO',
    category: 'PERSONAL',
    billingCycle: 'SEMI_ANNUAL',
    termLabel: '6 Months',
    billingLabelInr: '6 MONTHS ACCESS • ₹166 / MO (SAVE 72%)',
    billingLabelUsd: '6 MONTHS ACCESS • $2.5 / MO (SAVE 72%)',
    defaultDurationType: '180_DAYS',
    durationDays: 180,
    priceInr: 999,
    priceUsd: 15,
    monthlyEquivalentInr: 166,
    monthlyEquivalentUsd: 2.5,
    savingsLabel: 'SAVE 72%',
    badge: 'Popular',
    isPopular: true,
    isFree: false,
    features: [
      '100 High-Entropy Profiles (Offline SQLite)',
      'Unlimited Custom Proxies (BYOP)',
      '25 Encrypted Cloud Backup Profiles',
      'Visual RPA Studio, Cookie Warmer & Remote API',
      '1 Active Device Seat · 10 Concurrent Windows',
    ],
  },
  mahi_ultimate: {
    id: 'mahi_ultimate',
    landingSlug: 'ultimate',
    name: 'Ultimate',
    tier: 'BUSINESS',
    category: 'BUSINESS',
    billingCycle: 'ANNUAL',
    termLabel: '1 Year',
    billingLabelInr: 'ANNUAL ACCESS • ₹125 / MO (SAVE 79%)',
    billingLabelUsd: 'ANNUAL ACCESS • $2.0 / MO (SAVE 79%)',
    defaultDurationType: '1_YEAR',
    durationDays: 365,
    priceInr: 1499,
    priceUsd: 24,
    monthlyEquivalentInr: 125,
    monthlyEquivalentUsd: 2.0,
    savingsLabel: 'SAVE 79%',
    badge: 'Best Value',
    isPopular: false,
    isFree: false,
    features: [
      'Unlimited Air-Gapped Profiles (Offline SQLite)',
      'Unlimited Custom Proxies & Cloud Backup Sync',
      'Unlimited RPA & Headless Playwright API',
      '2 Authorized Device Workspaces · 25 Concurrent Windows',
      '24/7 Dedicated VIP WhatsApp Support',
    ],
  },
};

export interface AdminSyncedPlan extends CommercialPlan {
  landingSlug: LandingSyncedPlanSpec['landingSlug'];
  category: 'PERSONAL' | 'BUSINESS';
  billingCycle: LandingSyncedPlanSpec['billingCycle'];
  termLabel: string;
  billingLabelInr: string;
  billingLabelUsd: string;
  defaultDurationType: LandingSyncedPlanSpec['defaultDurationType'];
  durationDays: number;
  priceInr: number;
  priceUsd: number;
  monthlyEquivalentInr: number;
  monthlyEquivalentUsd: number;
  savingsLabel: string | null;
  badge: string | null;
  isPopular: boolean;
  isFree: boolean;
  features: string[];
}

export const DEFAULT_COMMERCIAL_PLANS: CommercialPlan[] = [
  {
    id: 'plan_free',
    name: 'Free Trial',
    tier: 'FREE',
    priceMonthly: 0,
    priceAnnual: 0,
    limits: {
      maxProfiles: 15,
      maxDevices: 1,
      maxConcurrentRunning: 2,
      maxProxies: 15,
      maxCloudBackupProfiles: 0,
      proxyAccess: true,
      cloudSync: false,
      apiAccess: false,
      rpaAutomation: false,
      synchronizer: false,
    },
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'mahi_starter',
    name: 'Starter',
    tier: 'PRO',
    priceMonthly: 599,
    priceAnnual: 599,
    limits: {
      maxProfiles: 25,
      maxDevices: 1,
      maxConcurrentRunning: 3,
      maxProxies: 25,
      maxCloudBackupProfiles: 0,
      proxyAccess: true,
      cloudSync: false,
      apiAccess: false,
      rpaAutomation: false,
      synchronizer: false,
    },
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'mahi_growth',
    name: 'Growth',
    tier: 'PRO',
    priceMonthly: 166,
    priceAnnual: 999,
    limits: {
      maxProfiles: 100,
      maxDevices: 1,
      maxConcurrentRunning: 10,
      maxProxies: -1,
      maxCloudBackupProfiles: 25,
      proxyAccess: true,
      cloudSync: true,
      apiAccess: true,
      rpaAutomation: true,
      synchronizer: true,
    },
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'mahi_ultimate',
    name: 'Ultimate',
    tier: 'BUSINESS',
    priceMonthly: 125,
    priceAnnual: 1499,
    limits: {
      maxProfiles: 1000000, // True Unlimited offline profiles
      maxDevices: 2,
      maxConcurrentRunning: 25,
      maxProxies: -1,
      maxCloudBackupProfiles: -1,
      proxyAccess: true,
      cloudSync: true,
      apiAccess: true,
      rpaAutomation: true,
      synchronizer: true,
    },
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'plan_pro',
    name: 'Professional',
    tier: 'PRO',
    priceMonthly: 29,
    priceAnnual: 290,
    limits: {
      maxProfiles: 100,
      maxDevices: 2,
      maxConcurrentRunning: 10,
      proxyAccess: true,
      cloudSync: true,
      apiAccess: true,
      rpaAutomation: true,
      synchronizer: true,
    },
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'plan_business',
    name: 'Business Growth',
    tier: 'BUSINESS',
    priceMonthly: 79,
    priceAnnual: 790,
    limits: {
      maxProfiles: 500,
      maxDevices: 5,
      maxConcurrentRunning: 30,
      proxyAccess: true,
      cloudSync: true,
      apiAccess: true,
      rpaAutomation: true,
      synchronizer: true,
    },
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'plan_enterprise',
    name: 'Enterprise Fleet',
    tier: 'ENTERPRISE',
    priceMonthly: 199,
    priceAnnual: 1990,
    limits: {
      maxProfiles: 2500,
      maxDevices: 20,
      maxConcurrentRunning: 100,
      proxyAccess: true,
      cloudSync: true,
      apiAccess: true,
      rpaAutomation: true,
      synchronizer: true,
    },
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

function getTermMonthsForSyncedPlan(planId: string): number {
  if (planId === 'mahi_growth') return 6;
  if (planId === 'mahi_ultimate') return 12;
  return 1;
}

function roundUsdAmount(cents: number): number {
  return Math.round(cents) / 100;
}

function formatUsdValue(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, '');
}

function extractStoredPricingMeta(limitsJson: string | null | undefined): StoredPlanPricingMeta | null {
  if (!limitsJson) return null;
  try {
    const parsed = JSON.parse(limitsJson) as { _pricing?: StoredPlanPricingMeta } | null;
    if (parsed && typeof parsed === 'object' && parsed._pricing && typeof parsed._pricing === 'object') {
      return parsed._pricing;
    }
  } catch {
    // Ignore malformed JSON here; mapRowToPlan logs warnings separately
  }
  return null;
}

function buildLimitsJsonWithPricing(
  limits: Record<string, unknown>,
  pricing: StoredPlanPricingMeta | null
): string {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(limits)) {
    if (k !== '_pricing') {
      clean[k] = v;
    }
  }
  if (pricing) {
    clean._pricing = pricing;
  }
  return JSON.stringify(clean);
}

export function parsePublishedPricesToOverrideMap(
  parsed: Array<{
    planId?: string;
    monthlyPricePaise?: number;
    annualPricePaise?: number;
    monthlyPriceCents?: number;
    annualPriceCents?: number;
    usdPriceCents?: number;
    currency?: string;
  }>
): Map<string, EffectivePlanPricingSnapshot> {
  const map = new Map<string, EffectivePlanPricingSnapshot>();
  if (!Array.isArray(parsed)) return map;
  for (const item of parsed) {
    if (!item?.planId) continue;
    const months = getTermMonthsForSyncedPlan(item.planId);
    const canonicalItemId = (item.planId === 'plan_free' ? 'free' : item.planId) as CanonicalPlanId;
    const isSyncedPlan =
      (LANDING_PAID_PLAN_IDS as readonly string[]).includes(item.planId) || canonicalItemId === 'free';
    const seedUsd = INITIAL_PLAN_PRICES_USD[canonicalItemId];
    const explicitAnnualUsdCents =
      typeof item.usdPriceCents === 'number'
        ? Math.round(item.usdPriceCents)
        : typeof item.annualPriceCents === 'number'
          ? Math.round(item.annualPriceCents)
          : undefined;
    const annualUsdCents = explicitAnnualUsdCents ?? seedUsd?.annualCents ?? 0;
    const monthlyUsdCents =
      typeof item.monthlyPriceCents === 'number'
        ? Math.round(item.monthlyPriceCents)
        : isSyncedPlan && explicitAnnualUsdCents !== undefined
          ? Math.round(explicitAnnualUsdCents / months)
          : (seedUsd?.monthlyCents ?? Math.round(annualUsdCents / months));
    map.set(item.planId, {
      monthlyPricePaise: Math.round(Number(item.monthlyPricePaise || 0)),
      annualPricePaise: Math.round(Number(item.annualPricePaise || 0)),
      monthlyPriceCents: monthlyUsdCents,
      annualPriceCents: annualUsdCents,
      currency: item.currency || 'INR',
    });
  }
  return map;
}

export function setPgPublishedPricingOverrides(
  prices: Array<{
    planId?: string;
    monthlyPricePaise?: number;
    annualPricePaise?: number;
    monthlyPriceCents?: number;
    annualPriceCents?: number;
    usdPriceCents?: number;
    currency?: string;
  }>
): void {
  const next = parsePublishedPricesToOverrideMap(prices);
  pgPublishedOverridesCache.clear();
  for (const [k, v] of next.entries()) {
    pgPublishedOverridesCache.set(k, v);
  }
  refreshDynamicPricingCacheFromMemory();
}

function readActivePricingOverridesSafe(
  db: ReturnType<typeof getDatabase>
): Map<string, EffectivePlanPricingSnapshot> {
  try {
    const row = db
      .prepare("SELECT prices_json FROM pricing_versions WHERE status = 'PUBLISHED' ORDER BY version DESC LIMIT 1")
      .get() as { prices_json?: string | null } | undefined;
    if (row?.prices_json) {
      return parsePublishedPricesToOverrideMap(
        JSON.parse(row.prices_json) as Parameters<typeof parsePublishedPricesToOverrideMap>[0]
      );
    }
  } catch {
    // pricing_versions may not be initialized in minimal unit test DBs
  }
  return new Map<string, EffectivePlanPricingSnapshot>();
}

function buildSeedPricingMeta(plan: CommercialPlan): StoredPlanPricingMeta {
  const spec = LANDING_SYNCED_PLAN_SPECS[plan.id as keyof typeof LANDING_SYNCED_PLAN_SPECS];
  const seedUsd = INITIAL_PLAN_PRICES_USD[(plan.id === 'plan_free' ? 'free' : plan.id) as CanonicalPlanId];
  const priceInr = spec ? spec.priceInr : plan.priceAnnual;
  const priceUsd = spec ? spec.priceUsd : roundUsdAmount(seedUsd?.annualCents ?? 0);
  const months = getTermMonthsForSyncedPlan(plan.id);
  const annualPricePaise = Math.round(priceInr * 100);
  const monthlyPricePaise = Math.round(annualPricePaise / months);
  const annualPriceCents = Math.round(priceUsd * 100);
  const monthlyPriceCents = Math.round(annualPriceCents / months);
  return {
    priceInr,
    monthlyPricePaise,
    annualPricePaise,
    priceUsd,
    monthlyPriceCents,
    annualPriceCents,
  };
}

function derivePricingSnapshotFromSqliteRow(
  row: SqliteCommercialPlanRow,
  versionOverride?: EffectivePlanPricingSnapshot
): EffectivePlanPricingSnapshot {
  const meta = extractStoredPricingMeta(row.limits_json);
  const months = getTermMonthsForSyncedPlan(row.id);

  // Version override wins when published >0, unless commercial_plans was directly edited to a different INR amount
  const rowAnnualPaise = Math.round(Number(row.price_annual || 0) * 100);
  const rowMonthlyPaise = Math.round(Number(row.price_monthly || 0) * 100);
  const isFreeRow = row.id === 'plan_free' || row.id === 'free';
  const seedInr = INITIAL_PLAN_PRICES.find((p) => p.planId === (isFreeRow ? 'free' : row.id));
  const metaAnnualPaise = typeof meta?.annualPricePaise === 'number' ? Math.round(meta.annualPricePaise) : rowAnnualPaise;
  const metaMonthlyPaise = typeof meta?.monthlyPricePaise === 'number' ? Math.round(meta.monthlyPricePaise) : rowMonthlyPaise;

  const annualPricePaise =
    versionOverride && versionOverride.annualPricePaise > 0 && metaAnnualPaise === rowAnnualPaise
      ? versionOverride.annualPricePaise
      : rowAnnualPaise > 0
        ? rowAnnualPaise
        : versionOverride?.annualPricePaise || metaAnnualPaise || (!isFreeRow ? seedInr?.annualPricePaise || 0 : 0);

  const monthlyPricePaise =
    versionOverride && versionOverride.monthlyPricePaise > 0 && metaMonthlyPaise === rowMonthlyPaise
      ? versionOverride.monthlyPricePaise
      : rowMonthlyPaise > 0
        ? rowMonthlyPaise
        : versionOverride?.monthlyPricePaise ||
          (metaMonthlyPaise > 0 ? metaMonthlyPaise : !isFreeRow && seedInr?.monthlyPricePaise ? seedInr.monthlyPricePaise : Math.round(annualPricePaise / months));

  const isLandingSynced = (LANDING_SYNCED_PLAN_IDS as readonly string[]).includes(row.id);
  const canonicalKey = (isFreeRow ? 'free' : row.id) as CanonicalPlanId;
  const seedUsd = INITIAL_PLAN_PRICES_USD[canonicalKey];
  const metaUsdCents =
    typeof meta?.annualPriceCents === 'number' && meta.annualPriceCents >= 0
      ? Math.round(meta.annualPriceCents)
      : typeof meta?.priceUsd === 'number' && meta.priceUsd >= 0
        ? Math.round(meta.priceUsd * 100)
        : undefined;

  const annualPriceCents =
    versionOverride && versionOverride.annualPriceCents > 0 && (metaUsdCents === undefined || versionOverride.annualPriceCents !== metaUsdCents)
      ? versionOverride.annualPriceCents
      : metaUsdCents !== undefined
        ? metaUsdCents
        : versionOverride?.annualPriceCents ?? seedUsd?.annualCents ?? 0;

  const monthlyPriceCents =
    meta?.monthlyPriceCents !== undefined
      ? Math.round(meta.monthlyPriceCents)
      : !isLandingSynced && seedUsd
        ? (versionOverride && versionOverride.monthlyPriceCents > 0 && metaUsdCents === undefined
            ? versionOverride.monthlyPriceCents
            : seedUsd.monthlyCents)
        : Math.round(annualPriceCents / months);

  return {
    monthlyPricePaise,
    annualPricePaise,
    monthlyPriceCents,
    annualPriceCents,
    currency: 'INR',
  };
}

/** Seeds ONLY missing commercial plans in SQLite so customized DB pricing is never overwritten. */
export function syncLandingPlansToSqlite(db = getDatabase()): void {
  const syncedSet = new Set<string>(LANDING_SYNCED_PLAN_IDS);
  const existingRows = db.prepare('SELECT * FROM commercial_plans').all<SqliteCommercialPlanRow>();
  const existingMap = new Map(existingRows.map((r) => [r.id, r]));

  for (const p of DEFAULT_COMMERCIAL_PLANS) {
    if (!syncedSet.has(p.id)) continue;
    const existing = existingMap.get(p.id);
    if (!existing) {
      const seedMeta = buildSeedPricingMeta(p);
      db.prepare(`
        INSERT OR IGNORE INTO commercial_plans (
          id, name, tier, price_monthly, price_annual, limits_json, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        p.id,
        p.name,
        p.tier,
        p.priceMonthly,
        p.priceAnnual,
        buildLimitsJsonWithPricing(p.limits as unknown as Record<string, unknown>, seedMeta),
        p.isActive ? 1 : 0,
        p.createdAt,
        new Date().toISOString()
      );
      continue;
    }

    // Backfill _pricing metadata ONLY if missing, preserving stored INR price_monthly/price_annual
    if (!extractStoredPricingMeta(existing.limits_json)) {
      let existingLimits: Record<string, unknown> = { ...(p.limits as unknown as Record<string, unknown>) };
      try {
        existingLimits = { ...existingLimits, ...(JSON.parse(existing.limits_json || '{}') as Record<string, unknown>) };
      } catch {
        // Keep defaults
      }
      const seedMeta = buildSeedPricingMeta(p);
      const months = getTermMonthsForSyncedPlan(p.id);
      const preservedInrAnnual = Number(existing.price_annual || 0) > 0 ? Number(existing.price_annual) : seedMeta.priceInr || 0;
      const preservedInrMonthly = Number(existing.price_monthly || 0) > 0 ? Number(existing.price_monthly) : Math.round(preservedInrAnnual / months);
      const backfilledMeta: StoredPlanPricingMeta = {
        priceInr: preservedInrAnnual,
        monthlyPricePaise: Math.round(preservedInrMonthly * 100),
        annualPricePaise: Math.round(preservedInrAnnual * 100),
        priceUsd: seedMeta.priceUsd,
        monthlyPriceCents: seedMeta.monthlyPriceCents,
        annualPriceCents: seedMeta.annualPriceCents,
      };
      db.prepare('UPDATE commercial_plans SET limits_json = ?, updated_at = ? WHERE id = ?').run(
        buildLimitsJsonWithPricing(existingLimits, backfilledMeta),
        new Date().toISOString(),
        existing.id
      );
    }
  }
}

function buildDynamicPricingOverrides(
  versionOverrides: Map<string, EffectivePlanPricingSnapshot>,
  planRows: Iterable<SqliteCommercialPlanRow>
): Record<string, DynamicPlanPriceOverride> {
  const overrides: Record<string, DynamicPlanPriceOverride> = {};
  for (const [planId, snap] of versionOverrides.entries()) {
    overrides[planId] = {
      monthlyPricePaise: snap.monthlyPricePaise,
      annualPricePaise: snap.annualPricePaise,
      monthlyPriceCents: snap.monthlyPriceCents,
      annualPriceCents: snap.annualPriceCents,
    };
  }

  for (const row of planRows) {
    const canonical = legacyPlanIdToCanonical(row.id);
    if (!canonical) continue;
    const isLandingSynced = (LANDING_SYNCED_PLAN_IDS as readonly string[]).includes(row.id);
    const hasMeta = Boolean(extractStoredPricingMeta(row.limits_json));
    const hasExplicitPrice = Number(row.price_monthly || 0) > 0 || Number(row.price_annual || 0) > 0;
    if (!isLandingSynced && !hasMeta && !hasExplicitPrice) {
      continue;
    }
    const snap = derivePricingSnapshotFromSqliteRow(row, versionOverrides.get(canonical));
    overrides[canonical] = {
      monthlyPricePaise: snap.monthlyPricePaise,
      annualPricePaise: snap.annualPricePaise,
      monthlyPriceCents: snap.monthlyPriceCents,
      annualPriceCents: snap.annualPriceCents,
    };
  }
  return overrides;
}

export function refreshDynamicPricingCacheFromMemory(): void {
  setDynamicPlanPrices(buildDynamicPricingOverrides(pgPublishedOverridesCache, pgPlansCache.values()));
}

export function getPgPlanRowsSnapshot(): SqliteCommercialPlanRow[] {
  return Array.from(pgPlansCache.values());
}

export function refreshDynamicPricingCacheFromDb(db?: ReturnType<typeof getDatabase>): void {
  if (resolvePgClient(['commercial_plans'], 'CommercialPlanService')) {
    refreshDynamicPricingCacheFromMemory();
    return;
  }
  let overrides: Record<string, DynamicPlanPriceOverride> = {};
  try {
    const targetDb = db || getDatabase();
    const versionOverrides = readActivePricingOverridesSafe(targetDb);
    const planRows = targetDb.prepare('SELECT * FROM commercial_plans').all<SqliteCommercialPlanRow>();
    overrides = buildDynamicPricingOverrides(versionOverrides, planRows);
  } catch {
    // Database might not be initialized yet during module load
  }
  setDynamicPlanPrices(overrides);
}

registerDbPricingResolver((planId: CanonicalPlanId): DynamicPlanPriceOverride | null => {
  if (resolvePgClient(['commercial_plans'], 'CommercialPlanService')) {
    const vOv = pgPublishedOverridesCache.get(planId);
    const dbPlanId = planId === 'free' ? 'plan_free' : planId;
    const row = pgPlansCache.get(planId) || pgPlansCache.get(dbPlanId);
    if (row && ((LANDING_SYNCED_PLAN_IDS as readonly string[]).includes(row.id) || extractStoredPricingMeta(row.limits_json))) {
      const snap = derivePricingSnapshotFromSqliteRow(row, vOv);
      return {
        monthlyPricePaise: snap.monthlyPricePaise,
        annualPricePaise: snap.annualPricePaise,
        monthlyPriceCents: snap.monthlyPriceCents,
        annualPriceCents: snap.annualPriceCents,
      };
    }
    if (vOv && (vOv.monthlyPricePaise > 0 || vOv.annualPricePaise > 0 || vOv.annualPriceCents > 0)) {
      return {
        monthlyPricePaise: vOv.monthlyPricePaise,
        annualPricePaise: vOv.annualPricePaise,
        monthlyPriceCents: vOv.monthlyPriceCents,
        annualPriceCents: vOv.annualPriceCents,
      };
    }
    return null;
  }

  try {
    const db = getDatabase();
    const versionOverrides = readActivePricingOverridesSafe(db);
    const vOv = versionOverrides.get(planId);
    const dbPlanId = planId === 'free' ? 'plan_free' : planId;
    const row = db
      .prepare('SELECT * FROM commercial_plans WHERE id = ? OR id = ?')
      .get<SqliteCommercialPlanRow>(planId, dbPlanId);
    if (row && ((LANDING_SYNCED_PLAN_IDS as readonly string[]).includes(row.id) || extractStoredPricingMeta(row.limits_json))) {
      const snap = derivePricingSnapshotFromSqliteRow(row, vOv);
      return {
        monthlyPricePaise: snap.monthlyPricePaise,
        annualPricePaise: snap.annualPricePaise,
        monthlyPriceCents: snap.monthlyPriceCents,
        annualPriceCents: snap.annualPriceCents,
      };
    }
    if (vOv && (vOv.monthlyPricePaise > 0 || vOv.annualPricePaise > 0 || vOv.annualPriceCents > 0)) {
      return {
        monthlyPricePaise: vOv.monthlyPricePaise,
        annualPricePaise: vOv.annualPricePaise,
        monthlyPriceCents: vOv.monthlyPriceCents,
        annualPriceCents: vOv.annualPriceCents,
      };
    }
  } catch {
    // Uninitialized DB falls back to memory/seed snapshot cleanly
  }
  return null;
});

/** Synchronizes PostgreSQL `commercial_plans` rows strictly into PG-authoritative runtime cache (or SQLite in offline/desktop mode). */
export async function syncCommercialPlansWithPostgresAsync(force = false): Promise<void> {
  const isTest = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  if (!force && !isTest && Date.now() - lastCommercialPlansSyncAtMs < COMMERCIAL_PLANS_SYNC_TTL_MS) {
    return;
  }
  if (commercialPlansSyncInFlight) {
    await commercialPlansSyncInFlight;
    return;
  }
  commercialPlansSyncInFlight = (async () => {
    await syncCommercialPlansWithPostgresInternalAsync();
    if (!isTest) {
      lastCommercialPlansSyncAtMs = Date.now();
    }
  })().finally(() => {
    commercialPlansSyncInFlight = null;
  });
  await commercialPlansSyncInFlight;
}

async function syncCommercialPlansWithPostgresInternalAsync(): Promise<void> {
  const prisma = resolvePgClient(['commercial_plans'], 'CommercialPlanService');

  if (prisma) {
    const existingPgRows = await prisma.commercial_plans.findMany();
    const pgMap = new Map<string, SqliteCommercialPlanRow>(
      existingPgRows.map((r) => [r.id, r as SqliteCommercialPlanRow])
    );
    const syncedSet = new Set<string>(LANDING_SYNCED_PLAN_IDS);
    const now = new Date().toISOString();

    for (const p of DEFAULT_COMMERCIAL_PLANS) {
      if (!syncedSet.has(p.id)) continue;
      const existingPg = pgMap.get(p.id);
      if (!existingPg) {
        const seedMeta = buildSeedPricingMeta(p);
        const created = await prisma.commercial_plans.create({
          data: {
            id: p.id,
            name: p.name,
            tier: p.tier,
            price_monthly: p.priceMonthly,
            price_annual: p.priceAnnual,
            limits_json: buildLimitsJsonWithPricing(p.limits as unknown as Record<string, unknown>, seedMeta),
            is_active: p.isActive ? 1 : 0,
            created_at: p.createdAt,
            updated_at: now,
          },
        });
        pgMap.set(p.id, created as SqliteCommercialPlanRow);
        continue;
      }

      if (!extractStoredPricingMeta(existingPg.limits_json)) {
        let existingLimits: Record<string, unknown> = { ...(p.limits as unknown as Record<string, unknown>) };
        try {
          existingLimits = {
            ...existingLimits,
            ...(JSON.parse(existingPg.limits_json || '{}') as Record<string, unknown>),
          };
        } catch {
          // Keep default limits
        }
        const seedMeta = buildSeedPricingMeta(p);
        const months = getTermMonthsForSyncedPlan(p.id);
        const inrAnnual = Number(existingPg.price_annual || 0) > 0 ? Number(existingPg.price_annual) : seedMeta.priceInr || 0;
        const inrMonthly = Number(existingPg.price_monthly || 0) > 0 ? Number(existingPg.price_monthly) : Math.round(inrAnnual / months);
        const backfilledMeta: StoredPlanPricingMeta = {
          priceInr: inrAnnual,
          monthlyPricePaise: Math.round(inrMonthly * 100),
          annualPricePaise: Math.round(inrAnnual * 100),
          priceUsd: seedMeta.priceUsd,
          monthlyPriceCents: seedMeta.monthlyPriceCents,
          annualPriceCents: seedMeta.annualPriceCents,
        };
        const updated = await prisma.commercial_plans.update({
          where: { id: existingPg.id },
          data: {
            limits_json: buildLimitsJsonWithPricing(existingLimits, backfilledMeta),
            updated_at: now,
          },
        });
        pgMap.set(p.id, updated as SqliteCommercialPlanRow);
      }
    }

    pgPlansCache.clear();
    for (const [k, v] of pgMap.entries()) {
      pgPlansCache.set(k, v);
    }

    // Hydrate PG published pricing_versions overrides directly into PG override map (no SQLite writes)
    let loadedPublishedFromPgState = false;
    if (typeof prisma.system_runtime_state?.findUnique === 'function') {
      try {
        const pgState = await prisma.system_runtime_state.findUnique({
          where: { state_key: 'commercial:pricing_versions' },
        });
        if (pgState?.value_json) {
          const versions = JSON.parse(pgState.value_json) as Array<{ status?: string; version?: number; prices?: Parameters<typeof parsePublishedPricesToOverrideMap>[0] }>;
          if (Array.isArray(versions)) {
            const active = versions
              .filter((v) => v?.status === 'PUBLISHED')
              .sort((a, b) => (b.version || 0) - (a.version || 0))[0];
            if (active?.prices) {
              setPgPublishedPricingOverrides(active.prices);
              loadedPublishedFromPgState = true;
            }
          }
        }
      } catch (err: unknown) {
        log.warn('[CommercialPlanService] Failed reading PG pricing_versions overrides:', err instanceof Error ? err.message : String(err));
      }
    }

    if (!loadedPublishedFromPgState) {
      const derivedList: Parameters<typeof parsePublishedPricesToOverrideMap>[0] = [];
      for (const row of pgMap.values()) {
        if (!(LANDING_SYNCED_PLAN_IDS as readonly string[]).includes(row.id)) continue;
        const meta = extractStoredPricingMeta(row.limits_json);
        const months = getTermMonthsForSyncedPlan(row.id);
        const annualPaise = Math.round(Number(row.price_annual || 0) * 100);
        const monthlyPaise =
          Number(row.price_monthly || 0) > 0
            ? Math.round(Number(row.price_monthly) * 100)
            : Math.round(annualPaise / months);
        const canonicalKey = (row.id === 'plan_free' ? 'free' : row.id) as CanonicalPlanId;
        const annualCents =
          typeof meta?.annualPriceCents === 'number'
            ? Math.round(meta.annualPriceCents)
            : typeof meta?.priceUsd === 'number'
              ? Math.round(meta.priceUsd * 100)
              : INITIAL_PLAN_PRICES_USD[canonicalKey]?.annualCents ?? 0;
        const monthlyCents =
          typeof meta?.monthlyPriceCents === 'number'
            ? Math.round(meta.monthlyPriceCents)
            : Math.round(annualCents / months);
        derivedList.push({
          planId: canonicalKey,
          monthlyPricePaise: annualPaise > 0 && row.id === 'mahi_starter' ? annualPaise : monthlyPaise,
          annualPricePaise: annualPaise,
          monthlyPriceCents: monthlyCents,
          annualPriceCents: annualCents,
          usdPriceCents: annualCents,
        });
      }
      setPgPublishedPricingOverrides(derivedList);
    } else {
      refreshDynamicPricingCacheFromMemory();
    }
    return;
  }

  let db: ReturnType<typeof getDatabase> | null = null;
  try {
    db = getDatabase();
    syncLandingPlansToSqlite(db);
  } catch {
    db = null;
  }

  if (db) {
    refreshDynamicPricingCacheFromDb(db);
  }
}

export function syncActivePublishedPricingVersionInSqlite(
  db: ReturnType<typeof getDatabase>,
  updates: Array<{
    planId: string;
    monthlyPricePaise?: number;
    annualPricePaise?: number;
    monthlyPriceCents?: number;
    annualPriceCents?: number;
    usdPriceCents?: number;
  }>
): void {
  if (updates.length === 0) return;
  try {
    const activeRow = db
      .prepare("SELECT version, prices_json FROM pricing_versions WHERE status = 'PUBLISHED' ORDER BY version DESC LIMIT 1")
      .get() as { version: number; prices_json?: string | null } | undefined;
    if (!activeRow?.prices_json) return;

    const existing = JSON.parse(activeRow.prices_json) as Array<Record<string, unknown>>;
    const byId = new Map<string, Record<string, unknown>>();
    for (const item of existing) {
      if (typeof item?.planId === 'string') {
        byId.set(item.planId, { ...item });
      }
    }

    for (const u of updates) {
      const canonical = u.planId === 'plan_free' ? 'free' : u.planId;
      const cur = byId.get(canonical) || { planId: canonical, currency: 'INR' };
      if (typeof u.monthlyPricePaise === 'number' && Number.isFinite(u.monthlyPricePaise)) {
        cur.monthlyPricePaise = Math.round(u.monthlyPricePaise);
      }
      if (typeof u.annualPricePaise === 'number' && Number.isFinite(u.annualPricePaise)) {
        cur.annualPricePaise = Math.round(u.annualPricePaise);
      }
      if (typeof u.usdPriceCents === 'number' && Number.isFinite(u.usdPriceCents)) {
        cur.usdPriceCents = Math.round(u.usdPriceCents);
        cur.annualPriceCents = Math.round(u.usdPriceCents);
      }
      if (typeof u.annualPriceCents === 'number' && Number.isFinite(u.annualPriceCents)) {
        cur.annualPriceCents = Math.round(u.annualPriceCents);
        if (cur.usdPriceCents === undefined) {
          cur.usdPriceCents = Math.round(u.annualPriceCents);
        }
      }
      if (typeof u.monthlyPriceCents === 'number' && Number.isFinite(u.monthlyPriceCents)) {
        cur.monthlyPriceCents = Math.round(u.monthlyPriceCents);
      }
      byId.set(canonical, cur);
    }

    const nextPricesJson = JSON.stringify(Array.from(byId.values()));
    if (nextPricesJson !== activeRow.prices_json) {
      db.prepare('UPDATE pricing_versions SET prices_json = ? WHERE version = ?').run(
        nextPricesJson,
        activeRow.version
      );
    }
  } catch {
    // pricing_versions may not be initialized in minimal unit test DBs
  }
}

export async function persistPlanPricingUpdatesAsync(
  updates: Array<{
    planId: string;
    monthlyPricePaise?: number;
    annualPricePaise?: number;
    monthlyPriceCents?: number;
    annualPriceCents?: number;
    usdPriceCents?: number;
  }>
): Promise<void> {
  if (updates.length === 0) return;
  lastCommercialPlansSyncAtMs = 0;

  const prisma = resolvePgClient(['commercial_plans'], 'CommercialPlanService');
  const now = new Date().toISOString();

  if (prisma) {
    for (const item of updates) {
      const dbId = item.planId === 'free' ? 'plan_free' : item.planId;
      if (!(LANDING_SYNCED_PLAN_IDS as readonly string[]).includes(dbId)) continue;
      const basePlan = DEFAULT_COMMERCIAL_PLANS.find((p) => p.id === dbId);
      if (!basePlan) continue;
      const months = getTermMonthsForSyncedPlan(dbId);

      const existingPg =
        (await prisma.commercial_plans.findUnique({ where: { id: dbId } })) ??
        pgPlansCache.get(dbId);
      const currentRow = existingPg as SqliteCommercialPlanRow | undefined;
      const currentSnap = currentRow
        ? derivePricingSnapshotFromSqliteRow(currentRow)
        : {
            ...buildSeedPricingMeta(basePlan),
            monthlyPricePaise: buildSeedPricingMeta(basePlan).monthlyPricePaise || 0,
            annualPricePaise: buildSeedPricingMeta(basePlan).annualPricePaise || 0,
            monthlyPriceCents: buildSeedPricingMeta(basePlan).monthlyPriceCents || 0,
            annualPriceCents: buildSeedPricingMeta(basePlan).annualPriceCents || 0,
            currency: 'INR',
          };

      const nextAnnualPaise =
        typeof item.annualPricePaise === 'number' && Number.isFinite(item.annualPricePaise)
          ? Math.round(item.annualPricePaise)
          : currentSnap.annualPricePaise;
      const nextMonthlyPaise =
        typeof item.monthlyPricePaise === 'number' && Number.isFinite(item.monthlyPricePaise)
          ? Math.round(item.monthlyPricePaise)
          : Math.round(nextAnnualPaise / months);

      const nextAnnualCents =
        typeof item.usdPriceCents === 'number' && Number.isFinite(item.usdPriceCents)
          ? Math.round(item.usdPriceCents)
          : typeof item.annualPriceCents === 'number' && Number.isFinite(item.annualPriceCents)
            ? Math.round(item.annualPriceCents)
            : currentSnap.annualPriceCents;
      const nextMonthlyCents =
        typeof item.monthlyPriceCents === 'number' && Number.isFinite(item.monthlyPriceCents)
          ? Math.round(item.monthlyPriceCents)
          : Math.round(nextAnnualCents / months);

      const priceInr = Math.round(nextAnnualPaise / 100);
      const monthlyInr = dbId === 'mahi_starter' ? priceInr : Math.round(nextMonthlyPaise / 100);
      const priceUsd = roundUsdAmount(nextAnnualCents);

      let mergedLimits: Record<string, unknown> = { ...(basePlan.limits as unknown as Record<string, unknown>) };
      if (currentRow?.limits_json) {
        try {
          mergedLimits = { ...mergedLimits, ...(JSON.parse(currentRow.limits_json) as Record<string, unknown>) };
        } catch {
          // Keep base limits
        }
      }

      const nextMeta: StoredPlanPricingMeta = {
        priceInr,
        monthlyPricePaise: dbId === 'mahi_starter' ? nextAnnualPaise : nextMonthlyPaise,
        annualPricePaise: nextAnnualPaise,
        priceUsd,
        monthlyPriceCents: nextMonthlyCents,
        annualPriceCents: nextAnnualCents,
      };
      const nextLimitsJson = buildLimitsJsonWithPricing(mergedLimits, nextMeta);

      const savedRow = await prisma.commercial_plans.upsert({
        where: { id: dbId },
        update: {
          price_monthly: monthlyInr,
          price_annual: priceInr,
          limits_json: nextLimitsJson,
          updated_at: now,
        },
        create: {
          id: dbId,
          name: currentRow?.name || basePlan.name,
          tier: currentRow?.tier || basePlan.tier,
          price_monthly: monthlyInr,
          price_annual: priceInr,
          limits_json: nextLimitsJson,
          is_active: currentRow?.is_active ?? (basePlan.isActive ? 1 : 0),
          created_at: currentRow?.created_at || basePlan.createdAt,
          updated_at: now,
        },
      });
      pgPlansCache.set(dbId, savedRow as SqliteCommercialPlanRow);
      const canonicalKey = dbId === 'plan_free' ? 'free' : dbId;
      pgPublishedOverridesCache.set(canonicalKey, {
        monthlyPricePaise: dbId === 'mahi_starter' ? nextAnnualPaise : nextMonthlyPaise,
        annualPricePaise: nextAnnualPaise,
        monthlyPriceCents: nextMonthlyCents,
        annualPriceCents: nextAnnualCents,
        currency: 'INR',
      });
    }

    refreshDynamicPricingCacheFromMemory();
    return;
  }

  let db: ReturnType<typeof getDatabase> | null = null;
  try {
    db = getDatabase();
    syncLandingPlansToSqlite(db);
  } catch {
    db = null;
  }

  for (const item of updates) {
    const dbId = item.planId === 'free' ? 'plan_free' : item.planId;
    if (!(LANDING_SYNCED_PLAN_IDS as readonly string[]).includes(dbId)) continue;
    const basePlan = DEFAULT_COMMERCIAL_PLANS.find((p) => p.id === dbId);
    if (!basePlan) continue;
    const months = getTermMonthsForSyncedPlan(dbId);

    const currentRow = db
      ? db.prepare('SELECT * FROM commercial_plans WHERE id = ?').get<SqliteCommercialPlanRow>(dbId)
      : undefined;
    const currentSnap = currentRow
      ? derivePricingSnapshotFromSqliteRow(currentRow)
      : {
          ...buildSeedPricingMeta(basePlan),
          monthlyPricePaise: buildSeedPricingMeta(basePlan).monthlyPricePaise || 0,
          annualPricePaise: buildSeedPricingMeta(basePlan).annualPricePaise || 0,
          monthlyPriceCents: buildSeedPricingMeta(basePlan).monthlyPriceCents || 0,
          annualPriceCents: buildSeedPricingMeta(basePlan).annualPriceCents || 0,
          currency: 'INR',
        };

    const nextAnnualPaise =
      typeof item.annualPricePaise === 'number' && Number.isFinite(item.annualPricePaise)
        ? Math.round(item.annualPricePaise)
        : currentSnap.annualPricePaise;
    const nextMonthlyPaise =
      typeof item.monthlyPricePaise === 'number' && Number.isFinite(item.monthlyPricePaise)
        ? Math.round(item.monthlyPricePaise)
        : Math.round(nextAnnualPaise / months);

    const nextAnnualCents =
      typeof item.usdPriceCents === 'number' && Number.isFinite(item.usdPriceCents)
        ? Math.round(item.usdPriceCents)
        : typeof item.annualPriceCents === 'number' && Number.isFinite(item.annualPriceCents)
          ? Math.round(item.annualPriceCents)
          : currentSnap.annualPriceCents;
    const nextMonthlyCents =
      typeof item.monthlyPriceCents === 'number' && Number.isFinite(item.monthlyPriceCents)
        ? Math.round(item.monthlyPriceCents)
        : Math.round(nextAnnualCents / months);

    const priceInr = Math.round(nextAnnualPaise / 100);
    const monthlyInr = dbId === 'mahi_starter' ? priceInr : Math.round(nextMonthlyPaise / 100);
    const priceUsd = roundUsdAmount(nextAnnualCents);

    let mergedLimits: Record<string, unknown> = { ...(basePlan.limits as unknown as Record<string, unknown>) };
    if (currentRow?.limits_json) {
      try {
        mergedLimits = { ...mergedLimits, ...(JSON.parse(currentRow.limits_json) as Record<string, unknown>) };
      } catch {
        // Keep base limits
      }
    }

    const nextMeta: StoredPlanPricingMeta = {
      priceInr,
      monthlyPricePaise: dbId === 'mahi_starter' ? nextAnnualPaise : nextMonthlyPaise,
      annualPricePaise: nextAnnualPaise,
      priceUsd,
      monthlyPriceCents: nextMonthlyCents,
      annualPriceCents: nextAnnualCents,
    };
    const nextLimitsJson = buildLimitsJsonWithPricing(mergedLimits, nextMeta);

    if (db) {
      db.prepare(`
        INSERT OR REPLACE INTO commercial_plans (
          id, name, tier, price_monthly, price_annual, limits_json, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        dbId,
        currentRow?.name || basePlan.name,
        currentRow?.tier || basePlan.tier,
        monthlyInr,
        priceInr,
        nextLimitsJson,
        currentRow?.is_active ?? (basePlan.isActive ? 1 : 0),
        currentRow?.created_at || basePlan.createdAt,
        now
      );
    }
  }

  if (db) {
    refreshDynamicPricingCacheFromDb(db);
  }
}

export function getAdminSyncedPlans(options?: { includeFree?: boolean }): AdminSyncedPlan[] {
  const includeFree = options?.includeFree ?? true;
  const targetIds = includeFree ? LANDING_SYNCED_PLAN_IDS : LANDING_PAID_PLAN_IDS;
  const usingPg = Boolean(resolvePgClient(['commercial_plans'], 'CommercialPlanService'));

  let db: ReturnType<typeof getDatabase> | null = null;
  if (!usingPg) {
    try {
      db = getDatabase();
      syncLandingPlansToSqlite(db);
    } catch {
      db = null;
    }
  }

  const pricingOverrides = usingPg
    ? pgPublishedOverridesCache
    : db
      ? readActivePricingOverridesSafe(db)
      : new Map<string, EffectivePlanPricingSnapshot>();
  const dbRows = usingPg
    ? pgPlansCache
    : db
      ? new Map(
          db
            .prepare('SELECT * FROM commercial_plans')
            .all<SqliteCommercialPlanRow>()
            .map((r) => [r.id, r])
        )
      : new Map<string, SqliteCommercialPlanRow>();

  return targetIds.map((id) => {
    const spec = LANDING_SYNCED_PLAN_SPECS[id];
    const basePlan = DEFAULT_COMMERCIAL_PLANS.find((p) => p.id === id) ?? DEFAULT_COMMERCIAL_PLANS[0];
    const dbRow = dbRows.get(id);
    const mappedDbPlan = dbRow ? mapRowToPlan(dbRow) : basePlan;
    const overrideKey = id === 'plan_free' ? 'free' : id;
    const override = pricingOverrides.get(overrideKey);
    const snap = dbRow
      ? derivePricingSnapshotFromSqliteRow(dbRow, override)
      : {
          ...buildSeedPricingMeta(basePlan),
          monthlyPricePaise: override?.monthlyPricePaise ?? buildSeedPricingMeta(basePlan).monthlyPricePaise ?? 0,
          annualPricePaise: override?.annualPricePaise ?? buildSeedPricingMeta(basePlan).annualPricePaise ?? 0,
          monthlyPriceCents: override?.monthlyPriceCents ?? buildSeedPricingMeta(basePlan).monthlyPriceCents ?? 0,
          annualPriceCents: override?.annualPriceCents ?? buildSeedPricingMeta(basePlan).annualPriceCents ?? 0,
          currency: 'INR',
        };

    const months = getTermMonthsForSyncedPlan(id);
    const termInr = spec.isFree ? 0 : Math.round((snap.annualPricePaise || 0) / 100);
    const monthlyEqInr = spec.isFree
      ? 0
      : id === 'mahi_starter'
        ? termInr
        : Math.round((snap.annualPricePaise || 0) / 100 / months);
    const termUsd = spec.isFree ? 0 : roundUsdAmount(snap.annualPriceCents || 0);
    const monthlyEqUsd = spec.isFree
      ? 0
      : id === 'mahi_starter'
        ? termUsd
        : roundUsdAmount(Math.round((snap.annualPriceCents || 0) / months));

    const billingLabelInr =
      id === 'mahi_starter'
        ? `1 MONTH ACCESS • ₹${termInr.toLocaleString('en-IN')} / MO`
        : id === 'mahi_growth'
          ? `6 MONTHS ACCESS • ₹${monthlyEqInr.toLocaleString('en-IN')} / MO (SAVE 72%)`
          : id === 'mahi_ultimate'
            ? `ANNUAL ACCESS • ₹${monthlyEqInr.toLocaleString('en-IN')} / MO (SAVE 79%)`
            : spec.billingLabelInr;

    const billingLabelUsd =
      id === 'mahi_starter'
        ? `1 MONTH ACCESS • $${formatUsdValue(termUsd)} / MO`
        : id === 'mahi_growth'
          ? `6 MONTHS ACCESS • $${formatUsdValue(monthlyEqUsd)} / MO (SAVE 72%)`
          : id === 'mahi_ultimate'
            ? `ANNUAL ACCESS • $${formatUsdValue(monthlyEqUsd)} / MO (SAVE 79%)`
            : spec.billingLabelUsd;

    return {
      ...mappedDbPlan,
      id,
      name: mappedDbPlan.name || spec.name,
      tier: mappedDbPlan.tier || spec.tier,
      priceMonthly: monthlyEqInr,
      priceAnnual: termInr,
      limits: { ...mappedDbPlan.limits },
      landingSlug: spec.landingSlug,
      category: spec.category,
      billingCycle: spec.billingCycle,
      termLabel: spec.termLabel,
      billingLabelInr,
      billingLabelUsd,
      defaultDurationType: spec.defaultDurationType,
      durationDays: spec.durationDays,
      priceInr: termInr,
      priceUsd: termUsd,
      monthlyEquivalentInr: monthlyEqInr,
      monthlyEquivalentUsd: monthlyEqUsd,
      savingsLabel: spec.savingsLabel,
      badge: spec.badge,
      isPopular: spec.isPopular,
      isFree: spec.isFree,
      features: [...spec.features],
    };
  });
}

export function getCommercialPlans(includeInactive = false): CommercialPlan[] {
  if (resolvePgClient(['commercial_plans'], 'CommercialPlanService')) {
    const cached = Array.from(pgPlansCache.values()).map(mapRowToPlan);
    const list = cached.length > 0 ? cached : DEFAULT_COMMERCIAL_PLANS;
    return includeInactive ? list : list.filter((p) => p.isActive);
  }

  const db = getDatabase();
  const rows = db.prepare('SELECT * FROM commercial_plans ORDER BY price_monthly ASC').all<SqliteCommercialPlanRow>();

  if (rows.length === 0) {
    // Seed default plans
    for (const p of DEFAULT_COMMERCIAL_PLANS) {
      db.prepare(`
        INSERT OR REPLACE INTO commercial_plans (
          id, name, tier, price_monthly, price_annual, limits_json, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        p.id,
        p.name,
        p.tier,
        p.priceMonthly,
        p.priceAnnual,
        JSON.stringify(p.limits),
        p.isActive ? 1 : 0,
        p.createdAt,
        p.createdAt
      );
    }
    return DEFAULT_COMMERCIAL_PLANS.filter((p) => includeInactive || p.isActive);
  }

  const plans = rows.map(mapRowToPlan);
  return includeInactive ? plans : plans.filter((p) => p.isActive);
}

export function getCommercialPlanById(planId: string): CommercialPlan | null {
  const usingPg = Boolean(resolvePgClient(['commercial_plans'], 'CommercialPlanService'));
  const db = usingPg ? null : getDatabase();
  const aliasMap: Record<string, string> = {
    starter: 'mahi_starter',
    growth: 'mahi_growth',
    ultimate: 'mahi_ultimate',
    plan_1month: 'mahi_starter',
    plan_6months: 'mahi_growth',
    plan_1year: 'mahi_ultimate',
  };
  const raw = (planId || '').toLowerCase().trim();
  const resolved = aliasMap[raw] || raw;
  const normalizedId = resolved.startsWith('mahi_')
    ? resolved
    : (resolved.startsWith('plan_') ? resolved : `plan_${resolved}`);
  let row = usingPg
    ? (pgPlansCache.get(resolved) || pgPlansCache.get(normalizedId))
    : db?.prepare('SELECT * FROM commercial_plans WHERE id = ? OR id = ?').get<SqliteCommercialPlanRow>(resolved, normalizedId);
  if (!row) {
    const directDefault =
      resolved !== 'plan_business'
        ? DEFAULT_COMMERCIAL_PLANS.find((p) => p.id === raw || p.id === resolved)
        : undefined;
    if (directDefault) {
      return directDefault;
    }

    const canonicalId = legacyPlanIdToCanonical(planId);
    const canonical = getCanonicalPlanSpec(canonicalId);
    if (canonical && canonicalId) {
      const orderTotalMonthly = calculateAuthoritativeOrderTotal({ planId: canonicalId, billingCycle: 'MONTHLY', currency: 'INR' });
      const orderTotalAnnual = calculateAuthoritativeOrderTotal({ planId: canonicalId, billingCycle: 'ANNUAL', currency: 'INR' });
      const priceMonthly = Math.round(orderTotalMonthly.totalChargeMinor / 100);
      const priceAnnual = Math.round(orderTotalAnnual.totalChargeMinor / 100);

      return {
        id: canonical.planId,
        name: canonical.displayName,
        tier: canonical.tier,
        priceMonthly,
        priceAnnual,
        limits: {
          maxProfiles: canonical.profileLimit,
          maxDevices: canonical.seatLimit || 1,
          maxConcurrentRunning: canonical.automationConcurrency || 10,
          maxProxies: canonical.proxySlotLimit ?? -1,
          maxCloudBackupProfiles: canonical.cloudBackupLimit ?? (canonical.capabilities['cloud.sync'] ? canonical.profileLimit : 0),
          proxyAccess: !!(canonical.capabilities['proxy.builtin'] || canonical.capabilities['proxy.custom']),
          cloudSync: !!canonical.capabilities['cloud.sync'],
          apiAccess: !!canonical.capabilities['api.remote'],
          rpaAutomation: !!canonical.capabilities['automation.rpa'],
          synchronizer: !!canonical.capabilities['automation.synchronizer'],
        },
        isActive: canonical.status === 'ACTIVE',
        createdAt: '2026-01-01T00:00:00.000Z',
      };
    }

    row = usingPg
      ? Array.from(pgPlansCache.values()).find((r) => r.tier.toLowerCase() === resolved.toLowerCase())
      : db?.prepare('SELECT * FROM commercial_plans WHERE LOWER(tier) = ?').get<SqliteCommercialPlanRow>(resolved.toLowerCase());
    if (row) {
      return mapRowToPlan(row);
    }

    const fallback = DEFAULT_COMMERCIAL_PLANS.find(
      (p) => p.id === resolved || p.id === planId || p.id === normalizedId || p.tier.toLowerCase() === resolved.toLowerCase()
    );
    return fallback || null;
  }
  return mapRowToPlan(row);
}

export function createCommercialPlan(dto: {
  name: string;
  tier: CommercialPlanTier;
  priceMonthly: number;
  priceAnnual: number;
  limits: CommercialPlanLimits;
  isActive?: boolean;
}, actor: { id: string; name: string; role: CommercialRole } = { id: 'admin', name: 'Admin', role: 'ADMIN' }): CommercialPlan {
  const db = getDatabase();
  const id = `plan_${dto.tier.toLowerCase()}_${Date.now()}`;
  const now = new Date().toISOString();
  const isActive = dto.isActive !== undefined ? dto.isActive : true;

  db.prepare(`
    INSERT INTO commercial_plans (
      id, name, tier, price_monthly, price_annual, limits_json, is_active, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    dto.name.trim(),
    dto.tier,
    dto.priceMonthly,
    dto.priceAnnual,
    JSON.stringify(dto.limits),
    isActive ? 1 : 0,
    now
  );

  logCommercialAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'CREATE_PLAN',
    targetType: 'PLAN',
    targetId: id,
    details: `Created new plan "${dto.name}" (${dto.tier}) with maxProfiles=${dto.limits.maxProfiles}, maxDevices=${dto.limits.maxDevices}`,
  });

  const createdPlan = getCommercialPlanById(id);
  if (!createdPlan) {
    throw new Error(`Created commercial plan ${id} could not be retrieved`);
  }
  return createdPlan;
}

export function updateCommercialPlan(
  planId: string,
  dto: Partial<{
    name: string;
    tier: CommercialPlanTier;
    priceMonthly: number;
    priceAnnual: number;
    priceUsd: number;
    priceUsdCents: number;
    limits: Partial<CommercialPlanLimits>;
    isActive: boolean;
  }>,
  actor: { id: string; name: string; role: CommercialRole } = { id: 'admin', name: 'Admin', role: 'ADMIN' }
): CommercialPlan | null {
  const db = getDatabase();
  const current = getCommercialPlanById(planId);
  if (!current) return null;

  const existingRow = db
    .prepare('SELECT * FROM commercial_plans WHERE id = ?')
    .get<SqliteCommercialPlanRow>(current.id);
  const existingMeta = extractStoredPricingMeta(existingRow?.limits_json);
  const months = getTermMonthsForSyncedPlan(current.id);

  const mergedLimits: CommercialPlanLimits = {
    ...current.limits,
    ...(dto.limits || {}),
  };

  const nextAnnualInr = dto.priceAnnual !== undefined ? dto.priceAnnual : current.priceAnnual;
  const nextMonthlyInr =
    dto.priceMonthly !== undefined
      ? dto.priceMonthly
      : dto.priceAnnual !== undefined
        ? (current.id === 'mahi_starter' ? nextAnnualInr : Math.round(nextAnnualInr / months))
        : current.priceMonthly;

  const nextAnnualPaise = Math.round(nextAnnualInr * 100);
  const nextMonthlyPaise = Math.round(nextMonthlyInr * 100);
  const nextUsdCents =
    typeof dto.priceUsdCents === 'number' && Number.isFinite(dto.priceUsdCents)
      ? Math.round(dto.priceUsdCents)
      : typeof dto.priceUsd === 'number' && Number.isFinite(dto.priceUsd)
        ? Math.round(dto.priceUsd * 100)
        : existingMeta?.annualPriceCents ??
          (typeof existingMeta?.priceUsd === 'number' ? Math.round(existingMeta.priceUsd * 100) : undefined);

  const nextMeta: StoredPlanPricingMeta | null =
    existingMeta || nextUsdCents !== undefined || dto.priceAnnual !== undefined || dto.priceMonthly !== undefined
      ? {
          ...(existingMeta || {}),
          priceInr: nextAnnualInr,
          monthlyPricePaise: nextMonthlyPaise,
          annualPricePaise: nextAnnualPaise,
          ...(nextUsdCents !== undefined
            ? {
                priceUsd: roundUsdAmount(nextUsdCents),
                annualPriceCents: nextUsdCents,
                monthlyPriceCents: Math.round(nextUsdCents / months),
              }
            : {}),
        }
      : null;

  const updated: CommercialPlan = {
    ...current,
    name: dto.name !== undefined ? dto.name.trim() : current.name,
    tier: dto.tier !== undefined ? dto.tier : current.tier,
    priceMonthly: nextMonthlyInr,
    priceAnnual: nextAnnualInr,
    limits: mergedLimits,
    isActive: dto.isActive !== undefined ? dto.isActive : current.isActive,
  };

  const now = new Date().toISOString();
  const nextLimitsJson = buildLimitsJsonWithPricing(
    updated.limits as unknown as Record<string, unknown>,
    nextMeta
  );

  db.prepare(`
    INSERT OR REPLACE INTO commercial_plans (
      id, name, tier, price_monthly, price_annual, limits_json, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    updated.id,
    updated.name,
    updated.tier,
    updated.priceMonthly,
    updated.priceAnnual,
    nextLimitsJson,
    updated.isActive ? 1 : 0,
    updated.createdAt,
    now
  );

  syncActivePublishedPricingVersionInSqlite(db, [
    {
      planId: updated.id,
      monthlyPricePaise: nextMonthlyPaise,
      annualPricePaise: nextAnnualPaise,
      ...(nextUsdCents !== undefined
        ? {
            usdPriceCents: nextUsdCents,
            annualPriceCents: nextUsdCents,
            monthlyPriceCents: Math.round(nextUsdCents / months),
          }
        : {}),
    },
  ]);
  refreshDynamicPricingCacheFromDb(db);

  logCommercialAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'UPDATE_PLAN',
    targetType: 'PLAN',
    targetId: planId,
    details: `Updated plan "${updated.name}" limits and configuration`,
  });

  return updated;
}

export async function createCommercialPlanAsync(
  dto: {
    name: string;
    tier: CommercialPlanTier;
    priceMonthly: number;
    priceAnnual: number;
    limits: CommercialPlanLimits;
    isActive?: boolean;
  },
  actor: { id: string; name: string; role: CommercialRole } = { id: 'admin', name: 'Admin', role: 'ADMIN' }
): Promise<CommercialPlan> {
  const pg = resolvePgClient(['commercial_plans'], 'CommercialPlanService');
  if (!pg) {
    return createCommercialPlan(dto, actor);
  }

  const id = `plan_${dto.tier.toLowerCase()}_${Date.now()}`;
  const now = new Date().toISOString();
  const isActive = dto.isActive !== undefined ? dto.isActive : true;
  const limitsJson = JSON.stringify(dto.limits);

  const created = await pg.commercial_plans.create({
    data: {
      id,
      name: dto.name.trim(),
      tier: dto.tier,
      price_monthly: dto.priceMonthly,
      price_annual: dto.priceAnnual,
      limits_json: limitsJson,
      is_active: isActive ? 1 : 0,
      created_at: now,
      updated_at: now,
    },
  });
  pgPlansCache.set(id, created as SqliteCommercialPlanRow);
  refreshDynamicPricingCacheFromMemory();

  await logCommercialAuditAsync({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'CREATE_PLAN',
    targetType: 'PLAN',
    targetId: id,
    details: `Created new plan "${dto.name}" (${dto.tier}) with maxProfiles=${dto.limits.maxProfiles}, maxDevices=${dto.limits.maxDevices}`,
  });

  return mapRowToPlan(created as SqliteCommercialPlanRow);
}

export async function updateCommercialPlanAsync(
  planId: string,
  dto: Parameters<typeof updateCommercialPlan>[1],
  actor: { id: string; name: string; role: CommercialRole } = { id: 'admin', name: 'Admin', role: 'ADMIN' }
): Promise<CommercialPlan | null> {
  await syncCommercialPlansWithPostgresAsync();

  const prisma = resolvePgClient(['commercial_plans'], 'CommercialPlanService');
  if (!prisma) {
    return updateCommercialPlan(planId, dto, actor);
  }

  const current = getCommercialPlanById(planId);
  if (!current) return null;

  const existingPg =
    (await prisma.commercial_plans.findUnique({ where: { id: current.id } })) ??
    pgPlansCache.get(current.id);
  const existingMeta = extractStoredPricingMeta(existingPg?.limits_json);
  const months = getTermMonthsForSyncedPlan(current.id);

  const mergedLimits: CommercialPlanLimits = {
    ...current.limits,
    ...(dto.limits || {}),
  };

  const nextAnnualInr = dto.priceAnnual !== undefined ? dto.priceAnnual : current.priceAnnual;
  const nextMonthlyInr =
    dto.priceMonthly !== undefined
      ? dto.priceMonthly
      : dto.priceAnnual !== undefined
        ? current.id === 'mahi_starter'
          ? nextAnnualInr
          : Math.round(nextAnnualInr / months)
        : current.priceMonthly;

  const nextAnnualPaise = Math.round(nextAnnualInr * 100);
  const nextMonthlyPaise = Math.round(nextMonthlyInr * 100);
  const nextUsdCents =
    typeof dto.priceUsdCents === 'number' && Number.isFinite(dto.priceUsdCents)
      ? Math.round(dto.priceUsdCents)
      : typeof dto.priceUsd === 'number' && Number.isFinite(dto.priceUsd)
        ? Math.round(dto.priceUsd * 100)
        : existingMeta?.annualPriceCents ??
          (typeof existingMeta?.priceUsd === 'number' ? Math.round(existingMeta.priceUsd * 100) : undefined);

  const nextMeta: StoredPlanPricingMeta | null =
    existingMeta || nextUsdCents !== undefined || dto.priceAnnual !== undefined || dto.priceMonthly !== undefined
      ? {
          ...(existingMeta || {}),
          priceInr: nextAnnualInr,
          monthlyPricePaise: nextMonthlyPaise,
          annualPricePaise: nextAnnualPaise,
          ...(nextUsdCents !== undefined
            ? {
                priceUsd: roundUsdAmount(nextUsdCents),
                annualPriceCents: nextUsdCents,
                monthlyPriceCents: Math.round(nextUsdCents / months),
              }
            : {}),
        }
      : null;

  const updated: CommercialPlan = {
    ...current,
    name: dto.name !== undefined ? dto.name.trim() : current.name,
    tier: dto.tier !== undefined ? dto.tier : current.tier,
    priceMonthly: nextMonthlyInr,
    priceAnnual: nextAnnualInr,
    limits: mergedLimits,
    isActive: dto.isActive !== undefined ? dto.isActive : current.isActive,
  };

  const now = new Date().toISOString();
  const nextLimitsJson = buildLimitsJsonWithPricing(
    updated.limits as unknown as Record<string, unknown>,
    nextMeta
  );

  const savedRow = await prisma.commercial_plans.upsert({
    where: { id: updated.id },
    update: {
      name: updated.name,
      tier: updated.tier,
      price_monthly: updated.priceMonthly,
      price_annual: updated.priceAnnual,
      limits_json: nextLimitsJson,
      is_active: updated.isActive ? 1 : 0,
      updated_at: now,
    },
    create: {
      id: updated.id,
      name: updated.name,
      tier: updated.tier,
      price_monthly: updated.priceMonthly,
      price_annual: updated.priceAnnual,
      limits_json: nextLimitsJson,
      is_active: updated.isActive ? 1 : 0,
      created_at: updated.createdAt,
      updated_at: now,
    },
  });

  pgPlansCache.set(updated.id, savedRow as SqliteCommercialPlanRow);
  const canonicalKey = updated.id === 'plan_free' ? 'free' : updated.id;
  pgPublishedOverridesCache.set(canonicalKey, {
    monthlyPricePaise: nextMonthlyPaise,
    annualPricePaise: nextAnnualPaise,
    monthlyPriceCents: nextMeta?.monthlyPriceCents ?? 0,
    annualPriceCents: nextMeta?.annualPriceCents ?? 0,
    currency: 'INR',
  });
  refreshDynamicPricingCacheFromMemory();

  await logCommercialAuditAsync({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'UPDATE_PLAN',
    targetType: 'PLAN',
    targetId: planId,
    details: `Updated plan "${updated.name}" limits and configuration`,
  });

  return updated;
}

function mapRowToPlan(r: SqliteCommercialPlanRow): CommercialPlan {
  const defaultPlan = DEFAULT_COMMERCIAL_PLANS.find((p) => p.id === r.id);
  const canonicalId = legacyPlanIdToCanonical(r.id);
  const canonical = getCanonicalPlanSpec(canonicalId);
  let limits: CommercialPlanLimits = defaultPlan
    ? { ...defaultPlan.limits }
    : {
        maxProfiles: canonical?.profileLimit ?? 10,
        maxDevices: canonical?.seatLimit ?? 1,
        maxConcurrentRunning: canonical?.automationConcurrency ?? 2,
        maxProxies: canonical?.proxySlotLimit ?? -1,
        maxCloudBackupProfiles: canonical?.cloudBackupLimit ?? (canonical?.capabilities?.['cloud.sync'] ? canonical?.profileLimit : 0),
        proxyAccess: true,
        cloudSync: false,
        apiAccess: false,
        rpaAutomation: false,
        synchronizer: false,
      };

  try {
    const parsedLimits = JSON.parse(r.limits_json || '{}') as Record<string, unknown>;
    const cleanLimits: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsedLimits)) {
      if (k !== '_pricing') {
        cleanLimits[k] = v;
      }
    }
    limits = { ...limits, ...cleanLimits };
  } catch (parseErr) {
    log.warn('Failed parsing plan limits_json in commercial-plan-service', {
      planId: r.id,
      err: parseErr instanceof Error ? parseErr.message : String(parseErr),
    });
  }

  return {
    id: r.id,
    name: r.name,
    tier: r.tier as CommercialPlanTier,
    priceMonthly: r.price_monthly,
    priceAnnual: r.price_annual,
    limits,
    isActive: Boolean(r.is_active),
    createdAt: r.created_at,
  };
}

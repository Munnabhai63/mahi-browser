/**
 * MAHI Platform — Single Source of Truth for Shared Plans, Quotas, Billing Cycles & Legacy Normalization
 *
 * Pure browser-safe module shared across Desktop UI, Web Portal, Landing Site, Security & Cloud Gateway.
 */

import type {
  BillingCycleType,
  CanonicalPlanId,
  CommercialPlanLimits,
  CommercialPlanTier,
  PlanCategory,
  StandardBillingCycle,
} from './types/commercial.js';

// ─── Baseline Quota & Plan Constants ──────────────────────────────────────────

export const FREE_PROFILE_LIMIT = 15;
export const PRO_PROFILE_LIMIT = 100;
export const FREE_PROXY_SLOT_LIMIT = 15;
export const TRIAL_PROFILE_LIMIT = 50;
export const DEFAULT_BUSINESS_PROFILE_LIMIT = 200;

export const TRIAL_DEFAULT_PLAN_ID: CanonicalPlanId = 'professional_50';
export const LEGACY_DEFAULT_PAID_PLAN_ID = 'plan_pro';

export const CANONICAL_PUBLIC_PAID_PLAN_IDS = ['mahi_starter', 'mahi_growth', 'mahi_ultimate'] as const;
export const CANONICAL_PUBLIC_PLAN_IDS = ['free', 'mahi_starter', 'mahi_growth', 'mahi_ultimate'] as const;

export type PublicPaidPlanId = (typeof CANONICAL_PUBLIC_PAID_PLAN_IDS)[number];
export type PublicPlanId = (typeof CANONICAL_PUBLIC_PLAN_IDS)[number];
export type LandingPlanSlug = 'free' | 'starter' | 'growth' | 'ultimate';

export const LANDING_SLUG_TO_CANONICAL_PLAN_ID: Record<LandingPlanSlug, PublicPlanId> = {
  free: 'free',
  starter: 'mahi_starter',
  growth: 'mahi_growth',
  ultimate: 'mahi_ultimate',
};

export interface SharedPublicPlanSpec {
  id: PublicPlanId;
  servicePlanId: 'plan_free' | PublicPaidPlanId;
  landingSlug: LandingPlanSlug;
  name: string;
  serviceDisplayName: string;
  tagline: string;
  tier: CommercialPlanTier;
  category: PlanCategory;
  billingCycle: 'FREE' | StandardBillingCycle;
  defaultBillingCycle?: StandardBillingCycle;
  termMonths: number;
  termLabel: string;
  billingLabelInr: string;
  billingLabelUsd: string;
  defaultDurationType: '30_DAYS' | '180_DAYS' | '1_YEAR';
  durationDays: number;
  priceInr: number;
  priceUsd: number;
  monthlyPricePaise: number;
  annualPricePaise: number;
  monthlyUsdCents: number;
  annualUsdCents: number;
  monthlyEquivalentInr: number;
  monthlyEquivalentUsd: number;
  savingsLabel: string | null;
  badge: string | null;
  isPopular: boolean;
  isFree: boolean;
  profileLimit: number;
  seatLimit: number;
  concurrentLimit: number;
  proxySlotLimit: number;
  cloudBackupLimit: number;
  cloudMinutesMonthly: number;
  proxyDataGbMonthly: number;
  apiRequestsMonthly: number;
  workspaceLimit: number;
  tierRank: number;
  desktopTermLabel: string;
  desktopRateSubtextInr: string;
  desktopRateSubtextUsd: string;
  desktopPerks: readonly string[];
  desktopCtaLabel: string;
  landingGroup1Title: string;
  landingGroup1Features: readonly string[];
  landingGroup2Title: string;
  landingGroup2Features: readonly string[];
  landingCtaText: string;
  landingCtaHref: string;
  serviceFeatures: readonly string[];
  limits: CommercialPlanLimits;
}

export const DEFAULT_PUBLIC_PLAN_SPECS: Record<PublicPlanId, SharedPublicPlanSpec> = {
  free: {
    id: 'free',
    servicePlanId: 'plan_free',
    landingSlug: 'free',
    name: 'Free Trial',
    serviceDisplayName: 'Free Trial',
    tagline: 'Try Chromium 138 + Camoufox with 15 air-gapped offline profiles.',
    tier: 'FREE',
    category: 'PERSONAL',
    billingCycle: 'FREE',
    termMonths: 0,
    termLabel: 'Free Forever',
    billingLabelInr: 'FREE FOREVER • ₹0 / MO',
    billingLabelUsd: 'FREE FOREVER • $0 / MO',
    defaultDurationType: '30_DAYS',
    durationDays: 0,
    priceInr: 0,
    priceUsd: 0,
    monthlyPricePaise: 0,
    annualPricePaise: 0,
    monthlyUsdCents: 0,
    annualUsdCents: 0,
    monthlyEquivalentInr: 0,
    monthlyEquivalentUsd: 0,
    savingsLabel: null,
    badge: 'Free Tier',
    isPopular: false,
    isFree: true,
    profileLimit: FREE_PROFILE_LIMIT,
    seatLimit: 1,
    concurrentLimit: 2,
    proxySlotLimit: FREE_PROXY_SLOT_LIMIT,
    cloudBackupLimit: 0,
    cloudMinutesMonthly: 0,
    proxyDataGbMonthly: 0,
    apiRequestsMonthly: 0,
    workspaceLimit: 0,
    tierRank: 0,
    desktopTermLabel: 'Free Forever',
    desktopRateSubtextInr: '₹0/mo • 15 Profiles',
    desktopRateSubtextUsd: '$0/mo • 15 Profiles',
    desktopPerks: [
      '15 Air-Gapped Profiles',
      'Dual Engine (Chromium 138 + Camoufox)',
      '15 Custom Proxy Slots',
      '1 Device • 2 Concurrent',
    ],
    desktopCtaLabel: 'Start Free',
    landingGroup1Title: 'Engines & Profiles',
    landingGroup1Features: [],
    landingGroup2Title: 'Stealth & Isolation',
    landingGroup2Features: [],
    landingCtaText: 'Start Free',
    landingCtaHref: '/signup?plan=free',
    serviceFeatures: [
      '15 Air-Gapped Profiles (Offline SQLite)',
      'Dual Engine (Chromium 138 + Camoufox)',
      '15 Custom Proxy Slots (HTTP/SOCKS5)',
      '1 Active Device Seat · 2 Concurrent Windows',
    ],
    limits: {
      maxProfiles: FREE_PROFILE_LIMIT,
      maxDevices: 1,
      maxConcurrentRunning: 2,
      maxProxies: FREE_PROXY_SLOT_LIMIT,
      maxCloudBackupProfiles: 0,
      proxyAccess: true,
      cloudSync: false,
      apiAccess: false,
      rpaAutomation: false,
      synchronizer: false,
    },
  },
  mahi_starter: {
    id: 'mahi_starter',
    servicePlanId: 'mahi_starter',
    landingSlug: 'starter',
    name: 'Starter',
    serviceDisplayName: 'Starter',
    tagline: 'For solo affiliates and growth operators deploying their first stealth fleet.',
    tier: 'PRO',
    category: 'PERSONAL',
    billingCycle: 'MONTHLY',
    defaultBillingCycle: 'MONTHLY',
    termMonths: 1,
    termLabel: '1 Month',
    billingLabelInr: '1 MONTH ACCESS • ₹599 / MO',
    billingLabelUsd: '1 MONTH ACCESS • $9 / MO',
    defaultDurationType: '30_DAYS',
    durationDays: 30,
    priceInr: 599,
    priceUsd: 9,
    monthlyPricePaise: 59900,
    annualPricePaise: 59900,
    monthlyUsdCents: 900,
    annualUsdCents: 900,
    monthlyEquivalentInr: 599,
    monthlyEquivalentUsd: 9,
    savingsLabel: null,
    badge: null,
    isPopular: false,
    isFree: false,
    profileLimit: 25,
    seatLimit: 1,
    concurrentLimit: 3,
    proxySlotLimit: 25,
    cloudBackupLimit: 0,
    cloudMinutesMonthly: 30,
    proxyDataGbMonthly: 0,
    apiRequestsMonthly: 0,
    workspaceLimit: 0,
    tierRank: 25,
    desktopTermLabel: '1 Month Access',
    desktopRateSubtextInr: '₹599/mo • 25 Proxy Slots',
    desktopRateSubtextUsd: '$9/mo • 25 Proxy Slots',
    desktopPerks: [
      '25 Air-Gapped Profiles',
      'Dual Engine (Chromium 138 + Camoufox)',
      'Zero CDP Artifacts',
      '1 Device • 3 Concurrent',
    ],
    desktopCtaLabel: 'Start 1 Month',
    landingGroup1Title: 'Engines & Profiles',
    landingGroup1Features: [
      '25 Air-Gapped Profiles (Offline SQLite)',
      'Dual Engine (Chromium 138 + Camoufox)',
      '25 Custom Proxy Slots (HTTP/SOCKS5)',
      '1 Active Device Seat',
    ],
    landingGroup2Title: 'Stealth & Isolation',
    landingGroup2Features: [
      'Zero CDP Artifacts (Rebrowser-Patches)',
      'Natural Bézier Curves & Typing Cadence',
      '3 Max Concurrent Browser Windows',
      '0% Instant UPI Payments (Slice UPI)',
    ],
    landingCtaText: 'Start 1 Month',
    landingCtaHref: '/signup?plan=starter',
    serviceFeatures: [
      '25 Air-Gapped Profiles (Offline SQLite)',
      'Dual Engine (Chromium 138 + Camoufox)',
      '25 Custom Proxy Slots (HTTP/SOCKS5)',
      '1 Active Device Seat · 3 Concurrent Windows',
      'Basic Visual RPA & Bezier Humanizer',
    ],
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
  },
  mahi_growth: {
    id: 'mahi_growth',
    servicePlanId: 'mahi_growth',
    landingSlug: 'growth',
    name: 'Growth',
    serviceDisplayName: 'Growth',
    tagline: 'For agile media buyer squads, scraping clusters, and multi-store operators.',
    tier: 'PRO',
    category: 'PERSONAL',
    billingCycle: 'SEMI_ANNUAL',
    defaultBillingCycle: 'SEMI_ANNUAL',
    termMonths: 6,
    termLabel: '6 Months',
    billingLabelInr: '6 MONTHS ACCESS • ₹166 / MO (SAVE 72%)',
    billingLabelUsd: '6 MONTHS ACCESS • $2.5 / MO (SAVE 72%)',
    defaultDurationType: '180_DAYS',
    durationDays: 180,
    priceInr: 999,
    priceUsd: 15,
    monthlyPricePaise: 16650,
    annualPricePaise: 99900,
    monthlyUsdCents: 250,
    annualUsdCents: 1500,
    monthlyEquivalentInr: 166,
    monthlyEquivalentUsd: 2.5,
    savingsLabel: 'SAVE 72%',
    badge: 'Popular',
    isPopular: true,
    isFree: false,
    profileLimit: PRO_PROFILE_LIMIT,
    seatLimit: 1,
    concurrentLimit: 10,
    proxySlotLimit: -1,
    cloudBackupLimit: 25,
    cloudMinutesMonthly: 30,
    proxyDataGbMonthly: 2,
    apiRequestsMonthly: 1000,
    workspaceLimit: 0,
    tierRank: 50,
    desktopTermLabel: '6 Months Access',
    desktopRateSubtextInr: '₹166/mo (Save 72%) • 25 Cloud Backups',
    desktopRateSubtextUsd: '$2.5/mo (Save 72%) • 25 Cloud Backups',
    desktopPerks: [
      '100 Air-Gapped Profiles',
      'Unlimited Custom Proxies & Perturbation',
      'Visual RPA, Cookie Warmer & API',
      '1 Device • 10 Concurrent',
    ],
    desktopCtaLabel: 'Get Growth (6 Months)',
    landingGroup1Title: 'Engines & Unlocked Quotas',
    landingGroup1Features: [
      '100 High-Entropy Profiles (Offline SQLite)',
      'Unlimited Custom Proxies (BYOP)',
      'Unlimited Fingerprint Perturbation & Re-gen',
      'Unlimited Bulk Cookie & Session Importer',
    ],
    landingGroup2Title: 'Workflows & Cloud Backup',
    landingGroup2Features: [
      'Visual RPA Studio & Cookie Warmer',
      '25 Encrypted Cloud Backup Profiles',
      '10 Concurrent Running Windows',
      'Priority Chat & Ticket Support',
    ],
    landingCtaText: 'Get Growth (6 Months)',
    landingCtaHref: '/signup?plan=growth',
    serviceFeatures: [
      '100 High-Entropy Profiles (Offline SQLite)',
      'Unlimited Custom Proxies (BYOP)',
      '25 Encrypted Cloud Backup Profiles',
      'Visual RPA Studio, Cookie Warmer & Remote API',
      '1 Active Device Seat · 10 Concurrent Windows',
    ],
    limits: {
      maxProfiles: PRO_PROFILE_LIMIT,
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
  },
  mahi_ultimate: {
    id: 'mahi_ultimate',
    servicePlanId: 'mahi_ultimate',
    landingSlug: 'ultimate',
    name: 'Ultimate',
    serviceDisplayName: 'Ultimate',
    tagline: 'For enterprise fleets requiring unlimited offline profiles and dedicated VIP support.',
    tier: 'BUSINESS',
    category: 'BUSINESS',
    billingCycle: 'ANNUAL',
    defaultBillingCycle: 'ANNUAL',
    termMonths: 12,
    termLabel: '1 Year',
    billingLabelInr: 'ANNUAL ACCESS • ₹125 / MO (SAVE 79%)',
    billingLabelUsd: 'ANNUAL ACCESS • $2.0 / MO (SAVE 79%)',
    defaultDurationType: '1_YEAR',
    durationDays: 365,
    priceInr: 1499,
    priceUsd: 24,
    monthlyPricePaise: 12492,
    annualPricePaise: 149900,
    monthlyUsdCents: 200,
    annualUsdCents: 2400,
    monthlyEquivalentInr: 125,
    monthlyEquivalentUsd: 2.0,
    savingsLabel: 'SAVE 79%',
    badge: 'Best Value',
    isPopular: false,
    isFree: false,
    profileLimit: 1000000,
    seatLimit: 2,
    concurrentLimit: 25,
    proxySlotLimit: -1,
    cloudBackupLimit: -1,
    cloudMinutesMonthly: 100,
    proxyDataGbMonthly: 10,
    apiRequestsMonthly: 10000,
    workspaceLimit: 2,
    tierRank: 100,
    desktopTermLabel: '1 Year Access',
    desktopRateSubtextInr: '₹125/mo (Save 79%) • Unlimited Backup & 2 Devices',
    desktopRateSubtextUsd: '$2.0/mo (Save 79%) • Unlimited Backup & 2 Devices',
    desktopPerks: [
      'Unlimited Offline SQLite Profiles',
      'Unlimited Cloud Backup & Workspaces',
      'Unlimited RPA & Playwright API',
      '2 Devices • 25 Concurrent • VIP SLA',
    ],
    desktopCtaLabel: 'Get Ultimate (1 Year)',
    landingGroup1Title: 'Unlimited Fleets & Hardware',
    landingGroup1Features: [
      'Unlimited Air-Gapped Profiles (Offline SQLite)',
      'Unlimited Dual-Engine Stealth Fingerprints',
      'Unlimited Proxy Management & Routing',
      'Unlimited RPA & Headless Playwright API',
    ],
    landingGroup2Title: 'Governance & VIP Support',
    landingGroup2Features: [
      'Encrypted Cloud Backup & Workspace Sync',
      '2 Authorized Device Workspaces',
      'Up to 25 Concurrent Running Windows',
      '24/7 Dedicated VIP WhatsApp Support',
    ],
    landingCtaText: 'Get Ultimate (1 Year)',
    landingCtaHref: '/signup?plan=ultimate',
    serviceFeatures: [
      'Unlimited Air-Gapped Profiles (Offline SQLite)',
      'Unlimited Custom Proxies & Cloud Backup Sync',
      'Unlimited RPA & Headless Playwright API',
      '2 Authorized Device Workspaces · 25 Concurrent Windows',
      '24/7 Dedicated VIP WhatsApp Support',
    ],
    limits: {
      maxProfiles: 1000000,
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
  },
};

// ─── Legacy Plan Normalization Boundary ───────────────────────────────────────

export const LEGACY_PLAN_ALIAS_MAP: Readonly<Record<string, CanonicalPlanId>> = {
  free: 'free',
  plan_free: 'free',
  starter: 'mahi_starter',
  growth: 'mahi_growth',
  ultimate: 'mahi_ultimate',
  plan_1month: 'mahi_starter',
  plan_6months: 'mahi_growth',
  plan_1year: 'mahi_ultimate',
  annual: 'mahi_ultimate',
  yearly: 'mahi_ultimate',
  mahi_starter: 'mahi_starter',
  mahi_growth: 'mahi_growth',
  mahi_ultimate: 'mahi_ultimate',
  pro_10: 'professional_10',
  professional_10: 'professional_10',
  pro_25: 'professional_25',
  professional_25: 'professional_25',
  pro_50: 'professional_50',
  professional_50: 'professional_50',
  trial_50: 'professional_50',
  pro_100: 'professional_100',
  professional_100: 'professional_100',
  pro: 'professional_100',
  trial: 'professional_100',
  plan_pro: 'professional_100',
  team: 'business_growth',
  team_50: 'business_starter',
  team_100: 'business_growth',
  team_200: 'business_scale',
  team_300: 'business_enterprise',
  business: 'business_growth',
  business_starter: 'business_starter',
  business_growth: 'business_growth',
  business_scale: 'business_scale',
  business_enterprise: 'business_enterprise',
  plan_business: 'business_growth',
  enterprise: 'business_enterprise',
  enterprise_custom: 'enterprise_custom',
  plan_enterprise: 'enterprise_custom',
};

const BUSINESS_CANONICAL_PLANS = new Set<CanonicalPlanId>([
  'mahi_ultimate',
  'business_starter',
  'business_growth',
  'business_scale',
  'business_enterprise',
  'enterprise_custom',
]);

export interface NormalizeLegacyPlanOptions {
  emptyFallback?: CanonicalPlanId | null;
  unknownFallback?: CanonicalPlanId | null;
}

/**
 * Single canonical legacy-plan normalizer used at ingest and entitlement boundaries.
 * Maps legacy PG plan IDs (plan_pro, plan_business, plan_enterprise, professional_*, team_*)
 * and short website aliases cleanly to CanonicalPlanId while preserving unknown/null behavior.
 */
export function normalizeLegacyPlanId(
  rawPlanId?: string | null,
  options?: NormalizeLegacyPlanOptions
): CanonicalPlanId | null {
  const emptyFallback = options && 'emptyFallback' in options ? (options.emptyFallback ?? null) : 'free';
  const unknownFallback = options?.unknownFallback ?? null;

  const norm = (rawPlanId || '').trim().toLowerCase();
  if (!norm) return emptyFallback;

  const mapped = LEGACY_PLAN_ALIAS_MAP[norm];
  return mapped ?? unknownFallback;
}

/**
 * Normalizes internal PG plan strings to legacy client-status response aliases
 * expected by shipped v1.x desktop clients (/v1/account/status).
 */
export function normalizeClientStatusPlanAlias(rawPlanId: string): string {
  if (rawPlanId === 'plan_free') return 'free';
  if (rawPlanId === 'plan_enterprise') return 'enterprise';
  if (rawPlanId === 'plan_business') return 'business';
  return rawPlanId;
}

export function isTrialPlanId(planId?: string | null): boolean {
  const norm = (planId || '').trim().toLowerCase();
  return norm === 'professional_50' || norm === 'trial_50' || norm === 'trial';
}

export function isPaidPlanId(planId?: string | null): boolean {
  if (!planId) return false;
  const p = planId.toLowerCase().trim();
  if (!p || p === 'free' || p === 'plan_free') return false;

  const canonical = normalizeLegacyPlanId(p, { emptyFallback: null, unknownFallback: null });
  if (canonical) return canonical !== 'free';

  return (
    p.startsWith('mahi_') ||
    p.startsWith('plan_') ||
    p.startsWith('pro_') ||
    p.startsWith('professional_') ||
    p.startsWith('business_') ||
    p.startsWith('team_')
  );
}

export function isBusinessPlanId(planId?: string | null): boolean {
  if (!planId) return false;
  const p = planId.toLowerCase().trim();
  if (!p) return false;

  const canonical = normalizeLegacyPlanId(p, { emptyFallback: null, unknownFallback: null });
  if (canonical) return BUSINESS_CANONICAL_PLANS.has(canonical);

  return p.startsWith('business_') || p.startsWith('team_');
}

export function getDefaultProfileQuotaForPlan(planId?: string | null): number {
  const norm = (planId || '').toLowerCase().trim();
  if (!norm || norm === 'free' || norm === 'plan_free') return FREE_PROFILE_LIMIT;
  if (norm === 'trial' || norm === 'trial_50' || norm === 'professional_50') return TRIAL_PROFILE_LIMIT;
  if (norm === 'starter' || norm === 'mahi_starter' || norm === 'plan_1month' || norm === 'professional_25' || norm === 'pro_25') {
    return 25;
  }
  if (isBusinessPlanId(norm)) return DEFAULT_BUSINESS_PROFILE_LIMIT;
  if (isPaidPlanId(norm)) return PRO_PROFILE_LIMIT;
  return FREE_PROFILE_LIMIT;
}

export type PlanBadgeLabel = 'ENTERPRISE' | 'TEAM' | 'BUSINESS' | 'TRIAL' | 'PRO' | 'STARTER' | 'FREE';

export interface PlanDisplaySummary {
  currentPlan: string;
  isBusiness: boolean;
  isPro: boolean;
  isPaidOrTrial: boolean;
  badgeLabel: PlanBadgeLabel;
  workspaceBadgeTitle: string;
}

/**
 * Shared UI plan summary helper eliminating duplicated plan-string checks across Desktop components.
 */
export function getPlanDisplaySummary(params: {
  plan?: string | null;
  fallbackPlanName?: string | null;
  tier?: string | null;
  isPro?: boolean;
  isLicensePro?: boolean;
}): PlanDisplaySummary {
  const rawPrimary = (params.plan || params.fallbackPlanName || '').trim().toLowerCase();
  const explicitTier = (params.tier || '').trim().toUpperCase();

  const isAccountPaid = Boolean(
    params.isPro ||
    explicitTier === 'PRO' ||
    explicitTier === 'BUSINESS' ||
    explicitTier === 'ENTERPRISE' ||
    isPaidPlanId(rawPrimary) ||
    isPaidPlanId(params.fallbackPlanName)
  );
  const isPro = Boolean(params.isLicensePro || isAccountPaid);
  const currentPlan = rawPrimary || (isPro ? 'pro' : 'free');
  const isBusiness = Boolean(
    explicitTier === 'BUSINESS' ||
    explicitTier === 'ENTERPRISE' ||
    isBusinessPlanId(currentPlan) ||
    isBusinessPlanId(params.fallbackPlanName)
  );
  const isPaidOrTrial = Boolean(isBusiness || isPro || isPaidPlanId(currentPlan));

  let badgeLabel: PlanBadgeLabel = 'FREE';
  if (isBusiness) {
    const canonical = normalizeLegacyPlanId(currentPlan, { emptyFallback: null, unknownFallback: null });
    if (canonical === 'enterprise_custom' || canonical === 'business_enterprise') {
      badgeLabel = currentPlan.includes('team') ? 'TEAM' : 'ENTERPRISE';
    } else if (currentPlan.includes('team')) {
      badgeLabel = 'TEAM';
    } else {
      badgeLabel = 'BUSINESS';
    }
  } else if (currentPlan === 'trial' || currentPlan === 'trial_50') {
    badgeLabel = 'TRIAL';
  } else if (currentPlan === 'starter' || currentPlan === 'mahi_starter') {
    badgeLabel = 'STARTER';
  } else if (isPro) {
    badgeLabel = 'PRO';
  }

  const workspaceBadgeTitle =
    badgeLabel === 'ENTERPRISE'
      ? 'MAHI ENTERPRISE'
      : badgeLabel === 'TEAM'
        ? 'MAHI TEAM'
        : badgeLabel === 'BUSINESS'
          ? 'MAHI BUSINESS'
          : badgeLabel === 'TRIAL'
            ? 'MAHI TRIAL'
            : isPro
              ? 'MAHI PRO'
              : 'MAHI FREE';

  return {
    currentPlan,
    isBusiness,
    isPro,
    isPaidOrTrial,
    badgeLabel,
    workspaceBadgeTitle,
  };
}

/**
 * Shared fallback capability resolver when explicit server capabilities map is absent.
 */
export function hasPlanCapabilityFallback(
  params: { plan?: string | null; isPro?: boolean; tier?: string | null },
  capability: string
): boolean {
  if (capability === 'profile.basic' || capability === 'proxy.custom') return true;
  const normalizedTier = (params.tier || '').trim().toUpperCase();
  const isBusiness =
    normalizedTier === 'BUSINESS' ||
    normalizedTier === 'ENTERPRISE' ||
    isBusinessPlanId(params.plan);

  if (capability === 'workspace.team') {
    return isBusiness;
  }

  return Boolean(isBusiness || params.isPro || normalizedTier === 'PRO' || isPaidPlanId(params.plan));
}

// ─── Shared Billing Cycle & Formatting Helpers ────────────────────────────────

export function normalizeStandardBillingCycle(raw?: string | null): StandardBillingCycle | null {
  const upper = (raw || '').trim().toUpperCase();
  if (upper === 'MONTHLY' || upper === 'SEMI_ANNUAL' || upper === 'ANNUAL') {
    return upper;
  }
  return null;
}

export function getBillingCycleForPublicPlan(planId?: string | null): StandardBillingCycle {
  const norm = (planId || '').trim().toLowerCase();
  if (norm === 'starter' || norm === 'mahi_starter' || norm === 'plan_1month') return 'MONTHLY';
  if (norm === 'growth' || norm === 'mahi_growth' || norm === 'plan_6months') return 'SEMI_ANNUAL';
  return 'ANNUAL';
}

export function resolveBillingCyclePeriod(
  rawCycle?: string | null,
  planId?: string | null,
  catalogDefaultCycle?: BillingCycleType
): BillingCycleType {
  const canonicalId = planId ? normalizeLegacyPlanId(planId) : null;
  const upper = (rawCycle || '').toUpperCase().trim();

  if (
    upper === 'SEMI_ANNUAL' ||
    upper === 'SEMIANNUAL' ||
    upper === '6_MONTHS' ||
    upper === '6MONTHS' ||
    upper === '6M' ||
    upper === 'HALF_YEARLY'
  ) {
    return 'SEMI_ANNUAL';
  }
  if (upper === 'QUARTERLY' || upper === '3_MONTHS' || upper === '3MONTHS' || upper === '3M') {
    return 'QUARTERLY';
  }
  if (upper === 'MONTHLY' || upper === '1_MONTH' || upper === '1MONTH' || upper === '1M') {
    return canonicalId === 'mahi_growth' ? 'SEMI_ANNUAL' : 'MONTHLY';
  }
  if (upper === 'ANNUAL' || upper === 'YEARLY' || upper === '1_YEAR' || upper === '1YEAR' || upper === '1Y') {
    if (canonicalId === 'mahi_growth') return 'SEMI_ANNUAL';
    return 'ANNUAL';
  }

  if (catalogDefaultCycle) {
    return catalogDefaultCycle;
  }
  if (canonicalId === 'mahi_growth') return 'SEMI_ANNUAL';
  if (canonicalId === 'mahi_ultimate') return 'ANNUAL';
  return 'MONTHLY';
}

export function getTermMonthsForPublicPlan(planId: string): number {
  const norm = (planId || '').trim().toLowerCase();
  if (norm === 'growth' || norm === 'mahi_growth') return 6;
  if (norm === 'ultimate' || norm === 'mahi_ultimate') return 12;
  return 1;
}

export function formatUsdMonthlyRateText(priceUsd: number, months: number, savePct: number, suffix?: string): string {
  const monthlyUsd = months === 1 ? priceUsd : Number((priceUsd / months).toFixed(2));
  const formatted = Number.isInteger(monthlyUsd) ? String(monthlyUsd) : monthlyUsd.toFixed(2);
  const base = `$${formatted}/mo${savePct > 0 ? ` (Save ${savePct}%)` : ''}`;
  return suffix ? `${base} • ${suffix}` : base;
}

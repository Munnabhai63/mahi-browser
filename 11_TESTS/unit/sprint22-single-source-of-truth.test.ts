import { describe, it, expect } from 'vitest';
import {
  CANONICAL_PUBLIC_PAID_PLAN_IDS,
  CANONICAL_PUBLIC_PLAN_IDS,
  DEFAULT_PUBLIC_PLAN_SPECS,
  FREE_PROFILE_LIMIT as SHARED_FREE_PROFILE_LIMIT,
  PRO_PROFILE_LIMIT as SHARED_PRO_PROFILE_LIMIT,
  normalizeLegacyPlanId,
  normalizeClientStatusPlanAlias,
  isPaidPlanId,
  isBusinessPlanId,
  getPlanDisplaySummary,
  hasPlanCapabilityFallback,
  getBillingCycleForPublicPlan,
  resolveBillingCyclePeriod,
} from '../../10_CONFIG/shared/plans.js';
import { FREE_PROFILE_LIMIT, PRO_PROFILE_LIMIT } from '../../10_CONFIG/freemium-limits.js';
import { AutomationStepSchema, AutomationWorkflowSchema } from '../../10_CONFIG/shared/validation/schemas.js';
import { AUTOMATION_STEP_TYPES, type AutomationStepType } from '../../10_CONFIG/shared/types/automation.js';
import { BRAND_CONFIG } from '../../10_CONFIG/brand-config.js';
import { APP_VERSION } from '../../10_CONFIG/shared/version.js';
import { BRAND } from '../../landing/lib/brand.js';
import { DESKTOP_PLANS } from '../../01_UI/components/account/account-plan-config.js';
import { PRICING_PLANS } from '../../landing/components/pricing/pricing-data.js';
import type {
  RemoteActiveSessionRecord as SharedRemoteActiveSessionRecord,
  RemoteProfileRecord as SharedRemoteProfileRecord,
} from '../../10_CONFIG/shared/types/remote-api.js';
import type {
  RemoteActiveSessionRecord as ClientRemoteActiveSessionRecord,
  RemoteProfileRecord as ClientRemoteProfileRecord,
} from '../../01_UI/web/api/api-client.js';

describe('Layer 2 Sprint 2.2: Single Source of Truth (Shared Plans, Types & Schemas)', () => {
  it('unifies plan constants across 10_CONFIG, Desktop UI, and Landing Portal', () => {
    expect(FREE_PROFILE_LIMIT).toBe(SHARED_FREE_PROFILE_LIMIT);
    expect(PRO_PROFILE_LIMIT).toBe(SHARED_PRO_PROFILE_LIMIT);
    expect(CANONICAL_PUBLIC_PLAN_IDS).toEqual(['free', 'mahi_starter', 'mahi_growth', 'mahi_ultimate']);
    expect(CANONICAL_PUBLIC_PAID_PLAN_IDS).toEqual(['mahi_starter', 'mahi_growth', 'mahi_ultimate']);

    for (const id of CANONICAL_PUBLIC_PAID_PLAN_IDS) {
      const spec = DEFAULT_PUBLIC_PLAN_SPECS[id];
      const desktopPlan = DESKTOP_PLANS.find((p) => p.id === id);
      const landingPlan = PRICING_PLANS.find((p) => p.id === spec.landingSlug);

      expect(desktopPlan?.priceInr).toBe(spec.priceInr);
      expect(desktopPlan?.priceUsd).toBe(spec.priceUsd);
      expect(desktopPlan?.profiles).toBe(spec.profileLimit);
      expect(desktopPlan?.billingCycle).toBe(spec.defaultBillingCycle);

      expect(landingPlan?.priceINR).toBe(spec.priceInr);
      expect(landingPlan?.priceUSD).toBe(spec.priceUsd);
      expect(getBillingCycleForPublicPlan(spec.landingSlug)).toBe(spec.defaultBillingCycle);
    }
  });

  it('normalizes all legacy PG and website plan aliases at one canonical boundary', () => {
    expect(normalizeLegacyPlanId('plan_free')).toBe('free');
    expect(normalizeLegacyPlanId('starter')).toBe('mahi_starter');
    expect(normalizeLegacyPlanId('growth')).toBe('mahi_growth');
    expect(normalizeLegacyPlanId('ultimate')).toBe('mahi_ultimate');
    expect(normalizeLegacyPlanId('professional_10')).toBe('professional_10');
    expect(normalizeLegacyPlanId('professional_25')).toBe('professional_25');
    expect(normalizeLegacyPlanId('professional_50')).toBe('professional_50');
    expect(normalizeLegacyPlanId('professional_100')).toBe('professional_100');
    expect(normalizeLegacyPlanId('plan_pro')).toBe('professional_100');
    expect(normalizeLegacyPlanId('plan_business')).toBe('business_growth');
    expect(normalizeLegacyPlanId('plan_enterprise')).toBe('enterprise_custom');
    expect(normalizeLegacyPlanId('team_50')).toBe('business_starter');
    expect(normalizeLegacyPlanId('team_300')).toBe('business_enterprise');
    expect(normalizeLegacyPlanId('nonexistent_plan')).toBeNull();

    expect(normalizeClientStatusPlanAlias('plan_free')).toBe('free');
    expect(normalizeClientStatusPlanAlias('plan_enterprise')).toBe('enterprise');
    expect(normalizeClientStatusPlanAlias('plan_business')).toBe('business');
    expect(normalizeClientStatusPlanAlias('mahi_ultimate')).toBe('mahi_ultimate');

    expect(isPaidPlanId('free')).toBe(false);
    expect(isPaidPlanId('plan_free')).toBe(false);
    expect(isPaidPlanId('unknown')).toBe(false);
    expect(isPaidPlanId('plan_pro')).toBe(true);
    expect(isPaidPlanId('mahi_starter')).toBe(true);
    expect(isBusinessPlanId('plan_pro')).toBe(false);
    expect(isBusinessPlanId('plan_business')).toBe(true);
    expect(isBusinessPlanId('plan_enterprise')).toBe(true);
    expect(isBusinessPlanId('mahi_ultimate')).toBe(true);

    expect(resolveBillingCyclePeriod('6_months', 'mahi_growth')).toBe('SEMI_ANNUAL');
    expect(getPlanDisplaySummary({ plan: 'plan_enterprise' }).badgeLabel).toBe('ENTERPRISE');
    expect(hasPlanCapabilityFallback({ plan: 'plan_enterprise' }, 'workspace.team')).toBe(true);
    expect(hasPlanCapabilityFallback({ plan: 'mahi_starter' }, 'workspace.team')).toBe(false);
    expect(hasPlanCapabilityFallback({ plan: 'mahi_starter' }, 'automation.rpa')).toBe(true);
  });

  it('validates all AutomationStepType variants including logic/wait/hover steps in Zod schema', () => {
    const stepTypes: AutomationStepType[] = [...AUTOMATION_STEP_TYPES];
    expect(stepTypes).toContain('WAIT_FOR_SELECTOR');
    expect(stepTypes).toContain('HOVER');
    expect(stepTypes).toContain('ASSERT_ELEMENT');
    expect(stepTypes).toContain('SET_VARIABLE');
    expect(stepTypes).toContain('CONDITION_IF');
    expect(stepTypes).toContain('LOOP');

    for (const [idx, stepType] of stepTypes.entries()) {
      const parsed = AutomationStepSchema.parse({
        id: `step_${idx}`,
        order: idx,
        type: stepType,
      });
      expect(parsed.type).toBe(stepType);
    }

    const workflow = AutomationWorkflowSchema.parse({
      name: 'Logic & Loop Flow',
      steps: [
        { id: 's1', order: 0, type: 'WAIT_FOR_SELECTOR', target: '#ready', timeoutMs: 5000 },
        { id: 's2', order: 1, type: 'HOVER', target: '.menu-item' },
        { id: 's3', order: 2, type: 'ASSERT_ELEMENT', target: '.badge' },
        { id: 's4', order: 3, type: 'SET_VARIABLE', target: 'count', value: '3' },
        {
          id: 's5',
          order: 4,
          type: 'CONDITION_IF',
          condition: { operator: 'VARIABLE_EQUALS', target: 'count', expectedValue: '3', elseAction: 'SKIP' },
        },
        {
          id: 's6',
          order: 5,
          type: 'LOOP',
          loopConfig: { loopType: 'COUNT', maxIterations: 3, iterationDelayMs: 100 },
        },
      ],
    });
    expect(workflow.steps).toHaveLength(6);
  });

  it('aligns BRAND_CONFIG, landing BRAND version/legal/support metadata, and Remote API DTO types', () => {
    expect(BRAND_CONFIG.version).toBe(APP_VERSION);
    expect(BRAND.version).toBe(APP_VERSION);
    expect(BRAND_CONFIG.supportEmail).toBe(BRAND.officialEmail);
    expect(BRAND_CONFIG.businessEmail).toBe(BRAND.hubEmail);
    expect(BRAND_CONFIG.legal.sellerName).toBe(BRAND.legal.sellerName);
    expect(BRAND_CONFIG.legal.grievanceOfficerEmail).toBe(BRAND.legal.grievanceOfficerEmail);

    const sharedProfile: SharedRemoteProfileRecord = { id: 'prof_1', name: 'Sample' };
    const clientProfile: ClientRemoteProfileRecord = sharedProfile;
    const sharedSession: SharedRemoteActiveSessionRecord = { id: 'sess_1', deviceName: 'Win11' };
    const clientSession: ClientRemoteActiveSessionRecord = sharedSession;
    expect(clientProfile.id).toBe('prof_1');
    expect(clientSession.id).toBe('sess_1');
  });
});

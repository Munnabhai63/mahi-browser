/**
 * MAHI Browser — Funnel Analytics Service
 * Privacy-safe conversion funnel event tracking and reporting.
 * Strictly NEVER stores passwords, payment credentials, or browsing history.
 */

import crypto from 'node:crypto';
import { getDatabase } from '../../06_DATABASE/connection.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('funnel-service');

export type FunnelEventName =
  | 'trial_cta_clicked'
  | 'signup_started'
  | 'signup_completed'
  | 'email_verified'
  | 'trial_activated'
  | 'checkout_started'
  | 'payment_completed'
  | 'download_started'
  | 'desktop_first_login';

export interface FunnelEventDTO {
  eventName: FunnelEventName;
  userId?: string;
  anonymousId?: string;
  planId?: string;
  billingCycle?: string;
  sourceUrl?: string;
  ipAddress?: string;
  metadata?: Record<string, unknown>;
}

export interface FunnelMetricsSummary {
  trialCtaClicks: number;
  landingCtaClicks: number;
  signupStarts: number;
  signupCompletions: number;
  emailVerifications: number;
  trialActivations: number;
  checkoutStarts: number;
  paymentCompletions: number;
  paidConversions: number;
  downloads: number;
  downloadsStarted: number;
  desktopLogins: number;
  conversionRateTrialToDownload: number;
  conversionRateSignupToTrial: number;
  signupRate: number;
  downloadRate: number;
  overallConversionRate: number;
}

function buildFunnelPayload(dto: FunnelEventDTO, id: string, now: string) {
  return {
    id,
    event_name: dto.eventName,
    user_id: dto.userId || null,
    anonymous_id: dto.anonymousId || null,
    plan_id: dto.planId || null,
    billing_cycle: dto.billingCycle || null,
    source_url: dto.sourceUrl || null,
    ip_address: dto.ipAddress || null,
    metadata_json: JSON.stringify(dto.metadata || {}),
    created_at: now,
  };
}

function summarizeFunnelCounts(countMap: Record<string, number>): FunnelMetricsSummary {
  const trialCtaClicks = countMap.trial_cta_clicked || 0;
  const signupStarts = countMap.signup_started || 0;
  const signupCompletions = countMap.signup_completed || 0;
  const emailVerifications = countMap.email_verified || 0;
  const trialActivations = countMap.trial_activated || 0;
  const checkoutStarts = countMap.checkout_started || 0;
  const paymentCompletions = countMap.payment_completed || 0;
  const downloads = countMap.download_started || 0;
  const desktopLogins = countMap.desktop_first_login || 0;

  const conversionRateSignupToTrial =
    signupCompletions > 0 ? Math.round((trialActivations / signupCompletions) * 100) : 0;
  const conversionRateTrialToDownload =
    trialActivations > 0 ? Math.round((downloads / trialActivations) * 100) : 0;

  return {
    trialCtaClicks,
    landingCtaClicks: trialCtaClicks,
    signupStarts,
    signupCompletions,
    emailVerifications,
    trialActivations,
    checkoutStarts,
    paymentCompletions,
    paidConversions: paymentCompletions,
    downloads,
    downloadsStarted: downloads,
    desktopLogins,
    conversionRateTrialToDownload,
    conversionRateSignupToTrial,
    signupRate: conversionRateSignupToTrial,
    downloadRate: conversionRateTrialToDownload,
    overallConversionRate: conversionRateTrialToDownload,
  };
}

export async function recordFunnelEventAsync(
  dto: FunnelEventDTO
): Promise<{ success: boolean; eventId?: string; error?: string }> {
  const pg = resolvePgClient(['funnel_events'], 'FunnelService');
  if (!pg) {
    return recordFunnelEvent(dto);
  }
  const id = `fne_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  try {
    await pg.funnel_events.create({ data: buildFunnelPayload(dto, id, now) });
    return { success: true, eventId: id };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function recordFunnelEvent(dto: FunnelEventDTO): { success: boolean; eventId?: string; error?: string } {
  const id = `fne_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const pg = resolvePgClient(['funnel_events'], 'FunnelService');

  if (pg) {
    void pg.funnel_events
      .create({ data: buildFunnelPayload(dto, id, now) })
      .catch((err: unknown) => {
        log.warn('Failed writing funnel event to PostgreSQL', {
          eventName: dto.eventName,
          err: err instanceof Error ? err.message : String(err),
        });
      });
    return { success: true, eventId: id };
  }

  const db = getDatabase();
  try {
    db.prepare(`
      INSERT INTO funnel_events (
        id, event_name, user_id, anonymous_id, plan_id,
        billing_cycle, source_url, ip_address, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      dto.eventName,
      dto.userId || null,
      dto.anonymousId || null,
      dto.planId || null,
      dto.billingCycle || null,
      dto.sourceUrl || null,
      dto.ipAddress || null,
      JSON.stringify(dto.metadata || {}),
      now
    );

    return { success: true, eventId: id };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function getFunnelMetricsAsync(): Promise<FunnelMetricsSummary> {
  const pg = resolvePgClient(['funnel_events'], 'FunnelService');
  if (!pg) {
    return getFunnelMetrics();
  }

  try {
    const countMap: Record<string, number> = {};
    if (typeof pg.funnel_events.groupBy === 'function') {
      const grouped = await pg.funnel_events.groupBy({
        by: ['event_name'],
        _count: { _all: true },
      });
      for (const r of grouped) {
        const count =
          typeof r._count === 'object' && r._count !== null && '_all' in r._count
            ? Number((r._count as { _all: number })._all)
            : 0;
        countMap[r.event_name] = count;
      }
    } else {
      const rows = await pg.funnel_events.findMany({ select: { event_name: true } });
      for (const r of rows) {
        countMap[r.event_name] = (countMap[r.event_name] || 0) + 1;
      }
    }
    return summarizeFunnelCounts(countMap);
  } catch (err) {
    log.warn('Failed reading funnel metrics from PostgreSQL', {
      err: err instanceof Error ? err.message : String(err),
    });
    return summarizeFunnelCounts({});
  }
}

export function getFunnelMetrics(): FunnelMetricsSummary {
  const db = getDatabase();

  try {
    const rows = db.prepare(`
      SELECT event_name, COUNT(*) as count
      FROM funnel_events
      GROUP BY event_name
    `).all() as { event_name: string; count: number }[];

    const countMap: Record<string, number> = {};
    for (const r of rows) {
      countMap[r.event_name] = Number(r.count);
    }

    return summarizeFunnelCounts(countMap);
  } catch {
    return summarizeFunnelCounts({});
  }
}

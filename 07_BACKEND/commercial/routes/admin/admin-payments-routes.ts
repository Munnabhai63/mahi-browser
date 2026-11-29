import { sendJSON, parseBody } from '../router-shared.js';
import { sendSafeError, validateStrictBody } from '../../../utils/app-error.js';
import {
  AdminCreatePlanSchema,
  AdminUpdatePlanSchema,
  AdminPricingDraftSchema,
  AdminPricingPublishSchema,
  AdminActionSecretOnlySchema,
  AdminRevokeLicenseSchema,
  AdminExtendLicenseSchema,
  AdminPaymentDecisionSchema,
  AdminReviewClaimDecisionSchema,
} from '../../validation/commercial-schemas.js';
import {
  listReviewClaimsAdmin,
  approveReviewClaim,
  rejectReviewClaim,
} from '../../review-reward-service.js';
import {
  adminListPlans,
  adminListLicenses,
  adminListPayments,
} from '../../admin-data-service.js';
import {
  createCommercialPlanAsync,
  updateCommercialPlanAsync,
} from '../../commercial-plan-service.js';
import {
  getAllPricingVersions,
  getActivePricingVersion,
  createPricingDraft,
  updatePricingDraft,
  previewPricingChangesAsync as previewPricingChanges,
  publishPricingVersionAsync,
  rollbackPricingAsync,
  getAdminRevenueSummaryAsync,
  getProviderSyncStatus,
  buildAdminPlanCatalogAsync,
  syncPricingFromPostgresAsync,
  persistPricingVersionsToPostgresAsync,
} from '../../pricing-admin-service.js';
import { revokeLicense, extendLicense } from '../../../../04_LICENSING/license-engine.js';
import { paymentService } from '../../payment-service.js';
import { type AdminRouteContext, requireAdminAccess } from './admin-shared.js';
import type { AdminPricingDraft } from '../../../../10_CONFIG/shared/types/commercial.js';
import { createLogger } from '../../../utils/logger.js';
const log = createLogger('admin-payments-routes');

/** Handles admin plans, pricing versions, licenses, and manual payment approval routes. */
export async function handleAdminPaymentRoutes(ctx: AdminRouteContext): Promise<boolean> {
  const { req, res, pathname, method, parsedUrl } = ctx;

  if (pathname === '/api/v1/admin/plans' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res);
    if (!adminGate.ok) return true;
    const paidOnlyParam = (parsedUrl.searchParams.get('paidOnly') || '').toLowerCase();
    const includeFreeParam = (parsedUrl.searchParams.get('includeFree') || '').toLowerCase();
    const paidOnly = paidOnlyParam === 'true' || paidOnlyParam === '1' || includeFreeParam === 'false';
    const { items: plans } = await adminListPlans(true, { syncedOnly: true, paidOnly });
    sendJSON(res, 200, { success: true, data: plans });
    return true;
  }

  if (pathname === '/api/v1/admin/plans' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminCreatePlanSchema, rawBody, res);
    if (!parsed.ok) return true;
    const newPlan = await createCommercialPlanAsync(parsed.data as unknown as Parameters<typeof createCommercialPlanAsync>[0], adminGate.actor);
    sendJSON(res, 201, { success: true, data: newPlan });
    return true;
  }

  const planIdMatch = pathname.match(/^\/api\/v1\/admin\/plans\/([a-zA-Z0-9_-]+)$/);
  if (planIdMatch && method === 'PUT') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminUpdatePlanSchema, rawBody, res);
    if (!parsed.ok) return true;
    const planId = planIdMatch[1];
    const updated = await updateCommercialPlanAsync(
      planId,
      parsed.data as unknown as Parameters<typeof updateCommercialPlanAsync>[1],
      adminGate.actor
    );
    sendJSON(res, updated ? 200 : 404, { success: Boolean(updated), data: updated });
    return true;
  }

  if (pathname === '/api/v1/admin/pricing/catalog' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res);
    if (!adminGate.ok) return true;
    try {
      const catalog = await buildAdminPlanCatalogAsync();
      sendJSON(res, 200, { success: true, data: catalog });
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 500 });
    }
    return true;
  }

  if (pathname === '/api/v1/admin/pricing/versions' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res);
    if (!adminGate.ok) return true;
    await syncPricingFromPostgresAsync();
    sendJSON(res, 200, { success: true, data: getAllPricingVersions() });
    return true;
  }

  if (pathname === '/api/v1/admin/pricing/active' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res);
    if (!adminGate.ok) return true;
    await syncPricingFromPostgresAsync();
    sendJSON(res, 200, { success: true, data: getActivePricingVersion() });
    return true;
  }

  if (pathname === '/api/v1/admin/pricing/draft' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminPricingDraftSchema, rawBody, res);
    if (!parsed.ok) return true;
    try {
      await syncPricingFromPostgresAsync();
      const draft = createPricingDraft(parsed.data as unknown as Partial<AdminPricingDraft>, adminGate.actor.id, adminGate.actor.name);
      await persistPricingVersionsToPostgresAsync();
      sendJSON(res, 201, { success: true, data: draft });
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 400 });
    }
    return true;
  }

  const pricingDraftUpdateMatch = pathname.match(/^\/api\/v1\/admin\/pricing\/draft\/(\d+)$/);
  if (pricingDraftUpdateMatch && method === 'PUT') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminPricingDraftSchema, rawBody, res);
    if (!parsed.ok) return true;
    try {
      await syncPricingFromPostgresAsync();
      const version = parseInt(pricingDraftUpdateMatch[1], 10);
      const updated = updatePricingDraft(version, parsed.data as unknown as Partial<AdminPricingDraft>, adminGate.actor.id, adminGate.actor.name);
      if (updated) await persistPricingVersionsToPostgresAsync();
      sendJSON(res, updated ? 200 : 404, { success: Boolean(updated), data: updated });
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 400 });
    }
    return true;
  }

  const pricingPreviewMatch = pathname.match(/^\/api\/v1\/admin\/pricing\/preview\/(\d+)$/);
  if (pricingPreviewMatch && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res);
    if (!adminGate.ok) return true;
    try {
      await syncPricingFromPostgresAsync();
      const version = parseInt(pricingPreviewMatch[1], 10);
      const preview = await previewPricingChanges(version);
      sendJSON(res, 200, { success: true, data: preview });
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 404 });
    }
    return true;
  }

  const pricingPublishMatch = pathname.match(/^\/api\/v1\/admin\/pricing\/publish\/(\d+)$/);
  if (pricingPublishMatch && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminPricingPublishSchema, rawBody, res);
    if (!parsed.ok) return true;
    try {
      const version = parseInt(pricingPublishMatch[1], 10);
      const resPublish = await publishPricingVersionAsync(version, adminGate.actor.id, adminGate.actor.name);
      sendJSON(res, resPublish.success ? 200 : 400, resPublish);
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 400 });
    }
    return true;
  }

  const pricingRollbackMatch = pathname.match(/^\/api\/v1\/admin\/pricing\/rollback\/(\d+)$/);
  if (pricingRollbackMatch && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminActionSecretOnlySchema, rawBody, res);
    if (!parsed.ok) return true;
    try {
      const version = parseInt(pricingRollbackMatch[1], 10);
      const rolledBack = await rollbackPricingAsync(version, adminGate.actor.id, adminGate.actor.name);
      sendJSON(res, rolledBack.success ? 200 : 400, rolledBack);
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 400 });
    }
    return true;
  }

  if (pathname === '/api/v1/admin/pricing/revenue-summary' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res);
    if (!adminGate.ok) return true;
    sendJSON(res, 200, { success: true, data: await getAdminRevenueSummaryAsync() });
    return true;
  }

  if (pathname === '/api/v1/admin/pricing/provider-sync-status' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res);
    if (!adminGate.ok) return true;
    sendJSON(res, 200, { success: true, data: getProviderSyncStatus() });
    return true;
  }

  if (pathname === '/api/v1/admin/licenses' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res);
    if (!adminGate.ok) return true;
    const status = parsedUrl.searchParams.get('status') || undefined;
    const search = parsedUrl.searchParams.get('search') || undefined;
    const { items: licenses } = await adminListLicenses({ status, searchQuery: search });
    sendJSON(res, 200, { success: true, data: licenses });
    return true;
  }

  if (pathname === '/api/v1/admin/licenses' && method === 'POST') {
    const body = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, body);
    if (!adminGate.ok) return true;
    sendJSON(res, 403, {
      success: false,
      error: 'License minting is disabled in the app. Contact support.',
    });
    return true;
  }

  if (pathname === '/api/v1/admin/licenses/revoke' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminRevokeLicenseSchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    try {
      const ok = await revokeLicense(body.licenseId, body.reason);
      sendJSON(res, ok ? 200 : 404, { success: ok });
      return true;
    } catch (e: unknown) {
      log.error('[LicenseEngine][CRITICAL] admin license op failed', e instanceof Error ? e.message : String(e));
      sendJSON(res, 500, { success: false, error: 'License operation failed.' });
      return true;
    }
  }

  if (pathname === '/api/v1/admin/licenses/extend' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminExtendLicenseSchema, rawBody, res);
    if (!parsed.ok) return true;
    try {
      const record = await extendLicense(parsed.data);
      sendJSON(res, record ? 200 : 404, { success: Boolean(record), data: record });
      return true;
    } catch (e: unknown) {
      log.error('[LicenseEngine][CRITICAL] admin license op failed', e instanceof Error ? e.message : String(e));
      sendJSON(res, 500, { success: false, error: 'License operation failed.' });
      return true;
    }
  }

  if (pathname === '/api/v1/admin/payments' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res);
    if (!adminGate.ok) return true;
    const status = parsedUrl.searchParams.get('status') || undefined;
    const { items: payments } = await adminListPayments({ status });
    sendJSON(res, 200, { success: true, data: payments, payments });
    return true;
  }

  const paymentApproveMatch = pathname.match(/^\/api\/v1\/admin\/payments\/([a-zA-Z0-9_-]+)\/approve$/);
  if (paymentApproveMatch && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminPaymentDecisionSchema, rawBody, res);
    if (!parsed.ok) return true;
    const paymentId = paymentApproveMatch[1];
    try {
      const result = await paymentService.approveManualPayment(paymentId, adminGate.actor);
      sendJSON(res, 200, {
        success: true,
        payment_id: paymentId,
        status: 'SUCCEEDED',
        message: 'Payment approved successfully.',
        data: result,
      });
      return true;
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 400 });
      return true;
    }
  }

  const paymentRejectMatch = pathname.match(/^\/api\/v1\/admin\/payments\/([a-zA-Z0-9_-]+)\/reject$/);
  if (paymentRejectMatch && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminPaymentDecisionSchema, rawBody, res);
    if (!parsed.ok) return true;
    const paymentId = paymentRejectMatch[1];
    const reason = parsed.data.reason || 'Payment rejected by administrator';
    try {
      const result = await paymentService.rejectManualPayment(paymentId, adminGate.actor, reason);
      sendJSON(res, 200, {
        success: true,
        payment_id: paymentId,
        status: result.status || 'REJECTED',
        message: 'Payment rejected successfully.',
        reason,
        data: result,
      });
      return true;
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 400 });
      return true;
    }
  }

  if (pathname === '/api/v1/admin/review-claims' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res);
    if (!adminGate.ok) return true;
    const status = parsedUrl.searchParams.get('status') || undefined;
    try {
      const result = await listReviewClaimsAdmin({ status });
      sendJSON(res, 200, {
        success: true,
        data: result.items,
        claims: result.items,
        pendingCount: result.pendingCount,
      });
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 500 });
    }
    return true;
  }

  const reviewApproveMatch = pathname.match(/^\/api\/v1\/admin\/review-claims\/([a-zA-Z0-9_-]+)\/approve$/);
  if (reviewApproveMatch && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminReviewClaimDecisionSchema, rawBody, res);
    if (!parsed.ok) return true;
    const claimId = reviewApproveMatch[1];
    try {
      const result = await approveReviewClaim(claimId, adminGate.actor, { ipAddress: ctx.clientIp });
      sendJSON(res, 200, {
        success: true,
        claim: result.claim,
        data: result.claim,
        appliedRewardType: result.appliedRewardType,
        newProfileQuota: result.newProfileQuota,
        newExpiresAt: result.newExpiresAt,
        message: 'Review claim approved and reward credited.',
      });
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 400 });
    }
    return true;
  }

  const reviewRejectMatch = pathname.match(/^\/api\/v1\/admin\/review-claims\/([a-zA-Z0-9_-]+)\/reject$/);
  if (reviewRejectMatch && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody);
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(AdminReviewClaimDecisionSchema, rawBody, res);
    if (!parsed.ok) return true;
    const claimId = reviewRejectMatch[1];
    try {
      const result = await rejectReviewClaim(claimId, adminGate.actor, parsed.data.reason, { ipAddress: ctx.clientIp });
      sendJSON(res, 200, {
        success: true,
        claim: result.claim,
        data: result.claim,
        message: 'Review claim marked as rejected.',
      });
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 400 });
    }
    return true;
  }

  return false;
}

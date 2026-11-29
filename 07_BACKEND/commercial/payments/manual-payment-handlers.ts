import crypto from 'node:crypto';
import { getDatabase } from '../../../06_DATABASE/connection.js';
import type { BillingCycleType, CommercialRole } from '../../../10_CONFIG/shared/types/commercial.js';
import { calculateAuthoritativeOrderTotal, normalizeBillingCycle } from '../canonical-plan-catalog.js';
import { syncCommercialPlansWithPostgresAsync } from '../commercial-plan-service.js';
import { logCommercialAudit } from '../commercial-audit-service.js';
import { getEmailProvider } from '../../../05_AUTH/email-service.js';
import { getRuntimeContactConfig } from '../../../10_CONFIG/contact-config.js';
import { getUserById } from '../commercial-auth-service.js';
import { getCentralUserByIdAsync } from '../../../05_AUTH/central-auth-service.js';
import { assertNotEmergencyFrozen } from '../../services/kill-switch-service.js';
import {
  type CommercialPaymentRow,
  type PaymentInvoiceRecord,
  type PaymentProviderType,
  type UserSubscriptionSummary,
  isPgUniqueViolation,
  resolveCommercialPlan,
  resolvePgBillingClient,
  withPgTransaction,
} from './payment-types.js';
import { activateSubscriptionFromPaymentImpl } from './payment-activation.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('manual-payment-handlers');

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface SqliteIdRow {
  id: string;
}

function parsePaymentMetadata(metadataJson: string | null, paymentId: string, context: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(metadataJson || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch (parseErr) {
    log.warn(`Failed parsing payment metadata_json before ${context}`, {
      paymentId,
      err: errMsg(parseErr),
    });
    return {};
  }
}

export async function submitManualUpiPaymentImpl(params: {
  userId: string;
  planId: string;
  billingCycle?: BillingCycleType | string;
  utr: string;
  amountPaise?: number;
  proofAsset?: string;
  extraMembers?: number;
  extraProxyGb?: number;
}): Promise<{ paymentId: string; status: string; utr: string; amountPaise: number; createdAt: string }> {
  await assertNotEmergencyFrozen('manual_upi_checkout');
  await syncCommercialPlansWithPostgresAsync();
  const cleanUtr = (params.utr || '').trim();

  if (!cleanUtr || cleanUtr.length < 6 || cleanUtr.length > 30 || !/^[a-zA-Z0-9]+$/.test(cleanUtr)) {
    throw new Error('INVALID_UTR: Transaction reference must be 6-30 alphanumeric characters.');
  }

  const plan = resolveCommercialPlan(params.planId);
  if (!plan?.isActive) {
    throw new Error(`Selected plan "${params.planId}" is not available for purchase.`);
  }

  const cycle = normalizeBillingCycle(params.billingCycle, plan.id);
  const orderTotal = calculateAuthoritativeOrderTotal({
    planId: params.planId,
    billingCycle: cycle,
    currency: 'INR',
    extraMembers: params.extraMembers,
    extraProxyGb: params.extraProxyGb,
  });
  const amountPaise = orderTotal.totalChargeMinor;

  const paymentId = `pay_upi_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const externalOrderId = `upi_ord_${Date.now()}`;
  const now = new Date().toISOString();

  const pgClient = resolvePgBillingClient(['commercial_payments']);
  if (pgClient) {
    await withPgTransaction(pgClient, async (tx) => {
      if (!tx.commercial_payments) {
        throw new Error('PG commercial_payments delegate unavailable');
      }
      const existing = await tx.commercial_payments.findFirst({
        where: {
          OR: [{ external_payment_id: cleanUtr }, { id: cleanUtr }],
        },
      });
      if (existing) {
        throw new Error('UTR_ALREADY_EXISTS: This UTR has already been submitted.');
      }

      try {
        await tx.commercial_payments.create({
          data: {
            id: paymentId,
            user_id: params.userId,
            subscription_id: null,
            provider: 'manual_upi',
            external_order_id: externalOrderId,
            external_payment_id: cleanUtr,
            amount_cents: amountPaise,
            currency: 'INR',
            status: 'PENDING_VERIFICATION',
            plan_id: plan.id,
            billing_cycle: cycle,
            receipt_url: params.proofAsset || null,
            metadata_json: JSON.stringify({
              utr: cleanUtr,
              proofAsset: params.proofAsset,
              submittedAt: now,
              extraMembers: params.extraMembers || 0,
              extraProxyGb: params.extraProxyGb || 0,
              orderTotal,
            }),
            created_at: now,
            updated_at: now,
          },
        });
      } catch (err: unknown) {
        if (isPgUniqueViolation(err)) {
          throw new Error('UTR_ALREADY_EXISTS: This UTR has already been submitted.');
        }
        throw err;
      }

      if (typeof tx.commercial_audit_logs?.create === 'function') {
        try {
          await tx.commercial_audit_logs.create({
            data: {
              id: crypto.randomUUID(),
              actor_id: params.userId,
              actor_name: 'USER',
              actor_role: 'USER',
              action: 'UPI_UTR_SUBMITTED',
              target_type: 'PAYMENT',
              target_id: paymentId,
              details: `UPI ₹${amountPaise / 100} pending — UTR ${cleanUtr} — plan ${plan.id}`,
              ip_address: null,
              result: 'SUCCESS',
              created_at: now,
            },
          });
        } catch (auditErr) {
          log.debug('Skipped PostgreSQL audit log write for manual UPI submission', {
            paymentId,
            err: errMsg(auditErr),
          });
        }
      }
    });
  } else {
    const db = getDatabase();
    const insertUpiSqlite = () => {
      const existing = db
        .prepare('SELECT id FROM commercial_payments WHERE external_payment_id = ?')
        .get(cleanUtr) as unknown as SqliteIdRow | undefined;
      if (existing) {
        throw new Error('UTR_ALREADY_EXISTS: This UTR has already been submitted.');
      }

      db.prepare(`
        INSERT INTO commercial_payments (
          id, user_id, subscription_id, provider, external_order_id, external_payment_id,
          amount_cents, currency, status, plan_id, billing_cycle, receipt_url, metadata_json,
          created_at, updated_at
        ) VALUES (?, ?, NULL, 'manual_upi', ?, ?, ?, 'INR', 'PENDING_VERIFICATION', ?, ?, ?, ?, ?, ?)
      `).run(
        paymentId,
        params.userId,
        externalOrderId,
        cleanUtr,
        amountPaise,
        plan.id,
        cycle,
        params.proofAsset || null,
        JSON.stringify({
          utr: cleanUtr,
          proofAsset: params.proofAsset,
          submittedAt: now,
          extraMembers: params.extraMembers || 0,
          extraProxyGb: params.extraProxyGb || 0,
          orderTotal,
        }),
        now,
        now
      );
    };

    if (typeof db.transaction === 'function') {
      db.transaction(insertUpiSqlite)();
    } else {
      insertUpiSqlite();
    }

    try {
      await logCommercialAudit({
        actorId: params.userId,
        actorName: 'USER',
        actorRole: 'USER',
        action: 'UPI_UTR_SUBMITTED',
        targetType: 'PAYMENT',
        targetId: paymentId,
        details: `UPI ₹${amountPaise / 100} pending — UTR ${cleanUtr} — plan ${plan.id}`,
      });
    } catch (auditErr) {
      log.debug('Skipped SQLite audit log write for manual UPI submission', {
        paymentId,
        err: errMsg(auditErr),
      });
    }
  }

  try {
    const emailProvider = getEmailProvider();
    const adminEmail = process.env.ADMIN_PAYMENT_EMAIL || getRuntimeContactConfig().supportEmail;
    const amountInr = `₹${(amountPaise / 100).toFixed(2)}`;
    await emailProvider.sendBillingAlert(
      adminEmail,
      paymentId,
      amountInr,
      `UPI UTR ${cleanUtr} pending admin approval`,
      {
        planName: plan.name || plan.id,
        userId: params.userId,
        submittedAt: now,
        instruction: 'Please review and approve from the admin panel.',
      }
    );
  } catch (err: unknown) {
    log.warn(`[PaymentService] admin UTR notification failed: ${errMsg(err)}`);
  }

  return {
    paymentId,
    status: 'PENDING_VERIFICATION',
    utr: cleanUtr,
    amountPaise,
    createdAt: now,
  };
}

export async function submitManualCryptoPaymentImpl(params: {
  userId: string;
  planId: string;
  billingCycle?: BillingCycleType | string;
  txHash: string;
  network?: string;
  proofAsset?: string;
  extraMembers?: number;
  extraProxyGb?: number;
}): Promise<{
  paymentId: string;
  status: string;
  txHash: string;
  amountCents: number;
  currency: string;
  network: string;
  walletAddress: string;
  createdAt: string;
}> {
  await assertNotEmergencyFrozen('manual_crypto_checkout');
  await syncCommercialPlansWithPostgresAsync();
  const cleanHash = (params.txHash || '').trim();
  if (!/^[a-fA-F0-9]{64}$/.test(cleanHash)) {
    throw new Error('INVALID_TX_HASH: Please enter a valid 64-character TRON (TRC-20) transaction hash.');
  }

  const plan = resolveCommercialPlan(params.planId);
  if (!plan?.isActive || plan.tier === 'FREE') {
    throw new Error(`Selected plan "${params.planId}" is not available for purchase.`);
  }

  const cycle = normalizeBillingCycle(params.billingCycle, plan.id);
  const orderTotal = calculateAuthoritativeOrderTotal({
    planId: params.planId,
    billingCycle: cycle,
    currency: 'USD',
    extraMembers: params.extraMembers,
    extraProxyGb: params.extraProxyGb,
  });
  const amountCents = orderTotal.totalChargeMinor;
  const runtimeContact = getRuntimeContactConfig();
  const network = (params.network || runtimeContact.usdt.network || 'TRC-20 (TRON)').trim();
  const walletAddress = (runtimeContact.usdt.address || '').trim();

  const paymentId = `pay_usdt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const externalOrderId = `usdt_ord_${Date.now()}`;
  const now = new Date().toISOString();
  const metaJson = JSON.stringify({
    txHash: cleanHash,
    network,
    walletAddress,
    proofAsset: params.proofAsset,
    submittedAt: now,
    extraMembers: params.extraMembers || 0,
    extraProxyGb: params.extraProxyGb || 0,
    orderTotal,
  });

  const pgClient = resolvePgBillingClient(['commercial_payments']);
  if (pgClient) {
    await withPgTransaction(pgClient, async (tx) => {
      if (!tx.commercial_payments) {
        throw new Error('PG commercial_payments delegate unavailable');
      }
      const existing = await tx.commercial_payments.findFirst({
        where: {
          OR: [{ external_payment_id: cleanHash }, { id: cleanHash }],
        },
      });
      if (existing) {
        throw new Error('TX_HASH_ALREADY_EXISTS: This transaction hash has already been submitted.');
      }

      try {
        await tx.commercial_payments.create({
          data: {
            id: paymentId,
            user_id: params.userId,
            subscription_id: null,
            provider: 'manual_usdt_trc20',
            external_order_id: externalOrderId,
            external_payment_id: cleanHash,
            amount_cents: amountCents,
            currency: 'USD',
            status: 'PENDING_VERIFICATION',
            plan_id: plan.id,
            billing_cycle: cycle,
            receipt_url: params.proofAsset || null,
            metadata_json: metaJson,
            created_at: now,
            updated_at: now,
          },
        });
      } catch (err: unknown) {
        if (isPgUniqueViolation(err)) {
          throw new Error('TX_HASH_ALREADY_EXISTS: This transaction hash has already been submitted.');
        }
        throw err;
      }

      if (typeof tx.commercial_audit_logs?.create === 'function') {
        try {
          await tx.commercial_audit_logs.create({
            data: {
              id: crypto.randomUUID(),
              actor_id: params.userId,
              actor_name: 'USER',
              actor_role: 'USER',
              action: 'CRYPTO_TX_SUBMITTED',
              target_type: 'PAYMENT',
              target_id: paymentId,
              details: `USDT ($${(amountCents / 100).toFixed(2)} ${network}) pending — TX ${cleanHash} — plan ${plan.id}`,
              ip_address: null,
              result: 'SUCCESS',
              created_at: now,
            },
          });
        } catch (auditErr) {
          log.debug('Skipped PostgreSQL audit log write for manual USDT submission', {
            paymentId,
            err: errMsg(auditErr),
          });
        }
      }
    });
  } else {
    const db = getDatabase();
    const insertUsdtSqlite = () => {
      const existing = db
        .prepare('SELECT id FROM commercial_payments WHERE external_payment_id = ?')
        .get(cleanHash) as unknown as SqliteIdRow | undefined;
      if (existing) {
        throw new Error('TX_HASH_ALREADY_EXISTS: This transaction hash has already been submitted.');
      }

      db.prepare(`
        INSERT INTO commercial_payments (
          id, user_id, subscription_id, provider, external_order_id, external_payment_id,
          amount_cents, currency, status, plan_id, billing_cycle, receipt_url, metadata_json,
          created_at, updated_at
        ) VALUES (?, ?, NULL, 'manual_usdt_trc20', ?, ?, ?, 'USD', 'PENDING_VERIFICATION', ?, ?, ?, ?, ?, ?)
      `).run(
        paymentId,
        params.userId,
        externalOrderId,
        cleanHash,
        amountCents,
        plan.id,
        cycle,
        params.proofAsset || null,
        metaJson,
        now,
        now
      );
    };

    if (typeof db.transaction === 'function') {
      db.transaction(insertUsdtSqlite)();
    } else {
      insertUsdtSqlite();
    }

    try {
      await logCommercialAudit({
        actorId: params.userId,
        actorName: 'USER',
        actorRole: 'USER',
        action: 'CRYPTO_TX_SUBMITTED',
        targetType: 'PAYMENT',
        targetId: paymentId,
        details: `USDT ($${(amountCents / 100).toFixed(2)} ${network}) pending — TX ${cleanHash} — plan ${plan.id}`,
      });
    } catch (auditErr) {
      log.debug('Skipped SQLite audit log write for manual crypto submission', {
        paymentId,
        err: errMsg(auditErr),
      });
    }
  }

  try {
    const emailProvider = getEmailProvider();
    const adminEmail = process.env.ADMIN_PAYMENT_EMAIL || getRuntimeContactConfig().supportEmail;
    const amountUsd = `$${(amountCents / 100).toFixed(2)} USD`;
    await emailProvider.sendBillingAlert(
      adminEmail,
      paymentId,
      amountUsd,
      `USDT (${network}) TX ${cleanHash} pending admin approval`,
      {
        planName: plan.name || plan.id,
        userId: params.userId,
        submittedAt: now,
        instruction: 'Please verify on TronScan and approve from the admin panel.',
      }
    );
  } catch (err: unknown) {
    log.warn(`[PaymentService] admin crypto notification failed: ${errMsg(err)}`);
  }

  return {
    paymentId,
    status: 'PENDING_VERIFICATION',
    txHash: cleanHash,
    amountCents,
    currency: 'USD',
    network,
    walletAddress,
    createdAt: now,
  };
}

export async function approveManualPaymentImpl(
  paymentId: string,
  adminActor: { id: string; name: string; role?: CommercialRole | string }
): Promise<{ success: boolean; paymentId: string; status: string; userId: string }> {
  const pgClient = resolvePgBillingClient([
    'commercial_payments',
    'commercial_subscriptions',
    'commercial_billing_invoices',
    'licenses',
    'auth_users',
  ]);

  let payment: CommercialPaymentRow;
  let actResult: {
    subscription: UserSubscriptionSummary;
    invoice: PaymentInvoiceRecord;
    licence: { rawKey: string; keyMasked: string } | null;
    planSyncFailed?: boolean;
  };

  if (pgClient) {
    const txOutcome = await withPgTransaction(pgClient, async (tx) => {
      if (!tx.commercial_payments) {
        throw new Error('PG commercial_payments delegate unavailable');
      }
      let lockedPayment: CommercialPaymentRow | null = null;
      if (typeof tx.$queryRaw === 'function') {
        const rows = (await tx.$queryRaw`
          SELECT * FROM commercial_payments
          WHERE id = ${paymentId} OR external_payment_id = ${paymentId}
          LIMIT 1 FOR UPDATE
        `) as CommercialPaymentRow[];
        lockedPayment = rows?.[0] || null;
      } else {
        lockedPayment = await tx.commercial_payments.findFirst({
          where: {
            OR: [{ id: paymentId }, { external_payment_id: paymentId }],
          },
        });
      }

      if (!lockedPayment) {
        throw new Error(`Payment record "${paymentId}" not found.`);
      }
      if (lockedPayment.status !== 'PENDING_VERIFICATION') {
        throw new Error(`Payment is not pending verification (current status: ${lockedPayment.status}).`);
      }

      const claimNow = new Date().toISOString();
      if (typeof tx.commercial_payments.updateMany === 'function') {
        const claimed = await tx.commercial_payments.updateMany({
          where: { id: lockedPayment.id, status: 'PENDING_VERIFICATION' },
          data: { status: 'SUCCEEDED', updated_at: claimNow },
        });
        if (claimed?.count !== 1) {
          throw new Error('Payment is not pending verification (already processed).');
        }
      } else {
        await tx.commercial_payments.update({
          where: { id: lockedPayment.id },
          data: { status: 'SUCCEEDED', updated_at: claimNow },
        });
      }

      const meta = parsePaymentMetadata(lockedPayment.metadata_json, lockedPayment.id, 'PG approval');

      const activated = await activateSubscriptionFromPaymentImpl({
        userId: lockedPayment.user_id,
        planId: lockedPayment.plan_id,
        billingCycle: lockedPayment.billing_cycle,
        amountCents: lockedPayment.amount_cents,
        currency: lockedPayment.currency,
        provider: lockedPayment.provider as PaymentProviderType,
        externalPaymentId: lockedPayment.external_payment_id || lockedPayment.id,
        externalOrderId: lockedPayment.external_order_id || undefined,
        receiptUrl: lockedPayment.receipt_url || undefined,
        metadata: meta,
        tx,
        targetPaymentId: lockedPayment.id,
        alreadyClaimedPaymentId: lockedPayment.id,
      });

      const isCrypto = lockedPayment.provider === 'manual_usdt_trc20';
      const methodLabel = isCrypto ? 'USDT TRC-20' : 'manual UPI';
      const refLabel = isCrypto ? 'TX' : 'UTR';

      if (typeof tx.commercial_audit_logs?.create === 'function') {
        await tx.commercial_audit_logs.create({
          data: {
            id: crypto.randomUUID(),
            actor_id: adminActor.id,
            actor_name: adminActor.name,
            actor_role: adminActor.role || 'ADMIN',
            action: 'APPROVE_MANUAL_PAYMENT',
            target_type: 'PAYMENT',
            target_id: lockedPayment.id,
            details: `Approved ${methodLabel} payment ${lockedPayment.id} for user ${lockedPayment.user_id} (${refLabel}: ${lockedPayment.external_payment_id})`,
            ip_address: null,
            result: 'SUCCESS',
            created_at: new Date().toISOString(),
          },
        });
      }

      return { lockedPayment, activated };
    });

    payment = txOutcome.lockedPayment;
    actResult = txOutcome.activated;
  } else {
    const db = getDatabase();
    const claimSqlite = (): CommercialPaymentRow => {
      const row = db
        .prepare('SELECT * FROM commercial_payments WHERE id = ? OR external_payment_id = ?')
        .get(paymentId, paymentId) as unknown as CommercialPaymentRow | undefined;

      if (!row) {
        throw new Error(`Payment record "${paymentId}" not found.`);
      }
      if (row.status !== 'PENDING_VERIFICATION') {
        throw new Error(`Payment is not pending verification (current status: ${row.status}).`);
      }

      const claimNow = new Date().toISOString();
      const upd = db
        .prepare("UPDATE commercial_payments SET status = 'SUCCEEDED', updated_at = ? WHERE id = ? AND status = 'PENDING_VERIFICATION'")
        .run(claimNow, row.id);
      if (upd.changes !== 1) {
        throw new Error('Payment is not pending verification (already processed).');
      }
      return row;
    };

    payment = typeof db.transaction === 'function' ? db.transaction(claimSqlite)() : claimSqlite();

    const meta = parsePaymentMetadata(payment.metadata_json, payment.id, 'SQLite approval');

    actResult = await activateSubscriptionFromPaymentImpl({
      userId: payment.user_id,
      planId: payment.plan_id,
      billingCycle: payment.billing_cycle,
      amountCents: payment.amount_cents,
      currency: payment.currency,
      provider: payment.provider as PaymentProviderType,
      externalPaymentId: payment.external_payment_id || payment.id,
      externalOrderId: payment.external_order_id || undefined,
      receiptUrl: payment.receipt_url || undefined,
      metadata: meta,
      targetPaymentId: payment.id,
      alreadyClaimedPaymentId: payment.id,
    });

    const isCrypto = payment.provider === 'manual_usdt_trc20';
    const methodLabel = isCrypto ? 'USDT TRC-20' : 'manual UPI';
    const refLabel = isCrypto ? 'TX' : 'UTR';
    try {
      logCommercialAudit({
        actorId: adminActor.id,
        actorName: adminActor.name,
        actorRole: (adminActor.role as CommercialRole) || 'ADMIN',
        action: 'APPROVE_MANUAL_PAYMENT',
        targetType: 'PAYMENT',
        targetId: payment.id,
        details: `Approved ${methodLabel} payment ${payment.id} for user ${payment.user_id} (${refLabel}: ${payment.external_payment_id})`,
      });
    } catch (auditErr) {
      log.debug('Skipped SQLite audit log write for manual payment approval', {
        paymentId: payment.id,
        err: errMsg(auditErr),
      });
    }
  }

  const formattedAmount =
    payment.currency === 'USD'
      ? `$${(payment.amount_cents / 100).toFixed(2)} USD`
      : `₹${(payment.amount_cents / 100).toFixed(2)}`;

  try {
    let userEmail: string | undefined;
    if (pgClient) {
      const u = await getCentralUserByIdAsync(payment.user_id);
      userEmail = u?.email;
    } else {
      const user = getUserById(payment.user_id);
      userEmail = user?.email;
    }

    if (!userEmail) {
      log.info(`[PaymentService] skipping approval email: user or email not found for userId=${payment.user_id}`);
    } else {
      const plan = resolveCommercialPlan(payment.plan_id);
      const planName = plan ? plan.name : payment.plan_id;
      const paidAt = new Date().toISOString();
      await getEmailProvider().sendPaymentApprovedEmail({
        email: userEmail,
        planName,
        amountInr: formattedAmount,
        paidAt,
        licenceKey: actResult.licence?.rawKey,
        validUntil: actResult.subscription.expiresAt,
      });
    }
  } catch (err: unknown) {
    log.warn(`[PaymentService] payment approval notification failed: ${errMsg(err)}`);
  }

  return {
    success: true,
    paymentId: payment.id,
    status: 'SUCCEEDED',
    userId: payment.user_id,
  };
}

export async function rejectManualPaymentImpl(
  paymentId: string,
  adminActor: { id: string; name: string; role?: CommercialRole | string },
  reason: string
): Promise<{ success: boolean; paymentId: string; status: string; reason: string }> {
  const pgClient = resolvePgBillingClient(['commercial_payments']);
  let payment: CommercialPaymentRow;

  if (pgClient) {
    payment = await withPgTransaction(pgClient, async (tx) => {
      if (!tx.commercial_payments) {
        throw new Error('PG commercial_payments delegate unavailable');
      }
      let lockedPayment: CommercialPaymentRow | null = null;
      if (typeof tx.$queryRaw === 'function') {
        const rows = (await tx.$queryRaw`
          SELECT * FROM commercial_payments
          WHERE id = ${paymentId} OR external_payment_id = ${paymentId}
          LIMIT 1 FOR UPDATE
        `) as CommercialPaymentRow[];
        lockedPayment = rows?.[0] || null;
      } else {
        lockedPayment = await tx.commercial_payments.findFirst({
          where: {
            OR: [{ id: paymentId }, { external_payment_id: paymentId }],
          },
        });
      }

      if (!lockedPayment) {
        throw new Error(`Payment record "${paymentId}" not found.`);
      }
      if (lockedPayment.status !== 'PENDING_VERIFICATION') {
        throw new Error(`Payment is not pending verification (current status: ${lockedPayment.status}).`);
      }

      const now = new Date().toISOString();
      const meta = parsePaymentMetadata(lockedPayment.metadata_json, lockedPayment.id, 'PG rejection');
      meta.rejectionReason = reason;
      meta.rejectedBy = adminActor.name;
      meta.rejectedAt = now;

      if (typeof tx.commercial_payments.updateMany === 'function') {
        const updated = await tx.commercial_payments.updateMany({
          where: { id: lockedPayment.id, status: 'PENDING_VERIFICATION' },
          data: {
            status: 'REJECTED',
            metadata_json: JSON.stringify(meta),
            updated_at: now,
          },
        });
        if (updated?.count !== 1) {
          throw new Error('Payment is not pending verification (already processed).');
        }
      } else {
        await tx.commercial_payments.update({
          where: { id: lockedPayment.id },
          data: {
            status: 'REJECTED',
            metadata_json: JSON.stringify(meta),
            updated_at: now,
          },
        });
      }

      if (typeof tx.commercial_audit_logs?.create === 'function') {
        await tx.commercial_audit_logs.create({
          data: {
            id: crypto.randomUUID(),
            actor_id: adminActor.id,
            actor_name: adminActor.name,
            actor_role: adminActor.role || 'ADMIN',
            action: 'REJECT_MANUAL_PAYMENT',
            target_type: 'PAYMENT',
            target_id: lockedPayment.id,
            details: `Rejected manual UPI payment ${lockedPayment.id} for user ${lockedPayment.user_id}. Reason: ${reason}`,
            ip_address: null,
            result: 'SUCCESS',
            created_at: now,
          },
        });
      }
      return lockedPayment;
    });
  } else {
    const db = getDatabase();
    const rejectSqlite = (): CommercialPaymentRow => {
      const row = db
        .prepare('SELECT * FROM commercial_payments WHERE id = ? OR external_payment_id = ?')
        .get(paymentId, paymentId) as unknown as CommercialPaymentRow | undefined;

      if (!row) {
        throw new Error(`Payment record "${paymentId}" not found.`);
      }
      if (row.status !== 'PENDING_VERIFICATION') {
        throw new Error(`Payment is not pending verification (current status: ${row.status}).`);
      }

      const now = new Date().toISOString();
      const meta = parsePaymentMetadata(row.metadata_json, row.id, 'SQLite rejection');
      meta.rejectionReason = reason;
      meta.rejectedBy = adminActor.name;
      meta.rejectedAt = now;

      const res = db
        .prepare(`
        UPDATE commercial_payments
        SET status = 'REJECTED', metadata_json = ?, updated_at = ?
        WHERE id = ? AND status = 'PENDING_VERIFICATION'
      `)
        .run(JSON.stringify(meta), now, row.id);
      if (res.changes !== 1) {
        throw new Error('Payment is not pending verification (already processed).');
      }
      return row;
    };

    payment = typeof db.transaction === 'function' ? db.transaction(rejectSqlite)() : rejectSqlite();

    try {
      logCommercialAudit({
        actorId: adminActor.id,
        actorName: adminActor.name,
        actorRole: (adminActor.role as CommercialRole) || 'ADMIN',
        action: 'REJECT_MANUAL_PAYMENT',
        targetType: 'PAYMENT',
        targetId: payment.id,
        details: `Rejected manual UPI payment ${payment.id} for user ${payment.user_id}. Reason: ${reason}`,
      });
    } catch (auditErr) {
      log.debug('Skipped SQLite audit log write for manual payment rejection', {
        paymentId: payment.id,
        err: errMsg(auditErr),
      });
    }
  }

  try {
    let userEmail: string | undefined;
    if (pgClient) {
      const u = await getCentralUserByIdAsync(payment.user_id);
      userEmail = u?.email;
    } else {
      const user = getUserById(payment.user_id);
      userEmail = user?.email;
    }

    if (!userEmail) {
      log.info(`[PaymentService] skipping rejection email: user or email not found for userId=${payment.user_id}`);
    } else {
      const plan = resolveCommercialPlan(payment.plan_id);
      const planName = plan ? plan.name : payment.plan_id;
      await getEmailProvider().sendPaymentRejectedEmail({
        email: userEmail,
        planName,
        reason,
        supportEmail: getRuntimeContactConfig().supportEmail,
      });
    }
  } catch (err: unknown) {
    log.warn(`[PaymentService] payment rejection notification failed: ${errMsg(err)}`);
  }

  return {
    success: true,
    paymentId: payment.id,
    status: 'REJECTED',
    reason,
  };
}

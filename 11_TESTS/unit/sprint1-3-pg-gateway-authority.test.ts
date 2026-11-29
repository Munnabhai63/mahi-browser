import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import {
  resolvePgClient,
  setPrismaClientForTest,
  isStrictProductionPostgres,
} from '../../06_DATABASE/prisma-client.js';
import {
  syncCommercialPlansWithPostgresAsync,
  createCommercialPlanAsync,
  updateCommercialPlanAsync,
} from '../../07_BACKEND/commercial/commercial-plan-service.js';
import {
  syncPricingFromPostgresAsync,
  persistPricingVersionsToPostgresAsync,
  createPricingDraft,
  updatePricingDraft,
  previewPricingChangesAsync,
  publishPricingVersionAsync,
  rollbackPricingAsync,
  getAdminRevenueSummaryAsync,
} from '../../07_BACKEND/commercial/pricing-admin-service.js';
import {
  createDemoRequestAsync,
  getDemoRequestsAsync,
  updateDemoRequestStatusAsync,
} from '../../07_BACKEND/commercial/demo-service.js';
import {
  recordFunnelEventAsync,
  getFunnelMetricsAsync,
} from '../../07_BACKEND/commercial/funnel-service.js';
import {
  getSoftwareVersionsAsync,
  publishSoftwareVersionAsync,
  checkVersionCompatibilityAsync,
} from '../../07_BACKEND/commercial/commercial-version-service.js';
import {
  handleSupportChatMessage,
  getSupportTicketsAsync,
  updateSupportTicketStatusAsync,
  replySupportTicketAsync,
  getSupportTicketMetricsAsync,
} from '../../07_BACKEND/commercial/support-ticket-service.js';
import {
  registerOrUpdateDeviceAsync,
  getUserDevicesAsync,
  revokeCommercialDeviceAsync,
  resetAllUserDevicesAsync,
} from '../../07_BACKEND/commercial/commercial-device-service.js';
import {
  verifyAdminAccessAsync,
  setOwnerAdminPinAsync,
} from '../../05_AUTH/admin-auth.js';
import { getMasterAdminSecret } from '../../08_SECURITY/install-secrets.js';
import {
  registerUserAsync,
  loginUserAsync,
  getUserByIdAsync,
  updateUserPlanAsync,
  boostUserQuotaAsync,
  setUserFeatureOverridesAsync,
} from '../../07_BACKEND/commercial/commercial-auth-service.js';
import {
  getFeatureFlagsAsync,
  isFeatureEnabledAsync,
  updateFeatureFlagAsync,
} from '../../07_BACKEND/services/feature-flag-service.js';
import {
  generateApiKeyAsync,
  getApiKeysAsync,
  validateApiKeyAsync,
  revokeApiKeyAsync,
} from '../../07_BACKEND/services/api-v2-service.js';
import {
  getFleetDevicesAsync,
  revokeDeviceAsync,
} from '../../07_BACKEND/services/fleet-service.js';
import {
  logActivityAsync,
  getActivityLogsAsync,
} from '../../07_BACKEND/services/audit-service.js';
import {
  createTeamWorkspaceAsync,
  inviteWorkspaceMember,
  acceptWorkspaceInvitationAsync,
  listUserTeamWorkspacesAsync,
  getWorkspaceAuditLogsAsync,
} from '../../07_BACKEND/services/team-workspace-service.js';
import { WebhookService } from '../../07_BACKEND/services/webhook-service.js';
import {
  RemoteApiService,
  saveIdempotentResponseAsync,
  getCachedIdempotentResponseAsync,
} from '../../07_BACKEND/services/remote-api-service.js';
import { ProxyProviderService } from '../../07_BACKEND/services/proxy-provider-service.js';
import {
  resolveAuthoritativeEntitlementsAsync,
  checkCapabilityAsync,
  canCreateProfileAsync,
  activateUserTrialAsync,
  getUserTrialStatusAsync,
} from '../../07_BACKEND/commercial/commercial-entitlement-service.js';
import { reconcileUserPlanOnLogin } from '../../07_BACKEND/commercial/commercial-reconcile-service.js';
import {
  generateOAuthAuthorizationAsync,
  validateAndConsumeOAuthStateAsync,
} from '../../07_BACKEND/commercial/google-oauth-service.js';
import {
  setEmergencyKillSwitchAsync,
  getEmergencyKillSwitchStateAsync,
  resetKillSwitchForTesting,
} from '../../07_BACKEND/services/kill-switch-service.js';
import { getLicensesAsync } from '../../04_LICENSING/license-engine.js';
import {
  adminListVersions,
  adminListDemoRequests,
  adminListSupportTickets,
  adminListPayments,
} from '../../07_BACKEND/commercial/admin-data-service.js';
import { paymentService } from '../../07_BACKEND/commercial/payment-service.js';

type Row = Record<string, unknown>;

function matchesWhere(row: Row, where?: Row): boolean {
  if (!where) return true;
  for (const [k, cond] of Object.entries(where)) {
    if (k === 'OR' && Array.isArray(cond)) {
      if (!cond.some((branch) => matchesWhere(row, branch as Row))) return false;
      continue;
    }
    if (k === 'AND' && Array.isArray(cond)) {
      if (!cond.every((branch) => matchesWhere(row, branch as Row))) return false;
      continue;
    }
    const val = row[k];
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      const c = cond as Row;
      if ('in' in c && Array.isArray(c.in)) {
        if (!c.in.includes(val)) return false;
      }
      if ('not' in c) {
        if (val === c.not) return false;
      }
      if ('contains' in c && typeof c.contains === 'string') {
        const hay = String(val ?? '');
        const needle = c.contains;
        if (c.mode === 'insensitive') {
          if (!hay.toLowerCase().includes(needle.toLowerCase())) return false;
        } else if (!hay.includes(needle)) {
          return false;
        }
      }
      continue;
    }
    if ((val ?? null) !== (cond ?? null)) return false;
  }
  return true;
}

function applySelect(row: Row, select?: Record<string, boolean>): Row {
  if (!select) return { ...row };
  const out: Row = {};
  for (const [k, enabled] of Object.entries(select)) {
    if (enabled) out[k] = row[k];
  }
  return out;
}

function applyDataUpdate(target: Row, data: Row): Row {
  const next: Row = { ...target };
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && 'increment' in (v as Row)) {
      next[k] = Number(next[k] ?? 0) + Number((v as Row).increment ?? 0);
    } else if (v !== undefined) {
      next[k] = v;
    }
  }
  return next;
}

interface TableStore {
  rows: Row[];
  findMany: (args?: {
    where?: Row;
    orderBy?: Record<string, 'asc' | 'desc'>;
    take?: number;
    skip?: number;
    select?: Record<string, boolean>;
    include?: Record<string, unknown>;
  }) => Promise<Row[]>;
  findFirst: (args?: { where?: Row; orderBy?: Record<string, 'asc' | 'desc'>; select?: Record<string, boolean> }) => Promise<Row | null>;
  findUnique: (args: { where: Row; select?: Record<string, boolean> }) => Promise<Row | null>;
  create: (args: { data: Row }) => Promise<Row>;
  update: (args: { where: Row; data: Row }) => Promise<Row>;
  updateMany: (args: { where?: Row; data: Row }) => Promise<{ count: number }>;
  upsert: (args: { where: Row; update: Row; create: Row }) => Promise<Row>;
  delete: (args: { where: Row }) => Promise<Row>;
  deleteMany: (args?: { where?: Row }) => Promise<{ count: number }>;
  count: (args?: { where?: Row }) => Promise<number>;
}

function createTableStore(pkField = 'id'): TableStore {
  const rows: Row[] = [];

  const sortRows = (list: Row[], orderBy?: Record<string, 'asc' | 'desc'>): Row[] => {
    if (!orderBy) return [...list];
    const entries = Object.entries(orderBy);
    return [...list].sort((a, b) => {
      for (const [col, dir] of entries) {
        const av = String(a[col] ?? '');
        const bv = String(b[col] ?? '');
        const cmp = av.localeCompare(bv);
        if (cmp !== 0) return dir === 'desc' ? -cmp : cmp;
      }
      return 0;
    });
  };

  const findByUnique = (where: Row): number =>
    rows.findIndex((r) => matchesWhere(r, where));

  return {
    rows,
    async findMany(args = {}) {
      let matched = sortRows(rows.filter((r) => matchesWhere(r, args.where)), args.orderBy);
      if (typeof args.skip === 'number' && args.skip > 0) {
        matched = matched.slice(args.skip);
      }
      if (typeof args.take === 'number') {
        matched = matched.slice(0, args.take);
      }
      return matched.map((r) => applySelect(r, args.select));
    },
    async findFirst(args = {}) {
      const matched = sortRows(rows.filter((r) => matchesWhere(r, args.where)), args.orderBy);
      if (matched.length === 0) return null;
      return applySelect(matched[0], args.select);
    },
    async findUnique(args) {
      const idx = findByUnique(args.where);
      if (idx === -1) return null;
      return applySelect(rows[idx], args.select);
    },
    async create(args) {
      const row: Row = { ...args.data };
      if (!(pkField in row) && pkField === 'id') {
        row.id = `row_${rows.length + 1}`;
      }
      rows.push(row);
      return { ...row };
    },
    async update(args) {
      const idx = findByUnique(args.where);
      if (idx === -1) {
        throw new Error(`Mock PG record not found for update: ${JSON.stringify(args.where)}`);
      }
      rows[idx] = applyDataUpdate(rows[idx], args.data);
      return { ...rows[idx] };
    },
    async updateMany(args) {
      let count = 0;
      for (let i = 0; i < rows.length; i++) {
        if (matchesWhere(rows[i], args.where)) {
          rows[i] = applyDataUpdate(rows[i], args.data);
          count++;
        }
      }
      return { count };
    },
    async upsert(args) {
      const idx = findByUnique(args.where);
      if (idx === -1) {
        const created: Row = { ...args.where, ...args.create };
        rows.push(created);
        return { ...created };
      }
      rows[idx] = applyDataUpdate(rows[idx], args.update);
      return { ...rows[idx] };
    },
    async delete(args) {
      const idx = findByUnique(args.where);
      if (idx === -1) {
        throw new Error(`Mock PG record not found for delete: ${JSON.stringify(args.where)}`);
      }
      const [removed] = rows.splice(idx, 1);
      return removed;
    },
    async deleteMany(args = {}) {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matchesWhere(rows[i], args.where)) {
          rows.splice(i, 1);
        }
      }
      return { count: before - rows.length };
    },
    async count(args = {}) {
      return rows.filter((r) => matchesWhere(r, args.where)).length;
    },
  };
}

function createFullMockPgPrisma() {
  const stores = {
    auth_users: createTableStore('id'),
    commercial_users: createTableStore('id'),
    commercial_subscriptions: createTableStore('id'),
    commercial_devices: createTableStore('id'),
    commercial_audit_logs: createTableStore('id'),
    commercial_plans: createTableStore('id'),
    commercial_payments: createTableStore('id'),
    commercial_billing_invoices: createTableStore('id'),
    licenses: createTableStore('id'),
    license_devices: createTableStore('id'),
    demo_requests: createTableStore('id'),
    funnel_events: createTableStore('id'),
    support_tickets: createTableStore('id'),
    software_versions: createTableStore('id'),
    review_reward_claims: createTableStore('id'),
    oauth_states: createTableStore('state'),
    cloud_profiles: createTableStore('id'),
    system_runtime_flags: createTableStore('flag_key'),
    system_runtime_state: createTableStore('state_key'),
    pricing_audit_log: createTableStore('id'),
    feature_flags: createTableStore('key'),
    api_keys_v2: createTableStore('id'),
    fleet_devices: createTableStore('id'),
    audit_logs: createTableStore('id'),
    team_workspaces: createTableStore('id'),
    team_workspace_members: createTableStore('id'),
    team_workspace_invitations: createTableStore('id'),
    team_profile_shares: createTableStore('id'),
    team_workspace_keys: createTableStore('id'),
    team_workspace_audit_logs: createTableStore('id'),
    webhook_endpoints: createTableStore('id'),
    webhook_deliveries: createTableStore('id'),
    remote_api_keys: createTableStore('id'),
    remote_api_key_audits: createTableStore('id'),
    api_idempotency_records: createTableStore('key'),
    proxy_provider_sessions: createTableStore('id'),
  };

  // Provide license_devices join support when `include: { devices: ... }` is passed
  const origLicenseFindMany = stores.licenses.findMany;
  stores.licenses.findMany = async (args = {}) => {
    const base = await origLicenseFindMany(args);
    if (args.include && 'devices' in args.include) {
      return base.map((lic) => ({
        ...lic,
        devices: stores.license_devices.rows.filter(
          (d) => d.license_id === lic.id && d.status === 'ACTIVE',
        ),
      }));
    }
    return base;
  };

  // Provide workspace/owner relation support for team_workspace_members
  const origWsMemberFindMany = stores.team_workspace_members.findMany;
  stores.team_workspace_members.findMany = async (args = {}) => {
    const { workspace: wsFilter, ...flatWhere } = args.where || {};
    const base = await origWsMemberFindMany({ ...args, where: flatWhere });
    const filtered = wsFilter
      ? base.filter((m) => {
          const ws = stores.team_workspaces.rows.find((w) => w.id === m.workspace_id);
          return ws && matchesWhere(ws, wsFilter as Row);
        })
      : base;
    if (args.include && 'workspace' in args.include) {
      return filtered.map((m) => {
        const ws = stores.team_workspaces.rows.find((w) => w.id === m.workspace_id);
        const owner = ws ? stores.auth_users.rows.find((u) => u.id === ws.owner_user_id) : undefined;
        return {
          ...m,
          workspace: ws ? { ...ws, owner: owner ? { email: owner.email, name: owner.name } : null } : null,
        };
      });
    }
    return filtered;
  };

  const clientObj: Record<string, unknown> = {
    ...stores,
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join(' ').trim();
      if (sql.includes('FROM system_runtime_flags')) {
        const key = String(values[0] ?? '');
        const found = stores.system_runtime_flags.rows.find((r) => r.flag_key === key);
        return found ? [{ value_json: found.value_json }] : [];
      }
      if (sql.includes('pg_class') || sql.includes('COUNT(*)')) {
        return [{ count: 0n }];
      }
      return [];
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join(' ').trim();
      if (sql.includes('INSERT INTO system_runtime_flags')) {
        const [flag_key, value_json, updated_by, updated_at] = values;
        await stores.system_runtime_flags.upsert({
          where: { flag_key },
          update: { value_json, updated_by, updated_at },
          create: { flag_key, value_json, updated_by, updated_at },
        });
        return 1;
      }
      if (sql.includes('DELETE FROM system_runtime_flags')) {
        const [flag_key] = values;
        await stores.system_runtime_flags.deleteMany({ where: { flag_key } });
        return 1;
      }
      return 0;
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(clientObj),
  };

  return {
    prisma: clientObj as unknown as PrismaClient,
    stores,
  };
}

describe('Sprint 1.3: 100% PostgreSQL Authority on Cloud Gateway (Zero SQLite Fallback)', () => {
  let origDatabaseUrl: string | undefined;
  let origCloudGateway: string | undefined;
  let origNodeEnv: string | undefined;
  let origAdminSecret: string | undefined;
  let origGoogleClientId: string | undefined;
  let origGoogleClientSecret: string | undefined;

  beforeEach(async () => {
    // Deliberately do NOT initialize SQLite (`initSqlEngine()` is not called) —
    // any unguarded call to `getDatabase()` immediately throws an error and fails the test!
    origDatabaseUrl = process.env.DATABASE_URL;
    origCloudGateway = process.env.MAHI_CLOUD_GATEWAY;
    origNodeEnv = process.env.NODE_ENV;
    origAdminSecret = process.env.MAHI_ADMIN_SECRET;
    origGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    origGoogleClientSecret = process.env.GOOGLE_CLIENT_SECRET;

    process.env.DATABASE_URL = 'postgresql://mock:mock@localhost:5432/mahi_test';
    process.env.MAHI_ADMIN_SECRET = 'SuperStrongSprint13Secret!99';
    await resetKillSwitchForTesting();
  });

  afterEach(async () => {
    await resetKillSwitchForTesting();
    setPrismaClientForTest(null);
    vi.restoreAllMocks();

    if (origDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = origDatabaseUrl;

    if (origCloudGateway === undefined) delete process.env.MAHI_CLOUD_GATEWAY;
    else process.env.MAHI_CLOUD_GATEWAY = origCloudGateway;

    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;

    if (origAdminSecret === undefined) delete process.env.MAHI_ADMIN_SECRET;
    else process.env.MAHI_ADMIN_SECRET = origAdminSecret;

    if (origGoogleClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = origGoogleClientId;

    if (origGoogleClientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = origGoogleClientSecret;
  });

  it('executes demo, funnel, support (escalated & admin), versions, devices, and admin-auth 100% on PG without SQLite', async () => {
    const { prisma, stores } = createFullMockPgPrisma();
    setPrismaClientForTest(prisma);

    // 1. Demo requests
    const createdDemo = await createDemoRequestAsync({
      fullName: 'Aarav Patel',
      email: 'aarav@acme.io',
      companyName: 'Acme Studio',
      teamSize: '25',
      useCase: 'Affiliate Marketing',
    });
    expect(createdDemo.success).toBe(true);
    expect(stores.demo_requests.rows).toHaveLength(1);
    const demos = await getDemoRequestsAsync();
    expect(demos).toHaveLength(1);
    const updatedDemo = await updateDemoRequestStatusAsync(demos[0].id, 'CONTACTED', 'Scheduled call');
    expect(updatedDemo.success).toBe(true);
    expect(updatedDemo.data?.status).toBe('CONTACTED');
    const adminDemos = await adminListDemoRequests();
    expect(adminDemos.source).toBe('postgres');
    expect(adminDemos.total).toBe(1);

    // 2. Funnel telemetry
    const funnelRes = await recordFunnelEventAsync({
      eventName: 'signup_completed',
      userId: 'usr_pg_1',
      planId: 'starter',
      billingCycle: 'monthly',
      ipAddress: '203.0.113.10',
    });
    expect(funnelRes.success).toBe(true);
    expect(stores.funnel_events.rows).toHaveLength(1);
    const funnelMetrics = await getFunnelMetricsAsync();
    expect(funnelMetrics.signupCompletions).toBe(1);

    // 3. Support tickets (BOTH auto-escalated PAYMENT branch and normal admin triage)
    const payChat = await handleSupportChatMessage({
      message: 'My UPI payment deducted twice, please refund!',
      userEmail: 'payer@acme.io',
      userName: 'Payer One',
      source: 'landing_ai_chat',
    });
    expect(payChat.isPaymentEscalated).toBe(true);
    expect(payChat.category).toBe('PAYMENT');
    expect(stores.support_tickets.rows).toHaveLength(1);
    expect(stores.support_tickets.rows[0].is_escalated).toBe(1);

    const normalChat = await handleSupportChatMessage({
      message: 'App crashed when importing cookies',
      userEmail: 'dev@acme.io',
      source: 'desktop_bug_report',
    });
    expect(normalChat.isPaymentEscalated).toBe(false);
    expect(stores.support_tickets.rows).toHaveLength(2);

    const tickets = await getSupportTicketsAsync({ escalatedOnly: true });
    expect(tickets).toHaveLength(1);
    const replied = await replySupportTicketAsync(tickets[0].id, 'Refund processed!', 'RESOLVED', 'Verified UTR');
    expect(replied.success).toBe(true);
    expect(replied.data?.status).toBe('RESOLVED');
    const statusUpd = await updateSupportTicketStatusAsync(normalChat.ticketId!, 'IN_PROGRESS', 'Triage started');
    expect(statusUpd.success).toBe(true);
    const ticketMetrics = await getSupportTicketMetricsAsync();
    expect(ticketMetrics.total).toBe(2);
    expect(ticketMetrics.resolved).toBe(1);
    const adminTickets = await adminListSupportTickets();
    expect(adminTickets.source).toBe('postgres');
    expect(adminTickets.total).toBe(2);

    // 4. Software versions & compatibility check
    const initialVersions = await getSoftwareVersionsAsync();
    expect(initialVersions.length).toBeGreaterThanOrEqual(1);
    const published = await publishSoftwareVersionAsync(
      {
        version: '2.4.0',
        downloadUrlSetup: 'https://mahibrowser.com/download/MahiBrowser-Setup-2.4.0.exe',
        releaseNotes: '100% PG release',
        minSupportedVersion: '2.0.0',
        isMandatory: false,
      },
      { id: 'admin', name: 'Owner', role: 'SUPER_ADMIN' },
    );
    expect(published.version).toBe('2.4.0');
    const compat = await checkVersionCompatibilityAsync('2.4.0');
    expect(compat.hasUpdate).toBe(false);
    expect(compat.isCompatible).toBe(true);
    const adminVers = await adminListVersions();
    expect(adminVers.source).toBe('postgres');
    expect(adminVers.items.some((v) => v.version === '2.4.0')).toBe(true);

    // 5. Devices + 2-of-3 fuzzy HWID match + revoke + reset
    const regDev = await registerOrUpdateDeviceAsync({
      userId: 'usr_pg_dev',
      deviceId: 'hw-pg-1',
      legacyDeviceId: 'legacy-hw-pg-1',
      deviceName: 'Studio Rig',
      osInfo: 'Windows 11',
      clientVersion: '2.4.0',
      maxAllowedDevices: 2,
      hardwareSignals: { mac: 'AA:BB:CC', board: 'ASUS-X', cpu: 'Ryzen-9', disk: 'NVME-1' },
    });
    expect(regDev.success).toBe(true);
    const myDevs = await getUserDevicesAsync('usr_pg_dev');
    expect(myDevs).toHaveLength(1);
    expect(await revokeCommercialDeviceAsync(myDevs[0].deviceId, { id: 'admin', name: 'Owner' }, 'usr_pg_dev')).toBe(true);
    const resetRes = await resetAllUserDevicesAsync('usr_pg_dev', { id: 'admin', name: 'Owner' });
    expect(resetRes.success).toBe(true);
    expect(resetRes.unbindCount).toBeGreaterThanOrEqual(0);

    // 6. Owner/Admin PIN & master secret verification on PG
    const masterSecret = getMasterAdminSecret();
    expect(masterSecret).toBeTruthy();
    expect(await verifyAdminAccessAsync(masterSecret)).toBe(true);
    expect(await setOwnerAdminPinAsync('MyStrongPin#2026', masterSecret)).toBe(true);
    expect(stores.system_runtime_flags.rows.length).toBeGreaterThanOrEqual(1);
    expect(await verifyAdminAccessAsync('MyStrongPin#2026')).toBe(true);
  });

  it('executes auth, entitlements, plans/pricing, workspaces, webhooks, remote API, proxy, V2 platform, OAuth state & kill switch 100% on PG without SQLite', async () => {
    const { prisma, stores } = createFullMockPgPrisma();
    setPrismaClientForTest(prisma);

    // 1. Register, login, upgrade & quota boost in PG
    const reg = await registerUserAsync(
      {
        email: 'pguser@example.com',
        password: 'StrongPassword#2026',
        name: 'PG User',
        intent: 'free',
        acceptedTerms: true,
        termsVersion: '2026-11-19',
      },
      '198.51.100.5',
    );
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    const loginRes = await loginUserAsync({
      email: 'pguser@example.com',
      password: 'StrongPassword#2026',
    });
    expect(loginRes.success).toBe(true);
    expect((await getUserByIdAsync(userId))?.email).toBe('pguser@example.com');

    // 2. Trial activation + entitlement evaluation + capability + reconcile
    const trial = await activateUserTrialAsync(userId, 'professional_50');
    expect(trial.success).toBe(true);
    expect((await getUserTrialStatusAsync(userId)).isTrialActive).toBe(true);

    const resolved = await resolveAuthoritativeEntitlementsAsync(userId, 'dev-pg-99', 'Workstation');
    expect(resolved.entitlements.allowed).toBe(true);
    expect(resolved.entitlements.maxProfiles).toBeGreaterThanOrEqual(50);

    const rpaCap = await checkCapabilityAsync(userId, 'automation.rpa');
    expect(rpaCap.allowed).toBe(true);
    const canCreate = await canCreateProfileAsync(userId);
    expect(canCreate.allowed).toBe(true);

    await updateUserPlanAsync(userId, 'starter', { id: 'admin', name: 'Owner', role: 'SUPER_ADMIN' });
    await boostUserQuotaAsync(userId, 'PROFILES', 10, { id: 'admin', name: 'Owner', role: 'SUPER_ADMIN' });
    await setUserFeatureOverridesAsync(userId, { multiCore: true }, { id: 'admin', name: 'Owner', role: 'SUPER_ADMIN' });
    await reconcileUserPlanOnLogin(userId);
    expect((await getUserByIdAsync(userId))?.bonusProfiles).toBe(10);

    // 3. Plans & Pricing Admin on PG
    await syncCommercialPlansWithPostgresAsync(true);
    await syncPricingFromPostgresAsync();
    const customPlan = await createCommercialPlanAsync(
      {
        id: 'pg_custom_plan',
        name: 'PG Custom',
        tier: 'PRO',
        priceMonthly: 29,
        priceAnnual: 290,
        limits: {
          maxProfiles: 75,
          maxConcurrentRunning: 8,
          maxDevices: 3,
          cloudSync: true,
          teamSeats: 1,
          apiAccess: false,
          rpaAutomation: true,
          localApiDaemon: false,
          builtInProxies: true,
        },
        features: ['75 profiles'],
        isActive: true,
      },
      { id: 'admin', name: 'Owner', role: 'SUPER_ADMIN' },
    );
    expect(customPlan.name).toBe('PG Custom');
    await updateCommercialPlanAsync(customPlan.id, { priceMonthly: 35 }, { id: 'admin', name: 'Owner', role: 'SUPER_ADMIN' });

    const draft = createPricingDraft(
      { notes: 'PG draft check', annualDiscountPercent: 25 },
      'admin',
      'Owner',
    );
    await persistPricingVersionsToPostgresAsync();
    updatePricingDraft(draft.version, { annualDiscountPercent: 30 }, 'admin', 'Owner');
    await persistPricingVersionsToPostgresAsync();
    const preview = await previewPricingChangesAsync(draft.version);
    expect(preview.annualDiscountPercent).toBe(30);
    const pub = await publishPricingVersionAsync(draft.version, 'admin', 'Owner');
    expect(pub.success).toBe(true);
    const rb = await rollbackPricingAsync(1, 'admin', 'Owner');
    expect(rb.success).toBe(true);
    const revSummary = await getAdminRevenueSummaryAsync();
    expect(revSummary.activeSubscribers).toBeGreaterThanOrEqual(0);

    // 4. V2 Feature Flags, API Keys v2, Fleet, Audit Logs
    const flags = await getFeatureFlagsAsync();
    expect(flags.length).toBeGreaterThan(0);
    await updateFeatureFlagAsync(flags[0].key, { enabledGlobal: false });
    expect(await isFeatureEnabledAsync(flags[0].key)).toBe(false);

    const v2Key = await generateApiKeyAsync('Integration Key', userId, ['profiles:read']);
    expect((await getApiKeysAsync(userId))).toHaveLength(1);
    expect((await validateApiKeyAsync(v2Key.secretKey))?.id).toBe(v2Key.keyRecord.id);
    expect(await revokeApiKeyAsync(v2Key.keyRecord.id, userId)).toBe(true);

    await stores.fleet_devices.create({
      data: {
        id: 'fleet-pg-1',
        device_id: 'fleet-pg-1',
        user_id: userId,
        device_name: 'Cloud Node 1',
        os: 'Linux',
        client_version: '2.4.0',
        status: 'ONLINE',
        last_seen_at: new Date().toISOString(),
        registered_at: new Date().toISOString(),
        ip_address: '10.0.0.10',
      },
    });
    const fleetDevices = await getFleetDevicesAsync();
    expect(fleetDevices.some((d) => d.deviceId === 'fleet-pg-1')).toBe(true);
    expect(await revokeDeviceAsync('fleet-pg-1')).toBe(true);

    await logActivityAsync('AUTH', 'INFO', 'LOGIN', 'User logged into PG gateway');
    const authLogs = await getActivityLogsAsync({ module: 'AUTH' });
    expect(authLogs.some((l) => l.action === 'LOGIN' && l.details.includes('User logged into PG gateway'))).toBe(true);

    // 5. Team Workspaces, Webhooks, Remote API & Proxy Provider on PG
    const ws = await createTeamWorkspaceAsync(userId, { name: 'PG Growth Team', description: 'Remote workspace' });
    expect(ws.name).toBe('PG Growth Team');
    expect(await listUserTeamWorkspacesAsync(userId)).toHaveLength(1);

    const regMember = await registerUserAsync(
      { email: 'member@example.com', password: 'StrongPassword#2026', name: 'Member', intent: 'free' },
      '198.51.100.6',
    );
    const invite = await inviteWorkspaceMember(userId, ws.id, 'pendinginvite@example.com', 'MEMBER');
    expect(invite.invitationId).toBeTruthy();
    expect(invite.token).toBeTruthy();
    const invitedUser = await registerUserAsync(
      { email: 'pendinginvite@example.com', password: 'StrongPassword#2026', name: 'Invited', intent: 'free' },
      '198.51.100.7',
    );
    const accepted = await acceptWorkspaceInvitationAsync(invitedUser.user!.id, invite.token!);
    expect(accepted.workspaceId).toBe(ws.id);
    expect(regMember.success).toBe(true);
    expect((await getWorkspaceAuditLogsAsync(userId, ws.id)).length).toBeGreaterThanOrEqual(2);

    const webhookSvc = WebhookService.getInstance();
    const ep = await webhookSvc.createEndpointAsync(userId, {
      url: 'https://example.com/webhooks/mahi',
      events: ['profile.started'],
      description: 'PG Webhook',
    });
    expect((await webhookSvc.listEndpointsAsync(userId))).toHaveLength(1);
    const rotated = await webhookSvc.rotateSecretAsync(ep.endpoint.id, userId);
    expect(rotated.newSecret).toBeTruthy();
    expect(await webhookSvc.getDeliveriesAsync(ep.endpoint.id, userId)).toHaveLength(0);

    const remoteSvc = RemoteApiService.getInstance();
    const remoteKey = await remoteSvc.createApiKeyAsync(userId, {
      name: 'PG Remote Key',
      scopes: ['profiles:read', 'proxy:create'],
      workspaceId: ws.id,
    });
    const authRes = await remoteSvc.authenticateApiKeyAsync(remoteKey.secretKey);
    expect(authRes?.user.id).toBe(userId);
    const accessCheck = await remoteSvc.evaluateAccessAsync(
      {
        authType: 'API_KEY',
        userId,
        email: 'pguser@example.com',
        userRole: 'USER',
        apiKeyId: remoteKey.keyRecord.id,
        apiKeyScopes: ['profiles:read', 'proxy:create'],
        workspaceId: ws.id,
      },
      'proxy:create',
      'PROXY_EDIT',
      ws.id,
    );
    expect(accessCheck.allowed).toBe(true);
    await saveIdempotentResponseAsync('idem-pg-1', userId, 'POST /proxies', 201, { ok: true });
    const cachedIdem = await getCachedIdempotentResponseAsync('idem-pg-1', userId, 'POST /proxies');
    expect(cachedIdem?.statusCode).toBe(201);

    const proxySvc = ProxyProviderService.getInstance();
    const proxySess = await proxySvc.generateSession(
      {
        networkType: 'RESIDENTIAL',
        country: 'IN',
        sessionType: 'STICKY',
        workspaceId: ws.id,
      },
      { userId, email: 'pguser@example.com', planTier: 'PRO', proxyAccess: true },
    );
    expect(stores.proxy_provider_sessions.rows).toHaveLength(1);
    const rotProxy = await proxySvc.rotateSession(proxySess.session.id, { userId });
    expect(rotProxy.newIp).toBeTruthy();
    const usage = await proxySvc.getUsage(proxySess.session.id, { userId });
    expect(usage.activeSessionCount).toBe(1);
    await proxySvc.releaseSession(proxySess.session.id, { userId });

    // 6. OAuth states, Licenses, Admin payments & Kill Switch on PG
    process.env.GOOGLE_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
    const oauthAuth = await generateOAuthAuthorizationAsync({
      intent: 'trial',
      planId: 'starter',
      acceptedTerms: true,
      termsVersion: '2026-11-19',
    });
    expect(stores.oauth_states.rows).toHaveLength(1);
    const consumedState = await validateAndConsumeOAuthStateAsync(oauthAuth.state);
    expect(consumedState?.acceptedTerms).toBe(true);
    expect(consumedState?.termsVersion).toBe('2026-11-19');
    expect(await validateAndConsumeOAuthStateAsync(oauthAuth.state)).toBeNull();

    const ksSet = await setEmergencyKillSwitchAsync({
      enabled: true,
      reason: 'PG Sprint 1.3 maintenance check',
      updatedBy: 'OWNER',
    });
    expect(ksSet.enabled).toBe(true);
    expect((await getEmergencyKillSwitchStateAsync()).dbEnabled).toBe(true);

    await stores.commercial_payments.create({
      data: {
        id: 'pay_pg_1',
        user_id: userId,
        plan_id: 'starter',
        billing_cycle: 'MONTHLY',
        amount_cents: 49900,
        currency: 'INR',
        provider: 'youpi_pg',
        status: 'SUCCEEDED',
        external_payment_id: 'ypi_1',
        external_order_id: 'ord_1',
        receipt_url: null,
        metadata_json: '{}',
        created_at: new Date().toISOString(),
        updated_at: null,
      },
    });
    expect(await paymentService.listAdminPaymentsAsync()).toHaveLength(1);
    expect((await adminListPayments()).source).toBe('postgres');
    expect(await getLicensesAsync()).toEqual([]);
  });

  it('fails closed in strict Cloud Gateway mode instead of silently falling back to VPS SQLite', () => {
    const origVitest = process.env.VITEST;
    try {
      delete process.env.VITEST;
      process.env.NODE_ENV = 'production';
      process.env.MAHI_CLOUD_GATEWAY = '1';
      process.env.DATABASE_URL = 'postgresql://prod:prod@localhost:5432/mahi_prod';
      setPrismaClientForTest({} as unknown as PrismaClient);

      expect(isStrictProductionPostgres()).toBe(true);
      expect(() =>
        resolvePgClient(['commercial_devices', 'support_tickets'], 'StrictGatewayTest'),
      ).toThrow(/StrictGatewayTest|PG_CAPABILITY_MISSING/i);
    } finally {
      if (origVitest !== undefined) process.env.VITEST = origVitest;
    }
  });
});

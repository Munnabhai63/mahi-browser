/**
 * MAHI Platform — Commercial Domain Models & Type Definitions
 */

export type CommercialRole = 'SUPER_ADMIN' | 'ADMIN' | 'SUPPORT' | 'BILLING' | 'USER';

export type CommercialUserStatus = 'ACTIVE' | 'SUSPENDED' | 'BANNED';

export type CommercialPlanTier = 'FREE' | 'PRO' | 'BUSINESS' | 'ENTERPRISE' | 'CUSTOM';

export type CommercialSubscriptionStatus = 'ACTIVE' | 'EXPIRED' | 'CANCELED' | 'TRIAL' | 'PAST_DUE' | 'SUSPENDED';

export type CommercialDeviceStatus = 'ACTIVE' | 'REVOKED';

export type CommercialAuditResult = 'SUCCESS' | 'FAILURE' | 'WARNING';

// ─── Canonical Plan Identity ───────────────────────────────────────────────────
// Immutable plan identifiers — NEVER use display names or prices as identity.
export type CanonicalPlanId =
  | 'free'
  | 'professional_10'
  | 'professional_25'
  | 'professional_50'
  | 'professional_100'
  | 'business_starter'   // Team 50
  | 'business_growth'    // Team 100
  | 'business_scale'     // Team 200
  | 'business_enterprise' // Team 300
  | 'enterprise_custom'
  | 'mahi_starter'
  | 'mahi_growth'
  | 'mahi_ultimate';

export type PlanCategory = 'PERSONAL' | 'BUSINESS';

export type PlanStatus = 'ACTIVE' | 'HIDDEN' | 'ARCHIVED';

export type StandardBillingCycle = 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL';

export const VALID_BILLING_CYCLES = ['MONTHLY', 'QUARTERLY', 'SEMI_ANNUAL', 'ANNUAL'] as const;

export type BillingCycleType = (typeof VALID_BILLING_CYCLES)[number];

export type PricingPublishStatus = 'DRAFT' | 'PREVIEW' | 'PUBLISHING' | 'PUBLISHED' | 'PUBLISH_FAILED' | 'ROLLED_BACK';

export type ExistingSubscriberPolicy = 'GRANDFATHER' | 'MIGRATE_ON_RENEWAL';

export type PriceMode = 'FIXED' | 'CUSTOM';

// ─── Canonical Plan Definition ─────────────────────────────────────────────────
export interface CanonicalPlanDefinition {
  planId: CanonicalPlanId;
  displayName: string;
  category: PlanCategory;
  tier: CommercialPlanTier;
  tierRank: number;                   // For cumulative feature comparison (higher = more features)
  currency: string;
  priceMode: PriceMode;
  profileLimit: number;
  seatLimit: number;
  cloudMinutesMonthly: number;
  proxyDataGbMonthly: number;
  automationConcurrency: number;
  apiRequestsMonthly: number;
  workspaceLimit: number;
  durationDays?: number;
  defaultBillingCycle?: BillingCycleType;
  proxySlotLimit?: number;
  cloudBackupLimit?: number;
  capabilities: Record<FeatureCapability, boolean>;
  status: PlanStatus;
  displayOrder: number;
}

// ─── Plan Price (Admin-Controlled, Separate from Plan Definition) ──────────────
export interface PlanPrice {
  planId: CanonicalPlanId;
  monthlyPricePaise: number;          // Integer minor units (₹ × 100)
  annualPricePaise: number;           // Integer minor units (₹ × 100)
  monthlyPriceCents?: number;         // Integer USD cents ($ × 100)
  annualPriceCents?: number;          // Integer USD cents ($ × 100)
  usdPriceCents?: number;             // Authoritative USD term total in cents ($ × 100)
  currency: string;
}

// ─── Pricing Version (Immutable Snapshot) ──────────────────────────────────────
export interface PricingVersion {
  version: number;
  status: PricingPublishStatus;
  prices: PlanPrice[];
  annualDiscountPercent: number;
  existingSubscriberPolicy: ExistingSubscriberPolicy;
  publishedAt: string | null;
  publishedBy: string | null;
  effectiveAt: string | null;
  createdAt: string;
  providerSyncStatus: Record<string, 'SYNCED' | 'PENDING' | 'ERROR' | 'NOT_CONFIGURED'>;
}

// ─── Provider Price Mapping ────────────────────────────────────────────────────
export interface ProviderPriceMapping {
  id: string;
  provider: string;                    // 'stripe' | 'razorpay' | 'simulation'
  planId: CanonicalPlanId;
  billingCycle: BillingCycleType;
  pricingVersion: number;
  providerProductId: string;
  providerPriceId: string;
  status: 'ACTIVE' | 'ARCHIVED';
  createdAt: string;
}

// ─── Usage Ledger ──────────────────────────────────────────────────────────────
export type UsageResourceType =
  | 'profiles'
  | 'cloud_minutes'
  | 'proxy_data_gb'
  | 'api_requests'
  | 'automation_runs'
  | 'team_seats';

export interface UsageLedgerEntry {
  id: string;
  userId: string;
  resourceType: UsageResourceType;
  currentUsage: number;
  maxAllowed: number;
  billingPeriodStart: string;
  billingPeriodEnd: string;
  lastUpdatedAt: string;
}

export type UsageWarningLevel = 'NORMAL' | 'WARNING_80' | 'WARNING_90' | 'LIMIT_REACHED';

export interface UsageStatus {
  resourceType: UsageResourceType;
  currentUsage: number;
  maxAllowed: number;
  percentUsed: number;
  warningLevel: UsageWarningLevel;
}

// ─── Trial ─────────────────────────────────────────────────────────────────────
export interface TrialConfig {
  durationDays: number;
  trialPlanId: CanonicalPlanId;
  cardRequired: boolean;
  maxTrialsPerAccount: number;
}

// ─── Plan Catalog (Public API Response) ────────────────────────────────────────
export interface PlanCatalogEntry {
  planId: CanonicalPlanId;
  displayName: string;
  category: PlanCategory;
  monthlyPriceDisplay: string;         // Formatted: "₹599"
  annualPriceDisplay: string;          // Formatted: "₹299"
  monthlyPricePaise: number;
  annualPricePaise: number;
  currency: string;
  profileLimit: number;
  seatLimit: number;
  cloudMinutesMonthly: number;
  proxyDataGbMonthly: number;
  features: string[];                  // Display-friendly feature list
  capabilities: Record<FeatureCapability, boolean>;
  status: PlanStatus;
  displayOrder: number;
  isPopular: boolean;
  catalogVersion: number;
}

export interface PlanCatalogResponse {
  catalogVersion: number;
  annualDiscountPercent: number;
  currency: string;
  personal: PlanCatalogEntry[];
  business: PlanCatalogEntry[];
  free: PlanCatalogEntry;
}

// ─── Admin Pricing ─────────────────────────────────────────────────────────────
export interface AdminPricingDraft {
  prices: PlanPrice[];
  annualDiscountPercent: number;
  existingSubscriberPolicy: ExistingSubscriberPolicy;
}

export interface AdminPricingPreview {
  changes: Array<{
    planId: CanonicalPlanId;
    displayName: string;
    oldMonthlyPaise: number;
    newMonthlyPaise: number;
    oldAnnualPaise: number;
    newAnnualPaise: number;
    oldUsdCents?: number;
    newUsdCents?: number;
    monthlyChanged?: boolean;
    annualChanged?: boolean;
    usdChanged?: boolean;
    monthlyPercentChange?: number;
  }>;
  priceDiffs?: Array<{
    planId: CanonicalPlanId;
    displayName: string;
    oldMonthlyPaise: number;
    newMonthlyPaise: number;
    oldAnnualPaise: number;
    newAnnualPaise: number;
    oldUsdCents?: number;
    newUsdCents?: number;
    monthlyChanged?: boolean;
    annualChanged?: boolean;
    usdChanged?: boolean;
    monthlyPercentChange?: number;
  }>;
  annualDiscountChange: { old: number; new: number } | null;
  annualDiscountPercent?: number;
  affectedNewCustomers: boolean;
  existingSubscriberPolicy: ExistingSubscriberPolicy;
  existingSubscriberCount: number;
  activeSubscriberCount?: number;
}

// ─── Invoice Snapshot ──────────────────────────────────────────────────────────
export interface InvoiceSnapshot {
  planName: string;
  planId: CanonicalPlanId;
  pricePaise: number;
  currency: string;
  discountPaise: number;
  taxPaise: number;
  totalPaise: number;
  billingPeriodStart: string;
  billingPeriodEnd: string;
  pricingVersion: number;
  transactionRef: string;
}

// ─── Existing Types (Preserved) ───────────────────────────────────────────────

export interface CommercialUser {
  id: string;
  email: string;
  name: string;
  role: CommercialRole;
  status: CommercialUserStatus;
  planId: string;
  profileQuota?: number;
  bonusProfiles?: number;
  bonusProxyBytes?: number;
  featureOverrides?: Record<string, boolean>;
  trialStartedAt?: string;
  trialExpiresAt?: string;
  trialUsed?: boolean;
  signupIntent?: string;
  pendingPlanId?: string;
  pendingBillingCycle?: string;
  is_trial?: boolean;
  trial_started_at?: string;
  trial_expires_at?: string;
  trial_used?: boolean;
  signup_intent?: string;
  pending_plan_id?: string;
  pending_billing_cycle?: string;
  googleSub?: string;
  avatarUrl?: string;
  authProvider?: string;
  acceptedTerms?: boolean;
  termsVersion?: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

export type FeatureCapability =
  | 'profile.basic'
  | 'profile.multiple'
  | 'cloud.sync'
  | 'cloud.browser'
  | 'proxy.builtin'
  | 'proxy.custom'
  | 'automation.rpa'
  | 'automation.scheduler'
  | 'automation.multiProfile'
  | 'automation.cookieWarmer'
  | 'automation.synchronizer'
  | 'workspace.team'
  | 'workspace.sharing'
  | 'api.remote'
  | 'api.webhooks'
  | 'mobile.cloudBrowser'
  | 'advanced.fingerprint'
  | 'stealth.nativeHooks117'
  | 'stealth.aiHumanizer'
  | 'stealth.multiCore'
  | 'stealth.fakeVideoKYC'
  | 'api.localDaemon';

export interface CommercialPlanLimits {
  maxProfiles: number;
  maxDevices: number;
  maxConcurrentRunning: number;
  maxProxies?: number;
  maxCloudBackupProfiles?: number;
  proxyAccess: boolean;
  cloudSync: boolean;
  apiAccess: boolean;
  rpaAutomation: boolean;
  synchronizer: boolean;
  cloudBrowser?: boolean;
  cookieWarmer?: boolean;
  scheduler?: boolean;
  teamWorkspaces?: boolean;
  profileSharing?: boolean;
  webhooks?: boolean;
  builtinProxies?: boolean;
  nativeHooks117?: boolean;
  aiHumanizer?: boolean;
  multiCoreEngines?: boolean;
  fakeVideoCapture?: boolean;
  localDaemonApi?: boolean;
}

export interface CommercialPlan {
  id: string;
  name: string;
  tier: CommercialPlanTier;
  priceMonthly: number;
  priceAnnual: number;
  limits: CommercialPlanLimits;
  isActive: boolean;
  createdAt: string;
}

export interface CommercialSubscription {
  id: string;
  userId: string;
  planId: string;
  licenseId?: string;
  status: CommercialSubscriptionStatus;
  billingCycle: 'MONTHLY' | 'QUARTERLY' | 'SEMI_ANNUAL' | 'ANNUAL' | 'LIFETIME' | 'TRIAL';
  startsAt: string;
  expiresAt: string | null;
  paymentProvider?: string;
  externalSubId?: string;
  createdAt: string;
  pricingVersion?: number;
  cancelAtPeriodEnd?: boolean;
}

export interface CommercialDevice {
  id: string;
  userId: string;
  licenseId?: string;
  deviceId: string;
  deviceName: string;
  osInfo: string;
  clientVersion: string;
  ipAddress?: string;
  activatedAt: string;
  lastSeenAt: string;
  status: CommercialDeviceStatus;
}

export interface CommercialAuditLog {
  id: string;
  actorId: string;
  actorName: string;
  actorRole: CommercialRole;
  action: string;
  targetType: string;
  targetId?: string;
  details: string;
  ipAddress?: string;
  result: CommercialAuditResult;
  createdAt: string;
}

export interface SoftwareVersionRecord {
  id: string;
  version: string;
  releaseNotes: string;
  minSupportedVersion: string;
  downloadUrlSetup?: string;
  downloadUrlPortable?: string;
  isMandatory: boolean;
  releasedAt: string;
}

export interface CommercialEntitlements {
  allowed: boolean;
  reason?: string;
  planId?: string;
  maxProfiles?: number;
  isTrialActive?: boolean;
  user: {
    id: string;
    email: string;
    name: string;
    role: CommercialRole;
    status: CommercialUserStatus;
    planId?: string;
  };
  plan: CommercialPlan;
  subscription?: CommercialSubscription;
  license?: {
    id: string;
    keyMasked: string;
    status: string;
    expiresAt: string | null;
  };
  device: {
    deviceId: string;
    status: CommercialDeviceStatus;
    isAuthorized: boolean;
  };
  limits: CommercialPlanLimits;
  capabilities?: Record<FeatureCapability, boolean>;
  features?: Record<FeatureCapability, boolean>;
  usage: {
    profilesCount: number;
    runningProfilesCount: number;
    activeDevicesCount: number;
  };
}

export interface RegisterUserDTO {
  email: string;
  password: string;
  name?: string;
  licenseKey?: string;
  intent?: 'trial' | 'free' | 'paid';
  planId?: string;
  billingCycle?: 'annual' | 'semi_annual' | 'quarterly' | 'monthly' | string;
  acceptedTerms?: boolean;
  termsVersion?: string;
}

export const CURRENT_TERMS_VERSION = '2026-11-19';

export interface LoginUserDTO {
  email: string;
  password: string;
  deviceId?: string;
  deviceName?: string;
}

export interface AuthSessionResponse {
  success: boolean;
  token?: string;
  user?: CommercialUser;
  entitlements?: CommercialEntitlements;
  message?: string;
}

export interface AdminDashboardStats {
  totalUsers: number;
  activeUsers: number;
  suspendedUsers: number;
  bannedUsers: number;
  activeLicenses: number;
  expiredLicenses: number;
  activeDevices: number;
  activeSubscriptions: number;
  totalPlans: number;
  revenueEstMonthly: number;
  recentAuditLogs: CommercialAuditLog[];
  openTickets?: number;
  escalatedTickets?: number;
}

export interface AccountSession {
  token: string;
  refreshToken?: string;
  account_id: string;
  email: string;
  name?: string;
  role?: string;
  status?: string;
  plan?: string;
  profile_quota?: number;
  sync_key: string | null;
  saved_at: string;
  auth_provider?: string;
  google_sub?: string;
}

export interface AccountUserSummary {
  id: string;
  email: string;
  name?: string;
  role?: string;
  status?: string;
  plan?: string;
  planId?: string;
  profileQuota?: number;
  sync_key?: string | null;
  [key: string]: unknown;
}

export interface AccountAuthActionResponse {
  success: boolean;
  token?: string;
  user?: AccountUserSummary;
  error?: string;
  code?: string;
  message?: string;
  deviceMismatch?: boolean;
  device_limit?: boolean;
}

export interface AccountStatusSummary {
  plan?: string;
  profile_limit?: number;
  sync_allowed?: boolean;
  expires_at?: string | null;
  account_id?: string;
  [key: string]: unknown;
}

export interface AccountPaymentInfo {
  success?: boolean;
  upi_id: string;
  upi_account_holder?: string;
  upi_qr_asset?: string;
  price_inr: number;
  price_usd?: number;
  price_usdt: number;
  usdt_address: string;
  usdt_network: string;
  usdt_qr_asset?: string;
  usdt_enabled?: boolean;
  whatsapp_number: string;
}

export interface AccountPricingCatalogItem {
  planId: string;
  displayName: string;
  name?: string;
  landingSlug?: string;
  category?: PlanCategory;
  tier?: CommercialPlanTier;
  monthlyPriceDisplay?: string;
  annualPriceDisplay?: string;
  monthlyPricePaise: number;
  annualPricePaise: number;
  priceInr?: number;
  monthlyEquivalentInr?: number;
  priceUsd?: number;
  priceUsdCents?: number;
  monthlyEquivalentUsd?: number;
  billingCycle?: BillingCycleType | string;
  termLabel?: string;
  billingLabelInr?: string;
  billingLabelUsd?: string;
  durationDays?: number;
  savingsLabel?: string | null;
  badge?: string | null;
  concurrentLimit?: number;
  proxySlotLimit?: number;
  cloudBackupLimit?: number;
  currency?: string;
  profileLimit: number;
  seatLimit?: number;
  cloudMinutesMonthly?: number;
  proxyDataGbMonthly?: number;
  features: string[];
  capabilities?: Record<FeatureCapability, boolean>;
  status?: PlanStatus;
  displayOrder?: number;
  isPopular?: boolean;
  catalogVersion?: number;
}

export interface AccountPricingCatalog {
  catalogVersion?: number;
  annualDiscountPercent?: number;
  currency?: string;
  plans?: AccountPricingCatalogItem[];
  paidPlans?: AccountPricingCatalogItem[];
  personal: AccountPricingCatalogItem[];
  business: AccountPricingCatalogItem[];
  free?: AccountPricingCatalogItem;
}

export interface AccountBillingGatewayInfo {
  id: string;
  name: string;
  enabled: boolean;
  currency: string;
  isDirect?: boolean;
  isFallback?: boolean;
  description?: string;
  walletAddress?: string;
  network?: string;
  qrAsset?: string;
  upiId?: string;
  accountHolder?: string;
}

export interface AccountCheckoutPayload {
  planId?: string;
  plan_id?: string;
  billingCycle?: string;
  billing_cycle?: string;
  currency?: string;
  provider?: string;
  extraMembers?: number;
  extraProxyGb?: number;
  successUrl?: string;
  cancelUrl?: string;
}

export interface AccountCheckoutSession {
  checkoutUrl?: string;
  url?: string;
  sessionId?: string;
  orderId?: string;
  provider?: string;
  currency?: string;
  amountCents?: number;
  [key: string]: unknown;
}

export interface AccountPaymentRecord {
  id?: string;
  planId?: string;
  plan_id?: string;
  amountPaise?: number;
  amount_paise?: number;
  currency?: string;
  status?: string;
  provider?: string;
  externalPaymentId?: string;
  external_payment_id?: string;
  rejection_reason?: string;
  metadata?: {
    rejectionReason?: string;
    [key: string]: unknown;
  };
  createdAt?: string;
  created_at?: string;
}

export interface AccountActiveSessionRecord {
  id: string;
  deviceId?: string;
  deviceName?: string;
  device_name?: string;
  platform?: string;
  ipAddress?: string;
  isCurrent?: boolean;
  is_current?: boolean;
  createdAt?: string;
  lastSeenAt?: string;
  last_used_at?: string;
  [key: string]: unknown;
}

export interface AccountTrialStatus {
  success?: boolean;
  isTrialActive?: boolean;
  daysRemaining?: number;
  isEligibleForTrial?: boolean;
  error?: string;
}

export interface CommercialLoginIPCRequest {
  email?: string;
  password?: string;
  mode?: 'CHECK_LICENSE' | 'ACTIVATE_LICENSE' | string;
  licenseKey?: string;
  deviceId?: string;
  deviceName?: string;
}

export interface CommercialLoginIPCResponse {
  success?: boolean;
  needsLicense?: boolean;
  licenseKey?: string;
  token?: string;
  user?: CommercialUser;
  entitlements?: CommercialEntitlements;
  error?: string;
  message?: string;
}

export interface CommercialActivateKeyResponse {
  success: boolean;
  license?: {
    id: string;
    keyMasked: string;
    expiresAt: string | null;
  };
  message: string;
}

export type ReviewClaimStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export type ReviewRewardType = 'PROFILE_QUOTA_5' | 'SUBSCRIPTION_DAYS_7';

export interface ReviewRewardClaimRecord {
  id: string;
  userId: string;
  userEmail?: string;
  userName?: string;
  userPlanId?: string;
  platform: 'trustpilot';
  reviewerNameOrUrl: string;
  status: ReviewClaimStatus;
  rewardType: ReviewRewardType;
  reviewedBy?: string | null;
  rejectionReason?: string | null;
  createdAt: string;
  reviewedAt?: string | null;
}

export interface ReviewClaimStatusResponse {
  success: boolean;
  eligible: boolean;
  hasClaimed: boolean;
  canSubmit: boolean;
  recommendedRewardType: ReviewRewardType;
  isPaidUser: boolean;
  claim: ReviewRewardClaimRecord | null;
  error?: string;
}

export interface ReviewClaimSubmitPayload {
  platform?: 'trustpilot';
  reviewerNameOrUrl: string;
}

export interface ReviewClaimSubmitResponse {
  success: boolean;
  claim?: ReviewRewardClaimRecord;
  message?: string;
  error?: string;
  code?: string;
}

export interface SupportFeedbackPayload {
  message: string;
  userEmail?: string;
  userName?: string;
  source?: string;
  accountOrPlan?: string;
}

export interface SupportFeedbackResponse {
  success: boolean;
  reply?: string;
  isPaymentEscalated?: boolean;
  category?: string;
  ticketNumber?: string;
  ticketId?: string;
  error?: string;
}

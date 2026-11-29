# Trustpilot Review & Reward System Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an end-to-end, Trustpilot-policy-safe Review & Reward System across the Desktop App (`01_UI` + Electron IPC), Backend Gateway (PostgreSQL/Prisma + SQLite fallback), and Admin Panel (`/admin`), enforcing 1 claim per user (with resubmission after rejection) and atomic reward credit inside a PostgreSQL transaction.

**Architecture:** Persist `review_reward_claims` with a `UNIQUE (user_id)` constraint in both PostgreSQL (`prisma/schema.prisma` + `0004_review_reward_claims` with Supabase RLS) and SQLite (`migrations-v14-to-v25.ts`). Centralize eligibility, claim submission/resubmission, and transactional approval/rejection (`SELECT ... FOR UPDATE` + `commercial_audit_logs`) in `07_BACKEND/commercial/review-reward-service.ts`, wire Free `+5 profile_quota` through `/v1/account/status`, `getAccountPlanLimits()`, and `freemium-guard.ts`, and expose CSP-safe `/admin` controls and a non-blocking `01_UI` 2-step soft-gate card + In-App Support/Bug Report modal.

**Tech Stack:** TypeScript 5.7, React 19, Tailwind CSS v4, Zustand, Electron IPC, Fastify 5, Prisma 7 (`@prisma/adapter-pg`), SQLite (`sql.js` wrapper), Zod 4, Biome 2.6, Vitest 5.

## Global Constraints

- Trustpilot policy compliance: invite an **honest review** in Step 2; never request "5 stars" or positive-only reviews on Trustpilot.
- Support/Bug Report flow (`"Needs Improvement / Issue"`): opens a new lightweight In-App Feedback / Bug Report Modal wired to `support_tickets` (`POST /api/v1/support/chat`) with optional diagnostics and WhatsApp/Email shortcuts.
- Free reward: atomically credit `+5 profile_quota` (`GREATEST(COALESCE(profile_quota, 15), 15) + 5` -> `20` profiles) and honor it in `/v1/account/status`, `getAccountPlanLimits()`, and `getPlanLimitsInfo()`.
- Paid reward: atomically extend active `commercial_subscriptions.expires_at` by `+7 days` (and sync matching `licenses.expires_at`); if backed only by a timed `licenses` row, extend `licenses.expires_at` by `+7 days`; if Lifetime (`expires_at IS NULL`), grant `+5 profile_quota`.
- 1 claim per user: `UNIQUE (user_id)` on `review_reward_claims`; block duplicates while `PENDING` or `APPROVED` (`409`), allow user resubmission back to `PENDING` when `REJECTED`.
- Strict Admin CSP: zero inline `<script>`, `<style>`, or `on*=` attributes in `/admin`; bind delegated `data-action` handlers in `web-admin.js`.
- Zero `: any` / `as any` in non-test code; zero Biome warnings (`biome lint --error-on-warnings`).

## Review Focus

1. **Double-approve / concurrent claim race:** Two simultaneous `approve` calls or simultaneous `submit` calls must not double-credit `profile_quota` or days (`FOR UPDATE` row lock + conditional `PENDING` transition + `UNIQUE(user_id)`).
2. **PostgreSQL + SQLite parity for Free `20` profile limit:** Free users with `profile_quota = 20` must actually see `maxProfiles = 20` across `/v1/account/status`, `/api/v1/auth/me`, `getAccountPlanLimits()`, and `freemium-guard.ts` without breaking regular Free (`15`) or SQLite `bonus_profiles` tests.
3. **Paid user `licenses` vs `commercial_subscriptions` expiry sync:** Extending `commercial_subscriptions.expires_at` must also extend any matching active `licenses.expires_at` so `/v1/account/status` doesn't return stale license expiry.
4. **Admin Trustpilot URL safety (XSS / `javascript:` URI injection):** Untrusted user input in `reviewer_name_or_url` must be HTML-escaped and validated (`https://` only when rendered as `<a href>` in `/admin`).
5. **Non-staff access & strict Zod validation:** Non-staff authenticated callers hitting `/api/v1/admin/review-claims*` must get `404` before body validation runs; unauthenticated callers get `403`.

---

### Task 1: Database Schema & Migration (`prisma/`, `06_DATABASE/`)
- **Files:** `prisma/schema.prisma`, `prisma/migrations/0004_review_reward_claims/migration.sql`, `06_DATABASE/schema/migrations-v14-to-v25.ts`
- **Steps:**
  - [ ] Add `review_reward_claims` model to `prisma/schema.prisma` (`id`, `user_id` `@unique`, `platform`, `reviewer_name_or_url`, `status`, `reward_type`, `reviewed_by`, `rejection_reason`, `created_at`, `reviewed_at`).
  - [ ] Create `prisma/migrations/0004_review_reward_claims/migration.sql` with table DDL, indexes, and Supabase RLS `mahi_gateway_service_access` policy.
  - [ ] Add SQLite `CREATE TABLE IF NOT EXISTS review_reward_claims` + indexes in `06_DATABASE/schema/migrations-v14-to-v25.ts`.

### Task 2: Domain Types, Validation, Error Allowlist & Review Reward Service (`10_CONFIG/`, `07_BACKEND/`, `08_SECURITY/`)
- **Files:** `10_CONFIG/shared/types/commercial.ts`, `07_BACKEND/commercial/validation/commercial-schemas.ts`, `07_BACKEND/utils/app-error.ts`, `07_BACKEND/commercial/review-reward-service.ts`, `07_BACKEND/commercial/commercial-entitlement-service.ts`, `07_BACKEND/commercial/routes/client-entitlement-routes.ts`, `07_BACKEND/commercial/routes/auth-session-profile-routes.ts`, `08_SECURITY/account-service.ts`, `08_SECURITY/freemium-guard.ts`
- **Steps:**
  - [ ] Add strict TypeScript interfaces and Zod schemas (`ReviewClaimSubmitSchema`, `AdminReviewClaimDecisionSchema`).
  - [ ] Implement `review-reward-service.ts` supporting PostgreSQL (`prisma.$transaction` + `FOR UPDATE` + `commercial_audit_logs`) and SQLite (`db.transaction`) with Free/Paid classification, 1-claim-per-user + post-rejection resubmission, atomic credit, and safe URL validation.
  - [ ] Wire `profile_quota` honor for Free users in `/v1/account/status`, `/api/v1/auth/me`, `evaluateUserEntitlements()`, `getAccountPlanLimits()`, and `getPlanLimitsInfo()`.

### Task 3: HTTP Routes & Admin Summary (`07_BACKEND/commercial/`)
- **Files:** `07_BACKEND/commercial/routes/client-entitlement-routes.ts`, `07_BACKEND/commercial/routes/admin/admin-payments-routes.ts`, `07_BACKEND/commercial/admin-data-service.ts`
- **Steps:**
  - [ ] Register `GET /api/v1/account/review-claim/status` and `POST /api/v1/account/review-claim` (plus `/v1/account/...` aliases).
  - [ ] Register `GET /api/v1/admin/review-claims`, `POST /api/v1/admin/review-claims/:id/approve`, and `POST /api/v1/admin/review-claims/:id/reject` behind `requireAdminAccess`.
  - [ ] Include `pendingReviewClaims` in `adminGetDashboardSummary()`.

### Task 4: Desktop IPC, Preload, Usage Tracking & Smart UI (`07_BACKEND/`, `08_SECURITY/`, `10_CONFIG/`, `01_UI/`)
- **Files:** `07_BACKEND/services/stats-service.ts`, `07_BACKEND/ipc/handlers/profiles-ipc.ts`, `07_BACKEND/ipc/handlers/account-licensing-ipc.ts`, `07_BACKEND/ipc/handlers/system-ipc.ts`, `08_SECURITY/account-service.ts`, `10_CONFIG/preload/index.ts`, `10_CONFIG/shared/types/ipc.ts`, `01_UI/api-fallback.ts`, `01_UI/stores/useProfileStore.ts`, `01_UI/stores/useReviewRewardStore.ts`, `01_UI/utils/review-reward-utils.ts`, `01_UI/components/TrustpilotReviewCard.tsx`, `01_UI/components/SupportFeedbackModal.tsx`, `01_UI/components/Header.tsx`, `01_UI/App.tsx`
- **Steps:**
  - [ ] Add `getTotalProfileLaunchCount()` + IPC bridge methods (`accountGetReviewClaimStatus`, `accountSubmitReviewClaim`, `submitSupportFeedback`, `openExternalUrl`, `getTotalLaunchCount`).
  - [ ] Implement `useReviewRewardStore` + `review-reward-utils.ts` (3+ days OR 5+ successful launches, 14-day dismissal cooldown, synced with backend claim state).
  - [ ] Build `TrustpilotReviewCard.tsx` (2-step policy-safe soft gate, bottom-right card + Header badge) and `SupportFeedbackModal.tsx` (wired to `POST /api/v1/support/chat` + Copy Diagnostics + WhatsApp/Email shortcuts).

### Task 5: Admin Panel Review Claims UI (`07_BACKEND/server/`)
- **Files:** `07_BACKEND/server/templates/web-admin.template.ts`, `07_BACKEND/server/assets/web-admin.js`
- **Steps:**
  - [ ] Add `Review Claims` sidebar tab + pending count badge in `web-admin.template.ts`.
  - [ ] Implement `renderReviewClaims()`, status filter, safe Trustpilot link builder, and 1-click Approve / Reject delegated handlers in `web-admin.js`.

### Task 6: Verification & Documentation (`11_TESTS/`, `docs/`)
- **Files:** `11_TESTS/unit/trustpilot-review-rewards.test.ts`, `docs/progress.md`, `docs/decisions.md`
- **Steps:**
  - [ ] Write comprehensive tests for 1-claim-per-user, post-rejection resubmission, atomic Free/Paid credits, rollback safety, `/v1/account/status` & `freemium-guard` quota enforcement, admin auth/CSP gates, and UI trigger/policy-safe copy checks.
  - [ ] Run `npx prisma generate` (or verify schema), `npm run typecheck`, `npm run build:gateway`, `npm run lint`, `MAHI_SKIP_ADB_STAGE=1 npm run build`, and `npm run test:ci`.
  - [ ] Update `docs/progress.md` and `docs/decisions.md`.

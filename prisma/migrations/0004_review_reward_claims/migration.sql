-- ============================================================================
-- Migration 0004: Trustpilot Review & Reward Claims + Public RLS Parity
-- ============================================================================

CREATE TABLE IF NOT EXISTS "review_reward_claims" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'trustpilot',
    "reviewer_name_or_url" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reward_type" TEXT NOT NULL,
    "reviewed_by" TEXT,
    "rejection_reason" TEXT,
    "created_at" TEXT NOT NULL,
    "reviewed_at" TEXT,

    CONSTRAINT "review_reward_claims_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "review_reward_claims_user_id_key"
    ON "review_reward_claims"("user_id");

CREATE INDEX IF NOT EXISTS "review_reward_claims_status_idx"
    ON "review_reward_claims"("status");

CREATE INDEX IF NOT EXISTS "review_reward_claims_created_at_idx"
    ON "review_reward_claims"("created_at");

-- Ensure Supabase Row-Level Security matches 0003 across review_reward_claims
DO $$
DECLARE
    has_gateway_role BOOLEAN;
    has_anon_role BOOLEAN;
    has_auth_role BOOLEAN;
BEGIN
    SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mahi_gateway') INTO has_gateway_role;
    SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon_role;
    SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth_role;

    BEGIN
        IF has_gateway_role THEN
            GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."review_reward_claims" TO mahi_gateway;
        END IF;

        IF has_anon_role THEN
            REVOKE ALL ON TABLE "public"."review_reward_claims" FROM anon;
        END IF;

        IF has_auth_role THEN
            REVOKE ALL ON TABLE "public"."review_reward_claims" FROM authenticated;
        END IF;

        ALTER TABLE "public"."review_reward_claims" ENABLE ROW LEVEL SECURITY;

        IF has_gateway_role AND NOT EXISTS (
            SELECT 1
            FROM pg_policies
            WHERE schemaname = 'public'
              AND tablename = 'review_reward_claims'
              AND policyname = 'mahi_gateway_service_access'
        ) THEN
            CREATE POLICY "mahi_gateway_service_access"
                ON "public"."review_reward_claims"
                AS PERMISSIVE
                FOR ALL
                TO mahi_gateway
                USING ((SELECT current_user::text) = 'mahi_gateway')
                WITH CHECK ((SELECT current_user::text) = 'mahi_gateway');
        END IF;
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
END $$;

-- ============================================================================
-- Migration 0005: 100% PostgreSQL Gateway Parity & Missing Tables/Columns
-- Adds schema parity columns to oauth_states and commercial_devices, plus
-- feature_flags, api_keys_v2, fleet_devices, and audit_logs with Supabase RLS.
-- ============================================================================

-- 1. oauth_states terms consent columns
ALTER TABLE "oauth_states"
    ADD COLUMN IF NOT EXISTS "accepted_terms" INTEGER;

ALTER TABLE "oauth_states"
    ADD COLUMN IF NOT EXISTS "terms_version" TEXT;

-- 2. commercial_devices parity columns & indexes
ALTER TABLE "commercial_devices"
    ADD COLUMN IF NOT EXISTS "legacy_device_id" TEXT;

ALTER TABLE "commercial_devices"
    ADD COLUMN IF NOT EXISTS "hardware_signals_json" TEXT;

CREATE INDEX IF NOT EXISTS "commercial_devices_user_id_idx"
    ON "commercial_devices"("user_id");

CREATE INDEX IF NOT EXISTS "commercial_devices_device_id_idx"
    ON "commercial_devices"("device_id");

CREATE INDEX IF NOT EXISTS "commercial_devices_legacy_device_id_idx"
    ON "commercial_devices"("legacy_device_id");

CREATE INDEX IF NOT EXISTS "commercial_devices_status_idx"
    ON "commercial_devices"("status");

-- 3. feature_flags
CREATE TABLE IF NOT EXISTS "feature_flags" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT DEFAULT '',
    "enabled_global" INTEGER NOT NULL DEFAULT 1,
    "min_plan_tier" TEXT NOT NULL DEFAULT 'free',
    "rollout_percentage" INTEGER NOT NULL DEFAULT 100,
    "allowed_user_ids_json" TEXT NOT NULL DEFAULT '[]',
    "allowed_org_ids_json" TEXT NOT NULL DEFAULT '[]',
    "kill_switch_active" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "feature_flags_pkey" PRIMARY KEY ("key")
);

-- 4. api_keys_v2
CREATE TABLE IF NOT EXISTS "api_keys_v2" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "scopes_json" TEXT NOT NULL DEFAULT '["profiles:read","profiles:write"]',
    "rate_limit_per_min" INTEGER NOT NULL DEFAULT 60,
    "requests_count_month" INTEGER NOT NULL DEFAULT 0,
    "last_used_at" TEXT,
    "expires_at" TEXT,
    "created_at" TEXT NOT NULL,
    "revoked_at" TEXT,

    CONSTRAINT "api_keys_v2_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "api_keys_v2_key_hash_key"
    ON "api_keys_v2"("key_hash");

CREATE INDEX IF NOT EXISTS "api_keys_v2_user_id_idx"
    ON "api_keys_v2"("user_id");

CREATE INDEX IF NOT EXISTS "api_keys_v2_revoked_at_idx"
    ON "api_keys_v2"("revoked_at");

-- 5. fleet_devices
CREATE TABLE IF NOT EXISTS "fleet_devices" (
    "id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "device_name" TEXT NOT NULL,
    "os" TEXT NOT NULL,
    "client_version" TEXT NOT NULL,
    "ip_address" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ONLINE',
    "last_seen_at" TEXT NOT NULL,
    "registered_at" TEXT NOT NULL,

    CONSTRAINT "fleet_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fleet_devices_device_id_key"
    ON "fleet_devices"("device_id");

CREATE INDEX IF NOT EXISTS "fleet_devices_user_id_idx"
    ON "fleet_devices"("user_id");

CREATE INDEX IF NOT EXISTS "fleet_devices_last_seen_at_idx"
    ON "fleet_devices"("last_seen_at");

-- 6. audit_logs
CREATE TABLE IF NOT EXISTS "audit_logs" (
    "id" TEXT NOT NULL,
    "timestamp" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "profile_id" TEXT,
    "profile_name" TEXT,
    "metadata_json" TEXT,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "audit_logs_timestamp_idx"
    ON "audit_logs"("timestamp");

CREATE INDEX IF NOT EXISTS "audit_logs_category_idx"
    ON "audit_logs"("category");

CREATE INDEX IF NOT EXISTS "audit_logs_severity_idx"
    ON "audit_logs"("severity");

CREATE INDEX IF NOT EXISTS "audit_logs_profile_id_idx"
    ON "audit_logs"("profile_id");

-- 7. Supabase Row-Level Security & least-privilege mahi_gateway grants
DO $$
DECLARE
    tbl_name TEXT;
    has_gateway_role BOOLEAN;
    has_anon_role BOOLEAN;
    has_auth_role BOOLEAN;
    target_tables TEXT[] := ARRAY['feature_flags', 'api_keys_v2', 'fleet_devices', 'audit_logs'];
BEGIN
    SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mahi_gateway') INTO has_gateway_role;
    SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon_role;
    SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth_role;

    FOREACH tbl_name IN ARRAY target_tables LOOP
        BEGIN
            IF has_gateway_role THEN
                EXECUTE format(
                    'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public".%I TO mahi_gateway',
                    tbl_name
                );
            END IF;

            IF has_anon_role THEN
                EXECUTE format('REVOKE ALL ON TABLE "public".%I FROM anon', tbl_name);
            END IF;

            IF has_auth_role THEN
                EXECUTE format('REVOKE ALL ON TABLE "public".%I FROM authenticated', tbl_name);
            END IF;

            EXECUTE format('ALTER TABLE "public".%I ENABLE ROW LEVEL SECURITY', tbl_name);

            IF has_gateway_role AND NOT EXISTS (
                SELECT 1
                FROM pg_policies
                WHERE schemaname = 'public'
                  AND tablename = tbl_name
                  AND policyname = 'mahi_gateway_service_access'
            ) THEN
                EXECUTE format(
                    'CREATE POLICY "mahi_gateway_service_access" ON "public".%I AS PERMISSIVE FOR ALL TO mahi_gateway USING ((SELECT current_user::text) = ''mahi_gateway'') WITH CHECK ((SELECT current_user::text) = ''mahi_gateway'')',
                    tbl_name
                );
            END IF;
        EXCEPTION WHEN insufficient_privilege THEN
            NULL;
        END;
    END LOOP;
END $$;

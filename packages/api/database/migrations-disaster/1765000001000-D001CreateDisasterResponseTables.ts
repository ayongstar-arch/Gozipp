/**
 * D001 — GOZIPP Community Disaster Response Network R1.0 schema.
 *
 * Additive only: six new tables, no ALTER on any existing table. Foreign keys
 * point at the existing public_* foundation tables created by
 * database/migrations-public. Applied idempotently at boot by
 * DisasterMigrationService, mirroring the hospital-wheelchair pattern.
 */

export const DISASTER_MIGRATION_STATEMENTS: string[] = [
  `CREATE EXTENSION IF NOT EXISTS postgis`,

  // ---------------------------------------------------------------- incidents
  `CREATE TABLE IF NOT EXISTS public_incident_details (
     id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     request_id          UUID NOT NULL UNIQUE,
     category            VARCHAR(40) NOT NULL,
     incident_state      VARCHAR(30) NOT NULL DEFAULT 'SUBMITTED',
     priority            VARCHAR(4)  NOT NULL DEFAULT 'P3',
     affected_count      INTEGER     NOT NULL DEFAULT 1,
     vulnerable_elderly  INTEGER     NOT NULL DEFAULT 0,
     vulnerable_children INTEGER     NOT NULL DEFAULT 0,
     vulnerable_disabled INTEGER     NOT NULL DEFAULT 0,
     vulnerable_medical  INTEGER     NOT NULL DEFAULT 0,
     reporter_is_victim  BOOLEAN     NOT NULL DEFAULT TRUE,
     reporter_name       VARCHAR(120),
     requester_user_id   UUID,
     flood_depth_cm      INTEGER,
     address_text        TEXT,
     geom                GEOGRAPHY(POINT, 4326),
     client_request_id   UUID UNIQUE,
     terms_accepted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
     verified_by         UUID,
     verified_at         TIMESTAMPTZ,
     verified_source     VARCHAR(40),
     referred_to         VARCHAR(160),
     referred_at         TIMESTAMPTZ,
     created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `DO $$
   BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_incident_details_request') THEN
       ALTER TABLE public_incident_details
         ADD CONSTRAINT fk_incident_details_request
         FOREIGN KEY (request_id) REFERENCES public_service_requests(id) ON DELETE CASCADE;
     END IF;
   END $$`,
  `CREATE INDEX IF NOT EXISTS idx_incident_details_state    ON public_incident_details (incident_state)`,
  `CREATE INDEX IF NOT EXISTS idx_incident_details_priority ON public_incident_details (priority)`,
  `CREATE INDEX IF NOT EXISTS idx_incident_details_category ON public_incident_details (category)`,
  `CREATE INDEX IF NOT EXISTS idx_incident_details_requester ON public_incident_details (requester_user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_incident_details_geom     ON public_incident_details USING GIST (geom)`,

  // ------------------------------------------------------------- capabilities
  `CREATE TABLE IF NOT EXISTS public_provider_capabilities (
     id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     provider_id     UUID NOT NULL,
     capability      VARCHAR(40) NOT NULL,
     status          VARCHAR(20) NOT NULL DEFAULT 'PENDING',
     certificate_ref TEXT,
     issued_at       TIMESTAMPTZ,
     expires_at      TIMESTAMPTZ,
     verified_by     UUID,
     verified_at     TIMESTAMPTZ,
     created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
     CONSTRAINT uq_public_provider_capability UNIQUE (provider_id, capability)
   )`,
  `DO $$
   BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_provider_capability_provider') THEN
       ALTER TABLE public_provider_capabilities
         ADD CONSTRAINT fk_provider_capability_provider
         FOREIGN KEY (provider_id) REFERENCES public_providers(id) ON DELETE CASCADE;
     END IF;
   END $$`,
  `CREATE INDEX IF NOT EXISTS idx_provider_capabilities_status
     ON public_provider_capabilities (status)`,
  `CREATE INDEX IF NOT EXISTS idx_provider_capabilities_expiry
     ON public_provider_capabilities (expires_at)`,

  // ------------------------------------------------------------- availability
  `CREATE TABLE IF NOT EXISTS public_provider_availability (
     id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     provider_id  UUID NOT NULL UNIQUE,
     status       VARCHAR(30) NOT NULL DEFAULT 'OFFLINE',
     reason       TEXT,
     lat          DOUBLE PRECISION,
     lng          DOUBLE PRECISION,
     geom         GEOGRAPHY(POINT, 4326),
     available_at TIMESTAMPTZ,
     updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `DO $$
   BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_provider_availability_provider') THEN
       ALTER TABLE public_provider_availability
         ADD CONSTRAINT fk_provider_availability_provider
         FOREIGN KEY (provider_id) REFERENCES public_providers(id) ON DELETE CASCADE;
     END IF;
   END $$`,
  `CREATE INDEX IF NOT EXISTS idx_provider_availability_status
     ON public_provider_availability (status)`,
  `CREATE INDEX IF NOT EXISTS idx_provider_availability_geom
     ON public_provider_availability USING GIST (geom)`,

  // ------------------------------------------------------------------ alerts
  `CREATE TABLE IF NOT EXISTS public_disaster_alerts (
     id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     category        VARCHAR(40)  NOT NULL,
     title           VARCHAR(200) NOT NULL,
     body            TEXT         NOT NULL,
     area_geom       GEOGRAPHY(MULTIPOLYGON, 4326),
     source_name     VARCHAR(160),
     source_url      TEXT,
     publisher_id    UUID,
     publisher_kind  VARCHAR(20)  NOT NULL,
     confidence      VARCHAR(20)  NOT NULL DEFAULT 'FIELD_REPORT',
     status          VARCHAR(20)  NOT NULL DEFAULT 'DRAFT',
     organization_id UUID,
     is_public       BOOLEAN      NOT NULL DEFAULT TRUE,
     published_at    TIMESTAMPTZ,
     expires_at      TIMESTAMPTZ,
     review_due_at   TIMESTAMPTZ,
     retracted_by    UUID,
     retracted_at    TIMESTAMPTZ,
     created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
     updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
     CONSTRAINT chk_alert_authority_source CHECK (
       NOT (publisher_kind = 'AUTHORITY' AND status = 'PUBLISHED' AND source_name IS NULL)
     )
   )`,
  `CREATE INDEX IF NOT EXISTS idx_disaster_alerts_status
     ON public_disaster_alerts (status, category)`,
  `CREATE INDEX IF NOT EXISTS idx_disaster_alerts_published
     ON public_disaster_alerts (published_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_disaster_alerts_area
     ON public_disaster_alerts USING GIST (area_geom)`,

  // ----------------------------------------------------------------- shelters
  `CREATE TABLE IF NOT EXISTS public_shelters (
     id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     kind            VARCHAR(20)  NOT NULL,
     organization_id UUID,
     name            VARCHAR(160) NOT NULL,
     address_text    TEXT,
     geom            GEOGRAPHY(POINT, 4326),
     capacity        INTEGER,
     occupancy       INTEGER,
     status          VARCHAR(20)  NOT NULL DEFAULT 'OPEN',
     contact_phone   VARCHAR(20),
     source_name     VARCHAR(160),
     observed_at     TIMESTAMPTZ,
     confidence      VARCHAR(20)  NOT NULL DEFAULT 'FIELD_REPORT',
     verified_by     UUID,
     verified_at     TIMESTAMPTZ,
     updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS idx_shelters_kind_status ON public_shelters (kind, status)`,
  `CREATE INDEX IF NOT EXISTS idx_shelters_geom        ON public_shelters USING GIST (geom)`,

  // ------------------------------------------------------------- hazard zones
  `CREATE TABLE IF NOT EXISTS public_hazard_zones (
     id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     kind        VARCHAR(20) NOT NULL,
     geom        GEOGRAPHY(MULTIPOLYGON, 4326) NOT NULL,
     severity    SMALLINT    NOT NULL DEFAULT 2,
     passable    BOOLEAN     NOT NULL DEFAULT FALSE,
     source_name VARCHAR(160) NOT NULL,
     source_kind VARCHAR(20)  NOT NULL,
     confidence  VARCHAR(20)  NOT NULL DEFAULT 'FIELD_REPORT',
     observed_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
     expires_at  TIMESTAMPTZ,
     created_by  UUID,
     created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
     CONSTRAINT chk_hazard_severity CHECK (severity BETWEEN 1 AND 3)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_hazard_zones_kind ON public_hazard_zones (kind)`,
  `CREATE INDEX IF NOT EXISTS idx_hazard_zones_geom ON public_hazard_zones USING GIST (geom)`,
];

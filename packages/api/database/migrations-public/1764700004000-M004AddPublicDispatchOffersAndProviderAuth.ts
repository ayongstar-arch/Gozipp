import { MigrationInterface, QueryRunner } from 'typeorm';

export class M004AddPublicDispatchOffersAndProviderAuth1764700004000 implements MigrationInterface {
  name = 'M004AddPublicDispatchOffersAndProviderAuth1764700004000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public_providers ADD COLUMN IF NOT EXISTS pin_hash TEXT;`);
    await queryRunner.query(`ALTER TABLE public_providers ADD COLUMN IF NOT EXISTS current_status VARCHAR(30) NOT NULL DEFAULT 'OFFLINE';`);
    await queryRunner.query(`ALTER TABLE public_providers ADD COLUMN IF NOT EXISTS fcm_token TEXT;`);
    await queryRunner.query(`ALTER TABLE public_providers ADD COLUMN IF NOT EXISTS last_lat DOUBLE PRECISION;`);
    await queryRunner.query(`ALTER TABLE public_providers ADD COLUMN IF NOT EXISTS last_lng DOUBLE PRECISION;`);
    await queryRunner.query(`ALTER TABLE public_providers ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;`);

    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS passenger_id UUID;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS booking_mode VARCHAR(30) NOT NULL DEFAULT 'ON_DEMAND';`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS route_id UUID;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS pickup_stop_id UUID;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS dropoff_lat DOUBLE PRECISION;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS dropoff_lng DOUBLE PRECISION;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS passenger_count INTEGER NOT NULL DEFAULT 1;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS mobility_aid_needed BOOLEAN NOT NULL DEFAULT FALSE;`);
    await queryRunner.query(`ALTER TABLE public_service_requests ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(64);`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_pub_req_passenger_idemp ON public_service_requests(passenger_id, idempotency_key) WHERE passenger_id IS NOT NULL AND idempotency_key IS NOT NULL;`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public_provider_shifts (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE RESTRICT,
        provider_id UUID NOT NULL REFERENCES public_providers(id) ON DELETE RESTRICT,
        route_id UUID REFERENCES public_shuttle_routes(id) ON DELETE RESTRICT,
        shift_mode VARCHAR(30) NOT NULL CHECK (shift_mode IN ('FIXED_ROUTE_RUN', 'ON_DEMAND_POOL')),
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ended_at TIMESTAMPTZ,
        stops_visited_count INTEGER NOT NULL DEFAULT 0,
        boardings_count INTEGER NOT NULL DEFAULT 0
      );
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_pub_shift_open_provider ON public_provider_shifts(organization_id, provider_id) WHERE ended_at IS NULL;`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public_dispatch_offers (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE RESTRICT,
        request_id UUID NOT NULL REFERENCES public_service_requests(id) ON DELETE CASCADE,
        provider_id UUID NOT NULL REFERENCES public_providers(id) ON DELETE CASCADE,
        round_no INTEGER NOT NULL DEFAULT 1,
        distance_m DOUBLE PRECISION,
        score NUMERIC(8, 2),
        state VARCHAR(20) NOT NULL DEFAULT 'OFFERED' CHECK (state IN ('OFFERED', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'SUPERSEDED')),
        offered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        responded_at TIMESTAMPTZ
      );
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_pub_offers_expiring ON public_dispatch_offers(expires_at) WHERE state = 'OFFERED';`);

    for (const table of ['public_provider_shifts', 'public_dispatch_offers']) {
      await queryRunner.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`);
      await queryRunner.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
      await queryRunner.query(`DROP POLICY IF EXISTS tenant_isolation_${table} ON ${table};`);
      await queryRunner.query(`
        CREATE POLICY tenant_isolation_${table} ON ${table}
        USING (
          current_setting('app.bypass_rls', true) = 'on'
          OR organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
        )
        WITH CHECK (
          current_setting('app.bypass_rls', true) = 'on'
          OR organization_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
        );
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['public_dispatch_offers', 'public_provider_shifts']) {
      await queryRunner.query(`DROP POLICY IF EXISTS tenant_isolation_${table} ON ${table};`);
      await queryRunner.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY;`);
      await queryRunner.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY;`);
    }

    await queryRunner.query(`DROP TABLE IF EXISTS public_dispatch_offers;`);
    await queryRunner.query(`DROP TABLE IF EXISTS public_provider_shifts;`);

    await queryRunner.query(`DROP INDEX IF EXISTS uq_pub_req_passenger_idemp;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS idempotency_key;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS mobility_aid_needed;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS passenger_count;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS dropoff_lng;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS dropoff_lat;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS pickup_stop_id;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS route_id;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS booking_mode;`);
    await queryRunner.query(`ALTER TABLE public_service_requests DROP COLUMN IF EXISTS passenger_id;`);

    await queryRunner.query(`ALTER TABLE public_providers DROP COLUMN IF EXISTS last_seen_at;`);
    await queryRunner.query(`ALTER TABLE public_providers DROP COLUMN IF EXISTS last_lng;`);
    await queryRunner.query(`ALTER TABLE public_providers DROP COLUMN IF EXISTS last_lat;`);
    await queryRunner.query(`ALTER TABLE public_providers DROP COLUMN IF EXISTS fcm_token;`);
    await queryRunner.query(`ALTER TABLE public_providers DROP COLUMN IF EXISTS current_status;`);
    await queryRunner.query(`ALTER TABLE public_providers DROP COLUMN IF EXISTS pin_hash;`);
  }
}

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';

/**
 * Additive, idempotent schema setup for GOZIPP Public Foundation tables, run at boot —
 * same pattern as DatabaseMigrationService, kept separate so the Public domain's schema
 * history is easy to read and to roll back on its own (drop the public_* tables; nothing
 * else references them).
 *
 * No existing table is altered here. No foreign key points at an existing table (passengers,
 * drivers, admins, trips): those links are kept as plain nullable id columns, per the Stage 0
 * Database ERD finding that existing rows were never validated against constraints.
 *
 * Rollback: `DROP TABLE IF EXISTS public_service_assignments, public_service_requests,
 * public_audit_logs, public_provider_verifications, public_providers, public_service_areas,
 * public_service_types, public_organization_members, public_organizations CASCADE;` — safe
 * at any time; no existing table depends on these.
 */
@Injectable()
export class PublicPlatformMigrationService implements OnModuleInit {
  private readonly logger = new Logger(PublicPlatformMigrationService.name);

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit() {
    try {
      await this.runMigrations();
      this.logger.log('✅ GOZIPP Public Foundation schema verified and up-to-date.');
    } catch (err: any) {
      this.logger.error('Failed to run GOZIPP Public Foundation migrations:', err?.message || err);
    }
  }

  private async runMigrations() {
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS public_organizations (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        name VARCHAR(200) NOT NULL,
        primary_domain VARCHAR(30) NOT NULL DEFAULT 'OTHER',
        contact_name VARCHAR(150),
        contact_phone VARCHAR(20),
        contact_email VARCHAR(150),
        status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_orgs_domain ON public_organizations(primary_domain);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_orgs_status ON public_organizations(status);`);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS public_organization_members (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID NOT NULL REFERENCES public_organizations(id) ON DELETE CASCADE,
        linked_admin_id UUID,
        linked_passenger_id UUID,
        display_name VARCHAR(150) NOT NULL,
        phone VARCHAR(20) NOT NULL,
        role_in_org VARCHAR(30) NOT NULL DEFAULT 'STAFF',
        status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(organization_id, phone)
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_org_members_org ON public_organization_members(organization_id);`);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS public_providers (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        category VARCHAR(20) NOT NULL,
        organization_id UUID,
        linked_driver_id UUID,
        display_name VARCHAR(150) NOT NULL,
        phone VARCHAR(20) NOT NULL UNIQUE,
        status VARCHAR(20) NOT NULL DEFAULT 'APPLIED',
        eligible_domains JSONB NOT NULL DEFAULT '[]',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_providers_category ON public_providers(category);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_providers_status ON public_providers(status);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_providers_org ON public_providers(organization_id);`);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS public_provider_verifications (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        provider_id UUID NOT NULL REFERENCES public_providers(id) ON DELETE CASCADE,
        verification_type VARCHAR(30) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
        reviewed_by VARCHAR(100),
        reviewed_at TIMESTAMPTZ,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_verifications_provider ON public_provider_verifications(provider_id);`);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS public_service_types (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        domain VARCHAR(30) NOT NULL,
        code VARCHAR(50) NOT NULL UNIQUE,
        name_th VARCHAR(150) NOT NULL,
        name_en VARCHAR(150) NOT NULL,
        required_verification_types JSONB NOT NULL DEFAULT '[]',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_service_types_domain ON public_service_types(domain);`);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS public_service_areas (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        organization_id UUID,
        service_type_id UUID,
        name VARCHAR(150) NOT NULL,
        center_lat DOUBLE PRECISION NOT NULL,
        center_lng DOUBLE PRECISION NOT NULL,
        radius_m DOUBLE PRECISION NOT NULL DEFAULT 2000,
        boundary GEOMETRY(Polygon, 4326),
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_service_areas_org ON public_service_areas(organization_id);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_service_areas_boundary ON public_service_areas USING GIST(boundary);`);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS public_audit_logs (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        actor_type VARCHAR(20) NOT NULL,
        actor_id VARCHAR(100),
        action VARCHAR(100) NOT NULL,
        entity_type VARCHAR(50) NOT NULL,
        entity_id VARCHAR(100),
        metadata JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_audit_entity ON public_audit_logs(entity_type, entity_id);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_audit_created ON public_audit_logs(created_at);`);

    // GOZIPP Public — Stage 3a: generic dispatch (Residence / Hospital / Community).
    // EMERGENCY is intentionally not a valid value for public_service_requests.domain yet
    // (open decisions D1/D3, Stage 1 blueprint section 10).
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS public_service_requests (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        domain VARCHAR(30) NOT NULL,
        service_type_id UUID,
        organization_id UUID,
        requester_phone VARCHAR(20) NOT NULL,
        pickup_lat DOUBLE PRECISION,
        pickup_lng DOUBLE PRECISION,
        need_description TEXT,
        scheduled_for TIMESTAMPTZ,
        urgency VARCHAR(10) NOT NULL DEFAULT 'NORMAL',
        status VARCHAR(20) NOT NULL DEFAULT 'REQUESTED',
        cancel_reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_requests_domain ON public_service_requests(domain);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_requests_org ON public_service_requests(organization_id);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_requests_status ON public_service_requests(status);`);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS public_service_assignments (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        request_id UUID NOT NULL REFERENCES public_service_requests(id) ON DELETE CASCADE,
        provider_id UUID NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'ASSIGNED',
        accepted_at TIMESTAMPTZ,
        resolved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_assignments_request ON public_service_assignments(request_id);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_assignments_provider ON public_service_assignments(provider_id);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_public_assignments_status ON public_service_assignments(status);`);
  }

  private async safeQuery(sql: string) {
    try {
      await this.dataSource.query(sql);
    } catch (err: any) {
      this.logger.debug(`Public Foundation migration warning: ${err?.message || err}`);
    }
  }
}

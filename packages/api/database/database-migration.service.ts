import { DRIVER_REFERRAL_CODE_INDEX, REFERRAL_CODE_INDEX } from '../common/referral-code';
import { DEFAULT_PASS_PACKAGES } from '../payments/pass-packages';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';

@Injectable()
export class DatabaseMigrationService implements OnModuleInit {
  private readonly logger = new Logger(DatabaseMigrationService.name);

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit() {
    this.logger.log('Starting idempotent database schema verification & auto-migration...');
    try {
      await this.runMigrations();
      this.logger.log('✅ Database schema verified and up-to-date.');
    } catch (err: any) {
      this.logger.error('Failed to run database migrations:', err?.message || err);
      // Do not crash the entire app, allow it to boot with best effort
    }
  }

  private async runMigrations() {
    // 1. Extensions
    await this.safeQuery(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp";`);
    await this.safeQuery(`CREATE EXTENSION IF NOT EXISTS "postgis";`);
    await this.safeQuery(`CREATE EXTENSION IF NOT EXISTS "pg_trgm";`);

    // 2. Base tables: Passengers
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS passengers (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        phone VARCHAR(20) UNIQUE,
        name VARCHAR(200) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Passengers columns
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS phone VARCHAR(20);`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS name VARCHAR(200);`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS email VARCHAR(200);`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS avatar_url TEXT;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS profile_pic_url TEXT;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS auth_provider VARCHAR(20) DEFAULT 'OTP';`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS pin_hash TEXT;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS provider_id TEXT;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS webauthn_current_challenge TEXT;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS points_balance NUMERIC(10, 2) DEFAULT 0;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS total_rides INTEGER DEFAULT 0;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS free_rides_remaining INTEGER DEFAULT 3;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS community_points_balance INTEGER DEFAULT 0;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS referral_code VARCHAR(50);`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS referred_by_id UUID;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS referral_rewarded_at TIMESTAMPTZ;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS referred_by_driver_id UUID;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS referral_review_at TIMESTAMPTZ;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS referral_rejected_at TIMESTAMPTZ;`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_passengers_referred_by_driver ON passengers(referred_by_driver_id) WHERE referred_by_driver_id IS NOT NULL;`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();`);

    await this.ensureUniqueReferralCodes();

    // Sync old 'balance' column to 'points_balance' if present
    await this.safeQuery(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'passengers' AND column_name = 'balance') THEN
          UPDATE passengers SET points_balance = balance WHERE (points_balance IS NULL OR points_balance = 0) AND balance > 0;
        END IF;
      END $$;
    `);

    // 3. Base tables: Drivers
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS drivers (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        phone VARCHAR(20) UNIQUE NOT NULL,
        name VARCHAR(200) NOT NULL,
        plate VARCHAR(50) DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Drivers columns
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS phone VARCHAR(20);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS name VARCHAR(200);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS nickname VARCHAR(100);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS vest_number VARCHAR(10);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS referral_code VARCHAR(50);`);
    // The same person's passenger account, once both were proven (role-switch.service.ts).
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS linked_passenger_id UUID;`);
    await this.safeQuery(`CREATE UNIQUE INDEX IF NOT EXISTS ${DRIVER_REFERRAL_CODE_INDEX} ON drivers(referral_code);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS plate VARCHAR(50) DEFAULT '';`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS line_id VARCHAR(100);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS profile_pic_url TEXT;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS email VARCHAR(200);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS auth_provider VARCHAR(20) DEFAULT 'OTP';`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS pin_hash TEXT;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS provider_id TEXT;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS webauthn_current_challenge TEXT;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS station_id VARCHAR(50);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS invite_code VARCHAR(50);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS approval_status VARCHAR(50) DEFAULT 'PENDING';`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS current_status VARCHAR(50) DEFAULT 'OFFLINE';`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS current_onboarding_step INTEGER DEFAULT 1;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS rating NUMERIC(3, 2) DEFAULT 5.00;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS total_trips INTEGER DEFAULT 0;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS total_earnings NUMERIC(12, 2) DEFAULT 0;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS bank_name VARCHAR(100);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS bank_account_name VARCHAR(200);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS bank_account_no VARCHAR(50);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS promptpay_id VARCHAR(20);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS tax_id VARCHAR(20);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS documents JSONB;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS location GEOMETRY(POINT, 4326);`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS preferences JSONB;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS training_statuses JSONB;`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();`);
    await this.safeQuery(`ALTER TABLE drivers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();`);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS driver_documents (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        driver_id VARCHAR(100) NOT NULL,
        type VARCHAR(50) NOT NULL,
        url TEXT NOT NULL,
        status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
        rejection_reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_documents_driver ON driver_documents(driver_id);`);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS driver_preferences (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        driver_id VARCHAR(100) NOT NULL,
        key VARCHAR(100) NOT NULL,
        value TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_preferences_driver ON driver_preferences(driver_id);`);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS driver_training_statuses (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        driver_id VARCHAR(100) NOT NULL,
        module_id VARCHAR(100) NOT NULL,
        status VARCHAR(30) NOT NULL DEFAULT 'NOT_STARTED',
        completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_training_driver ON driver_training_statuses(driver_id);`);

    // 4. Refresh Tokens
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS refresh_tokens (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id VARCHAR(255) NOT NULL,
        user_type VARCHAR(20) NOT NULL,
        token_hash TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        is_revoked BOOLEAN NOT NULL DEFAULT FALSE,
        replaced_by_token_hash TEXT,
        ip_address VARCHAR(64),
        device_id VARCHAR(255),
        device_name VARCHAR(255),
        os VARCHAR(255),
        browser VARCHAR(255),
        location VARCHAR(255),
        last_active_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    // Set when a device must prove the phone number by OTP again (see AuthService.deviceTrust).
    await this.safeQuery(`ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS trust_revoked BOOLEAN NOT NULL DEFAULT FALSE;`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id, user_type);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens(token_hash);`);

    // 5. Audit Logs
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id VARCHAR(255),
        user_type VARCHAR(50),
        action VARCHAR(200) NOT NULL,
        resource VARCHAR(100),
        resource_id VARCHAR(100),
        ip_address VARCHAR(64),
        metadata JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // 6. Wallet & Transactions
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS wallet (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        passenger_id UUID UNIQUE,
        point_balance NUMERIC(10, 2) NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS wallet_transactions (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        passenger_id UUID,
        type VARCHAR(20) NOT NULL,
        point_change NUMERIC(10, 2) NOT NULL,
        amount_baht NUMERIC(10, 2) DEFAULT 0.00,
        reference_id VARCHAR(100),
        trip_id UUID,
        status VARCHAR(20) NOT NULL DEFAULT 'SUCCESS',
        signature TEXT,
        note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS payment_transactions (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        passenger_id UUID NOT NULL,
        payment_ref VARCHAR(100) NOT NULL UNIQUE,
        idempotency_key VARCHAR(150) UNIQUE,
        provider_name VARCHAR(50) NOT NULL DEFAULT 'PROMPTPAY',
        payment_method VARCHAR(30) NOT NULL DEFAULT 'PROMPTPAY',
        amount_baht NUMERIC(10, 2) NOT NULL,
        bonus_points NUMERIC(10, 2) NOT NULL DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
        provider_payload JSONB,
        signature TEXT,
        pass_package_id VARCHAR(20),
        pass_days INTEGER,
        confirmed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_payment_txn_passenger ON payment_transactions(passenger_id);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_payment_txn_status ON payment_transactions(status);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_payment_txn_created ON payment_transactions(created_at DESC);`);

    // 7. Stations & Invite Codes
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS stations (
        id VARCHAR(50) PRIMARY KEY,
        name VARCHAR(200) NOT NULL,
        name_en VARCHAR(200),
        radius_m INTEGER NOT NULL DEFAULT 100,
        district VARCHAR(100),
        province VARCHAR(100) DEFAULT 'กรุงเทพมหานคร',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS invite_codes (
        code VARCHAR(50) PRIMARY KEY,
        station_id VARCHAR(50),
        type VARCHAR(20) NOT NULL DEFAULT 'STATION',
        max_uses INTEGER NOT NULL DEFAULT 100,
        used_count INTEGER NOT NULL DEFAULT 0,
        expires_at TIMESTAMPTZ NOT NULL,
        note TEXT,
        created_by VARCHAR(50) NOT NULL DEFAULT 'ADMIN',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Seed default station & invite code if empty
    await this.safeQuery(`
      INSERT INTO stations (id, name, district) VALUES
        ('WIN-CENTRAL-01', 'วินตลาดกลาง ปทุมวัน', 'ปทุมวัน')
      ON CONFLICT (id) DO NOTHING;
    `);

    await this.safeQuery(`
      INSERT INTO invite_codes (code, station_id, expires_at, note) VALUES
        ('WIN888', 'WIN-CENTRAL-01', '2028-12-31T23:59:59Z', 'Default station code')
      ON CONFLICT (code) DO NOTHING;
    `);

    // 8. Trips
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS trips (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        passenger_id UUID,
        driver_id UUID,
        station_id VARCHAR(50),
        pickup_lat DOUBLE PRECISION,
        pickup_lng DOUBLE PRECISION,
        pickup_address TEXT,
        dest_lat DOUBLE PRECISION,
        dest_lng DOUBLE PRECISION,
        dest_address TEXT,
        distance_km NUMERIC(8, 2) NOT NULL DEFAULT 0,
        duration_mins INTEGER,
        polyline TEXT,
        fare NUMERIC(10, 2) NOT NULL DEFAULT 2,
        credits_used NUMERIC(10, 2) NOT NULL DEFAULT 0,
        status VARCHAR(50) NOT NULL DEFAULT 'SEARCHING',
        requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        accepted_at TIMESTAMPTZ,
        arrived_at TIMESTAMPTZ,
        started_at TIMESTAMPTZ,
        completed_at TIMESTAMPTZ,
        cancelled_at TIMESTAMPTZ,
        cancel_reason TEXT,
        passenger_rating INTEGER,
        driver_rating INTEGER,
        passenger_note TEXT,
        driver_note TEXT
      );
    `);

    // Trips table additional columns & status enum
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pickup_lat DOUBLE PRECISION;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pickup_lng DOUBLE PRECISION;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS dest_lat DOUBLE PRECISION;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS dest_lng DOUBLE PRECISION;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS preferred_driver_id VARCHAR(50);`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS driver_note TEXT;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pickup_note TEXT;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pickup_revision INT NOT NULL DEFAULT 0;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS boarding_code VARCHAR(4);`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS boarding_confirmed_at TIMESTAMPTZ;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pickup_original JSONB;`);
    // Location sharing and pickup changes, never with coordinates; kept 90 days (passenger-location.service.ts).
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS trip_location_events (
        id BIGSERIAL PRIMARY KEY,
        trip_id UUID NOT NULL,
        actor_id UUID,
        event VARCHAR(30) NOT NULL,
        reason VARCHAR(30),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_trip_location_events_created ON trip_location_events (created_at);`);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS trip_route_events (
        id BIGSERIAL PRIMARY KEY,
        trip_id UUID NOT NULL,
        driver_id UUID,
        event_type VARCHAR(20) NOT NULL,
        distance_m INTEGER,
        lat DOUBLE PRECISION,
        lng DOUBLE PRECISION,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_trip_route_events_trip ON trip_route_events (trip_id, created_at DESC);`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pickup_location GEOMETRY(POINT, 4326);`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS dest_location GEOMETRY(POINT, 4326);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_trips_pickup_location ON trips USING GIST (pickup_location);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_trips_dest_location ON trips USING GIST (dest_location);`);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        "tripId" VARCHAR(100) NOT NULL,
        "senderId" VARCHAR(100) NOT NULL,
        "senderType" VARCHAR(20) NOT NULL,
        content TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "isRead" BOOLEAN NOT NULL DEFAULT FALSE
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_chat_messages_trip ON chat_messages("tripId", "createdAt" ASC);`);
    await this.safeQuery(`ALTER TABLE trips ALTER COLUMN pickup_location DROP NOT NULL;`);
    await this.safeQuery(`ALTER TABLE trips ALTER COLUMN dest_location DROP NOT NULL;`);
    await this.safeQuery(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'trip_status') THEN
          BEGIN
            ALTER TYPE trip_status ADD VALUE IF NOT EXISTS 'SCHEDULED';
          EXCEPTION
            WHEN duplicate_object THEN null;
          END;
        END IF;
      END $$;
    `);

    // 9. Promotions
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS promotions (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        code VARCHAR(50) UNIQUE NOT NULL,
        title VARCHAR(200) NOT NULL,
        discount_points NUMERIC(10, 2) DEFAULT 0,
        discount_percent NUMERIC(5, 2) DEFAULT 0,
        max_discount NUMERIC(10, 2),
        min_spend NUMERIC(10, 2) DEFAULT 0,
        valid_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        valid_until TIMESTAMPTZ NOT NULL DEFAULT '2028-12-31T23:59:59Z',
        usage_limit INTEGER DEFAULT 1000,
        used_count INTEGER DEFAULT 0,
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // 10. Passkey credentials
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS passkey_credentials (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id UUID NOT NULL,
        user_role VARCHAR(20) NOT NULL,
        credential_id TEXT UNIQUE NOT NULL,
        credential_public_key TEXT NOT NULL,
        counter BIGINT NOT NULL DEFAULT 0,
        credential_device_type VARCHAR(100),
        credential_backed_up BOOLEAN NOT NULL DEFAULT FALSE,
        transports JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // 11. Admins table
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS admins (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        username VARCHAR(100) UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role VARCHAR(50) NOT NULL DEFAULT 'SUPER_ADMIN',
        mfa_secret TEXT,
        mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        last_login_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_admins_username ON admins(username);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_admins_role ON admins(role);`);

    // 12. SOS Events table
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS sos_events (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_id VARCHAR(255) NOT NULL,
        user_type VARCHAR(50) NOT NULL,
        trip_id UUID,
        location GEOMETRY(POINT, 4326),
        notes TEXT,
        status VARCHAR(50) NOT NULL DEFAULT 'ACTIVE',
        resolved_by VARCHAR(255),
        resolved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_sos_events_status ON sos_events(status);`);

    // ==========================================
    // 13. DUAL MOBILITY FOUNDATION (STAGE 2)
    // ==========================================

    // 13.1 Driver Vehicles
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS driver_vehicles (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        driver_id UUID NOT NULL,
        category VARCHAR(50) NOT NULL DEFAULT 'MOTORCYCLE',
        plate VARCHAR(50) NOT NULL,
        province VARCHAR(100) NOT NULL DEFAULT 'กรุงเทพมหานคร',
        brand VARCHAR(100) NOT NULL,
        model VARCHAR(100) NOT NULL,
        color VARCHAR(50) NOT NULL,
        year INTEGER,
        passenger_capacity INTEGER NOT NULL DEFAULT 1,
        verification_status VARCHAR(50) NOT NULL DEFAULT 'PENDING',
        rejection_reason TEXT,
        verified_at TIMESTAMPTZ,
        verified_by UUID,
        tax_expiry_date DATE,
        insurance_expiry_date DATE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_vehicles_driver_id ON driver_vehicles(driver_id);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_vehicles_verification_status ON driver_vehicles(verification_status);`);

    // 13.2 Vehicle Documents
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS vehicle_documents (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        vehicle_id UUID NOT NULL,
        document_type VARCHAR(50) NOT NULL,
        file_url TEXT NOT NULL,
        verification_status VARCHAR(50) NOT NULL DEFAULT 'PENDING',
        rejection_reason TEXT,
        verified_at TIMESTAMPTZ,
        verified_by UUID,
        expiry_date DATE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_vehicle_documents_vehicle_id ON vehicle_documents(vehicle_id);`);

    // 13.3 Driver Service Profiles
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS driver_service_profiles (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        driver_id UUID NOT NULL,
        service_type VARCHAR(20) NOT NULL,
        active_vehicle_id UUID,
        is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        is_online BOOLEAN NOT NULL DEFAULT FALSE,
        eligibility_status VARCHAR(50) NOT NULL DEFAULT 'PENDING',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'uq_driver_service_profile'
        ) THEN
          ALTER TABLE driver_service_profiles ADD CONSTRAINT uq_driver_service_profile UNIQUE (driver_id, service_type);
        END IF;
      END $$;
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_service_profiles_driver ON driver_service_profiles(driver_id);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_service_profiles_online ON driver_service_profiles(service_type, is_online, eligibility_status);`);

    // 13.4 Driver Active Assignments (Global Active Ride Lock - P0)
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS driver_active_assignments (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        driver_id UUID NOT NULL UNIQUE,
        trip_id UUID NOT NULL UNIQUE,
        service_type VARCHAR(20) NOT NULL,
        vehicle_id UUID NOT NULL,
        state VARCHAR(50) NOT NULL DEFAULT 'ACCEPTED',
        assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_active_assignments_driver ON driver_active_assignments(driver_id);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_active_assignments_trip ON driver_active_assignments(trip_id);`);

    // 13.5 Trips Table Additive Extension
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS service_type VARCHAR(20) DEFAULT 'MOTO';`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS vehicle_id UUID;`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_trips_service_status ON trips(service_type, status);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_trips_vehicle_id ON trips(vehicle_id);`);

    // ==========================================
    // 14. GATE 2.4 LEGACY MOTO DATA BACKFILL
    // ==========================================
    // Backfill existing motorcycle drivers into driver_vehicles with LEGACY_REVIEW status
    await this.safeQuery(`
      INSERT INTO driver_vehicles (
        id, driver_id, category, plate, province, brand, model, color, passenger_capacity, verification_status, created_at, updated_at
      )
      SELECT 
        uuid_generate_v4(),
        d.id,
        'MOTORCYCLE',
        COALESCE(NULLIF(d.plate, ''), 'UNKNOWN'),
        'กรุงเทพมหานคร',
        'Motorcycle',
        'Standard',
        'Unknown',
        1,
        'LEGACY_REVIEW',
        NOW(),
        NOW()
      FROM drivers d
      WHERE NOT EXISTS (
        SELECT 1 FROM driver_vehicles dv WHERE dv.driver_id = d.id
      );
    `);

    // Create default MOTO service profiles for existing drivers
    await this.safeQuery(`
      INSERT INTO driver_service_profiles (
        id, driver_id, service_type, active_vehicle_id, is_enabled, is_online, eligibility_status, created_at, updated_at
      )
      SELECT 
        uuid_generate_v4(),
        d.id,
        'MOTO',
        (SELECT dv.id FROM driver_vehicles dv WHERE dv.driver_id = d.id LIMIT 1),
        TRUE,
        (d.current_status != 'OFFLINE'),
        'ELIGIBLE',
        NOW(),
        NOW()
      FROM drivers d
      WHERE NOT EXISTS (
        SELECT 1 FROM driver_service_profiles dsp WHERE dsp.driver_id = d.id AND dsp.service_type = 'MOTO'
      );
    `);

    // ==========================================
    // 15. STAGE 4: TRANSACTIONAL OUTBOX & ARRIVAL VERIFICATION
    // ==========================================
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS outbox_events (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        aggregate_type VARCHAR(50) NOT NULL,
        aggregate_id VARCHAR(100) NOT NULL,
        event_type VARCHAR(100) NOT NULL,
        payload JSONB NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
        retry_count INT NOT NULL DEFAULT 0,
        max_retries INT NOT NULL DEFAULT 5,
        last_error TEXT,
        correlation_id VARCHAR(100) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        published_at TIMESTAMPTZ
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_outbox_events_status_created ON outbox_events(status, created_at);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_outbox_events_correlation ON outbox_events(correlation_id);`);

    // Additive columns to trips for Stage 4
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(64);`);
    await this.safeQuery(`CREATE UNIQUE INDEX IF NOT EXISTS idx_trips_idempotency_key ON trips(idempotency_key) WHERE idempotency_key IS NOT NULL;`);

    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS arrival_verified BOOLEAN DEFAULT FALSE;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS arrival_gps_accuracy FLOAT;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS arrival_distance_meters FLOAT;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS arrival_verification_status VARCHAR(30) DEFAULT 'UNVERIFIED';`);

    // ==========================================
    // 16. STAGE 5: WORLD-CLASS ADMIN OPERATIONS & UNIFIED GOVERNANCE
    // ==========================================

    // 16.1 Unified Win Stations Geofence Coordinates
    await this.safeQuery(`ALTER TABLE stations ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION DEFAULT 13.7463;`);
    await this.safeQuery(`ALTER TABLE stations ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION DEFAULT 100.5348;`);
    await this.safeQuery(`ALTER TABLE stations ADD COLUMN IF NOT EXISTS area VARCHAR(100) DEFAULT 'กรุงเทพมหานคร';`);
    await this.safeQuery(`
      INSERT INTO stations (id, name, district, area, lat, lng, radius_m, is_active) VALUES
        ('WIN-CENTRAL-01', 'วินเซ็นทรัลพลาซา (Central Plaza)', 'ปทุมวัน', 'ปทุมวัน', 13.7463, 100.5348, 120, TRUE),
        ('WIN-MRT-SUTHISAN', 'วิน MRT สุทธิสาร ประตู 2', 'ห้วยขวาง', 'ห้วยขวาง', 13.7898, 100.5744, 100, TRUE),
        ('WIN-BTS-ARI', 'วิน BTS อารีย์ ฝั่งลาวิลล่า', 'พญาไท', 'พญาไท', 13.7797, 100.5448, 100, TRUE),
        ('WIN-BTS-SILOM', 'วิน BTS ศาลาแดง / สีลม', 'บางรัก', 'บางรัก', 13.7285, 100.5342, 100, TRUE)
      ON CONFLICT (id) DO NOTHING;
    `);

    // 16.2 Persistent System Configurations (Pricing GP 0%, Taxi Matching, Rollout)
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS system_configs (
        key VARCHAR(100) PRIMARY KEY,
        value JSONB NOT NULL,
        updated_by VARCHAR(100),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // 16.3 Polygon & Time-Windowed Service Zones
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS service_zones (
        id VARCHAR(80) PRIMARY KEY,
        name VARCHAR(200) NOT NULL,
        province VARCHAR(100) NOT NULL DEFAULT 'สมุทรปราการ',
        description TEXT,
        shape_type VARCHAR(20) NOT NULL DEFAULT 'CIRCLE',
        center_lat DOUBLE PRECISION NOT NULL,
        center_lng DOUBLE PRECISION NOT NULL,
        radius_km DOUBLE PRECISION NOT NULL DEFAULT 15,
        polygon_coords JSONB,
        open_time VARCHAR(10),
        close_time VARCHAR(10),
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        allow_moto BOOLEAN NOT NULL DEFAULT TRUE,
        allow_taxi BOOLEAN NOT NULL DEFAULT TRUE,
        is_pilot BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // 16.4 Sealed Daily Financial Closes
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS daily_financial_closes (
        date_key VARCHAR(20) PRIMARY KEY,
        gross_volume NUMERIC(12, 2) NOT NULL DEFAULT 0,
        platform_fee_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
        vat_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
        total_trips INTEGER NOT NULL DEFAULT 0,
        refunds_points NUMERIC(12, 2) NOT NULL DEFAULT 0,
        confirmed_by VARCHAR(100) NOT NULL,
        closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        metadata JSONB
      );
    `);

    // 16.5 Persistent Promotions & Redemptions
    await this.safeQuery(`ALTER TABLE promotions ADD COLUMN IF NOT EXISTS name VARCHAR(200);`);
    await this.safeQuery(`ALTER TABLE promotions ADD COLUMN IF NOT EXISTS type VARCHAR(50) DEFAULT 'PROMO_CODE';`);
    await this.safeQuery(`ALTER TABLE promotions ADD COLUMN IF NOT EXISTS description TEXT;`);
    await this.safeQuery(`ALTER TABLE promotions ADD COLUMN IF NOT EXISTS bonus_points NUMERIC(10, 2) DEFAULT 0;`);
    await this.safeQuery(`ALTER TABLE promotions ADD COLUMN IF NOT EXISTS is_free_ride BOOLEAN DEFAULT FALSE;`);
    await this.safeQuery(`ALTER TABLE promotions ADD COLUMN IF NOT EXISTS service_types JSONB;`);
    await this.safeQuery(`ALTER TABLE promotions ADD COLUMN IF NOT EXISTS zone_ids JSONB;`);
    await this.safeQuery(`ALTER TABLE promotions ADD COLUMN IF NOT EXISTS max_usage_per_user INTEGER DEFAULT 1;`);
    await this.safeQuery(`ALTER TABLE promotions ADD COLUMN IF NOT EXISTS max_budget_points NUMERIC(12, 2) DEFAULT 0;`);
    await this.safeQuery(`ALTER TABLE promotions ADD COLUMN IF NOT EXISTS spent_budget_points NUMERIC(12, 2) DEFAULT 0;`);

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS promotion_redemptions (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        promo_code VARCHAR(80) NOT NULL,
        passenger_id VARCHAR(100) NOT NULL,
        trip_id VARCHAR(100),
        benefit_points NUMERIC(10, 2) NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_promo_redemptions_user ON promotion_redemptions(promo_code, passenger_id);`);

    // 16.6 Broadcast Announcements & In-App Notifications
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS broadcast_messages (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        title VARCHAR(200) NOT NULL,
        body TEXT NOT NULL,
        target_audience VARCHAR(50) NOT NULL DEFAULT 'ALL',
        target_province VARCHAR(100),
        channel VARCHAR(30) NOT NULL DEFAULT 'IN_APP',
        is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
        sent_by VARCHAR(100),
        recipient_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // 16.7 CS Helpdesk Support Tickets & Disputes
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS support_tickets (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        ticket_no VARCHAR(40) UNIQUE NOT NULL,
        reporter_id VARCHAR(100) NOT NULL,
        reporter_role VARCHAR(20) NOT NULL DEFAULT 'PASSENGER',
        trip_id UUID,
        category VARCHAR(50) NOT NULL DEFAULT 'GENERAL',
        priority VARCHAR(20) NOT NULL DEFAULT 'MEDIUM',
        subject VARCHAR(250) NOT NULL,
        description TEXT,
        status VARCHAR(30) NOT NULL DEFAULT 'OPEN',
        assigned_to VARCHAR(100),
        resolution_note TEXT,
        refunded_points NUMERIC(10, 2) NOT NULL DEFAULT 0,
        resolved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status, priority);`);

    // 16.8 Passenger Account Governance & Admin Jurisdiction Scoping
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS account_status VARCHAR(30) DEFAULT 'ACTIVE';`);
    await this.safeQuery(`ALTER TABLE passengers ADD COLUMN IF NOT EXISTS suspension_reason TEXT;`);

    await this.safeQuery(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS display_name VARCHAR(150);`);
    await this.safeQuery(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS assigned_provinces JSONB;`);
    await this.safeQuery(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS assigned_station_ids JSONB;`);

    // ==========================================
    // 17. SERVICE PRICING & REVENUE MANAGEMENT R1.0
    // ==========================================
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS service_pricing_policies (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        policy_scope VARCHAR(30) NOT NULL CHECK (policy_scope IN ('MOTO_PRICING', 'TAXI_PRICING', 'PUBLIC_PRICING')),
        service_zone_id VARCHAR(100),
        version_no INTEGER NOT NULL,
        fee_collection_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        fee_points_per_trip INTEGER NOT NULL DEFAULT 2,
        point_unit_label VARCHAR(30) NOT NULL DEFAULT 'Points',
        driver_commission_pct NUMERIC(5,2) NOT NULL DEFAULT 0.00,
        promo_free_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        promo_starts_at TIMESTAMPTZ,
        promo_ends_at TIMESTAMPTZ,
        charge_trigger VARCHAR(40) NOT NULL DEFAULT 'ON_DRIVER_ACCEPT',
        cancel_refund_rule VARCHAR(40) NOT NULL DEFAULT 'REFUND_BEFORE_ARRIVAL',
        effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        effective_to TIMESTAMPTZ,
        status VARCHAR(30) NOT NULL DEFAULT 'DRAFT',
        change_summary TEXT,
        created_by VARCHAR(100),
        approved_by VARCHAR(100),
        approved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_service_pricing_scope_zone_ver ON service_pricing_policies (policy_scope, COALESCE(service_zone_id, '__GLOBAL__'), version_no);`,
    );
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS service_pricing_schedules (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        policy_scope VARCHAR(30) NOT NULL CHECK (policy_scope IN ('MOTO_PRICING', 'TAXI_PRICING')),
        service_zone_id VARCHAR(100),
        phase_order INTEGER NOT NULL DEFAULT 1,
        phase_name VARCHAR(150) NOT NULL,
        fee_points_per_trip INTEGER NOT NULL,
        driver_commission_pct NUMERIC(5,2) NOT NULL DEFAULT 0.00,
        starts_at TIMESTAMPTZ NOT NULL,
        ends_at TIMESTAMPTZ,
        approval_id UUID,
        status VARCHAR(30) NOT NULL DEFAULT 'PENDING_APPROVAL',
        created_by VARCHAR(100),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS service_pricing_approvals (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        policy_id UUID,
        policy_scope VARCHAR(30) NOT NULL CHECK (policy_scope IN ('MOTO_PRICING', 'TAXI_PRICING')),
        service_zone_id VARCHAR(100),
        change_type VARCHAR(40) NOT NULL,
        before_snapshot JSONB,
        after_snapshot JSONB NOT NULL,
        request_reason TEXT NOT NULL,
        requested_by VARCHAR(100) NOT NULL,
        requested_role VARCHAR(50),
        reviewed_by VARCHAR(100),
        reviewed_role VARCHAR(50),
        decision VARCHAR(20) NOT NULL DEFAULT 'PENDING',
        review_note TEXT,
        decided_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pricing_policy_id UUID;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pricing_policy_version INTEGER;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS pricing_snapshot JSONB;`);
    await this.safeQuery(`ALTER TABLE trips ADD COLUMN IF NOT EXISTS points_charge_status VARCHAR(30);`);

    // Traffic Intelligence (RTP Phase 2) — raw GPS observations + materialised segments
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS traffic_segment_observations (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        driver_id UUID,
        batch_id VARCHAR(80) NOT NULL,
        seq INTEGER NOT NULL,
        lat DOUBLE PRECISION NOT NULL,
        lng DOUBLE PRECISION NOT NULL,
        speed_kph DOUBLE PRECISION,
        accuracy_m DOUBLE PRECISION,
        heading DOUBLE PRECISION,
        observed_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (batch_id, seq)
      );
    `);
    await this.safeQuery(
      `CREATE INDEX IF NOT EXISTS idx_traffic_obs_observed_at ON traffic_segment_observations(observed_at);`,
    );
    await this.safeQuery(
      `CREATE INDEX IF NOT EXISTS idx_traffic_obs_driver ON traffic_segment_observations(driver_id, observed_at);`,
    );

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS traffic_segments_current (
        segment_id VARCHAR(120) PRIMARY KEY,
        center_lat DOUBLE PRECISION,
        center_lng DOUBLE PRECISION,
        index_value DOUBLE PRECISION,
        traffic_level VARCHAR(20),
        confidence VARCHAR(20) NOT NULL DEFAULT 'NONE',
        sample_count INTEGER NOT NULL DEFAULT 0,
        observed_speed_kph DOUBLE PRECISION,
        reference_speed_kph DOUBLE PRECISION,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(
      `CREATE INDEX IF NOT EXISTS idx_traffic_seg_center ON traffic_segments_current(center_lat, center_lng);`,
    );

    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS traffic_segment_ref (
        segment_id VARCHAR(120) PRIMARY KEY,
        reference_speed_kph DOUBLE PRECISION,
        center_lat DOUBLE PRECISION,
        center_lng DOUBLE PRECISION,
        geometry JSONB,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Aggregation support: edge-level samples + processing cursor.
    await this.safeQuery(
      `ALTER TABLE traffic_segment_observations ADD COLUMN IF NOT EXISTS aggregated_at TIMESTAMPTZ;`,
    );
    await this.safeQuery(
      `CREATE INDEX IF NOT EXISTS idx_traffic_obs_unaggregated ON traffic_segment_observations(observed_at) WHERE aggregated_at IS NULL;`,
    );
    await this.safeQuery(`ALTER TABLE traffic_segments_current ADD COLUMN IF NOT EXISTS driver_count INTEGER NOT NULL DEFAULT 0;`);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS traffic_edge_samples (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        segment_id VARCHAR(120) NOT NULL,
        driver_id UUID,
        observed_speed_kph DOUBLE PRECISION NOT NULL,
        reference_speed_kph DOUBLE PRECISION NOT NULL,
        weight_km DOUBLE PRECISION,
        center_lat DOUBLE PRECISION,
        center_lng DOUBLE PRECISION,
        sample_ts TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(
      `ALTER TABLE traffic_edge_samples ADD COLUMN IF NOT EXISTS driver_id UUID;`,
    );
    await this.safeQuery(
      `CREATE INDEX IF NOT EXISTS idx_traffic_edge_samples_seg_driver ON traffic_edge_samples(segment_id, driver_id);`,
    );
    await this.safeQuery(
      `CREATE INDEX IF NOT EXISTS idx_traffic_edge_samples_seg_ts ON traffic_edge_samples(segment_id, sample_ts);`,
    );
    await this.safeQuery(
      `CREATE INDEX IF NOT EXISTS idx_traffic_edge_samples_ts ON traffic_edge_samples(sample_ts);`,
    );

    // Driver points wallet (RECRUIT / share awards). Kept separate from the
    // passenger wallet so the passenger ledger queries stay untouched.
    await this.safeQuery(
      `ALTER TABLE drivers ADD COLUMN IF NOT EXISTS points_balance NUMERIC(10, 2) NOT NULL DEFAULT 0;`,
    );
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS driver_wallet (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        driver_id UUID UNIQUE NOT NULL,
        point_balance NUMERIC(10, 2) NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS driver_wallet_transactions (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        driver_id UUID NOT NULL,
        type VARCHAR(30) NOT NULL,
        point_change NUMERIC(10, 2) NOT NULL,
        reference_id VARCHAR(100),
        trip_id UUID,
        status VARCHAR(20) NOT NULL DEFAULT 'SUCCESS',
        signature TEXT,
        note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(
      `CREATE INDEX IF NOT EXISTS idx_driver_wallet_txn_driver ON driver_wallet_transactions(driver_id, created_at DESC);`,
    );

    // Rewards that admins create and drivers exchange points for.
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS driver_rewards (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        name VARCHAR(80) NOT NULL,
        description VARCHAR(300),
        points INTEGER NOT NULL CHECK (points > 0),
        quantity INTEGER CHECK (quantity >= 0),
        per_driver_limit INTEGER CHECK (per_driver_limit > 0),
        active BOOLEAN NOT NULL,
        ends_on DATE,
        updated_by VARCHAR(100),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    // code: the voucher, AES-256-GCM encrypted.
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS driver_reward_claims (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        request_id UUID UNIQUE NOT NULL,
        driver_id UUID NOT NULL,
        reward_id UUID NOT NULL REFERENCES driver_rewards(id),
        reward_name VARCHAR(80) NOT NULL,
        points INTEGER NOT NULL CHECK (points > 0),
        status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DELIVERED', 'REFUNDED')),
        code JSONB,
        note VARCHAR(300),
        decided_by VARCHAR(100),
        decided_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_reward_claims_driver ON driver_reward_claims(driver_id, created_at DESC);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_driver_reward_claims_reward ON driver_reward_claims(reward_id, status);`);

    // GOZIPP Pass: passengers buy days of use instead of paying points per ride.
    await this.safeQuery(`ALTER TABLE payment_transactions ADD COLUMN IF NOT EXISTS pass_package_id VARCHAR(20);`);
    await this.safeQuery(`ALTER TABLE payment_transactions ADD COLUMN IF NOT EXISTS pass_days INTEGER;`);

    // Passes paid straight into GOZIPP's own bank account, checked by staff against the transfer slip.
    await this.safeQuery(`ALTER TABLE payment_transactions ADD COLUMN IF NOT EXISTS bank_ref VARCHAR(40);`);
    await this.safeQuery(`CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_txn_bank_ref ON payment_transactions(bank_ref) WHERE bank_ref IS NOT NULL;`);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS bank_receiving_accounts (
        id BIGSERIAL PRIMARY KEY,
        promptpay_id VARCHAR(15) NOT NULL,
        bank_name VARCHAR(60) NOT NULL,
        account_name VARCHAR(120) NOT NULL,
        account_no VARCHAR(15),
        sales_open BOOLEAN NOT NULL DEFAULT FALSE,
        created_by VARCHAR(100) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS payment_slips (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        payment_ref VARCHAR(100) NOT NULL REFERENCES payment_transactions(payment_ref),
        passenger_id UUID NOT NULL,
        file_key TEXT NOT NULL,
        sha256 CHAR(64) NOT NULL,
        qr_kind VARCHAR(10) NOT NULL DEFAULT 'NONE',
        sending_bank VARCHAR(10),
        trans_ref VARCHAR(60),
        status VARCHAR(20) NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED', 'APPROVED', 'REJECTED')),
        reject_reason VARCHAR(300),
        decided_by VARCHAR(100),
        decided_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_payment_slips_ref ON payment_slips(payment_ref, created_at DESC);`);
    await this.safeQuery(`CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_slips_image ON payment_slips(sha256) WHERE status <> 'REJECTED';`);
    await this.safeQuery(`CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_slips_transfer ON payment_slips(sending_bank, UPPER(trans_ref)) WHERE status <> 'REJECTED' AND trans_ref IS NOT NULL;`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_payment_slips_passenger ON payment_slips(passenger_id, created_at DESC);`);
    await this.safeQuery(`CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_slips_waiting ON payment_slips(payment_ref) WHERE status = 'SUBMITTED';`);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS passenger_pass_state (
        passenger_id UUID PRIMARY KEY,
        expires_at TIMESTAMPTZ,
        reminded_for TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS passenger_pass_grants (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        passenger_id UUID NOT NULL,
        source VARCHAR(20) NOT NULL CHECK (source IN ('PURCHASE', 'POINTS', 'ADMIN', 'REFERRAL', 'SHARE')),
        package_id VARCHAR(20),
        days INTEGER NOT NULL CHECK (days <> 0),
        reference_id VARCHAR(100) NOT NULL UNIQUE,
        starts_at TIMESTAMPTZ NOT NULL,
        ends_at TIMESTAMPTZ NOT NULL,
        note TEXT,
        created_by VARCHAR(100),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    // Tables made before staff adjustments and reward days existed.
    await this.safeQuery(`
      ALTER TABLE passenger_pass_grants
        ADD COLUMN IF NOT EXISTS note TEXT,
        ADD COLUMN IF NOT EXISTS created_by VARCHAR(100),
        DROP CONSTRAINT IF EXISTS passenger_pass_grants_source_check,
        DROP CONSTRAINT IF EXISTS passenger_pass_grants_days_check,
        ADD CONSTRAINT passenger_pass_grants_source_check CHECK (source IN ('PURCHASE', 'POINTS', 'ADMIN', 'REFERRAL', 'SHARE')),
        ADD CONSTRAINT passenger_pass_grants_days_check CHECK (days <> 0);
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_pass_grants_passenger ON passenger_pass_grants(passenger_id, created_at DESC);`);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_pass_state_expires ON passenger_pass_state(expires_at);`);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS pass_packages (
        id VARCHAR(20) PRIMARY KEY,
        name VARCHAR(20) NOT NULL,
        amount_baht INTEGER NOT NULL CHECK (amount_baht > 0),
        days INTEGER NOT NULL CHECK (days > 0),
        tagline VARCHAR(60) NOT NULL DEFAULT '',
        recommended BOOLEAN NOT NULL DEFAULT FALSE,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_by VARCHAR(100),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    // First start only: never touches packages an admin has edited.
    for (const [i, p] of DEFAULT_PASS_PACKAGES.entries()) {
      await this.safeQuery(
        `INSERT INTO pass_packages (id, name, amount_baht, days, tagline, recommended, sort_order)
         VALUES ('${p.id}', '${p.name}', ${p.amountBaht}, ${p.days}, '${p.tagline}', ${p.recommended}, ${(i + 1) * 10})
         ON CONFLICT (id) DO NOTHING;`,
      );
    }
    // Free-trial length over time. Empty = PASS_RULES.trialDays; each passenger uses the rule in force at sign-up.
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS pass_trial_rules (
        id SERIAL PRIMARY KEY,
        days INTEGER NOT NULL CHECK (days BETWEEN 0 AND 365),
        effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by VARCHAR(100)
      );
    `);
    // The admin's points -> days promotion: one row, absent until an admin saves it.
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS pass_point_offer (
        id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        name VARCHAR(60) NOT NULL,
        points INTEGER NOT NULL CHECK (points > 0),
        days INTEGER NOT NULL CHECK (days > 0),
        active BOOLEAN NOT NULL,
        ends_on DATE,
        updated_by VARCHAR(100),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`
      CREATE TABLE IF NOT EXISTS passenger_ride_access (
        trip_id UUID PRIMARY KEY,
        passenger_id UUID NOT NULL,
        access_type VARCHAR(10) NOT NULL CHECK (access_type IN ('PASS', 'FREE')),
        is_scheduled BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_ride_access_passenger ON passenger_ride_access(passenger_id, created_at DESC);`);
  }

  /**
   * One invite code, one passenger. If older data has a repeated code the oldest account keeps it;
   * the others are cleared and get a new code the next time they open their profile.
   */
  private async ensureUniqueReferralCodes() {
    await this.safeQuery(`
      UPDATE passengers p SET referral_code = NULL
       WHERE referral_code = '' OR EXISTS (
         SELECT 1 FROM passengers o WHERE o.referral_code = p.referral_code AND (o.created_at, o.id) < (p.created_at, p.id));
    `);
    await this.safeQuery(`CREATE INDEX IF NOT EXISTS idx_passengers_referred_by ON passengers(referred_by_id) WHERE referred_by_id IS NOT NULL;`);
    try {
      await this.dataSource.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${REFERRAL_CODE_INDEX} ON passengers(referral_code);`);
    } catch (err: any) {
      this.logger.error(`Referral codes are NOT guaranteed unique: ${err?.message || err}`);
    }
  }

  private async safeQuery(sql: string) {
    try {
      await this.dataSource.query(sql);
    } catch (err: any) {
      // Log as debug/warn if expected, e.g. already exists
      this.logger.debug(`Migration safeQuery warning: ${err?.message || err}`);
    }
  }
}

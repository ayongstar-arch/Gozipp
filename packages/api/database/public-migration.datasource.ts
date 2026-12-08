import * as dotenv from 'dotenv';
dotenv.config();

import { DataSource } from 'typeorm';
import { M001AddPublicTenantAndPortalColumns1764700001000 } from './migrations-public/1764700001000-M001AddPublicTenantAndPortalColumns';
import { M002CreatePublicShuttleAndHandoffTables1764700002000 } from './migrations-public/1764700002000-M002CreatePublicShuttleAndHandoffTables';
import { M003EnablePublicTenantRowLevelSecurity1764700003000 } from './migrations-public/1764700003000-M003EnablePublicTenantRowLevelSecurity';
import { M004AddPublicDispatchOffersAndProviderAuth1764700004000 } from './migrations-public/1764700004000-M004AddPublicDispatchOffersAndProviderAuth';
import { M005AddCitizenMembershipsAndLifecycleTimestamps1764700005000 } from './migrations-public/1764700005000-M005AddCitizenMembershipsAndLifecycleTimestamps';
import { M006CreatePublicRlsAppRole1764700006000 } from './migrations-public/1764700006000-M006CreatePublicRlsAppRole';
import { M007AddPublicVehiclesAndDispatchColumns1764700007000 } from './migrations-public/1764700007000-M007AddPublicVehiclesAndDispatchColumns';
import { M008EnableRemainingPublicRls1764700008000 } from './migrations-public/1764700008000-M008EnableRemainingPublicRls';

export const PUBLIC_MIGRATIONS = [
  M001AddPublicTenantAndPortalColumns1764700001000,
  M002CreatePublicShuttleAndHandoffTables1764700002000,
  M003EnablePublicTenantRowLevelSecurity1764700003000,
  M004AddPublicDispatchOffersAndProviderAuth1764700004000,
  M005AddCitizenMembershipsAndLifecycleTimestamps1764700005000,
  M006CreatePublicRlsAppRole1764700006000,
  M007AddPublicVehiclesAndDispatchColumns1764700007000,
  M008EnableRemainingPublicRls1764700008000,
];

const useSsl =
  process.env.DB_SSL === 'true' ||
  process.env.DB_HOST?.includes('supabase.co') ||
  process.env.DB_HOST?.includes('neon.tech') ||
  process.env.DB_HOST?.includes('rds.amazonaws.com');

export default new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  username: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'gozipp_db',
  synchronize: false,
  migrationsTableName: 'typeorm_public_migrations',
  migrations: PUBLIC_MIGRATIONS,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
});

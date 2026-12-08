import * as dotenv from 'dotenv';
dotenv.config();

import { DataSource } from 'typeorm';
import { P001CreateServicePricingTables1764800001000 } from './migrations-pricing/1764800001000-P001CreateServicePricingTables';

export const PRICING_MIGRATIONS = [P001CreateServicePricingTables1764800001000];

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
  migrationsTableName: 'typeorm_pricing_migrations',
  migrations: PRICING_MIGRATIONS,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
});

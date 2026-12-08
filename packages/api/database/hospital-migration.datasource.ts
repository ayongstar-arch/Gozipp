import * as dotenv from 'dotenv';
dotenv.config();

import { DataSource } from 'typeorm';
import { H001CreateHospitalWheelchairTables1764900001000 } from './migrations-hospital/1764900001000-H001CreateHospitalWheelchairTables';

export const HOSPITAL_MIGRATIONS = [H001CreateHospitalWheelchairTables1764900001000];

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
  migrationsTableName: 'typeorm_hospital_migrations',
  migrations: HOSPITAL_MIGRATIONS,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
});

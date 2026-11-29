-- ==============================================================================
-- Gozipp AWS RDS / Local PostgreSQL PostGIS Initialization Script
-- Run this script once on your AWS RDS PostgreSQL instance or local container
-- ==============================================================================

-- 1. Enable PostGIS spatial extensions
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS postgis_topology;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. Performance tuning recommendations for AWS RDS (m-growth / t3 / t4g)
-- Note: On RDS, apply these via DB Parameter Group (shared_preload_libraries, work_mem)
SET work_mem = '4MB';
SET maintenance_work_mem = '64MB';

-- 3. Verify PostGIS installation
SELECT postgis_full_version();

#!/usr/bin/env node
/**
 * Live PostgreSQL Row-Level Security (RLS) smoke verifier for Hospital Wheelchair R1.0.
 * Run AFTER migration:public:run, migration:pricing:run, and migration:hospital:run.
 *
 * Usage:
 *   node scripts/aws/verify-hospital-rls.mjs
 *   (Reads DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME/DB_SSL from environment or .env)
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Client } = require(require.resolve('pg', { paths: [path.resolve('packages/api'), process.cwd()] }));

function loadDotEnvIfPresent() {
  const p = path.resolve('.env');
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    if (process.env[k] !== undefined) continue;
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    process.env[k] = v;
  }
}

loadDotEnvIfPresent();

const useSsl = process.env.DB_SSL === 'true';
const client = new Client({
  host: process.env.DB_HOST || '127.0.0.1',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'gozipp_db',
  ssl: useSsl ? { rejectUnauthorized: false } : false,
});

const stamp = Date.now();
let orgAId = null;
let orgBId = null;

async function main() {
  await client.connect();
  console.log('Connected to PostgreSQL for Hospital Wheelchair live RLS check.');

  const orgA = await client.query(
    `INSERT INTO public_organizations (name, primary_domain, status)
     VALUES ($1, 'HOSPITAL', 'ACTIVE') RETURNING id`,
    [`RLS-VERIFY-A-${stamp}`],
  );
  const orgB = await client.query(
    `INSERT INTO public_organizations (name, primary_domain, status)
     VALUES ($1, 'HOSPITAL', 'ACTIVE') RETURNING id`,
    [`RLS-VERIFY-B-${stamp}`],
  );
  orgAId = orgA.rows[0].id;
  orgBId = orgB.rows[0].id;

  await client.query(
    `INSERT INTO hospital_buildings (organization_id, code, name) VALUES ($1, 'OPD-A', 'Building A')`,
    [orgAId],
  );
  await client.query(
    `INSERT INTO hospital_buildings (organization_id, code, name) VALUES ($1, 'OPD-B', 'Building B')`,
    [orgBId],
  );

  await client.query('BEGIN');
  await client.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgAId]);
  await client.query(`SET LOCAL ROLE gozipp_public_rls`);

  const visible = await client.query(
    `SELECT organization_id, code FROM hospital_buildings WHERE code IN ('OPD-A', 'OPD-B')`,
  );
  if (visible.rows.length !== 1 || visible.rows[0].organization_id !== orgAId) {
    throw new Error(
      `RLS SELECT leak: expected only Org A row, got ${JSON.stringify(visible.rows)}`,
    );
  }
  console.log('  PASS  SELECT under gozipp_public_rls isolates Org A from Org B');

  let blockedInsert = false;
  try {
    await client.query(
      `INSERT INTO hospital_buildings (organization_id, code, name) VALUES ($1, 'LEAK', 'Leak')`,
      [orgBId],
    );
  } catch (err) {
    if (err && err.code === '42501') {
      blockedInsert = true;
    } else {
      throw err;
    }
  }
  await client.query('ROLLBACK');

  if (!blockedInsert) {
    throw new Error('RLS INSERT check failed: cross-tenant write into Org B was NOT blocked (expected 42501)');
  }
  console.log('  PASS  Cross-tenant INSERT into Org B blocked by RLS (42501)');
  console.log('Live Hospital Wheelchair RLS verification PASSED.');
}

main()
  .catch((err) => {
    console.error(`FAIL  ${err?.message || err}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await client.query('ROLLBACK').catch(() => {});
      if (orgAId || orgBId) {
        await client.query(
          `DELETE FROM public_organizations WHERE id = ANY($1::uuid[])`,
          [[orgAId, orgBId].filter(Boolean)],
        );
      }
    } finally {
      await client.end().catch(() => {});
    }
  });

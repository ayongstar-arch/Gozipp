// GOZIPP Public — defense-in-depth tenant filters.
// Postgres Row-Level Security does not apply to superuser or BYPASSRLS roles, and the
// docker-compose files create the app's DB user as the bootstrap superuser. So every
// tenant-scoped query in the portal/citizen services must also filter by organization_id
// itself, not rely on RLS alone. This scans the SQL in those services and fails on any
// query over a tenant table that has neither an organization_id filter nor a narrower
// key (id, route_id, provider_id, passenger_id, request_id, phone, username).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const FILES = ['org-portal.service.ts', 'provider-portal.service.ts', 'citizen-shuttle.service.ts'];
const TENANT_TABLES = /\b(?:FROM|UPDATE|JOIN)\s+(public_providers|public_provider_shifts|public_service_requests|public_shuttle_routes|public_shuttle_stops|public_emergency_handoff_logs|public_dispatch_offers|public_organization_members|public_citizen_memberships)\b/;
// Keys that pin a single row (or one provider's rows) are enough on their own. passenger_id is
// NOT: one citizen can hold memberships/requests in several organizations. Only the WHERE
// clause counts — a JOIN ... ON p.id = $1 does not narrow the tenant table itself.
const NARROW_KEY = /organization_id|\b(?:[a-z]\.)?(?:id|route_id|provider_id|request_id|phone|username)\s*=\s*\$\d/;

test('tenant-scoped SQL in portal/citizen services filters by organization_id (does not rely on RLS alone)', () => {
  const offenders = [];
  for (const f of FILES) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'public-platform', f), 'utf8');
    const re = /`([^`]*)`/gs;
    let m;
    while ((m = re.exec(src))) {
      const sql = m[1];
      if (!TENANT_TABLES.test(sql) || !/\bSELECT\b|\bUPDATE\b|\bDELETE\b/i.test(sql)) continue;
      const where = sql.split(/\bWHERE\b/i).slice(1).join(' WHERE ');
      if (NARROW_KEY.test(where) || /^\s*INSERT\b/i.test(sql)) continue;
      // Explicit, reviewed exceptions: rows owned by the calling citizen across organizations.
      if (/\/\* tenant-scope: passenger-owned/.test(sql) && /passenger_id\s*=\s*\$\d/.test(where)) continue;
      const line = src.slice(0, m.index).split('\n').length;
      offenders.push(`${f}:${line} ${sql.replace(/\s+/g, ' ').slice(0, 120)}`);
    }
  }
  assert.deepEqual(offenders, [], `queries without an explicit tenant filter:\n${offenders.join('\n')}`);
});

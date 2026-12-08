require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { ValidationPipe } = require('@nestjs/common');
const { Reflector } = require('@nestjs/core');
const { JwtService } = require('@nestjs/jwt');
const { randomUUID } = require('node:crypto');

const { PUBLIC_MIGRATIONS } = require('../dist/database/public-migration.datasource.js');
const { HOSPITAL_MIGRATIONS } = require('../dist/database/hospital-migration.datasource.js');
const { TenantRlsService } = require('../dist/public-platform/tenant-rls.service.js');
const {
  NETWORK_PUBLIC_CONFIG_KEY,
  NetworkJwtFamilyGuard,
  TenantGuard,
  NETWORK_FAMILIES_KEY,
} = require('../dist/public-platform/network-tenant.guards.js');
const { PublicNetworkGateway } = require('../dist/public-platform/public-network.gateway.js');

const { HospitalTopologyService } = require('../dist/hospital-wheelchair/hospital-topology.service.js');
const { HospitalAssetService } = require('../dist/hospital-wheelchair/hospital-asset.service.js');
const { HospitalStaffService } = require('../dist/hospital-wheelchair/hospital-staff.service.js');
const { HospitalLifecycleService } = require('../dist/hospital-wheelchair/hospital-lifecycle.service.js');
const { HospitalDispatchService } = require('../dist/hospital-wheelchair/hospital-dispatch.service.js');
const { HospitalOfferExpiryAndRetentionWorker } = require('../dist/hospital-wheelchair/hospital-workers.service.js');
const { HospitalActiveStaffGuard } = require('../dist/hospital-wheelchair/hospital-active-staff.guard.js');
const { HospitalStaffController } = require('../dist/hospital-wheelchair/hospital-staff.controller.js');
const {
  CreatePublicWheelchairRequestDto,
} = require('../dist/hospital-wheelchair/hospital-wheelchair.dtos.js');
const {
  hospitalRedisKeys,
  decryptPatientPhone,
} = require('../dist/hospital-wheelchair/hospital-wheelchair.constants.js');

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const ADMIN_ACTOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUP_ACTOR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeRedis(initial = {}) {
  const store = new Map(Object.entries(initial));
  const sets = new Map();
  const zsets = new Map();
  const hashes = new Map();
  return {
    store,
    sets,
    zsets,
    hashes,
    async get(k) {
      return store.has(k) ? store.get(k) : null;
    },
    async set(k, v, ...args) {
      const upper = args.map((a) => String(a).toUpperCase());
      if (upper.includes('NX') && store.has(k)) {
        return null;
      }
      store.set(k, String(v));
      return 'OK';
    },
    async del(k) {
      return store.delete(k) ? 1 : 0;
    },
    async expire() {
      return 1;
    },
    async sadd(k, ...members) {
      if (!sets.has(k)) sets.set(k, new Set());
      for (const m of members) sets.get(k).add(String(m));
      return members.length;
    },
    async srem(k, ...members) {
      const s = sets.get(k);
      if (!s) return 0;
      let n = 0;
      for (const m of members) {
        if (s.delete(String(m))) n++;
      }
      return n;
    },
    async smembers(k) {
      return Array.from(sets.get(k) || []);
    },
    async zadd(k, score, member) {
      if (!zsets.has(k)) zsets.set(k, new Map());
      zsets.get(k).set(String(member), Number(score));
      return 1;
    },
    async zrem(k, ...members) {
      const z = zsets.get(k);
      if (!z) return 0;
      let n = 0;
      for (const m of members) {
        if (z.delete(String(m))) n++;
      }
      return n;
    },
    async zcard(k) {
      return (zsets.get(k) || new Map()).size;
    },
    async zrangebyscore(k, _min, max, _limKw, _offset, count) {
      const z = zsets.get(k) || new Map();
      const ceil = Number(max);
      return Array.from(z.entries())
        .filter(([, sc]) => sc <= ceil)
        .sort((a, b) => a[1] - b[1])
        .slice(0, count || 25)
        .map(([m]) => m);
    },
    async hincrby(k, field, inc) {
      if (!hashes.has(k)) hashes.set(k, new Map());
      const h = hashes.get(k);
      const next = Number(h.get(field) || 0) + Number(inc);
      h.set(field, String(next));
      return next;
    },
    async hget(k, field) {
      return hashes.get(k)?.get(field) || null;
    },
  };
}

/**
 * Stateful in-memory DB simulator with per-table RLS & transaction tracking
 * for Hospital Wheelchair unit & integration tests.
 */
function makeHospitalDb() {
  const db = {
    organizations: [
      { id: ORG_A, name: 'โรงพยาบาลรามา-จำลอง', primary_domain: 'HOSPITAL', status: 'ACTIVE' },
      { id: ORG_B, name: 'โรงพยาบาลศิริ-จำลอง', primary_domain: 'HOSPITAL', status: 'ACTIVE' },
    ],
    providers: [],
    buildings: [],
    floors: [],
    zones: [],
    pickupPoints: [],
    staff: [],
    assets: [],
    requests: [],
    offers: [],
    activeAssignments: [],
    events: [],
    auditLogs: [],
    rlsLog: [],
  };

  async function executeSql(sql, params = [], rlsState = { orgId: null, bypass: false }) {
    const q = sql.replace(/\s+/g, ' ').trim();

    if (q.startsWith("SELECT set_config('app.current_org_id'")) {
      rlsState.orgId = params[0];
      db.rlsLog.push({ op: 'SET_ORG', orgId: params[0] });
      return [];
    }
    if (q.startsWith("SELECT set_config('app.bypass_rls'")) {
      rlsState.bypass = true;
      db.rlsLog.push({ op: 'BYPASS_RLS' });
      return [];
    }
    if (q.startsWith('SET LOCAL ROLE')) {
      db.rlsLog.push({ op: q });
      return [];
    }
    if (/SELECT EXISTS \(SELECT 1 FROM pg_roles/.test(q)) {
      return [{ ok: true }];
    }

    const canSee = (orgId) => rlsState.bypass || !rlsState.orgId || rlsState.orgId === orgId;

    // Organization checks (TenantGuard)
    if (/FROM public_organizations WHERE id = \$1/.test(q)) {
      const o = db.organizations.find((x) => x.id === params[0]);
      return o ? [o] : [];
    }
    if (/FROM public_providers WHERE id = \$1 AND organization_id = \$2/.test(q)) {
      const p = db.providers.find((x) => x.id === params[0] && x.organization_id === params[1]);
      return p ? [p] : [];
    }
    if (/FROM public_providers WHERE phone = \$1/.test(q)) {
      const p = db.providers.find((x) => x.phone === params[0]);
      return p ? [p] : [];
    }
    if (/INSERT INTO public_providers/.test(q)) {
      const row = {
        id: randomUUID(),
        category: 'HOSPITAL_STAFF',
        organization_id: params[0],
        display_name: params[1],
        phone: params[2],
        status: params[3],
        eligible_domains: ['HOSPITAL'],
        current_status: 'OFFLINE',
        pin_hash: null,
        created_at: new Date(),
        updated_at: new Date(),
      };
      db.providers.push(row);
      return [row];
    }
    if (/UPDATE public_providers SET status = \$2/.test(q)) {
      const p = db.providers.find((x) => x.id === params[0]);
      if (p) {
        p.status = params[1];
        if (params[1] !== 'ACTIVE') p.current_status = 'OFFLINE';
      }
      return p ? [p] : [];
    }
    if (/UPDATE public_providers SET current_status = \$2/.test(q)) {
      const p = db.providers.find((x) => x.id === params[0]);
      if (p) p.current_status = params[1];
      return [];
    }

    // Topology
    if (/INSERT INTO hospital_buildings/.test(q)) {
      if (db.buildings.some((b) => b.organization_id === params[0] && b.code === params[1])) {
        const err = new Error('dup'); err.code = '23505'; throw err;
      }
      const row = { id: randomUUID(), organization_id: params[0], code: params[1], name: params[2], is_active: true };
      db.buildings.push(row);
      return [row];
    }
    if (/SELECT id FROM hospital_buildings WHERE id = \$1/.test(q)) {
      return db.buildings.filter((b) => b.id === params[0] && b.organization_id === params[1] && canSee(b.organization_id));
    }
    if (/INSERT INTO hospital_floors/.test(q)) {
      const row = { id: randomUUID(), organization_id: params[0], building_id: params[1], floor_number: params[2], label: params[3] };
      db.floors.push(row);
      return [row];
    }
    if (/SELECT id, building_id FROM hospital_floors/.test(q)) {
      return db.floors.filter((f) => f.id === params[0] && f.building_id === params[1] && f.organization_id === params[2]);
    }
    if (/INSERT INTO hospital_zones/.test(q)) {
      const row = {
        id: randomUUID(),
        organization_id: params[0],
        building_id: params[1],
        floor_id: params[2],
        zone_code: params[3],
        name: params[4],
        sla_target_seconds: params[5],
        is_active: true,
      };
      db.zones.push(row);
      return [row];
    }
    if (/SELECT id FROM hospital_zones WHERE id = \$1/.test(q)) {
      return db.zones.filter((z) => z.id === params[0] && z.organization_id === params[1] && canSee(z.organization_id));
    }
    if (/SELECT id, zone_code, name, sla_target_seconds FROM hospital_zones/.test(q)) {
      return db.zones.filter((z) => z.organization_id === params[0] && canSee(z.organization_id));
    }
    if (/INSERT INTO hospital_pickup_points/.test(q)) {
      const row = {
        id: randomUUID(),
        organization_id: params[0],
        zone_id: params[1],
        point_code: params[2],
        label: params[3],
        qr_token_hash: params[4],
        qr_hint: params[5],
        is_destination_allowed: params[6],
        is_active: true,
      };
      db.pickupPoints.push(row);
      return [row];
    }
    if (/FROM hospital_pickup_points p JOIN hospital_zones z ON z\.id = p\.zone_id .* WHERE p\.qr_token_hash = \$1/.test(q)) {
      const pt = db.pickupPoints.find((p) => p.qr_token_hash === params[0]);
      if (!pt) return [];
      const z = db.zones.find((x) => x.id === pt.zone_id);
      const f = db.floors.find((x) => x.id === z.floor_id);
      const b = db.buildings.find((x) => x.id === z.building_id);
      const o = db.organizations.find((x) => x.id === pt.organization_id);
      return [{
        pickup_point_id: pt.id,
        organization_id: pt.organization_id,
        point_code: pt.point_code,
        pickup_label: pt.label,
        point_active: pt.is_active,
        zone_id: z.id,
        zone_code: z.zone_code,
        zone_name: z.name,
        zone_active: z.is_active,
        floor_id: f.id,
        floor_number: f.floor_number,
        floor_label: f.label,
        building_id: b.id,
        building_code: b.code,
        building_name: b.name,
        building_active: b.is_active,
        hospital_name: o.name,
        org_status: o.status,
        primary_domain: o.primary_domain,
      }];
    }
    if (/FROM hospital_pickup_points p JOIN hospital_zones z ON z\.id = p\.zone_id .* WHERE p\.organization_id = \$1/.test(q)) {
      return db.pickupPoints
        .filter((p) => p.organization_id === params[0] && p.is_active && p.is_destination_allowed && p.id !== params[1])
        .map((p) => {
          const z = db.zones.find((x) => x.id === p.zone_id);
          const f = db.floors.find((x) => x.id === z.floor_id);
          const b = db.buildings.find((x) => x.id === z.building_id);
          return {
            id: p.id,
            point_code: p.point_code,
            label: p.label,
            zone_code: z.zone_code,
            zone_name: z.name,
            floor_number: f.floor_number,
            floor_label: f.label,
            building_name: b.name,
          };
        });
    }
    if (/SELECT id, label, is_active, is_destination_allowed FROM hospital_pickup_points/.test(q)) {
      return db.pickupPoints.filter((p) => p.id === params[0] && p.organization_id === params[1]);
    }

    // Staff
    if (/SELECT id FROM hospital_staff_profiles WHERE organization_id = \$1 AND employee_code = \$2/.test(q)) {
      return db.staff.filter((s) => s.organization_id === params[0] && s.employee_code === params[1]);
    }
    if (/INSERT INTO hospital_staff_profiles/.test(q)) {
      const row = {
        id: randomUUID(),
        organization_id: params[0],
        provider_id: params[1],
        employee_code: params[2],
        department: params[3],
        assigned_zone_ids: params[4] || [],
        hospital_role: params[5],
        certified_assistance_types: JSON.parse(params[6]),
        status: params[7],
        is_online: false,
        current_zone_id: null,
        bound_asset_id: null,
        last_active_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      };
      db.staff.push(row);
      return [row];
    }
    if (/SELECT s\.\* FROM hospital_staff_profiles s WHERE s\.provider_id = \$1 AND s\.organization_id = \$2/.test(q)) {
      return db.staff.filter((s) => s.provider_id === params[0] && s.organization_id === params[1] && canSee(s.organization_id));
    }
    if (/SELECT \* FROM hospital_staff_profiles WHERE id = \$1 AND organization_id = \$2/.test(q)) {
      return db.staff.filter((s) => s.id === params[0] && s.organization_id === params[1] && canSee(s.organization_id));
    }
    if (/UPDATE hospital_staff_profiles SET status = \$2/.test(q)) {
      const s = db.staff.find((x) => x.id === params[0] && x.organization_id === params[3]);
      if (!s) return [];
      s.status = params[1];
      if (params[2]) s.is_online = false;
      return [s];
    }
    if (/UPDATE hospital_staff_profiles SET is_online = \$2/.test(q)) {
      const s = db.staff.find((x) => x.id === params[0] && x.organization_id === params[4]);
      if (!s) return [];
      s.is_online = params[1];
      s.current_zone_id = params[2];
      if (params[3]) s.bound_asset_id = params[3];
      s.last_active_at = new Date();
      return [s];
    }
    if (/UPDATE hospital_staff_profiles SET last_active_at = NOW\(\)/.test(q)) {
      const s = db.staff.find((x) => x.id === params[0]);
      if (s) {
        s.last_active_at = new Date();
        if (params[1]) s.current_zone_id = params[1];
      }
      return [];
    }
    if (/SELECT s\.\*, p\.status AS provider_status, sz\.building_id AS staff_building_id/.test(q)) {
      return db.staff
        .filter((s) => {
          if (s.organization_id !== params[0] || !canSee(s.organization_id)) return false;
          const p = db.providers.find((pr) => pr.id === s.provider_id);
          const aa = db.activeAssignments.find((a) => a.staff_id === s.id);
          return s.status === 'ACTIVE' && p?.status === 'ACTIVE' && s.is_online && s.hospital_role !== 'EMERGENCY_SUPPORT_EXCLUDED' && !aa;
        })
        .map((s) => {
          const z = db.zones.find((zn) => zn.id === s.current_zone_id);
          const f = z ? db.floors.find((fl) => fl.id === z.floor_id) : null;
          return {
            ...s,
            provider_status: 'ACTIVE',
            staff_building_id: z ? z.building_id : null,
            staff_floor_number: f ? f.floor_number : null,
          };
        });
    }
    if (/SELECT s\.\*, p\.status AS provider_status FROM hospital_staff_profiles s JOIN public_providers p/.test(q)) {
      const s = db.staff.find((x) => x.id === params[0] && x.organization_id === params[1] && canSee(x.organization_id));
      if (!s) return [];
      const p = db.providers.find((pr) => pr.id === s.provider_id);
      return [{ ...s, provider_status: p?.status }];
    }

    // Wheelchair assets
    if (/INSERT INTO hospital_wheelchair_assets/.test(q)) {
      const row = {
        id: randomUUID(),
        organization_id: params[0],
        asset_code: params[1],
        wheelchair_type: params[2],
        home_zone_id: params[3],
        current_zone_id: params[3],
        status: 'AVAILABLE',
        assigned_request_id: null,
        created_at: new Date(),
      };
      db.assets.push(row);
      return [row];
    }
    if (/SELECT id, status FROM hospital_wheelchair_assets WHERE id = \$1 AND organization_id = \$2/.test(q)) {
      return db.assets.filter((a) => a.id === params[0] && a.organization_id === params[1] && canSee(a.organization_id));
    }
    if (/SELECT COUNT\(\*\)::int AS cnt FROM hospital_wheelchair_assets/.test(q)) {
      const cnt = db.assets.filter((a) => a.organization_id === params[0] && a.status === 'AVAILABLE' && a.wheelchair_type === params[1]).length;
      return [{ cnt }];
    }
    if (/SELECT id FROM hospital_wheelchair_assets WHERE organization_id = \$1 AND status = 'AVAILABLE'/.test(q)) {
      return db.assets.filter((a) => a.organization_id === params[0] && a.status === 'AVAILABLE' && a.wheelchair_type === params[1]).slice(0, 1);
    }
    if (/UPDATE hospital_wheelchair_assets SET status = 'IN_USE'/.test(q)) {
      const a = db.assets.find((x) => x.id === params[0] && x.organization_id === params[2] && x.status === 'AVAILABLE');
      if (!a) return [];
      a.status = 'IN_USE';
      a.assigned_request_id = params[1];
      return [a];
    }
    if (/UPDATE hospital_wheelchair_assets SET status = 'AVAILABLE'/.test(q)) {
      for (const a of db.assets) {
        if (a.organization_id === params[0] && a.assigned_request_id === params[1]) {
          a.status = 'AVAILABLE';
          a.assigned_request_id = null;
          if (params[2]) a.current_zone_id = params[2];
        }
      }
      return [];
    }

    // Requests
    if (/INSERT INTO hospital_wheelchair_requests/.test(q)) {
      const fixedNormal = q.includes("'NORMAL'");
      const offset = fixedNormal ? 0 : 1;
      const row = {
        id: randomUUID(),
        organization_id: params[0],
        service_mode: params[1],
        priority: fixedNormal ? 'NORMAL' : params[2],
        pickup_point_id: params[2 + offset],
        destination_point_id: params[3 + offset],
        destination_label: params[4 + offset],
        pickup_zone_id: params[5 + offset],
        requested_wheelchair_type: params[6 + offset],
        patient_display_label: params[7 + offset],
        patient_phone_enc: params[8 + offset],
        mobility_flags: JSON.parse(params[9 + offset]),
        requester_channel: fixedNormal ? params[10 + offset] : 'STAFF_DESK',
        tracking_token_hash: params[fixedNormal ? 11 : 11],
        assigned_staff_id: null,
        assigned_asset_id: null,
        status: 'REQUESTED',
        safety_hold_reason: null,
        cancel_reason: null,
        accepted_at: null,
        arrived_at: null,
        patient_confirmed_at: null,
        in_service_at: null,
        completed_at: null,
        cancelled_at: null,
        pii_anonymized_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      };
      db.requests.push(row);
      return [row];
    }
    if (/SELECT r\.\*, z\.building_id AS pickup_building_id, f\.floor_number AS pickup_floor_number FROM hospital_wheelchair_requests r/.test(q)) {
      const r = db.requests.find((x) => x.id === params[0] && x.organization_id === params[1] && canSee(x.organization_id));
      if (!r) return [];
      const z = db.zones.find((zn) => zn.id === r.pickup_zone_id);
      const f = db.floors.find((fl) => fl.id === z.floor_id);
      return [{ ...r, pickup_building_id: z.building_id, pickup_floor_number: f.floor_number }];
    }
    if (/SELECT r\.\*, dp\.zone_id AS destination_zone_id FROM hospital_wheelchair_requests r/.test(q)) {
      const r = db.requests.find((x) => x.id === params[0] && x.organization_id === params[1] && canSee(x.organization_id));
      if (!r) return [];
      const dp = r.destination_point_id ? db.pickupPoints.find((p) => p.id === r.destination_point_id) : null;
      return [{ ...r, destination_zone_id: dp?.zone_id || null }];
    }
    if (/WHERE r\.tracking_token_hash = \$1/.test(q)) {
      const r = db.requests.find((x) => x.tracking_token_hash === params[0]);
      if (!r) return [];
      const o = db.organizations.find((x) => x.id === r.organization_id);
      const pp = db.pickupPoints.find((x) => x.id === r.pickup_point_id);
      const pz = db.zones.find((x) => x.id === r.pickup_zone_id);
      const pf = db.floors.find((x) => x.id === pz.floor_id);
      const pb = db.buildings.find((x) => x.id === pz.building_id);
      const dp = r.destination_point_id ? db.pickupPoints.find((x) => x.id === r.destination_point_id) : null;
      const sp = r.assigned_staff_id ? db.staff.find((x) => x.id === r.assigned_staff_id) : null;
      const pr = sp ? db.providers.find((x) => x.id === sp.provider_id) : null;
      const a = r.assigned_asset_id ? db.assets.find((x) => x.id === r.assigned_asset_id) : null;
      const { patient_phone_enc: _omitPhone, tracking_token_hash: _omitTok, ...publicFields } = r;
      return [{
        ...publicFields,
        hospital_name: o.name,
        pickup_label: pp.label,
        pickup_code: pp.point_code,
        pickup_zone_name: pz.name,
        pickup_floor_label: pf.label,
        pickup_building_name: pb.name,
        destination_point_label: dp?.label || null,
        staff_employee_code: sp?.employee_code || null,
        staff_display_name: pr?.display_name || null,
        wheelchair_asset_code: a?.asset_code || null,
        wheelchair_asset_type: a?.wheelchair_type || null,
      }];
    }
    if (/SELECT \* FROM hospital_wheelchair_requests WHERE id = \$1 AND organization_id = \$2/.test(q)) {
      return db.requests.filter((x) => x.id === params[0] && x.organization_id === params[1] && canSee(x.organization_id));
    }
    if (/SELECT r\.\*, s\.provider_id AS staff_provider_id FROM hospital_wheelchair_requests r/.test(q)) {
      const r = db.requests.find((x) => x.id === params[0] && x.organization_id === params[1]);
      if (!r) return [];
      const s = r.assigned_staff_id ? db.staff.find((st) => st.id === r.assigned_staff_id) : null;
      return [{ ...r, staff_provider_id: s?.provider_id || null }];
    }
    if (/SELECT r\.\*, s\.bound_asset_id AS staff_bound_asset_id FROM hospital_wheelchair_requests r/.test(q)) {
      const r = db.requests.find((x) => x.id === params[0] && x.organization_id === params[2]);
      const s = db.staff.find((st) => st.id === params[1]);
      return r && s ? [{ ...r, staff_bound_asset_id: s.bound_asset_id }] : [];
    }
    if (/UPDATE hospital_wheelchair_requests SET status = 'SEARCHING_STAFF'/.test(q)) {
      const r = db.requests.find((x) => x.id === params[0]);
      if (r && (!params[1] || r.organization_id === params[1])) r.status = 'SEARCHING_STAFF';
      return [];
    }
    if (/UPDATE hospital_wheelchair_requests SET status = 'OFFERED'/.test(q)) {
      const r = db.requests.find((x) => x.id === params[0]);
      if (r) r.status = 'OFFERED';
      return [];
    }
    if (/UPDATE hospital_wheelchair_requests SET status = 'NEEDS_SUPERVISOR'/.test(q)) {
      const r = db.requests.find((x) => x.id === params[0]);
      if (r) r.status = 'NEEDS_SUPERVISOR';
      return [];
    }
    if (/UPDATE hospital_wheelchair_requests SET status = 'ACCEPTED', assigned_staff_id = \$2/.test(q)) {
      const r = db.requests.find((x) => x.id === params[0]);
      if (!r) return [];
      r.status = 'ACCEPTED';
      r.assigned_staff_id = params[1];
      r.assigned_asset_id = params[2];
      r.accepted_at = r.accepted_at || new Date();
      r.safety_hold_reason = null;
      return [r];
    }
    if (/UPDATE hospital_wheelchair_requests SET status = \$2::varchar/.test(q)) {
      const r = db.requests.find((x) => x.id === params[0] && x.organization_id === params[3]);
      if (!r) return [];
      r.status = params[1];
      if (params[1] === 'SAFETY_HOLD') r.safety_hold_reason = params[2];
      if (params[1] === 'STAFF_ARRIVED') r.arrived_at = new Date();
      if (params[1] === 'PATIENT_CONFIRMED') r.patient_confirmed_at = new Date();
      if (params[1] === 'IN_SERVICE') r.in_service_at = new Date();
      if (params[1] === 'COMPLETED') r.completed_at = new Date();
      return [r];
    }
    if (/UPDATE hospital_wheelchair_requests SET status = 'CANCELLED'/.test(q)) {
      const r = db.requests.find((x) => x.id === params[0]);
      if (!r) return [];
      r.status = 'CANCELLED';
      r.cancel_reason = params[1];
      r.cancelled_at = new Date();
      return [r];
    }
    if (/UPDATE hospital_wheelchair_requests SET patient_display_label = 'ANONYMIZED'/.test(q)) {
      const cutoff = Date.now() - 90 * 86400_000;
      const updated = [];
      for (const r of db.requests) {
        if (['COMPLETED', 'CANCELLED'].includes(r.status) && new Date(r.created_at).getTime() < cutoff && !r.pii_anonymized_at) {
          r.patient_display_label = 'ANONYMIZED';
          r.patient_phone_enc = null;
          r.pii_anonymized_at = new Date();
          updated.push({ id: r.id });
        }
      }
      return updated;
    }

    // Offers
    if (/SELECT staff_id, round_number FROM hospital_wheelchair_offers/.test(q)) {
      return db.offers.filter((o) => o.request_id === params[0] && o.organization_id === params[1]);
    }
    if (/INSERT INTO hospital_wheelchair_offers/.test(q)) {
      const row = {
        id: randomUUID(),
        organization_id: params[0],
        request_id: params[1],
        staff_id: params[2],
        round_number: params[3],
        score_snapshot: JSON.parse(params[4]),
        status: 'PENDING',
        expires_at: params[5],
        responded_at: null,
        created_at: new Date(),
      };
      db.offers.push(row);
      return [row];
    }
    if (/SELECT \* FROM hospital_wheelchair_offers WHERE id = \$1 AND organization_id = \$2/.test(q)) {
      return db.offers.filter((o) => o.id === params[0] && o.organization_id === params[1] && canSee(o.organization_id));
    }
    if (/UPDATE hospital_wheelchair_offers SET status = 'CANCELLED'.*staff_id = \$2/.test(q)) {
      for (const o of db.offers) {
        if (o.organization_id === params[0] && o.staff_id === params[1] && o.status === 'PENDING') {
          o.status = 'CANCELLED';
          o.responded_at = new Date();
        }
      }
      return [];
    }
    if (/UPDATE hospital_wheelchair_offers SET status = 'CANCELLED'.*request_id = \$1/.test(q)) {
      const out = [];
      for (const o of db.offers) {
        if (o.request_id === params[0] && o.status === 'PENDING') {
          o.status = 'CANCELLED';
          o.responded_at = new Date();
          out.push({ id: o.id });
        }
      }
      return out;
    }
    if (/UPDATE hospital_wheelchair_offers SET status = '(ACCEPTED|REJECTED|EXPIRED)'/.test(q)) {
      const st = q.match(/SET status = '([A-Z]+)'/)[1];
      const o = db.offers.find((x) => x.id === params[0]);
      if (o) {
        o.status = st;
        o.responded_at = new Date();
      }
      return o ? [o] : [];
    }
    if (/UPDATE hospital_wheelchair_offers o SET status = 'EXPIRED'/.test(q)) {
      const orgId = params[0];
      const ids = params[1] || [];
      const expired = [];
      for (const o of db.offers) {
        if (o.organization_id === orgId && ids.includes(o.id) && o.status === 'PENDING') {
          o.status = 'EXPIRED';
          o.responded_at = new Date();
          expired.push({ id: o.id, request_id: o.request_id, staff_id: o.staff_id });
        }
      }
      return expired;
    }

    // Active assignment uniqueness lock
    if (/INSERT INTO hospital_staff_active_assignments/.test(q)) {
      if (db.activeAssignments.some((a) => a.staff_id === params[1] || a.request_id === params[2])) {
        const err = new Error('unique_violation');
        err.code = '23505';
        throw err;
      }
      const row = { id: randomUUID(), organization_id: params[0], staff_id: params[1], request_id: params[2] };
      db.activeAssignments.push(row);
      return [row];
    }
    if (/DELETE FROM hospital_staff_active_assignments WHERE request_id = \$1/.test(q)) {
      db.activeAssignments = db.activeAssignments.filter((a) => a.request_id !== params[0]);
      return [];
    }

    // Events
    if (/INSERT INTO hospital_wheelchair_events/.test(q)) {
      if (params.length === 4) {
        // bulk 2-row insert
        db.events.push({
          id: randomUUID(),
          organization_id: params[0],
          request_id: params[1],
          from_status: 'OFFERED',
          to_status: 'REJECTED',
          reason: params[3],
          created_at: new Date(),
        });
        db.events.push({
          id: randomUUID(),
          organization_id: params[0],
          request_id: params[1],
          from_status: 'REJECTED',
          to_status: 'SEARCHING_STAFF',
          reason: params[3],
          created_at: new Date(),
        });
      } else if (q.includes("'OFFER_TIMEOUT'")) {
        db.events.push({ organization_id: params[0], request_id: params[1], to_status: 'EXPIRED', reason: 'OFFER_TIMEOUT', created_at: new Date() });
        db.events.push({ organization_id: params[0], request_id: params[1], to_status: 'SEARCHING_STAFF', reason: 'RETRY_NEXT_CANDIDATE', created_at: new Date() });
      } else {
        const toMatch = q.match(/'([A-Z_]+)'/);
        db.events.push({
          id: randomUUID(),
          organization_id: params[0],
          request_id: params[1],
          actor_id: params[2] || null,
          from_status: params[3] || null,
          to_status: toMatch ? toMatch[1] : params[4] || 'EVENT',
          reason: params[5] || params[4] || null,
          created_at: new Date(),
        });
      }
      return [];
    }
    if (/SELECT to_status, from_status, reason, created_at FROM hospital_wheelchair_events/.test(q)) {
      return db.events.filter((e) => e.request_id === params[0] && e.organization_id === params[1]);
    }

    // Supervisor Board
    if (/FROM hospital_wheelchair_requests r .* WHERE r\.organization_id = \$1 AND r\.status NOT IN/.test(q)) {
      return db.requests
        .filter((r) => r.organization_id === params[0] && canSee(r.organization_id) && !['COMPLETED', 'CANCELLED'].includes(r.status))
        .map((r) => {
          const pp = db.pickupPoints.find((p) => p.id === r.pickup_point_id);
          const pz = db.zones.find((z) => z.id === r.pickup_zone_id);
          return { ...r, pickup_label: pp?.label, pickup_code: pp?.point_code, pickup_zone_name: pz?.name, sla_target_seconds: pz?.sla_target_seconds };
        });
    }
    if (/FROM hospital_staff_profiles s .* WHERE s\.organization_id = \$1 AND s\.status = 'ACTIVE'/.test(q)) {
      return db.staff.filter((s) => s.organization_id === params[0] && canSee(s.organization_id) && s.status === 'ACTIVE');
    }
    if (/SELECT status, COUNT\(\*\)::int AS count FROM hospital_wheelchair_assets/.test(q)) {
      return [{ status: 'AVAILABLE', count: db.assets.filter((a) => a.organization_id === params[0] && a.status === 'AVAILABLE').length }];
    }

    return [];
  }

  return {
    db,
    async query(sql, params) {
      return executeSql(sql, params, { orgId: null, bypass: false });
    },
    createQueryRunner() {
      const rlsState = { orgId: null, bypass: false };
      return {
        manager: {
          async query(sql, params) {
            return executeSql(sql, params, rlsState);
          },
        },
        async connect() {},
        async startTransaction() {},
        async query(sql, params) {
          return executeSql(sql, params, rlsState);
        },
        async commitTransaction() {},
        async rollbackTransaction() {},
        async release() {},
      };
    },
  };
}

function makeAuditRecorder() {
  const logs = [];
  return {
    logs,
    async record(actorType, actorId, action, entityType, entityId, metadata) {
      logs.push({ actorType, actorId, action, entityType, entityId, metadata });
    },
  };
}

// =============================================================================
// AC0: Migration H001 Isolation, RLS Policies, and Non-Regression of PUBLIC_MIGRATIONS
// =============================================================================
test('AC0: H001 migration builds isolated hospital_* schema with RLS and preserves PUBLIC_MIGRATIONS=8', async () => {
  assert.equal(PUBLIC_MIGRATIONS.length, 8);
  assert.equal(HOSPITAL_MIGRATIONS.length, 1);

  const H001 = HOSPITAL_MIGRATIONS[0];
  const m = new H001();
  const upSql = [];
  const downSql = [];
  await m.up({ query: async (sql) => { upSql.push(sql); return []; } });
  await m.down({ query: async (sql) => { downSql.push(sql); return []; } });

  const allUp = upSql.join('\n');
  const allDown = downSql.join('\n');

  for (const tbl of [
    'hospital_buildings',
    'hospital_floors',
    'hospital_zones',
    'hospital_pickup_points',
    'hospital_staff_profiles',
    'hospital_wheelchair_assets',
    'hospital_wheelchair_requests',
    'hospital_wheelchair_offers',
    'hospital_staff_active_assignments',
    'hospital_wheelchair_events',
  ]) {
    assert.match(allUp, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}`));
    assert.match(allUp, new RegExp(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY`));
    assert.match(allUp, new RegExp(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY`));
    assert.match(allUp, new RegExp(`CREATE POLICY tenant_isolation_${tbl} ON ${tbl}`));
    assert.match(allUp, new RegExp(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\\.${tbl} TO gozipp_public_rls`));
    assert.match(allDown, new RegExp(`DROP TABLE IF EXISTS ${tbl} CASCADE`));
  }

  // Zero references to MOTO/TAXI commercial tables
  assert.equal(/\b(trips|drivers|passengers|wallet|fair_queue)\b/i.test(allUp), false);
});

// =============================================================================
// AC1–AC11 End-to-End Integration Suite
// =============================================================================
test('AC1-AC11: Closed staff provisioning, immediate suspension, commercial token block, indoor scoring, concurrency lock, mandatory PATIENT_CONFIRMED & SAFETY_HOLD, supervisor audit, RLS, PDPA retention', async () => {
  const mockDb = makeHospitalDb();
  const redis = makeRedis({ [NETWORK_PUBLIC_CONFIG_KEY]: 'true' });
  const rls = new TenantRlsService(mockDb);
  const audit = makeAuditRecorder();
  const jwtService = new JwtService({ secret: 'hospital-test-secret-0123456789' });

  const wsEmits = [];
  const gateway = new PublicNetworkGateway(jwtService, mockDb, rls, undefined, undefined, redis);
  gateway.server = {
    to(room) {
      return {
        emit(event, payload) {
          wsEmits.push({ room, event, payload });
        },
      };
    },
  };

  const topology = new HospitalTopologyService(rls, audit);
  const assets = new HospitalAssetService(rls, audit);
  const staffSvc = new HospitalStaffService(mockDb, rls, audit, redis, gateway);
  const dispatch = new HospitalDispatchService(rls, topology, assets, audit, redis, gateway);
  const lifecycle = new HospitalLifecycleService(rls, assets, audit, redis, gateway);
  const worker = new HospitalOfferExpiryAndRetentionWorker(rls, dispatch, redis, gateway);

  const adminOrgA = { organizationId: ORG_A, actorId: ADMIN_ACTOR, actorRole: 'ORG_ADMIN' };
  const supOrgA = { organizationId: ORG_A, actorId: SUP_ACTOR, actorRole: 'ORG_DISPATCHER' };

  // Build indoor topology (Buildings -> Floors -> Zones -> QR Pickup Points) without GPS
  const bld = await topology.createBuilding(adminOrgA, { code: 'OPD', name: 'อาคารผู้ป่วยนอก' });
  const fl1 = await topology.createFloor(adminOrgA, { buildingId: bld.id, floorNumber: 1, label: 'ชั้น 1' });
  const fl3 = await topology.createFloor(adminOrgA, { buildingId: bld.id, floorNumber: 3, label: 'ชั้น 3' });
  const zone1 = await topology.createZone(adminOrgA, {
    buildingId: bld.id,
    floorId: fl1.id,
    zoneCode: 'Z-OPD1',
    name: 'OPD ชั้น 1 คัดกรอง',
    slaTargetSeconds: 240,
  });
  const zone3 = await topology.createZone(adminOrgA, {
    buildingId: bld.id,
    floorId: fl3.id,
    zoneCode: 'Z-OPD3',
    name: 'OPD ชั้น 3 อายุรกรรม',
    slaTargetSeconds: 240,
  });

  const pt1 = await topology.createPickupPoint(adminOrgA, {
    zoneId: zone1.id,
    pointCode: 'P-ENT1',
    label: 'จุดรับประตู 1',
  });
  const ptDest = await topology.createPickupPoint(adminOrgA, {
    zoneId: zone3.id,
    pointCode: 'P-MED3',
    label: 'คลินิกอายุรกรรม ชั้น 3',
  });

  // Register Wheelchair Asset
  const wc1 = await assets.createAsset(adminOrgA, {
    assetCode: 'WC-001',
    wheelchairType: 'STANDARD',
    homeZoneId: zone1.id,
  });
  assert.equal(wc1.status, 'AVAILABLE');

  // AC1: ValidationPipe rejects forbidden clinical/EMR fields (diagnosis, hn, fare) with 422
  const validationPipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    errorHttpStatusCode: 422,
  });
  await assert.rejects(
    () =>
      validationPipe.transform(
        {
          qrToken: pt1.qrToken,
          serviceMode: 'WHEELCHAIR_AND_STAFF',
          patientDisplayLabel: 'คุณสมชาย',
          diagnosis: 'Acute Asthma',
        },
        { type: 'body', metatype: CreatePublicWheelchairRequestDto },
      ),
    (err) => err.getStatus() === 422,
  );

  // AC1: Closed Staff Provisioning (Admin creates Staff 1 in Zone 1 and Staff 2 in Zone 3)
  const st1 = await staffSvc.createStaff(adminOrgA, {
    employeeCode: 'HWP-001',
    displayName: 'นายสมศักดิ์ เข็นไว',
    phone: '0811110001',
    department: 'ศูนย์เคลื่อนย้ายผู้ป่วย',
    assignedZoneIds: [zone1.id],
    activateImmediately: true,
  });
  const st2 = await staffSvc.createStaff(adminOrgA, {
    employeeCode: 'HWP-002',
    displayName: 'นายสมปอง บริการดี',
    phone: '0811110002',
    department: 'ศูนย์เคลื่อนย้ายผู้ป่วย',
    assignedZoneIds: [zone3.id],
    activateImmediately: true,
  });
  assert.ok(st1.initialSetupToken);
  assert.ok(redis.store.has(`network:provider:setup:0811110001`));

  // Put both online via Staff Presence (st1 directly in zone1, st2 in zone3)
  await staffSvc.updatePresence(
    { staffId: st1.id, providerId: st1.provider_id, organizationId: ORG_A, employeeCode: st1.employee_code, status: 'ACTIVE' },
    { isOnline: true, currentZoneId: zone1.id, boundAssetId: wc1.id },
  );
  await staffSvc.updatePresence(
    { staffId: st2.id, providerId: st2.provider_id, organizationId: ORG_A, employeeCode: st2.employee_code, status: 'ACTIVE' },
    { isOnline: true, currentZoneId: zone3.id },
  );
  assert.ok(redis.sets.get(hospitalRedisKeys.onlineZoneSet(ORG_A, zone1.id)).has(st1.id));

  // AC3: Commercial DRIVER token rejected with 403 NETWORK_COMMERCIAL_DRIVER_FORBIDDEN
  const reflector = new Reflector();
  const jwtGuard = new NetworkJwtFamilyGuard(reflector, jwtService, redis);
  const driverTok = jwtService.sign({ sub: 'drv-moto-1', role: 'DRIVER' });
  await assert.rejects(
    () =>
      jwtGuard.canActivate({
        getHandler: () => HospitalStaffController.prototype.getPortalContext,
        getClass: () => HospitalStaffController,
        switchToHttp: () => ({
          getRequest: () => ({ headers: { authorization: `Bearer ${driverTok}` }, cookies: {} }),
        }),
      }),
    (err) => err?.response?.errorCode === 'NETWORK_COMMERCIAL_DRIVER_FORBIDDEN',
  );
  assert.deepEqual(
    reflector.getAllAndOverride(NETWORK_FAMILIES_KEY, [
      HospitalStaffController.prototype.getPortalContext,
      HospitalStaffController,
    ]),
    ['NETWORK_PROVIDER'],
  );

  // AC4 & AC5: Resolve QR without GPS and dispatch by Indoor Zone/Floor score -> Staff 1 wins
  const qrResolved = await topology.resolveQrToken(pt1.qrToken);
  assert.equal(qrResolved.pricingPoints, 0);
  assert.equal(qrResolved.emergencyNotice.emergencyCallNumber, '1669');

  const reqOut = await dispatch.createPublicRequest({
    qrToken: pt1.qrToken,
    serviceMode: 'WHEELCHAIR_AND_STAFF',
    destinationPointId: ptDest.id,
    requestedWheelchairType: 'STANDARD',
    patientDisplayLabel: 'คุณยายมาลี (เสื้อเขียว)',
    patientPhone: '0898887777',
    mobilityFlags: ['ผู้สูงอายุ'],
    requesterChannel: 'QR_WEB',
  });
  assert.equal(reqOut.pricingPoints, 0);
  assert.equal(reqOut.dispatch.dispatched, true);
  assert.equal(reqOut.dispatch.staffId, st1.id);
  const offer1Id = reqOut.dispatch.offerId;

  // Verify phone encrypted in DB and omitted from public tracking
  const storedReq = mockDb.db.requests.find((r) => r.id === reqOut.request.id);
  assert.notEqual(storedReq.patient_phone_enc, '0898887777');
  assert.equal(decryptPatientPhone(storedReq.patient_phone_enc), '0898887777');
  const publicTrack = await dispatch.getPublicTracking(reqOut.trackingToken);
  assert.equal(publicTrack.pricingPoints, 0);
  assert.equal('patient_phone_enc' in publicTrack.request, false);

  // AC5: Staff 1 rejects -> cascades automatically to Staff 2
  const rejRes = await dispatch.respondToOffer(
    { staffId: st1.id, providerId: st1.provider_id, organizationId: ORG_A, employeeCode: st1.employee_code, status: 'ACTIVE' },
    offer1Id,
    { decision: 'REJECT', reason: 'กำลังพักเบรก' },
  );
  assert.equal(rejRes.status, 'REJECTED');
  assert.equal(rejRes.nextDispatch.dispatched, true);
  assert.equal(rejRes.nextDispatch.staffId, st2.id);
  const offer2Id = rejRes.nextDispatch.offerId;

  // Offer 2 expires via worker -> exhausts online candidates -> escalates NO_STAFF_AVAILABLE -> NEEDS_SUPERVISOR
  const offer2Row = mockDb.db.offers.find((o) => o.id === offer2Id);
  offer2Row.expires_at = new Date(Date.now() - 1000);
  const expRes = await worker.tickOfferExpiry(Date.now() + 30_000);
  assert.ok(expRes.expiredIds.includes(offer2Id));
  assert.equal(storedReq.status, 'NEEDS_SUPERVISOR');
  assert.ok(wsEmits.some((e) => e.event === 'hospital.alert.supervisor' && e.payload.kind === 'NO_STAFF_AVAILABLE'));

  // AC9: Supervisor manual assign enforces mandatory reason + Audit Log
  await assert.rejects(
    () =>
      dispatch.supervisorManualAssign(supOrgA, storedReq.id, {
        staffId: st1.id,
        reason: '  ',
      }),
    /ระบุเหตุผล/,
  );
  const manualRes = await dispatch.supervisorManualAssign(supOrgA, storedReq.id, {
    staffId: st1.id,
    reason: 'มอบหมาย Staff 1 ในโซน OPD1 แทน',
  });
  assert.equal(manualRes.status, 'ACCEPTED');
  assert.equal(manualRes.assigned_staff_id, st1.id);
  assert.ok(audit.logs.some((l) => l.action === 'HOSPITAL_SUPERVISOR_MANUAL_ASSIGN'));

  // AC6: Create 2nd request and prove busy staff lock (st1 already assigned to storedReq -> 409)
  // AND double-accept concurrency conflict on offerSt2OnReq2 -> 409
  const reqOut2 = await dispatch.createPublicRequest({
    qrToken: pt1.qrToken,
    serviceMode: 'STAFF_ONLY',
    patientDisplayLabel: 'คุณตาสมคิด',
  });
  await assert.rejects(
    () =>
      dispatch.supervisorManualAssign(supOrgA, reqOut2.request.id, {
        staffId: st1.id,
        reason: 'ทดสอบมอบหมายพนักงานที่ติดงานอยู่แล้ว',
      }),
    (err) => err.status === 409,
  );
  const offerSt2OnReq2 = reqOut2.dispatch.offerId;
  // Simulate concurrent double-accept race: st2 accepts normally, second call gets ConflictException
  const st2Ctx = { staffId: st2.id, providerId: st2.provider_id, organizationId: ORG_A, employeeCode: st2.employee_code, status: 'ACTIVE' };
  await dispatch.respondToOffer(st2Ctx, offerSt2OnReq2, { decision: 'ACCEPT' });
  await assert.rejects(
    () => dispatch.respondToOffer(st2Ctx, offerSt2OnReq2, { decision: 'ACCEPT' }),
    (err) => err.status === 409,
  );

  // AC7: Non-skippable PATIENT_CONFIRMED verification gate on Request 1
  const st1Ctx = { staffId: st1.id, providerId: st1.provider_id, organizationId: ORG_A, employeeCode: st1.employee_code, status: 'ACTIVE' };
  await lifecycle.transitionByStaff(st1Ctx, storedReq.id, { toStatus: 'STAFF_EN_ROUTE' });
  await lifecycle.transitionByStaff(st1Ctx, storedReq.id, { toStatus: 'STAFF_ARRIVED' });

  await assert.rejects(
    () => lifecycle.transitionByStaff(st1Ctx, storedReq.id, { toStatus: 'IN_SERVICE' }),
    (err) => err?.response?.errorCode === 'PATIENT_CONFIRMATION_REQUIRED',
  );

  await lifecycle.transitionByStaff(st1Ctx, storedReq.id, { toStatus: 'PATIENT_CONFIRMED' });
  await lifecycle.transitionByStaff(st1Ctx, storedReq.id, { toStatus: 'IN_SERVICE' });
  const doneReq = await lifecycle.transitionByStaff(st1Ctx, storedReq.id, { toStatus: 'COMPLETED' });
  assert.equal(doneReq.status, 'COMPLETED');
  assert.equal(wc1.status, 'AVAILABLE');

  // AC8: SAFETY_HOLD blocks progression and alerts Supervisor on Request 2
  await lifecycle.transitionByStaff(st2Ctx, reqOut2.request.id, { toStatus: 'STAFF_EN_ROUTE' });
  await lifecycle.transitionByStaff(st2Ctx, reqOut2.request.id, {
    toStatus: 'SAFETY_HOLD',
    reason: 'ผู้ป่วยมีอาการหน้ามืด ต้องประสานพยาบาลฉุกเฉิน',
  });
  await assert.rejects(
    () => lifecycle.transitionByStaff(st2Ctx, reqOut2.request.id, { toStatus: 'IN_SERVICE' }),
    (err) => err?.response?.errorCode === 'SAFETY_HOLD_ACTIVE',
  );
  assert.ok(wsEmits.some((e) => e.event === 'hospital.alert.supervisor' && e.payload.kind === 'SAFETY_HOLD'));

  // AC2: Immediate Staff Suspension revokes Redis presence & blocks HospitalActiveStaffGuard
  await staffSvc.updateStaffStatus(adminOrgA, st1.id, {
    status: 'SUSPENDED',
    reason: 'พ้นสภาพการปฏิบัติงาน',
  });
  assert.equal(st1.is_online, false);
  assert.equal(redis.store.has(hospitalRedisKeys.staffHeartbeat(ORG_A, st1.id)), false);
  assert.ok(wsEmits.some((e) => e.event === 'hospital.staff.revoked' && e.payload.staffId === st1.id));

  const activeStaffGuard = new HospitalActiveStaffGuard(rls);
  await assert.rejects(
    () =>
      activeStaffGuard.canActivate({
        switchToHttp: () => ({
          getRequest: () => ({ user: { id: st1.provider_id, orgId: ORG_A }, tenant: { organizationId: ORG_A } }),
        }),
      }),
    (err) => err?.response?.errorCode === 'HOSPITAL_STAFF_NOT_ACTIVE',
  );

  // AC10: Multi-Tenant Isolation between Hospital A and Hospital B
  const tenantGuard = new TenantGuard(mockDb);
  await assert.rejects(
    () =>
      tenantGuard.canActivate({
        switchToHttp: () => ({
          getRequest: () => ({ user: { id: ADMIN_ACTOR, orgId: ORG_B }, params: { orgId: ORG_A } }),
        }),
      }),
    (err) => err?.response?.errorCode === 'NETWORK_TENANT_ACCESS_DENIED',
  );
  const orgBBoard = await dispatch.getSupervisorBoard(ORG_B, 'ORG_DISPATCHER');
  assert.equal(orgBBoard.openRequests.length, 0);
  assert.equal(orgBBoard.staffList.length, 0);

  // Verify RLS tx actually ran SET LOCAL ROLE gozipp_public_rls
  assert.ok(mockDb.db.rlsLog.some((x) => x.op === 'SET LOCAL ROLE gozipp_public_rls'));

  // Verify Redis isolation — zero win:* commercial keys or network:offers:expiring touched
  for (const k of [...redis.store.keys(), ...redis.zsets.keys(), ...redis.sets.keys()]) {
    assert.equal(k.startsWith('win:'), false);
    assert.notEqual(k, 'network:offers:expiring');
  }

  // AC11: 90-Day PDPA retention anonymizes completed requests > 90 days old
  storedReq.created_at = new Date(Date.now() - 91 * 86400_000);
  const retRes = await worker.runRetentionSweep();
  assert.equal(retRes.anonymizedRequests, 1);
  assert.equal(storedReq.patient_display_label, 'ANONYMIZED');
  assert.equal(storedReq.patient_phone_enc, null);
  assert.ok(storedReq.pii_anonymized_at);
});

/**
 * D002 — Row-Level Security for the disaster tables.
 *
 * Same shape as migrations-public/M003 + M008: FORCE RLS, a per-table
 * `tenant_isolation_<table>` policy keyed on `app.current_org_id`, a
 * `app.bypass_rls = 'on'` escape hatch for system/discovery reads, and a grant
 * to the restricted `gozipp_public_rls` role when it exists.
 *
 * Incident rows do not carry organization_id: they inherit tenancy from the
 * public_service_requests row they belong to, so a dispatcher in org A can
 * never read an incident that belongs to org B.
 */

const ORG_SETTING = `NULLIF(current_setting('app.current_org_id', true), '')::uuid`;
const BYPASS = `current_setting('app.bypass_rls', true) = 'on'`;

export const DISASTER_RLS_TABLES = [
  'public_incident_details',
  'public_provider_capabilities',
  'public_provider_availability',
  'public_disaster_alerts',
  'public_shelters',
  'public_hazard_zones',
] as const;

export const DISASTER_RLS_STATEMENTS: string[] = [
  // ---------------------------------------------------------- incident rows
  `ALTER TABLE public_incident_details ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE public_incident_details FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS tenant_isolation_public_incident_details ON public_incident_details`,
  `CREATE POLICY tenant_isolation_public_incident_details ON public_incident_details
     USING (
       ${BYPASS}
       OR EXISTS (
         SELECT 1 FROM public_service_requests r
         WHERE r.id = public_incident_details.request_id
           AND r.organization_id = ${ORG_SETTING}
       )
     )
     WITH CHECK (
       ${BYPASS}
       OR EXISTS (
         SELECT 1 FROM public_service_requests r
         WHERE r.id = public_incident_details.request_id
           AND r.organization_id = ${ORG_SETTING}
       )
     )`,

  // ------------------------------------------------------ provider children
  `ALTER TABLE public_provider_capabilities ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE public_provider_capabilities FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS tenant_isolation_public_provider_capabilities ON public_provider_capabilities`,
  `CREATE POLICY tenant_isolation_public_provider_capabilities ON public_provider_capabilities
     USING (
       ${BYPASS}
       OR EXISTS (
         SELECT 1 FROM public_providers p
         WHERE p.id = public_provider_capabilities.provider_id
           AND p.organization_id = ${ORG_SETTING}
       )
     )
     WITH CHECK (
       ${BYPASS}
       OR EXISTS (
         SELECT 1 FROM public_providers p
         WHERE p.id = public_provider_capabilities.provider_id
           AND p.organization_id = ${ORG_SETTING}
       )
     )`,

  `ALTER TABLE public_provider_availability ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE public_provider_availability FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS tenant_isolation_public_provider_availability ON public_provider_availability`,
  `CREATE POLICY tenant_isolation_public_provider_availability ON public_provider_availability
     USING (
       ${BYPASS}
       OR EXISTS (
         SELECT 1 FROM public_providers p
         WHERE p.id = public_provider_availability.provider_id
           AND p.organization_id = ${ORG_SETTING}
       )
     )
     WITH CHECK (
       ${BYPASS}
       OR EXISTS (
         SELECT 1 FROM public_providers p
         WHERE p.id = public_provider_availability.provider_id
           AND p.organization_id = ${ORG_SETTING}
       )
     )`,

  // ------------------------------------------- org-owned with public fallback
  `ALTER TABLE public_disaster_alerts ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE public_disaster_alerts FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS tenant_isolation_public_disaster_alerts ON public_disaster_alerts`,
  `CREATE POLICY tenant_isolation_public_disaster_alerts ON public_disaster_alerts
     USING (
       ${BYPASS}
       OR organization_id IS NULL
       OR organization_id = ${ORG_SETTING}
     )
     WITH CHECK (
       ${BYPASS}
       OR organization_id IS NULL
       OR organization_id = ${ORG_SETTING}
     )`,

  `ALTER TABLE public_shelters ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE public_shelters FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS tenant_isolation_public_shelters ON public_shelters`,
  `CREATE POLICY tenant_isolation_public_shelters ON public_shelters
     USING (
       ${BYPASS}
       OR organization_id IS NULL
       OR organization_id = ${ORG_SETTING}
     )
     WITH CHECK (
       ${BYPASS}
       OR organization_id IS NULL
       OR organization_id = ${ORG_SETTING}
     )`,

  // ------------------------------------------------- platform-owned evidence
  `ALTER TABLE public_hazard_zones ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE public_hazard_zones FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS tenant_isolation_public_hazard_zones ON public_hazard_zones`,
  `CREATE POLICY tenant_isolation_public_hazard_zones ON public_hazard_zones
     USING (${BYPASS})
     WITH CHECK (${BYPASS})`,
];

/** GRANT statements are generated per table so a missing role is not an error. */
export function disasterGrantStatements(): string[] {
  return DISASTER_RLS_TABLES.map(
    (table) => `
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gozipp_public_rls') THEN
          GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.${table} TO gozipp_public_rls;
        END IF;
      END $$;
    `,
  );
}

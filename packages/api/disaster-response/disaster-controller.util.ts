/**
 * Identity helpers for the disaster controllers.
 *
 * Provider identity is read from the network provider token payload. The claim
 * name follows the existing public gateway (`providerId`), with `sub` as the
 * fallback so a token issued before this module existed still resolves.
 */
export function DeclareProviderId(req: any): string {
  const user = req?.user ?? {};
  return String(user.providerId || user.sub || user.id || '');
}

export function DeclareOrgId(req: any): string | null {
  const user = req?.user ?? {};
  const orgId = user.orgId || user.organizationId;
  return orgId ? String(orgId) : null;
}

export function DeclareActorId(req: any): string {
  const user = req?.user ?? {};
  return String(user.sub || user.id || '');
}

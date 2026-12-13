/**
 * Pure disaster-domain policy: state machines, priority derivation, dispatch
 * scoring, duplicate detection and the safety-gate verdict.
 *
 * This file intentionally has no NestJS, TypeORM or Redis imports so the rules
 * can be unit-tested from compiled output without a database.
 */
import {
  ASSIGNMENT_TRANSITIONS,
  AssignmentState,
  Capability,
  DISPATCH_WEIGHTS,
  DUPLICATE_RADIUS_METERS,
  DUPLICATE_WINDOW_MINUTES,
  INCIDENT_CATEGORIES,
  INCIDENT_TRANSITIONS,
  IncidentCategory,
  IncidentState,
  PRIORITIES,
  Priority,
  REQUIRED_CAPABILITIES,
  SCORING_SCALE,
  TERMINAL_INCIDENT_STATES,
} from './disaster-response.constants';

/* ------------------------------------------------------------------ *
 * State machines
 * ------------------------------------------------------------------ */

export function canTransitionIncident(from: string, to: string): boolean {
  const allowed = INCIDENT_TRANSITIONS[from as IncidentState];
  if (!allowed) return false;
  return allowed.includes(to as IncidentState);
}

export function isTerminalIncidentState(state: string): boolean {
  return TERMINAL_INCIDENT_STATES.includes(state as IncidentState);
}

export function canTransitionAssignment(from: string, to: string): boolean {
  const allowed = ASSIGNMENT_TRANSITIONS[from as AssignmentState];
  if (!allowed) return false;
  return allowed.includes(to as AssignmentState);
}

/* ------------------------------------------------------------------ *
 * Priority (DAR §8.3)
 * ------------------------------------------------------------------ */

const CATEGORY_BASE_PRIORITY: Record<IncidentCategory, Priority> = {
  TRAPPED_PERSON: 'P1',
  MEDICAL_TRANSPORT: 'P1',
  EMERGENCY_EVACUATION: 'P2',
  ELDERLY_DISABILITY: 'P2',
  FOOD_WATER: 'P3',
  RELIEF_SUPPLIES: 'P3',
  FLOOD_INFORMATION: 'P4',
};

export interface PriorityInput {
  category: string;
  affectedCount?: number;
  vulnerableElderly?: number;
  vulnerableChildren?: number;
  vulnerableDisabled?: number;
  vulnerableMedical?: number;
}

function levelOf(priority: Priority): number {
  return PRIORITIES.indexOf(priority) + 1;
}

function priorityOf(level: number): Priority {
  const clamped = Math.min(Math.max(level, 1), PRIORITIES.length);
  return PRIORITIES[clamped - 1];
}

/**
 * Priority is a queue-management tool, never a medical diagnosis: it only
 * decides ordering, and a dispatcher may always override it.
 */
export function derivePriority(input: PriorityInput): Priority {
  if (!INCIDENT_CATEGORIES.includes(input.category as IncidentCategory)) {
    return 'P3';
  }

  let level = levelOf(CATEGORY_BASE_PRIORITY[input.category as IncidentCategory]);

  const vulnerable =
    (input.vulnerableElderly ?? 0) +
    (input.vulnerableChildren ?? 0) +
    (input.vulnerableDisabled ?? 0) +
    (input.vulnerableMedical ?? 0);

  // A vulnerable person on site raises a purely logistical request to "high".
  if (vulnerable > 0 && level > 2) level = 2;
  if ((input.vulnerableMedical ?? 0) > 0) level = 1;

  // A large group is never left at informational priority.
  if ((input.affectedCount ?? 0) >= 20 && level > 1) level -= 1;
  if ((input.affectedCount ?? 0) >= 50) level = 1;

  return priorityOf(level);
}

/* ------------------------------------------------------------------ *
 * Capability matching (DAR §6.2)
 * ------------------------------------------------------------------ */

export function capabilityRequirementsSatisfied(
  category: string,
  capabilities: string[],
): boolean {
  if (!INCIDENT_CATEGORIES.includes(category as IncidentCategory)) return false;
  const required = REQUIRED_CAPABILITIES[category as IncidentCategory];
  const held = new Set(capabilities);

  if (required.allOf.some((c) => !held.has(c))) return false;
  if (required.anyOf.length > 0 && !required.anyOf.some((c) => held.has(c))) return false;
  return true;
}

/** 1 = every required capability held, 0.8 = anyOf satisfied exactly, 0 = no. */
export function capabilityMatchScore(category: string, capabilities: string[]): number {
  if (!capabilityRequirementsSatisfied(category, capabilities)) return 0;
  const required = REQUIRED_CAPABILITIES[category as IncidentCategory];
  if (required.allOf.length === 0 && required.anyOf.length === 0) return 0.5;
  const held = new Set(capabilities);
  const extra = capabilities.filter(
    (c) => !required.allOf.includes(c as Capability) && !required.anyOf.includes(c as Capability),
  ).length;
  return Math.min(1, 0.8 + extra * 0.05);
}

/* ------------------------------------------------------------------ *
 * Dispatch scoring (DAR §7.1, G2 §5.2)
 * ------------------------------------------------------------------ */

export interface ProviderCandidate {
  providerId: string;
  capabilities: string[];
  distanceMeters: number;
  positionAgeSeconds: number;
  activeAssignments: number;
  areaFamiliarity: boolean;
  hazardDistanceMeters: number;
  equipmentSuitability: number;
  availableAt?: Date | null;
}

export interface ScoredCandidate extends ProviderCandidate {
  score: number;
  capabilityScore: number;
  distanceScore: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), 1);
}

/** Normalised 0..1 terms; every term is reported separately for auditability. */
export function scoreProvider(candidate: ProviderCandidate, category: string): ScoredCandidate {
  const capabilityScore = capabilityMatchScore(category, candidate.capabilities);
  const distanceScore = 1 - clamp01(candidate.distanceMeters / SCORING_SCALE.DISTANCE_METERS);
  const freshnessScore =
    1 - clamp01(candidate.positionAgeSeconds / SCORING_SCALE.POSITION_AGE_SECONDS);
  const workloadScore =
    1 - clamp01(candidate.activeAssignments / SCORING_SCALE.ACTIVE_ASSIGNMENTS);
  const hazardScore =
    1 - clamp01(candidate.hazardDistanceMeters / SCORING_SCALE.HAZARD_DISTANCE_METERS);
  const familiarityScore = candidate.areaFamiliarity ? 1 : 0;
  const equipmentScore = clamp01(candidate.equipmentSuitability);

  const score =
    DISPATCH_WEIGHTS.CAPABILITY * capabilityScore +
    DISPATCH_WEIGHTS.DISTANCE * distanceScore +
    DISPATCH_WEIGHTS.POSITION_FRESHNESS * freshnessScore +
    DISPATCH_WEIGHTS.WORKLOAD * workloadScore +
    DISPATCH_WEIGHTS.AREA_FAMILIARITY * familiarityScore +
    DISPATCH_WEIGHTS.HAZARD_MARGIN * hazardScore +
    DISPATCH_WEIGHTS.EQUIPMENT * equipmentScore;

  return {
    ...candidate,
    score: Math.round(score * 100) / 100,
    capabilityScore,
    distanceScore: Math.round(distanceScore * 1000) / 1000,
  };
}

/**
 * Ranks candidates that already passed the hard filters. Candidates without the
 * required capability are dropped even if they are metres away (DAR §7.1).
 * Tie-break is the longest-waiting team, never raw distance.
 */
export function rankProviders(
  candidates: ProviderCandidate[],
  category: string,
  limit = 10,
): ScoredCandidate[] {
  return candidates
    .filter((c) => capabilityRequirementsSatisfied(category, c.capabilities))
    .map((c) => scoreProvider(c, category))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aTime = a.availableAt ? a.availableAt.getTime() : Number.MAX_SAFE_INTEGER;
      const bTime = b.availableAt ? b.availableAt.getTime() : Number.MAX_SAFE_INTEGER;
      return aTime - bTime;
    })
    .slice(0, limit);
}

/* ------------------------------------------------------------------ *
 * Geo + duplicates (DAR §15)
 * ------------------------------------------------------------------ */

const EARTH_RADIUS_METERS = 6371000;

export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function normalizePhone(phone: string): string {
  return (phone || '').replace(/[^\d+]/g, '');
}

export interface SubmissionFingerprint {
  phone: string;
  lat: number | null;
  lng: number | null;
  createdAt: Date;
}

/**
 * Same reporter, within 10 minutes, within 50 m = the same emergency. Returning
 * the existing incident (instead of creating a second one) is what keeps a
 * dispatcher from sending two teams to one flooded house.
 */
export function isDuplicateSubmission(
  previous: SubmissionFingerprint,
  next: SubmissionFingerprint,
): boolean {
  if (normalizePhone(previous.phone) !== normalizePhone(next.phone)) return false;

  const deltaMinutes =
    Math.abs(previous.createdAt.getTime() - next.createdAt.getTime()) / 60000;
  if (deltaMinutes > DUPLICATE_WINDOW_MINUTES) return false;

  if (
    previous.lat === null ||
    previous.lng === null ||
    next.lat === null ||
    next.lng === null
  ) {
    // Without coordinates we cannot prove it is a different place, so the
    // conservative choice is to treat a same-phone repeat as a duplicate.
    return true;
  }

  return haversineMeters(previous.lat, previous.lng, next.lat, next.lng) <= DUPLICATE_RADIUS_METERS;
}

/* ------------------------------------------------------------------ *
 * Safety gate (DAR §7.4) — fail-closed
 * ------------------------------------------------------------------ */

export type SafetyCheckStatus = 'PASS' | 'FAIL' | 'UNKNOWN';

export interface SafetyCheck {
  name: string;
  status: SafetyCheckStatus;
  detail: string;
}

export interface SafetyGateVerdict {
  confirmed: boolean;
  checks: SafetyCheck[];
  blocking: string[];
}

/**
 * Confirmed only when every check passes. One UNKNOWN (for example "we have no
 * source that says this road is open") keeps the assignment locked, because a
 * routing engine computing a path is not evidence that the path is safe.
 */
export function safetyGateVerdict(checks: SafetyCheck[]): SafetyGateVerdict {
  const blocking = checks
    .filter((c) => c.status !== 'PASS')
    .map((c) => (c.status === 'UNKNOWN' ? `${c.name}: UNCONFIRMED` : `${c.name}: FAILED`));

  return {
    confirmed: checks.length > 0 && blocking.length === 0,
    checks,
    blocking,
  };
}

/* ------------------------------------------------------------------ *
 * Alert governance (DAR §10.2)
 * ------------------------------------------------------------------ */

export interface AlertGovernanceInput {
  publisherKind: string;
  sourceName?: string | null;
  confidence: string;
  expiresAt?: Date | null;
  reviewDueAt?: Date | null;
}

export function alertGovernanceProblem(input: AlertGovernanceInput): string | null {
  if (input.publisherKind === 'AUTHORITY' && !input.sourceName?.trim()) {
    return 'An alert published as an authority must name its source';
  }
  if (!input.expiresAt && !input.reviewDueAt) {
    return 'An alert must carry an expiry or a review date';
  }
  if (input.confidence === 'UNVERIFIED' && input.publisherKind === 'AUTHORITY') {
    return 'An authority alert cannot be published as UNVERIFIED';
  }
  return null;
}

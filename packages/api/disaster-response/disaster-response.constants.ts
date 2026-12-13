/**
 * GOZIPP Community Disaster Response Network R1.0 — constants.
 *
 * Every value here belongs to the DISASTER bounded context only. Nothing in
 * this file may be reused by MOTO/TAXI, and no commercial constant is imported
 * into it (see docs/public/03_DOMAIN_BOUNDARIES.md anti-corruption rule).
 */

/** Domain value written to public_service_requests.domain for disaster work. */
export const DISASTER_DOMAIN = 'DISASTER';

/** DAR §8.1 incident lifecycle (12 states). */
export const INCIDENT_STATES = [
  'SUBMITTED',
  'RECEIVED',
  'UNDER_VERIFICATION',
  'PRIORITIZED',
  'AWAITING_ASSIGNMENT',
  'ASSIGNED',
  'IN_PROGRESS',
  'DELIVERED',
  'RESOLVED',
  'REFERRED',
  'CANCELLED',
  'UNABLE_TO_COMPLETE',
] as const;

export type IncidentState = (typeof INCIDENT_STATES)[number];

/**
 * Allowed incident transitions. A transition that is not listed here is
 * rejected by DisasterIncidentService (400), so an incident can never skip
 * verification or be "resolved" from SUBMITTED.
 */
export const INCIDENT_TRANSITIONS: Record<IncidentState, IncidentState[]> = {
  SUBMITTED: ['RECEIVED', 'CANCELLED'],
  RECEIVED: ['UNDER_VERIFICATION', 'CANCELLED'],
  UNDER_VERIFICATION: ['PRIORITIZED', 'AWAITING_ASSIGNMENT', 'REFERRED', 'CANCELLED'],
  PRIORITIZED: ['AWAITING_ASSIGNMENT', 'ASSIGNED', 'REFERRED', 'CANCELLED'],
  AWAITING_ASSIGNMENT: ['ASSIGNED', 'REFERRED', 'UNABLE_TO_COMPLETE', 'CANCELLED'],
  ASSIGNED: ['IN_PROGRESS', 'AWAITING_ASSIGNMENT', 'UNABLE_TO_COMPLETE', 'CANCELLED'],
  IN_PROGRESS: ['DELIVERED', 'REFERRED', 'UNABLE_TO_COMPLETE', 'CANCELLED'],
  DELIVERED: ['RESOLVED'],
  RESOLVED: [],
  REFERRED: [],
  CANCELLED: [],
  UNABLE_TO_COMPLETE: [],
};

/** Terminal incident states (nothing may move out of them). */
export const TERMINAL_INCIDENT_STATES: IncidentState[] = [
  'RESOLVED',
  'REFERRED',
  'CANCELLED',
  'UNABLE_TO_COMPLETE',
];

/**
 * Two-layer status model (G2 §4): the shared request pipeline keeps its own
 * vocabulary so shuttle/hospital/residence behaviour never changes, while the
 * disaster lifecycle lives in public_incident_details.incident_state.
 */
export const PIPELINE_STATUS_FOR: Record<IncidentState, string> = {
  SUBMITTED: 'REQUESTED',
  RECEIVED: 'REQUESTED',
  UNDER_VERIFICATION: 'MATCHING',
  PRIORITIZED: 'MATCHING',
  AWAITING_ASSIGNMENT: 'MATCHING',
  ASSIGNED: 'ASSIGNED',
  IN_PROGRESS: 'IN_PROGRESS',
  DELIVERED: 'IN_PROGRESS',
  RESOLVED: 'COMPLETED',
  REFERRED: 'UNFULFILLED',
  CANCELLED: 'CANCELLED',
  UNABLE_TO_COMPLETE: 'UNFULFILLED',
};

/** DAR §8.2 assignment lifecycle, including the two disaster-only states. */
export const ASSIGNMENT_STATES = [
  'ASSIGNED',
  'ACCEPTED',
  'DECLINED',
  'EN_ROUTE',
  'ARRIVED',
  'IN_PROGRESS',
  'COMPLETED',
  'ABORTED',
] as const;

export type AssignmentState = (typeof ASSIGNMENT_STATES)[number];

export const ASSIGNMENT_TRANSITIONS: Record<AssignmentState, AssignmentState[]> = {
  ASSIGNED: ['ACCEPTED', 'DECLINED'],
  ACCEPTED: ['EN_ROUTE', 'ABORTED'],
  EN_ROUTE: ['ARRIVED', 'ABORTED'],
  ARRIVED: ['IN_PROGRESS', 'ABORTED'],
  IN_PROGRESS: ['COMPLETED', 'ABORTED'],
  DECLINED: [],
  COMPLETED: [],
  ABORTED: [],
};

/** DAR §5.2 assistance request categories. */
export const INCIDENT_CATEGORIES = [
  'EMERGENCY_EVACUATION',
  'TRAPPED_PERSON',
  'ELDERLY_DISABILITY',
  'MEDICAL_TRANSPORT',
  'FOOD_WATER',
  'RELIEF_SUPPLIES',
  'FLOOD_INFORMATION',
] as const;

export type IncidentCategory = (typeof INCIDENT_CATEGORIES)[number];

/** DAR §6.2 capability classification. */
export const CAPABILITIES = [
  'GENERAL_SUPPORT',
  'RELIEF_DELIVERY',
  'GROUND_TRANSPORT',
  'BOAT_EVACUATION',
  'WATER_RESCUE',
  'MEDICAL_SUPPORT',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/**
 * Capabilities a team must hold before an incident of each category may be
 * offered to it. `allOf` must all be present; `anyOf` needs at least one.
 * FLOOD_INFORMATION is P4 and is never dispatched — it stays empty on purpose.
 */
export const REQUIRED_CAPABILITIES: Record<
  IncidentCategory,
  { allOf: Capability[]; anyOf: Capability[] }
> = {
  EMERGENCY_EVACUATION: { allOf: [], anyOf: ['BOAT_EVACUATION', 'GROUND_TRANSPORT'] },
  TRAPPED_PERSON: { allOf: [], anyOf: ['WATER_RESCUE', 'BOAT_EVACUATION'] },
  ELDERLY_DISABILITY: { allOf: [], anyOf: ['GENERAL_SUPPORT', 'GROUND_TRANSPORT'] },
  MEDICAL_TRANSPORT: { allOf: ['MEDICAL_SUPPORT'], anyOf: [] },
  FOOD_WATER: { allOf: ['RELIEF_DELIVERY'], anyOf: [] },
  RELIEF_SUPPLIES: { allOf: ['RELIEF_DELIVERY'], anyOf: [] },
  FLOOD_INFORMATION: { allOf: [], anyOf: [] },
};

/** DAR §8.3 priority classification. */
export const PRIORITIES = ['P1', 'P2', 'P3', 'P4'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Pipeline urgency value used for each priority (public_service_requests.urgency). */
export const PRIORITY_URGENCY: Record<Priority, string> = {
  P1: 'CRITICAL',
  P2: 'HIGH',
  P3: 'NORMAL',
  P4: 'INFO',
};

/**
 * Dispatch scoring weights (G2 §5.2). DISTANCE_CEILING is deliberately lower
 * than the sum of every other term: distance alone can never win a proposal,
 * which is what DAR §7.1 forbids.
 */
export const DISPATCH_WEIGHTS = {
  CAPABILITY: 30,
  DISTANCE: 20,
  POSITION_FRESHNESS: 10,
  WORKLOAD: 15,
  AREA_FAMILIARITY: 10,
  HAZARD_MARGIN: 10,
  EQUIPMENT: 5,
} as const;

export const SCORING_SCALE = {
  DISTANCE_METERS: 20000,
  POSITION_AGE_SECONDS: 600,
  ACTIVE_ASSIGNMENTS: 3,
  HAZARD_DISTANCE_METERS: 2000,
} as const;

/** DAR §10.1 alert categories. */
export const ALERT_CATEGORIES = [
  'FLOOD_WARNING',
  'EVACUATION_NOTICE',
  'ROAD_CLOSURE',
  'SHELTER_INFORMATION',
  'RELIEF_DISTRIBUTION',
  'COMMUNITY_ANNOUNCEMENT',
  'SITUATION_UPDATE',
] as const;

/** DAR §10.2 alert governance. UNVERIFIED alerts are never pushed. */
export const ALERT_CONFIDENCE = ['OFFICIAL', 'VERIFIED', 'FIELD_REPORT', 'UNVERIFIED'] as const;
export const ALERT_PUBLISHER_KINDS = ['ORG', 'AUTHORITY', 'SYSTEM'] as const;
export const ALERT_STATUSES = ['DRAFT', 'PUBLISHED', 'EXPIRED', 'RETRACTED'] as const;

/** DAR §6.3 operational availability (Completed/Suspended are derived). */
export const AVAILABILITY_STATES = [
  'OFFLINE',
  'AVAILABLE',
  'ASSIGNED',
  'ON_MISSION',
  'TEMPORARILY_UNAVAILABLE',
] as const;

export const SHELTER_KINDS = ['SHELTER', 'RELIEF_POINT', 'MEDICAL_POST'] as const;
export const SHELTER_STATUSES = ['OPEN', 'FULL', 'CLOSED'] as const;

/** DAR §7.4 / §9.2 hazard layers. */
export const HAZARD_KINDS = ['FLOOD', 'DANGER', 'RESTRICTED', 'ROAD_CLOSED'] as const;
export const HAZARD_SOURCE_KINDS = ['OFFICIAL', 'FIELD_TEAM', 'DISPATCHER', 'ADAPTER'] as const;

/** DAR §13 retention (days). */
export const RETENTION_DAYS = {
  incidentPii: 90,
  evidenceImages: 180,
  audit: 730,
  alert: 365,
} as const;

/** DAR §15 duplicate submission guard. */
export const DUPLICATE_WINDOW_MINUTES = 10;
export const DUPLICATE_RADIUS_METERS = 50;
export const MAX_REQUESTS_PER_MINUTE = 3;

/** Days a certificate may still be valid before a capability is shown as expiring. */
export const CAPABILITY_EXPIRY_WARNING_DAYS = 30;

/** Consent / acceptance recorded on the incident itself (no new consent ledger). */
export const TERMS_REQUIRED_MESSAGE =
  'Terms must be accepted before a disaster assistance request can be submitted';

export function formatUnknownError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return 'unknown error';
  }
}

export function isCapability(value: string): value is Capability {
  return (CAPABILITIES as readonly string[]).includes(value);
}

export function isIncidentCategory(value: string): value is IncidentCategory {
  return (INCIDENT_CATEGORIES as readonly string[]).includes(value);
}

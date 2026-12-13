// Disaster Response R1.0 — Constants tests
// Run: node --test packages/api/test/disaster-constants.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');

// Test that constants are importable from compiled output
const constants = require('../dist/disaster-response/disaster-response.constants');

// DISASTER_DOMAIN
assert.strictEqual(constants.DISASTER_DOMAIN, 'DISASTER', 'DISASTER_DOMAIN should be DISASTER');

// INCIDENT_STATES
assert.ok(Array.isArray(constants.INCIDENT_STATES));
assert.ok(constants.INCIDENT_STATES.includes('SUBMITTED'));
assert.ok(constants.INCIDENT_STATES.includes('RESOLVED'));
assert.ok(constants.INCIDENT_STATES.includes('CANCELLED'));
assert.ok(constants.INCIDENT_STATES.includes('UNABLE_TO_COMPLETE'));

// INCIDENT_TRANSITIONS
const it = constants.INCIDENT_TRANSITIONS;
assert.ok(it.SUBMITTED.includes('RECEIVED'));
assert.ok(it.RECEIVED.includes('UNDER_VERIFICATION'));
assert.ok(it['RESOLVED'].length === 0);
assert.ok(it['CANCELLED'].length === 0);

// ASSIGNMENT_STATES
const ast = constants.ASSIGNMENT_STATES;
assert.ok(ast.includes('ARRIVED'));
assert.ok(ast.includes('ABORTED'));
assert.ok(ast.includes('ASSIGNED'));
assert.ok(ast.includes('COMPLETED'));

// PRIORITIES
assert.strictEqual(constants.PRIORITIES[0], 'P1');
assert.strictEqual(constants.PRIORITIES[3], 'P4');

// SCORING_SCALE
assert.strictEqual(constants.SCORING_SCALE.DISTANCE_METERS, 20000);
assert.strictEqual(constants.SCORING_SCALE.POSITION_AGE_SECONDS, 600);

// DUPLICATE_WINDOW_MINUTES
assert.strictEqual(constants.DUPLICATE_WINDOW_MINUTES, 10);
assert.strictEqual(constants.DUPLICATE_RADIUS_METERS, 50);

// CAPABILITY_EXPIRY_WARNING_DAYS
assert.strictEqual(constants.CAPABILITY_EXPIRY_WARNING_DAYS, 30);

// ALERT_CATEGORIES
assert.ok(Array.isArray(constants.ALERT_CATEGORIES));
assert.ok(constants.ALERT_CATEGORIES.includes('FLOOD_WARNING'));
assert.ok(constants.ALERT_CATEGORIES.includes('EVACUATION_NOTICE'));

// ALERT_CONFIDENCE
assert.ok(Array.isArray(constants.ALERT_CONFIDENCE));
assert.ok(constants.ALERT_CONFIDENCE.includes('OFFICIAL'));
assert.ok(constants.ALERT_CONFIDENCE.includes('UNVERIFIED'));

// ALERT_PUBLISHER_KINDS
assert.ok(Array.isArray(constants.ALERT_PUBLISHER_KINDS));
assert.ok(constants.ALERT_PUBLISHER_KINDS.includes('ORG'));
assert.ok(constants.ALERT_PUBLISHER_KINDS.includes('AUTHORITY'));
assert.ok(constants.ALERT_PUBLISHER_KINDS.includes('SYSTEM'));

// ALERT_STATUSES
assert.ok(Array.isArray(constants.ALERT_STATUSES));
assert.ok(constants.ALERT_STATUSES.includes('DRAFT'));
assert.ok(constants.ALERT_STATUSES.includes('PUBLISHED'));

// AVAILABILITY_STATES
assert.ok(Array.isArray(constants.AVAILABILITY_STATES));
assert.ok(constants.AVAILABILITY_STATES.includes('AVAILABLE'));
assert.ok(constants.AVAILABILITY_STATES.includes('OFFLINE'));

// SHELTER_KINDS
assert.ok(Array.isArray(constants.SHELTER_KINDS));
assert.ok(constants.SHELTER_KINDS.includes('SHELTER'));

// HAZARD_KINDS
assert.ok(Array.isArray(constants.HAZARD_KINDS));
assert.ok(constants.HAZARD_KINDS.includes('FLOOD'));

// isCapability
assert.ok(constants.isCapability('GROUND_TRANSPORT'));
assert.ok(!constants.isCapability('UNKNOWN_STRING'));

// isIncidentCategory
assert.ok(constants.isIncidentCategory('MEDICAL_TRANSPORT'));
assert.ok(!constants.isIncidentCategory('UNKNOWN_STRING'));

// PRIORITY_URGENCY
assert.strictEqual(constants.PRIORITY_URGENCY.P1, 'CRITICAL');
assert.strictEqual(constants.PRIORITY_URGENCY.P2, 'HIGH');
assert.strictEqual(constants.PRIORITY_URGENCY.P3, 'NORMAL');
assert.strictEqual(constants.PRIORITY_URGENCY.P4, 'INFO');

test('constants: all enums exported correctly', () => {
  const { INCIDENT_STATES, ASSIGNMENT_STATES, PRIORITIES, ALERT_CATEGORIES,
          ALERT_CONFIDENCE, ALERT_PUBLISHER_KINDS, ALERT_STATUSES,
          AVAILABILITY_STATES, SHELTER_KINDS, SHELTER_STATUSES,
          HAZARD_KINDS, HAZARD_SOURCE_KINDS } = constants;

  assert.ok(INCIDENT_STATES.length > 0);
  assert.ok(ASSIGNMENT_STATES.length > 0);
  assert.ok(PRIORITIES.length > 0);
  assert.ok(ALERT_CATEGORIES.length > 0);
  assert.ok(ALERT_CONFIDENCE.length > 0);
  assert.ok(ALERT_PUBLISHER_KINDS.length > 0);
  assert.ok(ALERT_STATUSES.length > 0);
  assert.ok(AVAILABILITY_STATES.length > 0);
  assert.ok(SHELTER_KINDS.length > 0);
  assert.ok(SHELTER_STATUSES.length > 0);
  assert.ok(HAZARD_KINDS.length > 0);
  assert.ok(HAZARD_SOURCE_KINDS.length > 0);
});

test('constants: incident categories enum', () => {
  const { INCIDENT_CATEGORIES, PRIORITIES } = constants;
  assert.ok(Array.isArray(INCIDENT_CATEGORIES));
  assert.ok(INCIDENT_CATEGORIES.length >= 7);
  // Verify known categories exist
  assert.ok(INCIDENT_CATEGORIES.includes('EMERGENCY_EVACUATION'));
  assert.ok(INCIDENT_CATEGORIES.includes('FLOOD_INFORMATION'));
  // Verify priorities array has 4 entries
  assert.strictEqual(PRIORITIES.length, 4);
  assert.strictEqual(PRIORITIES[0], 'P1');
  assert.strictEqual(PRIORITIES[3], 'P4');
});

test('constants: dispatch weights structure', () => {
  const { DISPATCH_WEIGHTS, SCORING_SCALE } = constants;
  // All weights should be positive numbers
  Object.values(DISPATCH_WEIGHTS).forEach(w => {
    assert.ok(typeof w === 'number' && w > 0, `Weight should be positive number: ${w}`);
  });
  // Distance scaling
  assert.strictEqual(SCORING_SCALE.DISTANCE_METERS, 20000);
  assert.strictEqual(SCORING_SCALE.POSITION_AGE_SECONDS, 600);
  assert.strictEqual(SCORING_SCALE.ACTIVE_ASSIGNMENTS, 3);
  assert.strictEqual(SCORING_SCALE.HAZARD_DISTANCE_METERS, 2000);
});

test('constants: duplicate submission guard', () => {
  const { DUPLICATE_WINDOW_MINUTES, DUPLICATE_RADIUS_METERS } = constants;
  assert.strictEqual(DUPLICATE_WINDOW_MINUTES, 10);
  assert.strictEqual(DUPLICATE_RADIUS_METERS, 50);
});

test('constants: capability expiry warning', () => {
  const { CAPABILITY_EXPIRY_WARNING_DAYS } = constants;
  assert.strictEqual(CAPABILITY_EXPIRY_WARNING_DAYS, 30);
});

console.log('All disaster-constants tests passed');

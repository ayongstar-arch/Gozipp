#!/usr/bin/env node
/**
 * Zero-dependency Go-Live production .env preflight checker for GOZIPP.
 * NEVER prints secret values — reports only PASS / FAIL and key lengths.
 *
 * Usage:
 *   node scripts/aws/preflight-go-live.mjs [path-to-env]
 */
import fs from 'node:fs';
import path from 'node:path';

const envPath = path.resolve(process.argv[2] || '.env');
if (!fs.existsSync(envPath)) {
  console.error(`FAIL  env file not found: ${envPath}`);
  process.exit(1);
}

const env = new Map();
const rawLines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
for (const line of rawLines) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) continue;
  const eq = trimmed.indexOf('=');
  if (eq <= 0) continue;
  const key = trimmed.slice(0, eq).trim();
  let val = trimmed.slice(eq + 1).trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1);
  } else {
    val = val.replace(/\s+#.*$/, '').trim();
  }
  env.set(key, val);
}

const PLACEHOLDER_RE = /(change[-_]?me|your[-_]|replace[-_]?me|example|placeholder|gozippadmin2026)/i;
let failures = 0;

function pass(label) {
  console.log(`  PASS  ${label}`);
}

function fail(label) {
  failures += 1;
  console.log(`  FAIL  ${label}`);
}

function requireExact(key, expected) {
  const val = (env.get(key) || '').trim();
  if (val === expected) pass(`${key}=${expected}`);
  else fail(`${key} must be '${expected}' (currently '${val || '<empty>'}')`);
}

function requireSecret(key, minLen) {
  const val = (env.get(key) || '').trim();
  if (!val) return fail(`${key} is missing`);
  if (PLACEHOLDER_RE.test(val)) return fail(`${key} contains placeholder text`);
  if (val.length < minLen) return fail(`${key} length ${val.length} < required ${minLen}`);
  pass(`${key} set (len=${val.length})`);
}

function requireNonEmpty(key) {
  const val = (env.get(key) || '').trim();
  if (!val) return fail(`${key} is missing`);
  if (PLACEHOLDER_RE.test(val)) return fail(`${key} contains placeholder text`);
  pass(`${key} set (len=${val.length})`);
}

function forbidTrue(key) {
  const val = (env.get(key) || '').trim().toLowerCase();
  if (val === 'true') fail(`${key} must NOT be 'true' in production`);
  else pass(`${key} disabled (${val || 'unset'})`);
}

console.log(`GOZIPP Production Preflight: ${path.basename(envPath)}`);

// Core mode & forbidden dev flags
requireExact('NODE_ENV', 'production');
forbidTrue('ALLOW_TEST_OTP');
forbidTrue('ALLOW_REGISTRATION_WITHOUT_OTP');
forbidTrue('MOCK_SMS');
forbidTrue('SEED_DEMO_DATA');

// Secrets & keys
requireSecret('JWT_SECRET', 64);
requireSecret('PIN_PEPPER', 32);
requireSecret('HOSPITAL_PII_KEY', 32);
requireNonEmpty('DB_PASSWORD');
requireNonEmpty('REDIS_PASSWORD');
requireNonEmpty('REDIS_URL');
requireSecret('WALLET_SECRET', 16);

// CORS
const origins = (env.get('ALLOWED_ORIGINS') || '').trim();
if (!origins) fail('ALLOWED_ORIGINS is missing');
else if (/localhost|127\.0\.0\.1|\*/i.test(origins)) fail('ALLOWED_ORIGINS contains localhost/wildcard');
else pass(`ALLOWED_ORIGINS configured (${origins.split(',').length} origin(s))`);

// Storage
const useInstanceRole = (env.get('AWS_USE_INSTANCE_ROLE') || '').trim().toLowerCase() === 'true';
const allowSingleBucket = (env.get('ALLOW_SINGLE_S3_BUCKET') || '').trim().toLowerCase() === 'true';
if (useInstanceRole) {
  pass('AWS_USE_INSTANCE_ROLE=true (using IAM Instance Role; static AWS keys not required)');
} else {
  requireNonEmpty('AWS_ACCESS_KEY_ID');
  requireNonEmpty('AWS_SECRET_ACCESS_KEY');
}
requireNonEmpty('AWS_REGION');
const pubBucket = (env.get('AWS_S3_BUCKET') || '').trim();
const privBucket = (env.get('AWS_S3_PRIVATE_BUCKET') || '').trim();
if (!pubBucket) fail('AWS_S3_BUCKET is missing');
else pass('AWS_S3_BUCKET set');
if (!privBucket) fail('AWS_S3_PRIVATE_BUCKET is missing');
else if (pubBucket && privBucket === pubBucket) {
  if (allowSingleBucket) {
    console.log(`  WARN  AWS_S3_PRIVATE_BUCKET shares single bucket '${privBucket}' (ALLOW_SINGLE_S3_BUCKET=true; keep bucket private & KYC under private/)`);
  } else {
    fail('AWS_S3_PRIVATE_BUCKET must differ from AWS_S3_BUCKET');
  }
} else pass('AWS_S3_PRIVATE_BUCKET set & distinct');

// TLS
requireNonEmpty('TLS_EMAIL');
requireNonEmpty('TLS_DOMAINS');

// OTP Provider
const otpProvider = (env.get('OTP_PROVIDER') || 'firebase').trim().toLowerCase();
if (otpProvider === 'firebase') {
  const inlineJson = (env.get('FIREBASE_SERVICE_ACCOUNT_JSON') || '').trim();
  const saPath = (env.get('FIREBASE_SERVICE_ACCOUNT_PATH') || '').trim();
  if (inlineJson || saPath) pass(`OTP_PROVIDER=firebase credentials configured`);
  else fail('OTP_PROVIDER=firebase requires FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_SERVICE_ACCOUNT_PATH');
} else if (otpProvider === 'thaibulksms') {
  requireNonEmpty('THAIBULKSMS_APP_KEY');
  requireNonEmpty('THAIBULKSMS_APP_SECRET');
  const rawBudget = (env.get('OTP_DAILY_SMS_BUDGET') || env.get('OTP_DAILY_BUDGET') || '').trim();
  const parsedBudget = parseInt(rawBudget, 10);
  if (Number.isFinite(parsedBudget) && parsedBudget > 0) {
    pass(`OTP daily SMS budget configured (${parsedBudget}/day)`);
  } else {
    console.log('  WARN  OTP_DAILY_SMS_BUDGET / OTP_DAILY_BUDGET not set (using default 3000/day)');
  }
  const hasSecret = Boolean((env.get('TURNSTILE_SECRET_KEY') || env.get('TURNSTILE_SECRET') || '').trim());
  const hasSiteKey = Boolean((env.get('NEXT_PUBLIC_TURNSTILE_SITE_KEY') || env.get('TURNSTILE_SITE_KEY') || '').trim());
  if (hasSecret && hasSiteKey) {
    pass('Cloudflare Turnstile anti-bot protection configured');
  } else if (hasSecret && !hasSiteKey) {
    fail('TURNSTILE_SECRET_KEY is set without NEXT_PUBLIC_TURNSTILE_SITE_KEY / TURNSTILE_SITE_KEY (browsers cannot render Turnstile)');
  } else if (!hasSecret && hasSiteKey) {
    console.log('  WARN  NEXT_PUBLIC_TURNSTILE_SITE_KEY is set without TURNSTILE_SECRET_KEY; server-side verification is off');
  } else {
    console.log('  WARN  Cloudflare Turnstile not yet enabled; recommended for ThaiBulkSMS anti-bot protection');
  }
} else {
  fail(`Unknown OTP_PROVIDER='${otpProvider}'`);
}

console.log('');
if (failures === 0) {
  console.log('Preflight PASSED (all required production keys verified).');
  process.exit(0);
}
console.log(`Preflight FAILED: ${failures} issue(s) found.`);
process.exit(1);

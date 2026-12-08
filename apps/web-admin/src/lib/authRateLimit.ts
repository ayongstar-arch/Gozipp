interface Bucket {
  count: number;
  resetAt: number;
}

const attemptsMap = new Map<string, Bucket>();

export function checkSlidingLimit(
  key: string,
  maxAttempts: number,
  windowMs: number,
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cur = attemptsMap.get(key);
  if (!cur || cur.resetAt <= now) {
    attemptsMap.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (cur.count >= maxAttempts) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((cur.resetAt - now) / 1000)) };
  }
  cur.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function isKeyLocked(key: string): { locked: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cur = attemptsMap.get(key);
  if (!cur || cur.resetAt <= now) {
    if (cur) attemptsMap.delete(key);
    return { locked: false, retryAfterSec: 0 };
  }
  return { locked: true, retryAfterSec: Math.max(1, Math.ceil((cur.resetAt - now) / 1000)) };
}

export function recordFailedAttempt(key: string, maxAttempts: number, lockWindowMs: number): boolean {
  const failKey = `${key}:fail`;
  const lockKey = `${key}:lock`;
  const now = Date.now();
  const cur = attemptsMap.get(failKey);
  const count = !cur || cur.resetAt <= now ? 1 : cur.count + 1;
  attemptsMap.set(failKey, { count, resetAt: now + lockWindowMs });
  if (count >= maxAttempts) {
    attemptsMap.set(lockKey, { count, resetAt: now + lockWindowMs });
    attemptsMap.delete(failKey);
    return true;
  }
  return false;
}

export function clearFailedAttempts(key: string): void {
  attemptsMap.delete(`${key}:fail`);
  attemptsMap.delete(`${key}:lock`);
}

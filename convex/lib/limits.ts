import { HOUR, MINUTE, RateLimiter, SECOND } from '@convex-dev/rate-limiter';
import { ConvexError } from 'convex/values';
import { components } from '../_generated/api';
import type { ActionCtx, MutationCtx } from '../_generated/server';

/**
 * How often one account may do what costs something outside the database:
 * requests to other servers, pushes and emails to other people, stored files.
 * `capacity` is the burst a person can use at once; `rate` is how it refills.
 * Sized so nobody using the app meets one.
 *
 * Pushes have their own limits (lib/notifyRate.ts), as do account emails
 * (emailThrottle.ts) and wrong passwords (signInThrottle.ts).
 */
const limiter = new RateLimiter(components.rateLimiter, {
  /** Per uptime check, not per account. */
  checkNow: { kind: 'token bucket', rate: 1, period: 30 * SECOND },
  /** The add form tries the address each time typing pauses. */
  testUrl: { kind: 'token bucket', rate: 120, period: HOUR, capacity: 20 },
  runAction: { kind: 'token bucket', rate: 30, period: MINUTE },
  testPush: { kind: 'token bucket', rate: 60, period: HOUR, capacity: 10 },
  testForwarder: { kind: 'token bucket', rate: 60, period: HOUR, capacity: 10 },
  saveStatusPage: { kind: 'token bucket', rate: 120, period: HOUR, capacity: 30 },
  createApp: { kind: 'token bucket', rate: 30, period: HOUR },
  uploadLogo: { kind: 'token bucket', rate: 20, period: HOUR },
  addDevice: { kind: 'token bucket', rate: 20, period: HOUR },
  invite: { kind: 'token bucket', rate: 20, period: HOUR },
  /** Per person invited, across everyone inviting them. */
  invitePush: { kind: 'token bucket', rate: 3, period: HOUR },
  revokeApple: { kind: 'token bucket', rate: 10, period: HOUR },
});

type LimitName = keyof NonNullable<typeof limiter.limits>;

/** Counts one use and says whether it's allowed. */
export async function withinLimit(ctx: MutationCtx | ActionCtx, name: LimitName, key?: string): Promise<boolean> {
  return (await limiter.limit(ctx, name, { key })).ok;
}

/** Counts one use, or throws RATE_LIMITED with when to try again. Call it after the permission checks. */
export async function requireWithinLimit(ctx: MutationCtx | ActionCtx, name: LimitName, key: string): Promise<void> {
  const { ok, retryAfter } = await limiter.limit(ctx, name, { key });
  if (ok) return;
  const retryAfterSec = Math.max(1, Math.ceil((retryAfter ?? 0) / 1000));
  throw new ConvexError({ code: 'RATE_LIMITED', message: `Too soon. Try again in ${wait(retryAfterSec)}.`, retryAfterSec });
}

function wait(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

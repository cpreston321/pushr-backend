import type { QueryCtx } from '../_generated/server';

/**
 * Who an account is to pushr: someone building with it, or someone a developer
 * invited to get their app's pushes. pushr's own nudges and upsells are for the
 * first; the second only receives, and gets left alone.
 */

const MAX_OWNED = 100;

/**
 * Has a sender of their own ever delivered a push from outside the app: a
 * request to /notify or a hook, or a monitor watching? Test pushes and the
 * onboarding sample don't count.
 */
export async function ownsSenderInUse(ctx: QueryCtx, userId: string): Promise<boolean> {
  const apps = (
    await ctx.db
      .query('sourceApps')
      .withIndex('by_owner', (q) => q.eq('ownerId', userId))
      .take(MAX_OWNED)
  ).filter((a) => !a.system && !a.revokedAt);
  for (const app of apps) {
    const delivered = await ctx.db
      .query('requestLog')
      .withIndex('by_sourceApp_and_at', (q) => q.eq('sourceAppId', app._id))
      .filter((q) => q.eq(q.field('outcome'), 'delivered'))
      .first();
    if (delivered) return true;
    const watched =
      (await ctx.db.query('heartbeats').withIndex('by_sourceApp_and_name', (q) => q.eq('sourceAppId', app._id)).first()) ??
      (await ctx.db.query('uptimeChecks').withIndex('by_sourceApp_and_name', (q) => q.eq('sourceAppId', app._id)).first());
    if (watched) return true;
  }
  return false;
}

/** In on at least one sender someone else owns. */
export async function receivesShared(ctx: QueryCtx, userId: string): Promise<boolean> {
  const memberships = await ctx.db
    .query('sourceAppMembers')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .take(20);
  return memberships.some((m) => m.acceptedAt);
}

/** Invited to someone's sender, with nothing of their own in use: they came for the pushes, not to build. */
export async function onlyReceives(ctx: QueryCtx, userId: string): Promise<boolean> {
  return (await receivesShared(ctx, userId)) && !(await ownsSenderInUse(ctx, userId));
}

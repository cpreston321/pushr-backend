import type { Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';

/** Most people's mutes read for one app; plans cap members well below it. */
const MAX_PER_APP = 500;

/** People who muted an app for themselves and still have it muted. */
export async function mutedPeople(ctx: QueryCtx | MutationCtx, sourceAppId: Id<'sourceApps'>, now: number): Promise<Set<string>> {
  const rows = await ctx.db
    .query('sourceAppMutes')
    .withIndex('by_app_user', (q) => q.eq('sourceAppId', sourceAppId))
    .take(MAX_PER_APP);
  return new Set(rows.filter((m) => m.until > now).map((m) => m.userId));
}

export async function myMute(ctx: QueryCtx | MutationCtx, sourceAppId: Id<'sourceApps'>, userId: string) {
  return await ctx.db
    .query('sourceAppMutes')
    .withIndex('by_app_user', (q) => q.eq('sourceAppId', sourceAppId).eq('userId', userId))
    .unique();
}

/** Call when someone leaves an app or is removed, so joining again starts unmuted. */
export async function forgetMute(ctx: MutationCtx, sourceAppId: Id<'sourceApps'>, userId: string): Promise<void> {
  const row = await myMute(ctx, sourceAppId, userId);
  if (row) await ctx.db.delete(row._id);
}

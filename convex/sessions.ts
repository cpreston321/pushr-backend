import { ConvexError, v } from 'convex/values';
import { components } from './_generated/api';
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { describeSession } from './lib/sessionLabel';

/**
 * Where you're signed in, from Better Auth's session rows. Here rather than
 * Better Auth's /list-sessions, which hands every session's token to the
 * client. Signing one out deletes its row: that device's next check fails,
 * and its Convex token, which can't be revoked, runs out within 15 minutes.
 */

type SessionRow = {
  _id: string;
  userId: string;
  expiresAt: number;
  createdAt: number;
  updatedAt: number;
  userAgent?: string | null;
  deviceName?: string | null;
};

async function me(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return { userId: identity.subject, sessionId: typeof identity.sessionId === 'string' ? identity.sessionId : null };
}

async function sessionsOf(ctx: QueryCtx | MutationCtx, userId: string): Promise<SessionRow[]> {
  const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
    model: 'session',
    where: [{ field: 'userId', value: userId }],
    paginationOpts: { cursor: null, numItems: 200 }
  });
  const now = Date.now();
  return (result.page as SessionRow[]).filter((s) => s.expiresAt > now);
}

const sessionView = v.object({
  id: v.string(),
  name: v.string(),
  via: v.string(),
  kind: v.union(v.literal('phone'), v.literal('tablet'), v.literal('computer')),
  current: v.boolean(),
  signedInAt: v.number(),
  lastActiveAt: v.number()
});

/** The current session first, then the most recently active. */
export const list = query({
  args: {},
  returns: v.array(sessionView),
  handler: async (ctx) => {
    const who = await me(ctx);
    if (!who) return [];
    return (await sessionsOf(ctx, who.userId))
      .map((s) => ({
        id: String(s._id),
        ...describeSession(s),
        current: String(s._id) === who.sessionId,
        signedInAt: s.createdAt,
        lastActiveAt: Math.max(s.updatedAt, s.createdAt)
      }))
      .sort((a, b) => Number(b.current) - Number(a.current) || b.lastActiveAt - a.lastActiveAt);
  }
});

export const revoke = mutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const who = await me(ctx);
    if (!who) throw new ConvexError('Not authenticated');
    if (id === who.sessionId) throw new ConvexError({ code: 'CURRENT_SESSION', message: 'Use Sign out for this device.' });
    const mine = (await sessionsOf(ctx, who.userId)).some((s) => String(s._id) === id);
    if (!mine) return null;
    await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
      input: { model: 'session', where: [{ field: '_id', value: id }] }
    });
    return null;
  }
});

/** Every session but this one. Returns how many were signed out. */
export const revokeOthers = mutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const who = await me(ctx);
    if (!who) throw new ConvexError('Not authenticated');
    const others = (await sessionsOf(ctx, who.userId)).filter((s) => String(s._id) !== who.sessionId);
    await Promise.all(
      others.map((s) =>
        ctx.runMutation(components.betterAuth.adapter.deleteOne, {
          input: { model: 'session', where: [{ field: '_id', value: String(s._id) }] }
        })
      )
    );
    return others.length;
  }
});

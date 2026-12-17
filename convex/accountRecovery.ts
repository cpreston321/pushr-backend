import { ConvexError, v } from 'convex/values';
import { components } from './_generated/api';
import { internalMutation, type MutationCtx } from './_generated/server';
import { queueEmail } from './lib/accountMail';
import { backupCodeUsedEmail, codesLockedEmail, signInAddedEmail, twoFactorOffEmail } from './lib/email';
import { oncePerHour } from './emailThrottle';

/** How long a confirmed password (or Apple, when deleting) counts as recent. */
export const STEP_UP_MS = 10 * 60 * 1000;

async function tellOwner(ctx: MutationCtx, email: string, how: 'settings' | 'support') {
  await queueEmail(ctx, twoFactorOffEmail(email, how));
}

/** After someone turns two-step verification off in Settings, so it can't happen unnoticed. */
export const twoFactorTurnedOff = internalMutation({
  args: { email: v.string() },
  returns: v.null(),
  handler: async (ctx, { email }) => {
    await tellOwner(ctx, email, 'settings');
    return null;
  }
});

/** After a backup code signs someone in: who should know it was used, and how few are left. */
export const backupCodeUsed = internalMutation({
  args: { email: v.string(), left: v.number() },
  returns: v.null(),
  handler: async (ctx, { email, left }) => {
    await queueEmail(ctx, backupCodeUsedEmail(email, left));
    return null;
  }
});

/** An Apple or Google sign-in was linked to the account: the owner should know a new way in exists. */
export const signInMethodAdded = internalMutation({
  args: { email: v.string(), provider: v.string() },
  returns: v.null(),
  handler: async (ctx, { email, provider }) => {
    await queueEmail(ctx, signInAddedEmail(email, provider));
    return null;
  }
});

/** Code entry locked after repeated wrong codes. Sent once an hour however many attempts follow. */
export const codesLocked = internalMutation({
  args: { email: v.string() },
  returns: v.null(),
  handler: async (ctx, { email }) => {
    if (await oncePerHour(ctx, `codes-locked:${email.trim().toLowerCase()}`)) await queueEmail(ctx, codesLockedEmail(email));
    return null;
  }
});

/** The signed-in person just proved it's them; see STEP_UP_MS. */
export const recordStepUp = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const existing = await ctx.db
      .query('stepUps')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .unique();
    if (existing) await ctx.db.patch(existing._id, { at: Date.now() });
    else await ctx.db.insert('stepUps', { userId, at: Date.now() });
    return null;
  }
});

/**
 * Whether the account confirmed it's them within STEP_UP_MS: a password
 * check, Apple's confirmation, or a fresh sign-in (which is how apps before
 * 1.3 and the Google path confirm).
 */
export async function recentlyConfirmed(ctx: MutationCtx, userId: string): Promise<boolean> {
  const since = Date.now() - STEP_UP_MS;
  const stepUp = await ctx.db
    .query('stepUps')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .unique();
  if (stepUp && stepUp.at >= since) return true;
  const sessions = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
    model: 'session',
    where: [{ field: 'userId', value: userId }],
    paginationOpts: { cursor: null, numItems: 200 }
  })) as { page: { createdAt: number }[] };
  return sessions.page.some((s) => Number(s.createdAt) >= since);
}

/**
 * Support, for someone who lost both their authenticator and their backup
 * codes: turns two-step verification off so their password alone signs in.
 * Only after confirming it's them, e.g. a reply from the account's address.
 *
 *   bunx convex run accountRecovery:removeTwoFactor '{"email":"…"}'
 */
export const removeTwoFactor = internalMutation({
  args: { email: v.string() },
  returns: v.object({ email: v.string(), wasOn: v.boolean() }),
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'user',
      where: [{ field: 'email', value: email }]
    });
    if (!user) throw new ConvexError(`No account for ${email}.`);
    const userId = String(user._id);
    await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
      input: { model: 'twoFactor', where: [{ field: 'userId', value: userId }] },
      paginationOpts: { cursor: null, numItems: 100 }
    });
    const wasOn = user.twoFactorEnabled === true;
    if (wasOn) {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: 'user',
          where: [{ field: '_id', value: userId }],
          update: { twoFactorEnabled: false, updatedAt: Date.now() }
        }
      });
      await tellOwner(ctx, email, 'support');
    }
    return { email, wasOn };
  }
});

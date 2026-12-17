import { v } from 'convex/values';
import { internalMutation } from './_generated/server';

const HOUR = 60 * 60 * 1000;

/**
 * Per kind (lib/email.ts kindOf): per recipient, enough for a retry or two
 * and too few to flood an inbox; across everyone, a cap on what an abuser can
 * cost in Resend sends. Security notices have their own budget, so resets or
 * invites aimed at an address can't use up what tells its owner the account
 * changed.
 */
const LIMITS = {
  alert: { perAddress: 10, global: 1000 },
  recovery: { perAddress: 3, global: 300 },
  other: { perAddress: 3, global: 300 }
} as const;

/**
 * One key per mailbox: `name+tag@` and, at Gmail, dotted spellings all reach
 * the same inbox, so they share its allowance.
 */
export function mailboxKey(email: string): string {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at <= 0) return address;
  let local = address.slice(0, at).split('+')[0];
  const domain = address.slice(at + 1);
  if (domain === 'gmail.com' || domain === 'googlemail.com') local = local.replace(/\./g, '');
  return `${local}@${domain === 'googlemail.com' ? 'gmail.com' : domain}`;
}

/**
 * Reserves a send for an account email (verification, password reset, a
 * security notice). Better Auth sends some of these to any address typed at
 * sign-up or reset, so without a cap anyone could email-bomb a stranger
 * through pushr.
 */
export const take = internalMutation({
  args: {
    email: v.string(),
    kind: v.optional(v.union(v.literal('alert'), v.literal('recovery'), v.literal('other')))
  },
  returns: v.boolean(),
  handler: async (ctx, { email, kind = 'other' }) => {
    const now = Date.now();
    const suppressed = await ctx.db
      .query('emailSuppressions')
      .withIndex('by_address', (q) => q.eq('address', mailboxKey(email)))
      .unique();
    if (suppressed && (suppressed.reason === 'bounced' || kind === 'other')) return false;
    const limits = LIMITS[kind];
    const addressKey = `${kind}:to:${mailboxKey(email)}`;
    const globalKey = `${kind}:all`;
    const recent = (key: string, limit: number) =>
      ctx.db
        .query('emailSends')
        .withIndex('by_key_sent', (q) => q.eq('key', key).gt('sentAt', now - HOUR))
        .take(limit);
    if ((await recent(addressKey, limits.perAddress)).length >= limits.perAddress) return false;
    if ((await recent(globalKey, limits.global)).length >= limits.global) return false;
    await ctx.db.insert('emailSends', { key: addressKey, sentAt: now });
    await ctx.db.insert('emailSends', { key: globalKey, sentAt: now });
    return true;
  }
});

/** At most one send an hour under `key`, for notices a burst of events would otherwise repeat. */
export async function oncePerHour(
  ctx: { db: import('./_generated/server').MutationCtx['db'] },
  key: string
): Promise<boolean> {
  const now = Date.now();
  const recent = await ctx.db
    .query('emailSends')
    .withIndex('by_key_sent', (q) => q.eq('key', key).gt('sentAt', now - HOUR))
    .first();
  if (recent) return false;
  await ctx.db.insert('emailSends', { key, sentAt: now });
  return true;
}

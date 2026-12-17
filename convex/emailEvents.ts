import { vOnEmailEventArgs } from '@convex-dev/resend';
import { components } from './_generated/api';
import { internalMutation, internalQuery } from './_generated/server';
import { v } from 'convex/values';
import { mailboxKey } from './emailThrottle';

const WEEK = 7 * 24 * 60 * 60 * 1000;

/**
 * Resend's delivery events. A bounce means the address can't take mail, so
 * nothing more is sent to it; a spam complaint means its owner doesn't want
 * ours, so only security notices and recovery mail still go (emailThrottle.ts).
 */
export const onEvent = internalMutation({
  args: vOnEmailEventArgs,
  handler: async (ctx, { event }) => {
    if (event.type !== 'email.bounced' && event.type !== 'email.complained') return;
    const reason = event.type === 'email.bounced' ? 'bounced' : 'complained';
    const recipients = Array.isArray(event.data.to) ? event.data.to : [event.data.to];
    for (const to of recipients) {
      const address = mailboxKey(to);
      const existing = await ctx.db
        .query('emailSuppressions')
        .withIndex('by_address', (q) => q.eq('address', address))
        .unique();
      if (!existing) await ctx.db.insert('emailSuppressions', { address, reason, at: Date.now() });
      else if (reason === 'bounced' && existing.reason !== 'bounced') await ctx.db.patch(existing._id, { reason, at: Date.now() });
    }
  }
});

/** Daily: the component keeps every email it sent until told otherwise. */
export const cleanup = internalMutation({
  args: {},
  handler: async (ctx) => {
    await ctx.scheduler.runAfter(0, components.resend.lib.cleanupOldEmails, { olderThan: WEEK });
    await ctx.scheduler.runAfter(0, components.resend.lib.cleanupAbandonedEmails, { olderThan: 4 * WEEK });
  }
});

/** Whether an address bounced: every sender checks this, including the ones outside emailThrottle. */
export const bounced = internalQuery({
  args: { to: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { to }) => {
    const row = await ctx.db
      .query('emailSuppressions')
      .withIndex('by_address', (q) => q.eq('address', mailboxKey(to)))
      .unique();
    return row?.reason === 'bounced';
  }
});

import { v } from 'convex/values';
import { internalQuery, mutation, query, type QueryCtx } from './_generated/server';
import { requireAuth } from './lib/auth';
import { CLEAR_READ } from './lib/clearRead';
import { clearReadChoice } from './schema';
import { NOTICES, type Notice } from './lib/pushrSender';

/**
 * Canonical priority bucket for a Gotify-scale (1–10) number.
 * <=4 is low, 5–6 is normal, >=7 is high. Matches the http.ts normalization
 * (low→3, normal→5, high→8).
 */
export function bucketFor(priority: number | undefined): 'low' | 'normal' | 'high' {
  if (priority === undefined) return 'normal';
  if (priority >= 7) return 'high';
  if (priority <= 4) return 'low';
  return 'normal';
}

type SoundValue = string | null;

const DEFAULT_SOUND: SoundValue = 'default';

function resolve(stored: SoundValue | undefined): SoundValue {
  return stored === undefined ? DEFAULT_SOUND : stored;
}

const soundValidator = v.union(v.null(), v.string());

export const getMine = query({
  args: {},
  handler: async (ctx) => {
    const ownerId = await requireAuth(ctx);
    const row = await ctx.db
      .query('userPrefs')
      .withIndex('by_owner', (q) => q.eq('ownerId', ownerId))
      .unique();
    const clearRead = row?.clearRead ?? null;
    let historyDays = Infinity;
    const off = new Set(row?.noticesOff ?? []);
    const on = (key: NoticeKey) => !off.has(NOTICE_KEYS[key]);
    // Null for a kind this server never sends: only quiet senders exist self-hosted.
    const notices: Record<NoticeKey, boolean | null> = {
      quietSenders: on('quietSenders'),
      usageNear: null,
      usageReached: null,
      recap: null,
      gettingStarted: null,
      firstWeek: null
    };
    return {
      /** pushr's own notices (lib/pushrSender), each on unless turned off. */
      notices,
      soundLow: resolve(row?.soundLow),
      soundNormal: resolve(row?.soundNormal),
      soundHigh: resolve(row?.soundHigh),
      clearRead,
      /** The waits worth offering: their history ends before a longer one would. */
      clearReadChoices: CLEAR_READ.filter((c) => c === 'smart' || c < historyDays || c === clearRead)
    };
  }
});

export const update = mutation({
  args: {
    soundLow: v.optional(soundValidator),
    soundNormal: v.optional(soundValidator),
    soundHigh: v.optional(soundValidator),
    clearRead: v.optional(v.union(v.null(), clearReadChoice)),
    notices: v.optional(
      v.object({
        quietSenders: v.optional(v.boolean()),
        usageNear: v.optional(v.boolean()),
        usageReached: v.optional(v.boolean()),
        recap: v.optional(v.boolean()),
        gettingStarted: v.optional(v.boolean()),
        firstWeek: v.optional(v.boolean())
      })
    )
  },
  handler: async (ctx, args) => {
    const ownerId = await requireAuth(ctx);
    const existing = await ctx.db
      .query('userPrefs')
      .withIndex('by_owner', (q) => q.eq('ownerId', ownerId))
      .unique();
    const merged = {
      soundLow: args.soundLow !== undefined ? args.soundLow : existing?.soundLow,
      soundNormal: args.soundNormal !== undefined ? args.soundNormal : existing?.soundNormal,
      soundHigh: args.soundHigh !== undefined ? args.soundHigh : existing?.soundHigh,
      clearRead:
        args.clearRead !== undefined ? (args.clearRead ?? undefined) : existing?.clearRead,
      noticesOff: args.notices ? noticesOff(existing?.noticesOff, args.notices) : existing?.noticesOff
    };
    if (existing) {
      await ctx.db.patch(existing._id, merged);
    } else {
      await ctx.db.insert('userPrefs', { ownerId, ...merged });
    }
  }
});

/** Internal: the Expo `sound` value to send for a given priority + owner. */
export const soundForDelivery = internalQuery({
  args: { ownerId: v.string(), priority: v.optional(v.number()) },
  handler: (ctx, args) => soundFor(ctx, args.ownerId, args.priority)
});

export async function soundFor(ctx: QueryCtx, ownerId: string, priority: number | undefined) {
  const row = await ctx.db
    .query('userPrefs')
    .withIndex('by_owner', (q) => q.eq('ownerId', ownerId))
    .unique();
  const bucket = bucketFor(priority);
  const stored = bucket === 'low' ? row?.soundLow : bucket === 'high' ? row?.soundHigh : row?.soundNormal;
  return { bucket, sound: resolve(stored) };
}

/** Settings' name for each notice, and the kind lib/pushrSender stores. */
const NOTICE_KEYS = {
  quietSenders: 'quiet-senders',
  usageNear: 'usage-near',
  usageReached: 'usage-reached',
  recap: 'recap',
  gettingStarted: 'getting-started',
  firstWeek: 'first-week'
} as const satisfies Record<string, Notice>;
type NoticeKey = keyof typeof NOTICE_KEYS;

function noticesOff(current: string[] | undefined, change: Partial<Record<NoticeKey, boolean>>): string[] {
  const off = new Set((current ?? []).filter((n) => (NOTICES as readonly string[]).includes(n)));
  for (const [key, on] of Object.entries(change) as [NoticeKey, boolean | undefined][]) {
    if (on === undefined) continue;
    if (on) off.delete(NOTICE_KEYS[key]);
    else off.add(NOTICE_KEYS[key]);
  }
  return [...off];
}

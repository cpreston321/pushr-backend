import { ConvexError } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';

export const NOTIFY_RATE_LIMIT = 120;
const WINDOW_MS = 60_000;
/**
 * A single counter row serialized every push from an app: a burst of 100 at
 * once conflicted on it until some failed with a 500. Each push now touches
 * one shard and reads the others only when its own is full, so the limit
 * stays exact.
 */
export const NOTIFY_RATE_SHARDS = 16;

function shardCap(shard: number): number {
  const base = Math.floor(NOTIFY_RATE_LIMIT / NOTIFY_RATE_SHARDS);
  return base + (shard < NOTIFY_RATE_LIMIT % NOTIFY_RATE_SHARDS ? 1 : 0);
}

/**
 * Counts one push against the source app's fixed one-minute window and throws
 * RATE_LIMITED past the limit. At most NOTIFY_RATE_SHARDS rows per app, reset
 * when the minute turns.
 */
export async function chargeNotifyRate(ctx: MutationCtx, app: Doc<'sourceApps'>, now: number): Promise<void> {
  const windowStart = now - (now % WINDOW_MS);
  const first = Math.floor(Math.random() * NOTIFY_RATE_SHARDS);
  for (let i = 0; i < NOTIFY_RATE_SHARDS; i++) {
    const shard = (first + i) % NOTIFY_RATE_SHARDS;
    const row = await ctx.db
      .query('notifyRate')
      .withIndex('by_sourceApp_shard', (q) => q.eq('sourceAppId', app._id).eq('shard', shard))
      .unique();
    if (!row) {
      await ctx.db.insert('notifyRate', { sourceAppId: app._id, shard, windowStart, count: 1 });
      return;
    }
    if (row.windowStart !== windowStart) {
      await ctx.db.patch(row._id, { windowStart, count: 1 });
      return;
    }
    if (row.count < shardCap(shard)) {
      await ctx.db.patch(row._id, { count: row.count + 1 });
      return;
    }
  }
  throw new ConvexError({
    code: 'RATE_LIMITED',
    message: `Too many pushes from this sender: the limit is ${NOTIFY_RATE_LIMIT} per minute.`,
    retryAfterSec: Math.max(1, Math.ceil((windowStart + WINDOW_MS - now) / 1000))
  });
}

import type { MutationCtx, QueryCtx } from '../_generated/server';

/**
 * The ledger of messages pushr sends on its own initiative. Each caller owns
 * its kinds and its spacing; this only answers "was this sent?" and "when was
 * one of these last sent?", and records a send.
 */

export async function nudgeSent(ctx: QueryCtx, ownerId: string, kind: string, key: string): Promise<boolean> {
  const row = await ctx.db
    .query('nudges')
    .withIndex('by_owner_kind_key', (q) => q.eq('ownerId', ownerId).eq('kind', kind).eq('key', key))
    .first();
  return row !== null;
}

/** When any of `kinds` was last sent to this account, or null. */
export async function lastNudgeAt(ctx: QueryCtx, ownerId: string, kinds: string[]): Promise<number | null> {
  let last: number | null = null;
  for (const kind of kinds) {
    const row = await ctx.db
      .query('nudges')
      .withIndex('by_owner_kind_at', (q) => q.eq('ownerId', ownerId).eq('kind', kind))
      .order('desc')
      .first();
    if (row && (last === null || row.at > last)) last = row.at;
  }
  return last;
}

export async function recordNudge(ctx: MutationCtx, ownerId: string, kind: string, key: string, at = Date.now()) {
  await ctx.db.insert('nudges', { ownerId, kind, key, at });
}

/** Account deletion. */
export async function forgetNudges(ctx: MutationCtx, ownerId: string) {
  const rows = await ctx.db
    .query('nudges')
    .withIndex('by_owner_kind_key', (q) => q.eq('ownerId', ownerId))
    .take(1000);
  for (const r of rows) await ctx.db.delete(r._id);
}

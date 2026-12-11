import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Every time zone is a whole number of these from UTC, so a count can be put in anyone's day and hour. */
const SLOT_MS = 15 * 60 * 1000;
/** The longest any total looks back is 30 days. */
export const DELETED_PUSHES_KEEP_MS = 35 * DAY_MS;

const dayOf = (at: number) => Math.floor(at / DAY_MS) * DAY_MS;

/** Counts a push that's about to be deleted, so totals don't drop with it. Keeps nothing it said. */
export async function countDeleted(ctx: MutationCtx, n: Doc<'notifications'>): Promise<void> {
  if (n.pending || n.createdAt < Date.now() - DELETED_PUSHES_KEEP_MS) return;
  const day = dayOf(n.createdAt);
  const slot = String(Math.floor((n.createdAt - day) / SLOT_MS));
  const row = await ctx.db
    .query('deletedPushes')
    .withIndex('by_sourceAppId_and_day', (q) => q.eq('sourceAppId', n.sourceAppId).eq('day', day))
    .unique();
  const plus = (counts: Record<string, number> | undefined, key: string | undefined) =>
    key === undefined ? (counts ?? {}) : { ...counts, [key]: (counts?.[key] ?? 0) + 1 };
  const next = {
    count: (row?.count ?? 0) + 1,
    slots: plus(row?.slots, slot),
    providers: plus(row?.providers, n.webhookProvider),
    attempted: (row?.attempted ?? 0) + n.attemptedDeviceCount,
    arrived: (row?.arrived ?? 0) + n.successDeviceCount,
    alarms: (row?.alarms ?? 0) + (n.ack ? 1 : 0),
    acknowledged: (row?.acknowledged ?? 0) + (n.ack && n.acknowledgedAt ? 1 : 0),
    lastAt: Math.max(row?.lastAt ?? 0, n.createdAt)
  };
  if (row) await ctx.db.patch(row._id, next);
  else
    await ctx.db.insert('deletedPushes', {
      ownerId: n.ownerId,
      sourceAppId: n.sourceAppId,
      day,
      ...next
    });
}

/** An app's deleted pushes since `since`, one row per UTC day. */
export const deletedSince = (ctx: QueryCtx, sourceAppId: Id<'sourceApps'>, since: number) =>
  ctx.db
    .query('deletedPushes')
    .withIndex('by_sourceAppId_and_day', (q) =>
      q.eq('sourceAppId', sourceAppId).gte('day', dayOf(since))
    )
    .take(40);

/** When they arrived, to the quarter hour, leaving out any before `since`. */
export function arrivals(rows: Doc<'deletedPushes'>[], since: number) {
  return rows.flatMap((row) =>
    Object.entries(row.slots)
      .map(([slot, count]) => ({ at: row.day + Number(slot) * SLOT_MS, count }))
      .filter(({ at }) => at + SLOT_MS > since)
  );
}

export const countIn = (slots: { at: number; count: number }[], from = 0, to = Infinity) =>
  slots.reduce((sum, s) => (s.at + SLOT_MS > from && s.at < to ? sum + s.count : sum), 0);

export const sumOf = (
  rows: Doc<'deletedPushes'>[],
  key: 'attempted' | 'arrived' | 'alarms' | 'acknowledged'
) => rows.reduce((sum, row) => sum + row[key], 0);

/** Adds their webhook providers to a tally of the pushes still here. */
export function addProviders(tally: Map<string, number>, rows: Doc<'deletedPushes'>[]) {
  for (const row of rows)
    for (const [provider, count] of Object.entries(row.providers))
      tally.set(provider, (tally.get(provider) ?? 0) + count);
}

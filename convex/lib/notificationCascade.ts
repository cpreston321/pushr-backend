import type { MutationCtx } from '../_generated/server';
import type { Id } from '../_generated/dataModel';
import { countDeleted } from './deletedPushes';

/**
 * Delete a notification with its per-device delivery rows, action events and members' hides,
 * leaving it in its app's totals.
 * Direct deletes need this: the daily cleanup cron is the only other code
 * path that knows to chase the children.
 */
export async function deleteNotificationCascade(ctx: MutationCtx, id: Id<'notifications'>) {
  const deliveries = await ctx.db
    .query('deliveries')
    .withIndex('by_notification', (q) => q.eq('notificationId', id))
    .collect();
  for (const d of deliveries) await ctx.db.delete(d._id);
  const events = await ctx.db
    .query('actionEvents')
    .withIndex('by_notification', (q) => q.eq('notificationId', id))
    .collect();
  for (const e of events) await ctx.db.delete(e._id);
  const hides = await ctx.db
    .query('hiddenNotifications')
    .withIndex('by_notification', (q) => q.eq('notificationId', id))
    .collect();
  for (const h of hides) await ctx.db.delete(h._id);
  const n = await ctx.db.get(id);
  if (n) await countDeleted(ctx, n);
  await ctx.db.delete(id);
}

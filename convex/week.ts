import { v } from 'convex/values';
import { query } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import { requireAuth } from './lib/auth';
import { listAccessibleSourceApps } from './lib/sharing';
import { arrivals, deletedSince } from './lib/deletedPushes';
import { localDays, localTime } from './lib/localTime';
import { senderLogoUrl } from './lib/pushrSender';

const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS = 7;
/** Pushes read across every app; past it the counts are floors (`more`). */
const READ_BUDGET = 2000;
const HIDDEN_MAX = 1000;
const TOP_APPS = 4;

/**
 * The last seven days of everything the caller was sent, today included, by
 * the clock of the phone asking. Reads up to 2,000 rows, so the app fetches it
 * now and then instead of subscribing.
 */
export const mine = query({
  args: { timeZone: v.optional(v.string()) },
  handler: async (ctx, { timeZone }) => {
    const userId = await requireAuth(ctx);
    const now = Date.now();
    const accessible = await listAccessibleSourceApps(ctx, userId);
    const perApp = Math.max(1, Math.floor(READ_BUDGET / Math.max(1, accessible.length)));
    const hidden = accessible.some((a) => a.role === 'viewer')
      ? new Set(
          (
            await ctx.db
              .query('hiddenNotifications')
              .withIndex('by_user_notification', (q) => q.eq('userId', userId))
              .order('desc')
              .take(HIDDEN_MAX)
          ).map((h) => h.notificationId)
        )
      : null;

    const days = localDays(now, DAYS, timeZone);
    const daily: number[] = Array(DAYS).fill(0);
    const hours: number[] = Array(24).fill(0);
    const apps: { app: Doc<'sourceApps'>; count: number }[] = [];
    let more = false;

    for (const { app, role, clearedBefore } of accessible) {
      const since = Math.max(now - DAYS * DAY_MS, role === 'viewer' ? (clearedBefore ?? 0) : 0);
      const rows = await ctx.db
        .query('notifications')
        .withIndex('by_sourceApp_created', (q) =>
          q.eq('sourceAppId', app._id).gt('createdAt', since).lte('createdAt', now)
        )
        .order('desc')
        .take(perApp);
      if (rows.length === perApp) more = true;
      let count = 0;
      for (const n of rows) {
        if (n.pending || (role === 'viewer' && hidden?.has(n._id))) continue;
        const at = localTime(n.createdAt, timeZone);
        const day = days.indexOf(at.day);
        if (day === -1) continue;
        daily[day] += 1;
        hours[at.hour] += 1;
        count += 1;
      }
      for (const gone of arrivals(await deletedSince(ctx, app._id, since), since)) {
        const at = localTime(gone.at, timeZone);
        const day = days.indexOf(at.day);
        if (day === -1) continue;
        daily[day] += gone.count;
        hours[at.hour] += gone.count;
        count += gone.count;
      }
      if (count > 0) apps.push({ app, count });
    }

    const top = apps.toSorted((a, b) => b.count - a.count).slice(0, TOP_APPS);
    return {
      days,
      daily,
      hours,
      pushes: daily.reduce((a, b) => a + b, 0),
      more,
      appCount: apps.length,
      topApps: await Promise.all(
        top.map(async ({ app, count }) => ({
          id: app._id,
          name: app.name,
          count,
          logoUrl: await senderLogoUrl(ctx, app)
        }))
      )
    };
  }
});

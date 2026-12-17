import { v, ConvexError } from 'convex/values';
import { query, mutation, internalMutation, type MutationCtx, type QueryCtx } from './_generated/server';
import { internal } from './_generated/api';
import { requireAuth } from './lib/auth';
import { addProviders, arrivals, countIn, deletedSince, sumOf } from './lib/deletedPushes';
import { requireWithinLimit } from './lib/limits';
import {
  appLocked,
  lockedSourceAppId,
  deleteInviteLinks,
  getSourceAppRole,
  listAccessibleSourceApps,
  personName,
  requireSourceAppRole
} from './lib/sharing';
import { generateToken, hashToken, tokenDisplayPrefix } from './lib/tokens';
import type { Doc, Id } from './_generated/dataModel';
import { deleteIncidents } from './lib/monitorCleanup';
import { requireLogoBlob } from './lib/logoBlob';
import { myMute } from './lib/mutes';
import { findPushrSender, senderLogoUrl } from './lib/pushrSender';
import { cleanDescription } from './lib/senderDescription';

/**
 * Decorate a source-app document for the mobile UI: resolve the logo URL,
 * stamp on the caller's role, and (for owners only) attach the per-provider
 * webhook signing configs. Non-owners get an empty `webhookConfigs` array
 * so the UI can render without conditional shape checks.
 */
async function decorateApp(
  ctx: Parameters<typeof getSourceAppRole>[0],
  app: Doc<'sourceApps'>,
  role: 'owner' | 'editor' | 'viewer',
  userId: string,
  /** Shared across a list, so the owner's plan is read once. */
  isPaused?: (app: Doc<'sourceApps'>) => Promise<boolean>,
  /** Shared across a list, so what's the same for every app is read once. */
  memo?: ListMemo
) {
  // Why pushes from this app aren't reaching the caller: the owner has more
  // apps than their plan sends from, or more members than it has seats.
  let paused: 'app' | 'seat' | null = null;
  const logoUrl = await senderLogoUrl(ctx, app);
  const locked = !!app.system || (memo ? (await memo.locked) === app._id : await appLocked(ctx, app._id));
  const webhookConfigs =
    role === 'owner'
      ? (
          await ctx.db
            .query('webhookConfigs')
            .withIndex('by_app', (q) => q.eq('sourceAppId', app._id))
            .collect()
        ).map((c) => ({ provider: c.provider, secret: c.secret }))
      : [];
  const members = await ctx.db
    .query('sourceAppMembers')
    .withIndex('by_app', (q) => q.eq('sourceAppId', app._id))
    .take(100);
  const { tokenHash: _tokenHash, ...shown } = app;
  return {
    ...shown,
    logoUrl,
    logoColor: app.logoColor ?? null,
    role,
    /** Null on your own apps, and when the owner's account has no name. */
    ownerName: role === 'owner' ? null : await (memo ? memo.name(app.ownerId) : personName(ctx, app.ownerId)),
    /** How many people have joined it, besides its owner. */
    memberCount: members.filter((m) => m.acceptedAt).length,
    webhookConfigs,
    paused,
    /** Until when the caller muted it for themselves; `mutedUntil` is for everyone. */
    myMutedUntil: (await myMute(ctx, app._id, userId))?.until ?? null,
    /** Can't be deleted. */
    locked
  };
}

type ListMemo = { locked: Promise<Id<'sourceApps'> | null>; name: (userId: string) => Promise<string | null> };

function listMemo(ctx: QueryCtx): ListMemo {
  const names = new Map<string, Promise<string | null>>();
  return {
    locked: lockedSourceAppId(ctx),
    name: (userId) => {
      let name = names.get(userId);
      if (!name) names.set(userId, (name = personName(ctx, userId)));
      return name;
    }
  };
}

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireAuth(ctx);
    // pushr's own sender isn't one of theirs: no picker, count or older app should offer it (see pushrSender).
    const accessible = (await listAccessibleSourceApps(ctx, userId)).filter(({ app }) => !app.system);
    const sorted = accessible.toSorted((a, b) => b.app.createdAt - a.app.createdAt);
    let isPaused: ((app: Doc<'sourceApps'>) => Promise<boolean>) | undefined;
    const memo = listMemo(ctx);
    return await Promise.all(sorted.map(({ app, role }) => decorateApp(ctx, app, role, userId, isPaused, memo)));
  }
});

/** pushr's own sender (lib/pushrSender), once it has sent them something; null before. Shown apart from theirs. */
export const pushrSender = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireAuth(ctx);
    const app = await findPushrSender(ctx, userId);
    return app ? await decorateApp(ctx, app, 'owner', userId) : null;
  }
});

/**
 * Single app for the detail screen. Returns null if the caller has no
 * access (so the UI can render a friendly "not found"). Does not throw.
 */
export const getById = query({
  args: { id: v.id('sourceApps') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const access = await getSourceAppRole(ctx, args.id, userId);
    if (!access) return null;
    return await decorateApp(ctx, access.app, access.role, userId);
  }
});

/** The webhook provider most of an app's pushes came through, deleted ones included. */
function topProvider(here: Doc<'notifications'>[], gone: Doc<'deletedPushes'>[]): string | undefined {
  const tally = new Map<string, number>();
  for (const n of here) {
    if (n.webhookProvider) tally.set(n.webhookProvider, (tally.get(n.webhookProvider) ?? 0) + 1);
  }
  addProviders(tally, gone);
  return [...tally].toSorted((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * Lightweight stats for the mini dashboard in source app detail.
 * Uses bounded index queries only. Good enough for recent activity views.
 */
export const getStats = query({
  args: { id: v.id('sourceApps') },
  handler: async (ctx, { id }) => {
    const userId = await requireAuth(ctx);
    const access = await getSourceAppRole(ctx, id, userId);
    if (!access) return null;

    const now = Date.now();
    const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
    const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;

    // Recent notifications (bounded)
    const recent = await ctx.db
      .query('notifications')
      .withIndex('by_sourceApp_created', (q) => q.eq('sourceAppId', id))
      .order('desc')
      .take(100);

    const gone = await deletedSince(ctx, id, thirtyDaysAgo);
    const goneAt = arrivals(gone, thirtyDaysAgo);
    const count7d =
      recent.filter((n) => n.createdAt >= sevenDaysAgo).length + countIn(goneAt, sevenDaysAgo);
    const count30d = recent.filter((n) => n.createdAt >= thirtyDaysAgo).length + countIn(goneAt);
    const lastAt = Math.max(recent[0]?.createdAt ?? 0, gone.at(-1)?.lastAt ?? 0) || undefined;

    // Rough ack rate from recent items that had ack requested
    const ackRequested = recent.filter((n) => n.ack);
    const acked = ackRequested.filter((n) => n.acknowledgedAt);
    const alarms = ackRequested.length + sumOf(gone, 'alarms');
    const ackRate = alarms > 0 ? (acked.length + sumOf(gone, 'acknowledged')) / alarms : undefined;

    // Delivery success rate from aggregates already stored on notifications
    const withAttempts = recent.filter((n) => n.attemptedDeviceCount > 0);
    const totalAttempted =
      withAttempts.reduce((sum, n) => sum + n.attemptedDeviceCount, 0) + sumOf(gone, 'attempted');
    const totalSuccess =
      withAttempts.reduce((sum, n) => sum + n.successDeviceCount, 0) + sumOf(gone, 'arrived');
    const deliverySuccessRate = totalAttempted > 0 ? Math.round((totalSuccess / totalAttempted) * 100) : undefined;

    // Infer primary provider from recent webhook activity (great for branding/recipes)
    const primaryProvider = topProvider(recent, gone);

    return {
      notificationCount7d: count7d,
      notificationCount30d: count30d,
      lastNotificationAt: lastAt,
      ackRate: ackRate !== undefined ? Math.round(ackRate * 100) : undefined,
      deliverySuccessRate,
      primaryProvider,
    };
  }
});

/** Most pushes read for one day's bar; a busier day says "200+". */
const DAY_CAP = 200;

/**
 * The top of an app's page: pushes per day, when the last one came, how many
 * arrived and what mostly sends them. `days` is when each day starts where
 * the caller is, oldest first; the last one runs until now.
 */
export const getOverview = query({
  args: { id: v.id('sourceApps'), days: v.array(v.number()) },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    if (!(await getSourceAppRole(ctx, args.id, userId))) return null;
    const starts = args.days.slice(-7);
    const perDay = await Promise.all(
      starts.map((from, i) => {
        const to = starts.at(i + 1);
        return ctx.db
          .query('notifications')
          .withIndex('by_sourceApp_created', (q) => {
            const since = q.eq('sourceAppId', args.id).gte('createdAt', from);
            return to === undefined ? since : since.lt('createdAt', to);
          })
          .order('desc')
          .take(DAY_CAP);
      })
    );
    const last = await ctx.db
      .query('notifications')
      .withIndex('by_sourceApp_created', (q) => q.eq('sourceAppId', args.id))
      .order('desc')
      .filter((q) => q.neq(q.field('pending'), true))
      .first();
    // Scheduled pushes count once they're sent.
    const sent = perDay.flat().filter((n) => !n.pending);
    const since = starts.at(0) ?? Date.now();
    const gone = await deletedSince(ctx, args.id, since);
    const goneAt = arrivals(gone, since);
    const attempted = sent.reduce((sum, n) => sum + n.attemptedDeviceCount, 0) + sumOf(gone, 'attempted');
    const arrived = sent.reduce((sum, n) => sum + n.successDeviceCount, 0) + sumOf(gone, 'arrived');
    return {
      days: perDay.map((rows, i) => ({
        count: rows.filter((n) => !n.pending).length + countIn(goneAt, starts[i], starts.at(i + 1)),
        more: rows.length === DAY_CAP
      })),
      lastAt: Math.max(last?.createdAt ?? 0, gone.at(-1)?.lastAt ?? 0) || null,
      deliveredPercent: attempted > 0 ? Math.round((arrived / attempted) * 100) : null,
      primaryProvider: topProvider(sent, gone) ?? null
    };
  }
});

/** Most a week's count reads per app; the list shows "100+" past it. */
const ACTIVITY_CAP = 100;

/**
 * The Apps list's activity line for several apps in one call: how many pushes
 * each sent in the last 7 days and the provider most of them came through.
 * Apps the caller can't see are left out.
 */
export const getActivity = query({
  args: { ids: v.array(v.id('sourceApps')) },
  handler: async (ctx, { ids }) => {
    const userId = await requireAuth(ctx);
    const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const rows = await Promise.all(
      ids.slice(0, 20).map(async (id) => {
        if (!(await getSourceAppRole(ctx, id, userId))) return null;
        const week = await ctx.db
          .query('notifications')
          .withIndex('by_sourceApp_created', (q) => q.eq('sourceAppId', id).gte('createdAt', since))
          .order('desc')
          .take(ACTIVITY_CAP);
        const gone = await deletedSince(ctx, id, since);
        return {
          id,
          count7d: week.length + countIn(arrivals(gone, since)),
          more: week.length === ACTIVITY_CAP,
          primaryProvider: topProvider(week, gone)
        };
      })
    );
    return rows.filter((row): row is NonNullable<typeof row> => row !== null);
  }
});

export const create = mutation({
  args: {
    name: v.string(),
    description: v.optional(v.string()),
    logoStorageId: v.optional(v.id('_storage'))
  },
  returns: v.object({
    id: v.id('sourceApps'),
    token: v.string()
  }),
  handler: async (ctx, args) => createSourceApp(ctx, await requireAuth(ctx), args)
});

/** Throws SOURCE_APP_LIMIT when `ownerId`'s plan has no room for another sender. */
export async function requireSenderRoom(ctx: MutationCtx, ownerId: string): Promise<void> {
}

/** A new sender for `ownerId`, within their plan's and the rate limit's allowance, and its token, shown once. */
export async function createSourceApp(
  ctx: MutationCtx,
  ownerId: string,
  args: { name: string; description?: string; logoStorageId?: Id<'_storage'> }
): Promise<{ id: Id<'sourceApps'>; token: string }> {
  if (args.name.trim().length === 0) {
    throw new ConvexError('Name is required');
  }
  const description = cleanDescription(args.description);
  if (args.logoStorageId) await requireLogoBlob(ctx, args.logoStorageId);

  await requireSenderRoom(ctx, ownerId);

  await requireWithinLimit(ctx, 'createApp', ownerId);
  const token = generateToken();
  const tokenHash = await hashToken(token);
  const tokenPrefix = tokenDisplayPrefix(token);
  const id = await ctx.db.insert('sourceApps', {
    ownerId,
    name: args.name.trim(),
    description,
    tokenHash,
    tokenPrefix,
    enabled: true,
    createdAt: Date.now(),
    logoStorageId: args.logoStorageId
  });
  if (args.logoStorageId) {
    await ctx.scheduler.runAfter(0, internal.logoColor.extract, {
      id,
      storageId: args.logoStorageId
    });
  }
  return { id, token };
}

/**
 * Internal (CLI): find-or-create an owner's source app by name and return a
 * fresh token. Hashes are one-way, so an existing app's token is rotated.
 */
export const provisionForOwner = internalMutation({
  args: { ownerId: v.string(), name: v.string(), description: v.optional(v.string()) },
  returns: v.object({ id: v.id('sourceApps'), token: v.string(), created: v.boolean() }),
  handler: async (ctx, args) => {
    const token = generateToken();
    const tokenHash = await hashToken(token);
    const tokenPrefix = tokenDisplayPrefix(token);
    const existing = (
      await ctx.db
        .query('sourceApps')
        .withIndex('by_owner', (q) => q.eq('ownerId', args.ownerId))
        .collect()
    ).find((a) => a.name === args.name && !a.revokedAt && !a.system);
    if (existing) {
      await ctx.db.patch(existing._id, { tokenHash, tokenPrefix, enabled: true });
      return { id: existing._id, token, created: false };
    }
    const id = await ctx.db.insert('sourceApps', {
      ownerId: args.ownerId,
      name: args.name,
      description: args.description,
      tokenHash,
      tokenPrefix,
      enabled: true,
      createdAt: Date.now()
    });
    return { id, token, created: true };
  }
});

export const setEnabled = mutation({
  args: { id: v.id('sourceApps'), enabled: v.boolean() },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    await requireSourceAppRole(ctx, args.id, userId, 'editor');
    await ctx.db.patch(args.id, { enabled: args.enabled });
  }
});

/**
 * Mute a source app until `until` (ms since epoch). Pass `null` to clear.
 * Muted apps still accept pushes into the feed but Expo delivery is skipped.
 */
export const setMute = mutation({
  args: {
    id: v.id('sourceApps'),
    until: v.union(v.null(), v.number())
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    await requireSourceAppRole(ctx, args.id, userId, 'editor');
    await ctx.db.patch(args.id, {
      mutedUntil: args.until ?? undefined
    });
  }
});

/**
 * Mute an app for the caller alone, until `until` (ms since epoch); null
 * unmutes it. Anyone on the app can: nobody else's pushes change.
 */
export const setMyMute = mutation({
  args: { id: v.id('sourceApps'), until: v.union(v.null(), v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    await requireSourceAppRole(ctx, args.id, userId, 'viewer');
    await applyMyMute(ctx, args.id, userId, args.until);
    return null;
  }
});

export async function applyMyMute(ctx: MutationCtx, id: Id<'sourceApps'>, userId: string, until: number | null) {
  const row = await myMute(ctx, id, userId);
  if (until === null) {
    if (row) await ctx.db.delete(row._id);
  } else if (row) {
    await ctx.db.patch(row._id, { until });
  } else {
    await ctx.db.insert('sourceAppMutes', { sourceAppId: id, userId, until });
  }
}

export const setQuietHours = mutation({
  args: {
    id: v.id('sourceApps'),
    // minutes since midnight (0-1439), or null to clear
    start: v.union(v.null(), v.number()),
    end: v.union(v.null(), v.number()),
    timeZone: v.optional(v.string())
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const { app } = await requireSourceAppRole(ctx, args.id, userId, 'editor');
    await ctx.db.patch(args.id, await quietHoursPatch(ctx, app, args));
  }
});

/** The fields to set for these quiet hours on `app`; throws when they're invalid or need Pro. */
export async function quietHoursPatch(
  ctx: QueryCtx,
  app: Doc<'sourceApps'>,
  args: { start: number | null; end: number | null; timeZone?: string }
) {
  void app; // referenced inside the stripped block; keep handler input alive
  const valid = (n: number | null) => n === null || (Number.isInteger(n) && n >= 0 && n < 1440);
  if (!valid(args.start) || !valid(args.end)) {
    throw new ConvexError('Quiet hours must be integers between 0 and 1439');
  }
  if (args.timeZone !== undefined && !isValidTimeZone(args.timeZone)) {
    throw new ConvexError('Unknown time zone');
  }
  return {
    quietStart: args.start ?? undefined,
    quietEnd: args.end ?? undefined,
    quietTimeZone: args.start === null ? undefined : args.timeZone
  };
}

function isValidTimeZone(tz: string): boolean {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone !== undefined;
  } catch {
    return false;
  }
}

export const rename = mutation({
  args: {
    id: v.id('sourceApps'),
    name: v.string(),
    description: v.optional(v.string())
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const { app } = await requireSourceAppRole(ctx, args.id, userId, 'editor');
    await ctx.db.patch(args.id, {
      name: args.name.trim(),
      description: cleanDescription(args.description, app.description)
    });
  }
});

/**
 * Set or clear the inbound HMAC signing secret for ONE provider on a source
 * app. Pass `secret: null` to clear that provider's row. Other providers
 * already configured on the same app are unaffected — a single source app
 * can have entries for github, sentry, etc., each with its own key.
 *
 * Owner-only.
 */
export const setProviderWebhookSecret = mutation({
  args: {
    id: v.id('sourceApps'),
    provider: v.string(),
    secret: v.union(v.null(), v.string())
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    await requireSourceAppRole(ctx, args.id, userId, 'owner');
    const provider = args.provider.trim();
    if (!provider) throw new ConvexError('Provider is required');
    const trimmed = args.secret?.trim();
    const existing = await ctx.db
      .query('webhookConfigs')
      .withIndex('by_app_provider', (q) => q.eq('sourceAppId', args.id).eq('provider', provider))
      .unique();
    if (!trimmed || trimmed.length === 0) {
      if (existing) await ctx.db.delete(existing._id);
      return;
    }
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, { secret: trimmed, updatedAt: now });
    } else {
      await ctx.db.insert('webhookConfigs', {
        sourceAppId: args.id,
        provider,
        secret: trimmed,
        createdAt: now,
        updatedAt: now
      });
    }
  }
});

/**
 * Rotate the bearer token for a source app. Owner only — sensitive: any
 * caller still using the old token immediately stops working. Returns the
 * fresh token, which is the only chance to capture it (we only persist a
 * hash). The notification feed history and configuration are preserved.
 */
export const rotateToken = mutation({
  args: { id: v.id('sourceApps') },
  returns: v.object({ token: v.string() }),
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const { app } = await requireSourceAppRole(ctx, args.id, userId, 'owner');
    if (app.revokedAt) {
      throw new ConvexError('Cannot rotate a revoked sender — create a new one');
    }
    const token = generateToken();
    const tokenHash = await hashToken(token);
    const tokenPrefix = tokenDisplayPrefix(token);
    await ctx.db.patch(args.id, { tokenHash, tokenPrefix });
    return { token };
  }
});

/**
 * Hard-delete a source app and every record tied to it: members, invites,
 * notifications + their deliveries + actionEvents, live activities, the
 * uploaded logo, and finally the sourceApps row itself.
 *
 * Two-phase to fit unbounded data within Convex's per-mutation transaction
 * limit:
 *   1. This public mutation deletes the bounded data (members/invites/logo)
 *      and marks `revokedAt` so the app immediately disappears from
 *      `listAccessibleSourceApps` (and therefore the feed/UI).
 *   2. `internal.sourceApps.sweepDeletedAppData` runs in the background,
 *      deleting batches of notifications + dependent rows, self-rescheduling
 *      until everything is gone — at which point it deletes the sourceApps
 *      row itself.
 *
 * Owner-only. Idempotent on repeat calls only until phase 1 commits — once
 * `revokedAt` is set, `requireSourceAppRole` returns "not found" so a retry
 * surfaces as a benign error to the caller.
 */
/**
 * Delete everything tied to an app that isn't swept with its notifications:
 * members, invites, webhook signing secrets, forwarder URLs and the logo.
 * Shared by app deletion and account deletion — the latter must not leave
 * Slack/Discord webhook URLs or signing secrets behind.
 */
export async function purgeAppSecrets(ctx: MutationCtx, app: Doc<'sourceApps'>) {
  // Bounded synchronous deletes — sharedUsersLimit caps both members and
  // invites, so these are small enough to handle in one transaction.
  const members = await ctx.db
    .query('sourceAppMembers')
    .withIndex('by_app', (q) => q.eq('sourceAppId', app._id))
    .collect();
  for (const m of members) await ctx.db.delete(m._id);

  const mutes = await ctx.db
    .query('sourceAppMutes')
    .withIndex('by_app_user', (q) => q.eq('sourceAppId', app._id))
    .collect();
  for (const m of mutes) await ctx.db.delete(m._id);

  const invites = await ctx.db
    .query('sourceAppInvites')
    .withIndex('by_app', (q) => q.eq('sourceAppId', app._id))
    .collect();
  for (const i of invites) {
    await deleteInviteLinks(ctx, i._id);
    await ctx.db.delete(i._id);
  }

  // Webhook signing configs — at most a handful per app (one per supported
  // provider), bounded enough to handle synchronously.
  const configs = await ctx.db
    .query('webhookConfigs')
    .withIndex('by_app', (q) => q.eq('sourceAppId', app._id))
    .collect();
  for (const c of configs) await ctx.db.delete(c._id);

  // Outbound forwarders — also bounded (users wire up a handful of Slack /
  // Discord webhooks per app). If you ever grow this beyond a few hundred
  // per app, move it into `sweepDeletedAppData` like notifications.
  const forwarders = await ctx.db
    .query('sourceAppForwarders')
    .withIndex('by_sourceApp', (q) => q.eq('sourceAppId', app._id))
    .collect();
  for (const f of forwarders) await ctx.db.delete(f._id);

  // Capped per app (heartbeats.PER_APP_LIMIT).
  const heartbeats = await ctx.db
    .query('heartbeats')
    .withIndex('by_sourceApp_and_name', (q) => q.eq('sourceAppId', app._id))
    .collect();
  for (const h of heartbeats) {
    await deleteIncidents(ctx, 'heartbeat', h._id);
    await ctx.db.delete(h._id);
  }
  // Capped per owner by plan.
  const checks = await ctx.db
    .query('uptimeChecks')
    .withIndex('by_sourceApp_and_name', (q) => q.eq('sourceAppId', app._id))
    .collect();
  for (const c of checks) {
    await deleteIncidents(ctx, 'uptime', c._id);
    await ctx.db.delete(c._id);
  }
  const pages = await ctx.db
    .query('statusPages')
    .withIndex('by_sourceApp', (q) => q.eq('sourceAppId', app._id))
    .collect();
  for (const p of pages) {
    if (p.logoStorageId) await ctx.storage.delete(p.logoStorageId).catch(() => {});
    await ctx.db.delete(p._id);
  }

  if (app.logoStorageId) {
    try {
      await ctx.storage.delete(app.logoStorageId);
    } catch {
      // Already gone — ignore.
    }
  }
}

export const deleteApp = mutation({
  args: { id: v.id('sourceApps') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const { app } = await requireSourceAppRole(ctx, args.id, userId, 'owner');

    await purgeAppSecrets(ctx, app);

    // Hide the app from every UI surface immediately. The row itself stays
    // around until the sweep finishes deleting all dependent data, then the
    // sweep deletes this row too.
    await ctx.db.patch(app._id, {
      revokedAt: Date.now(),
      enabled: false
    });

    await ctx.scheduler.runAfter(0, internal.sourceApps.sweepDeletedAppData, { appId: app._id });
  }
});

const SWEEP_BATCH = 50;

/**
 * Internal cascade sweep for `deleteApp`. One batch per fire; self-reschedules
 * while there's work left, then deletes the sourceApps row itself.
 *
 * Safe to run on a non-existent app — completes as a no-op.
 */
export const sweepDeletedAppData = internalMutation({
  args: { appId: v.id('sourceApps') },
  handler: async (ctx, { appId }) => {
    let workDone = 0;

    const notifications = await ctx.db
      .query('notifications')
      .withIndex('by_sourceApp_created', (q) => q.eq('sourceAppId', appId))
      .take(SWEEP_BATCH);
    for (const n of notifications) {
      const deliveries = await ctx.db
        .query('deliveries')
        .withIndex('by_notification', (q) => q.eq('notificationId', n._id))
        .collect();
      for (const d of deliveries) await ctx.db.delete(d._id);
      const events = await ctx.db
        .query('actionEvents')
        .withIndex('by_notification', (q) => q.eq('notificationId', n._id))
        .collect();
      for (const e of events) await ctx.db.delete(e._id);
      await ctx.db.delete(n._id);
      workDone++;
    }

    const activities = await ctx.db
      .query('liveActivities')
      .withIndex('by_sourceApp', (q) => q.eq('sourceAppId', appId))
      .take(SWEEP_BATCH);
    for (const a of activities) {
      await ctx.db.delete(a._id);
      workDone++;
    }

    const gone = await ctx.db
      .query('deletedPushes')
      .withIndex('by_sourceAppId_and_day', (q) => q.eq('sourceAppId', appId))
      .take(SWEEP_BATCH);
    for (const g of gone) await ctx.db.delete(g._id);

    const rate = await ctx.db
      .query('notifyRate')
      .withIndex('by_sourceApp', (q) => q.eq('sourceAppId', appId))
      .take(SWEEP_BATCH);
    for (const r of rate) await ctx.db.delete(r._id);

    const logged = await ctx.db
      .query('requestLog')
      .withIndex('by_sourceApp_and_at', (q) => q.eq('sourceAppId', appId))
      .take(SWEEP_BATCH);
    for (const l of logged) await ctx.db.delete(l._id);

    if (workDone > 0) {
      await ctx.scheduler.runAfter(0, internal.sourceApps.sweepDeletedAppData, { appId });
      return;
    }

    // No dependent data left — finally delete the sourceApps row itself.
    const app = await ctx.db.get(appId);
    if (app) await ctx.db.delete(appId);
  }
});

/**
 * Returns a single-use upload URL the mobile client POSTs the logo bytes to.
 * After upload completes, call `setLogo` with the returned storageId.
 */
export const generateLogoUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireAuth(ctx);
    await requireWithinLimit(ctx, 'uploadLogo', userId);
    return await ctx.storage.generateUploadUrl();
  }
});

export const setLogo = mutation({
  args: {
    id: v.id('sourceApps'),
    storageId: v.id('_storage')
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const { app } = await requireSourceAppRole(ctx, args.id, userId, 'editor');
    await applyLogo(ctx, app, args.storageId);
  }
});

export async function applyLogo(ctx: MutationCtx, app: Doc<'sourceApps'>, storageId: Id<'_storage'>) {
  await requireLogoBlob(ctx, storageId, { sourceApp: app._id });
  // Replace any previous logo to avoid orphaned blobs.
  if (app.logoStorageId && app.logoStorageId !== storageId) {
    try {
      await ctx.storage.delete(app.logoStorageId);
    } catch {
      // Already gone — ignore.
    }
  }
  // Clear the previous color up front — a stale one is worse than none while
  // the new logo's color is still being derived.
  await ctx.db.patch(app._id, {
    logoStorageId: storageId,
    logoColor: undefined,
    logoShape: undefined
  });
  // Decoding needs the Node runtime, so it can't happen inside this
  // transaction. Scheduling it keeps the upload fast and lets a failure to
  // read the image be non-fatal.
  await ctx.scheduler.runAfter(0, internal.logoColor.extract, {
    id: app._id,
    storageId
  });
}

/**
 * Write back a color derived by `logoColor.extract`.
 *
 * `storageId` guards against a race: if the user replaced the logo again while
 * the first extraction was in flight, the late result would otherwise stamp the
 * old logo's color onto the new one.
 */
export const setLogoColorInternal = internalMutation({
  args: {
    id: v.id('sourceApps'),
    storageId: v.id('_storage'),
    color: v.union(v.string(), v.null()),
    shape: v.optional(v.union(v.literal('circle'), v.literal('free'), v.literal('square'), v.null())),
    // The logo redrawn with room around it (lib/logoFrame), which replaces the upload.
    framedStorageId: v.optional(v.id('_storage'))
  },
  handler: async (ctx, args) => {
    const app = await ctx.db.get(args.id);
    if (!app || app.logoStorageId !== args.storageId) {
      // Replaced or removed while this ran: the framed copy belongs to nothing.
      if (args.framedStorageId) await ctx.storage.delete(args.framedStorageId);
      return;
    }
    await ctx.db.patch(args.id, {
      logoColor: args.color ?? undefined,
      logoShape: args.shape ?? undefined,
      ...(args.framedStorageId ? { logoStorageId: args.framedStorageId } : {})
    });
    if (args.framedStorageId) await ctx.storage.delete(args.storageId);
  }
});

export const removeLogo = mutation({
  args: { id: v.id('sourceApps') },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const { app } = await requireSourceAppRole(ctx, args.id, userId, 'editor');
    await clearLogo(ctx, app);
  }
});

export async function clearLogo(ctx: MutationCtx, app: Doc<'sourceApps'>) {
  if (app.logoStorageId) {
    try {
      await ctx.storage.delete(app.logoStorageId);
    } catch {
      // Already gone — ignore.
    }
  }
  await ctx.db.patch(app._id, {
    logoStorageId: undefined,
    logoColor: undefined,
    logoShape: undefined
  });
}

/**
 * Runs every uploaded logo through `logoColor.extract` again, so logos from
 * before framing get the same room around them. Safe to repeat: a framed logo
 * is left alone. `bunx convex run sourceApps:reframeLogos`.
 */
export const reframeLogos = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const page = await ctx.db.query('sourceApps').paginate({ numItems: 100, cursor: args.cursor ?? null });
    // Spread out so a big batch doesn't decode a hundred images at once.
    await Promise.all(
      page.page.flatMap((app, i) =>
        app.logoStorageId
          ? [ctx.scheduler.runAfter(i * 500, internal.logoColor.extract, { id: app._id, storageId: app.logoStorageId })]
          : []
      )
    );
    if (!page.isDone) await ctx.scheduler.runAfter(60_000, internal.sourceApps.reframeLogos, { cursor: page.continueCursor });
  }
});

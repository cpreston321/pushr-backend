import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { generateToken, hashToken, tokenDisplayPrefix } from './tokens';

/**
 * pushr's own sender: where the notices pushr sends by itself land (a sender
 * gone quiet, the month's pushes running out), so they sit in the feed and
 * follow mute, quiet hours and sounds like any push. It's made the first time
 * an account gets one, locked to every client (lib/sharing), and never counted
 * against a plan's senders or pushes. Each kind can be turned off in Settings
 * (userPrefs.noticesOff).
 */

export const PUSHR_SENDER_NAME = 'pushr';
export const PUSHR_LOGO_URL = 'https://pushr.sh/pushr-avatar.png';

/**
 * Everything pushr sends on its own, each with its own switch in Settings.
 * Only quiet senders exist self-hosted; the rest are pushr cloud's.
 */
export const NOTICES = ['quiet-senders', 'usage-near', 'usage-reached', 'recap', 'getting-started', 'first-week'] as const;
export type Notice = (typeof NOTICES)[number];

export async function noticeOn(ctx: QueryCtx, ownerId: string, notice: Notice): Promise<boolean> {
  const prefs = await ctx.db
    .query('userPrefs')
    .withIndex('by_owner', (q) => q.eq('ownerId', ownerId))
    .unique();
  return !prefs?.noticesOff?.includes(notice);
}

export async function findPushrSender(ctx: QueryCtx, ownerId: string): Promise<Doc<'sourceApps'> | null> {
  const owned = await ctx.db
    .query('sourceApps')
    .withIndex('by_owner', (q) => q.eq('ownerId', ownerId))
    .collect();
  return owned.find((a) => a.system && !a.revokedAt) ?? null;
}

async function pushrSender(ctx: MutationCtx, ownerId: string): Promise<Doc<'sourceApps'>> {
  const found = await findPushrSender(ctx, ownerId);
  if (found) return found;
  // A token nobody is ever shown, so nothing outside pushr can send as it.
  const token = generateToken();
  const id = await ctx.db.insert('sourceApps', {
    ownerId,
    name: PUSHR_SENDER_NAME,
    tokenHash: await hashToken(token),
    tokenPrefix: tokenDisplayPrefix(token),
    enabled: true,
    createdAt: Date.now(),
    system: true
  });
  return (await ctx.db.get(id))!;
}

/**
 * Puts a notice in the owner's feed from pushr's sender and delivers it. Returns
 * false, sending nothing, when they turned this kind off.
 */
export async function sendPushrNotice(
  ctx: MutationCtx,
  ownerId: string,
  notice: Notice,
  push: { title: string; body: string; priority?: number; appUrl?: string }
): Promise<boolean> {
  if (!(await noticeOn(ctx, ownerId, notice))) return false;
  const sender = await pushrSender(ctx, ownerId);
  const notificationId = await ctx.db.insert('notifications', {
    ownerId,
    sourceAppId: sender._id,
    title: push.title,
    body: push.body,
    priority: push.priority ?? 5,
    appUrl: push.appUrl,
    createdAt: Date.now(),
    attemptedDeviceCount: 0,
    successDeviceCount: 0,
    notice: true
  });
  await ctx.scheduler.runAfter(0, internal.expoPush.deliver, { notificationId });
  return true;
}

/**
 * A question from pushr itself, with buttons whose taps are only recorded (no
 * callback). pushr's sender is the owner's alone, so nobody it's shared with
 * can answer. Not a notice the user can turn off: something is waiting on it.
 */
export async function sendPushrQuestion(
  ctx: MutationCtx,
  ownerId: string,
  push: { title: string; body: string; image?: string; actions: { id: string; label: string; destructive?: boolean }[] }
): Promise<Id<'notifications'>> {
  const sender = await pushrSender(ctx, ownerId);
  const notificationId = await ctx.db.insert('notifications', {
    ownerId,
    sourceAppId: sender._id,
    title: push.title,
    body: push.body,
    image: push.image,
    priority: 8,
    actions: push.actions.map((a) => ({ kind: 'callback' as const, ...a })),
    createdAt: Date.now(),
    attemptedDeviceCount: 0,
    successDeviceCount: 0,
    notice: true
  });
  await ctx.scheduler.runAfter(0, internal.expoPush.deliver, { notificationId });
  return notificationId;
}

/** A sender's logo URL: pushr's own icon for its sender, else the upload. */
export async function senderLogoUrl(
  ctx: QueryCtx,
  app: Pick<Doc<'sourceApps'>, 'system' | 'logoStorageId'>
): Promise<string | null> {
  if (app.system) return PUSHR_LOGO_URL;
  return app.logoStorageId ? await ctx.storage.getUrl(app.logoStorageId) : null;
}

import { v } from 'convex/values';
import { internal } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import { internalMutation, type MutationCtx } from './_generated/server';
import { lastNudgeAt, nudgeSent, recordNudge } from './lib/nudges';
import { sendPushrNotice } from './lib/pushrSender';

/**
 * A sender that used to push regularly and has stopped: its script, token or
 * server may have died, and nothing else would say so. Once a day, the owner
 * gets one notice per silence from pushr's sender (lib/pushrSender), at most
 * one a day across their senders, unless they turned these off.
 *
 * "Regularly" is the sender's own rhythm: a silence counts once it's twice the
 * longest gap it has had lately (lib/lastUsed), and at least a day, so a daily
 * job is missed after two days and a weekday-only one isn't missed on Sunday.
 */

export const KIND = 'quiet-sender';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Updates to lastUsedAt before a sender's rhythm is known well enough to judge. */
export const MIN_BURSTS = 10;
const MIN_SILENCE = DAY;
/** A sender quieter than this between pushes is too irregular to second-guess. */
const MAX_GAP = 10 * DAY;
/** Past this the silence is old news: it was flagged when it started, or the sender was abandoned. */
const MAX_SILENCE = 30 * DAY;
/** At most one of these a day per account; the next quiet sender waits for tomorrow's run. */
const SPACING = 20 * HOUR;
const PAGE = 200;

/** How long this sender has been silent past its own rhythm, or null when it hasn't gone quiet. */
export function quietFor(app: Doc<'sourceApps'>, now: number): number | null {
  if (app.system || !app.enabled || app.revokedAt || !app.lastUsedAt || app.pushGapMs === undefined) return null;
  if ((app.pushBursts ?? 0) < MIN_BURSTS || app.pushGapMs > MAX_GAP) return null;
  if (app.mutedUntil && app.mutedUntil > now) return null;
  const silence = now - app.lastUsedAt;
  if (silence > MAX_SILENCE || silence < Math.max(MIN_SILENCE, 2 * app.pushGapMs)) return null;
  return silence;
}

export const check = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), now: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { cursor, now = Date.now() }) => {
    const page = await ctx.db.query('sourceApps').paginate({ cursor, numItems: PAGE });
    for (const app of page.page) {
      const silence = quietFor(app, now);
      if (silence !== null) await tell(ctx, app, silence, now);
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.quietSenders.check, { cursor: page.continueCursor, now });
    return null;
  }
});

async function tell(ctx: MutationCtx, app: Doc<'sourceApps'>, silence: number, now: number) {
  // One per silence: a sender that comes back and stops again is a new one.
  const key = `${app._id}:${app.lastUsedAt}`;
  if (await nudgeSent(ctx, app.ownerId, KIND, key)) return;
  const last = await lastNudgeAt(ctx, app.ownerId, [KIND]);
  if (last !== null && now - last < SPACING) return;

  const heartbeat = await ctx.db
    .query('heartbeats')
    .withIndex('by_sourceApp_and_name', (q) => q.eq('sourceAppId', app._id))
    .first();
  const sent = await sendPushrNotice(ctx, app.ownerId, 'quiet-senders', {
    title: `${app.name} has gone quiet`,
    body: quietBody(app.name, app.pushGapMs ?? DAY, silence, !heartbeat),
    appUrl: `pushr://feed?app=${app._id}`
  });
  if (sent) await recordNudge(ctx, app.ownerId, KIND, key, now);
}

export function quietBody(name: string, gapMs: number, silenceMs: number, offerHeartbeat: boolean): string {
  const rhythm = gapMs <= 2 * HOUR ? 'every hour or so' : gapMs <= 1.5 * DAY ? 'at least daily' : `every ${days(gapMs)} or so`;
  const line = `${name} usually sends ${rhythm}, and nothing has come for ${days(silenceMs)}. Its script, token or server may have stopped.`;
  return offerHeartbeat ? `${line} A heartbeat would catch this for you.` : line;
}

const days = (ms: number) => {
  const d = Math.round(ms / DAY);
  return d <= 1 ? 'a day' : `${d} days`;
};

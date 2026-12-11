import { v } from 'convex/values';
import { internalMutation, query, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import { requireAuth } from './lib/auth';
import { getSourceAppRole } from './lib/sharing';
import { hashToken } from './lib/tokens';

/**
 * What each sender's last requests to /notify and /hooks/* came to, so its
 * owner can see why a push didn't arrive: the last KEEP per sender, with a
 * preview of what was sent and the token hidden. Requests with a token that
 * matches no sender aren't kept: there's nobody to show them to.
 */

export const KEEP = 50;
const BODY_MAX = 2000;

const outcome = v.union(
  v.literal('delivered'),
  v.literal('ignored'),
  v.literal('limited'),
  v.literal('rejected')
);
export type RequestOutcome = 'delivered' | 'ignored' | 'limited' | 'rejected';

const entry = {
  /** 'notify', or the webhook's provider ('custom', 'stripe', …). */
  source: v.string(),
  status: v.number(),
  outcome,
  /** The error pushr answered with. */
  error: v.optional(v.string()),
  /** What to do about it, in plain words. */
  hint: v.optional(v.string()),
  contentType: v.optional(v.string()),
  userAgent: v.optional(v.string()),
  /** The query string, without the token. */
  query: v.optional(v.string()),
  body: v.optional(v.string()),
  notificationId: v.optional(v.string())
};

const PROVIDERS: Record<string, string> = {
  github: 'GitHub',
  sentry: 'Sentry',
  grafana: 'Grafana',
  stripe: 'Stripe',
  vercel: 'Vercel',
  'uptime-kuma': 'Uptime Kuma'
};

const TOKEN = /pshr_[A-Za-z0-9_-]+/g;
const hide = (s: string) => s.replace(TOKEN, 'pshr_…');

/** Plain words for what went wrong and what to do, for the common cases. */
export function hintFor(
  source: string,
  status: number,
  error: string | undefined,
  ignored: boolean
): string | undefined {
  const provider = PROVIDERS[source];
  if (ignored) {
    return source === 'custom'
      ? 'It arrived with nothing to show. Add a title or a message to what the service sends.'
      : `${provider ?? 'The service'} sent an event pushr doesn’t turn into a push, like a test ping.`;
  }
  if (!error) return undefined;
  if (error === 'Invalid JSON body') {
    return provider
      ? `That doesn’t look like a ${provider} webhook. Check the address is in ${provider}’s webhook settings.`
      : 'The body isn’t valid JSON. Check its quotes and commas, and send Content-Type: application/json.';
  }
  if (error.startsWith('title and body'))
    return 'Send a title and a body, like {"title": "Hi", "body": "It works"}.';
  if (error === 'The body must be a JSON object')
    return 'Send a JSON object, with a title and a body.';
  if (error === 'Invalid signature') {
    return `${provider ?? 'The service'} signed it with a different secret. Update the signing secret on this sender, or remove it.`;
  }
  if (error === 'Source app disabled') return 'This sender is turned off. Turn it on in Senders.';
  if (status === 429) return 'Too many at once. pushr will take them again in a minute.';
  if (status === 403) return error;
  return undefined;
}

/** After an /notify or /hooks/* request is answered: keeps it, without holding up the answer. */
export async function logRequest(
  ctx: ActionCtx,
  source: string,
  req: Request,
  res: Response
): Promise<void> {
  try {
    const url = new URL(req.url);
    const bearer = req.headers
      .get('authorization')
      ?.match(/^Bearer\s+(.+)$/i)?.[1]
      ?.trim();
    const token = bearer ?? url.searchParams.get('token')?.trim();
    if (!token) return;
    url.searchParams.delete('token');
    const [raw, answer] = await Promise.all([
      req.text().catch(() => ''),
      res.json().catch(() => ({})) as Promise<{ id?: string; error?: string; ignored?: boolean }>
    ]);
    const ignored = answer.ignored === true;
    const ok = res.status >= 200 && res.status < 300;
    await ctx.scheduler.runAfter(0, internal.requestLog.record, {
      tokenHash: await hashToken(token),
      entry: {
        source,
        status: res.status,
        outcome: ignored
          ? 'ignored'
          : ok
            ? 'delivered'
            : res.status === 429
              ? 'limited'
              : 'rejected',
        error: answer.error,
        hint: hintFor(source, res.status, answer.error, ignored),
        contentType: req.headers.get('content-type')?.slice(0, 120) || undefined,
        userAgent: req.headers.get('user-agent')?.slice(0, 160) || undefined,
        query: url.search ? hide(url.search.slice(1)).slice(0, 500) : undefined,
        body: raw ? hide(raw.slice(0, BODY_MAX)) : undefined,
        notificationId: ok && answer.id ? answer.id : undefined
      }
    });
  } catch (err) {
    // The log never costs a push.
    console.error('Couldn’t log a request', err);
  }
}

export const record = internalMutation({
  args: { tokenHash: v.string(), entry: v.object(entry) },
  returns: v.null(),
  handler: async (ctx, { tokenHash, entry }) => {
    const app = await ctx.db
      .query('sourceApps')
      .withIndex('by_tokenHash', (q) => q.eq('tokenHash', tokenHash))
      .first();
    if (!app || app.revokedAt) return null;
    await ctx.db.insert('requestLog', { sourceAppId: app._id, at: Date.now(), ...entry });
    const kept = await ctx.db
      .query('requestLog')
      .withIndex('by_sourceApp_and_at', (q) => q.eq('sourceAppId', app._id))
      .order('desc')
      .take(KEEP + 10);
    for (const old of kept.slice(KEEP)) await ctx.db.delete(old._id);
    return null;
  }
});

/** A sender's latest requests, newest first. For the people who can change it; viewers see none. */
export const list = query({
  args: { sourceAppId: v.id('sourceApps'), limit: v.optional(v.number()) },
  handler: async (ctx, { sourceAppId, limit }) => {
    const userId = await requireAuth(ctx);
    const access = await getSourceAppRole(ctx, sourceAppId, userId);
    if (!access || access.role === 'viewer') return [];
    const rows = await ctx.db
      .query('requestLog')
      .withIndex('by_sourceApp_and_at', (q) => q.eq('sourceAppId', sourceAppId))
      .order('desc')
      .take(Math.min(Math.max(1, limit ?? KEEP), KEEP));
    return rows.map(
      ({
        _id,
        at,
        source,
        status,
        outcome,
        error,
        hint,
        contentType,
        userAgent,
        query: q,
        body,
        notificationId
      }) => ({
        _id,
        at,
        source,
        status,
        outcome,
        error: error ?? null,
        hint: hint ?? null,
        contentType: contentType ?? null,
        userAgent: userAgent ?? null,
        query: q ?? null,
        body: body ?? null,
        notificationId: notificationId ?? null
      })
    );
  }
});

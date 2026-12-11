import type { ActionCtx, MutationCtx } from '../_generated/server';
import type { Id } from '../_generated/dataModel';
import { internal } from '../_generated/api';
import type { NormalizedNotification } from '../hooks/types';

export type LiveActivityPayload = {
  action: 'start' | 'update' | 'end';
  activityId: string;
  state: {
    title?: string;
    status?: string;
    progress?: number;
    icon?: string;
    outcome?: 'success' | 'failure';
  };
  attributes?: { name?: string; logoUrl?: string };
  staleDate?: number;
  dismissAfter?: number;
  relevanceScore?: number;
};

export type SendArgs = {
  /** The app sending: by its bearer token, or by id when the caller already authorized it. */
  token?: string;
  sourceAppId?: Id<'sourceApps'>;
  normalized: NormalizedNotification;
  ack?: { timeoutSec: number; maxAttempts: number };
  liveActivity?: LiveActivityPayload;
  replaceKey?: string;
  critical?: boolean;
  deliverAt?: number;
  webhookProvider?: string;
  webhookEventType?: string;
  idempotencyKey?: string;
};

/**
 * Ingest, with delivery, forwarders and the first ack check scheduled in the
 * same transaction, so the push starts one hop after the request and a
 * notification is never stored without its delivery. Shared by /notify, the
 * provider hooks and the MCP connector. Throws the ingest's ConvexErrors
 * (INVALID_TOKEN, QUOTA_EXCEEDED, …) for the caller to map.
 */
export async function sendNotification(
  ctx: ActionCtx,
  args: SendArgs
): Promise<{ notificationId: Id<'notifications'>; scheduledFor: number | null; replayed: boolean }> {
  const { notificationId, replayed, scheduledFor } = await retryOnConflict(() =>
    ctx.runMutation(internal.notifyInternal.ingest, {
      token: args.token,
      sourceAppId: args.sourceAppId,
      title: args.normalized.title,
      body: args.normalized.body,
      priority: args.normalized.priority,
      url: args.normalized.url,
      appUrl: args.normalized.appUrl,
      data: args.normalized.data,
      image: args.normalized.image,
      action: args.normalized.action,
      actions: args.normalized.actions,
      ack: args.ack,
      liveActivity: args.liveActivity,
      replaceKey: args.replaceKey,
      critical: args.critical,
      webhookProvider: args.webhookProvider,
      webhookEventType: args.webhookEventType ?? args.normalized.eventType,
      idempotencyKey: args.idempotencyKey,
      deliverAt: args.deliverAt,
      schedule: true
    })
  )
    ;
  if (replayed) return { notificationId, scheduledFor: scheduledFor ?? null, replayed: true };
  return { notificationId, scheduledFor: args.deliverAt ?? null, replayed: false };
}

/**
 * Convex retries a conflicting mutation itself, but gives up under a burst
 * from one app. A mutation that failed this way committed nothing, so running
 * it again can't double-send.
 */
async function retryOnConflict<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      const conflict = err instanceof Error && /changed while this mutation was being run/.test(err.message);
      if (!conflict || attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, 50 * attempt + Math.random() * 100));
    }
  }
}

/**
 * Device delivery, forwarders and the first ack check for a new
 * notification. A replay must not get here: the original request already
 * scheduled all of it, and scheduling again is the double push the
 * idempotency key exists to prevent.
 */
export async function scheduleDelivery(
  ctx: MutationCtx,
  notificationId: Id<'notifications'>,
  opts: { deliverAt?: number; liveActivity: boolean; ack?: { timeoutSec: number } }
): Promise<void> {
  // A Live Activity step shows on the Lock Screen and Dynamic Island in
  // place of a banner; apns.dispatch sends the banner only when no device
  // can take the activity.
  const later = opts.deliverAt !== undefined && opts.deliverAt > Date.now() + 1_000 ? opts.deliverAt : null;
  if (later !== null) {
    await ctx.scheduler.runAt(later, opts.liveActivity ? internal.apns.dispatch : internal.expoPush.deliver, {
      notificationId
    });
  } else if (opts.liveActivity) {
    await ctx.scheduler.runAfter(0, internal.apns.dispatch, { notificationId });
  } else {
    // Not enqueued here: the pool's enqueue writes state every push shares,
    // and inside ingest a burst conflicted on it until requests failed.
    await ctx.scheduler.runAfter(0, internal.notifyInternal.enqueueDelivery, { notificationId });
  }
  // Forwarders (Slack/Discord) fire with device delivery; a no-op when the
  // app has none.
  await ctx.scheduler.runAt(later ?? Date.now(), internal.forwarders.fanOut, { notificationId });
  // The first escalation check, `timeoutSec` after the push goes out.
  if (opts.ack) {
    const baseline = opts.deliverAt && opts.deliverAt > Date.now() ? opts.deliverAt : Date.now();
    await ctx.scheduler.runAt(baseline + opts.ack.timeoutSec * 1000, internal.ack.checkAck, { notificationId });
  }
}

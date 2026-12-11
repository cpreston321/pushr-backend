import type { MutationCtx } from '../_generated/server';
import type { Id } from '../_generated/dataModel';
import { internal } from '../_generated/api';

const INCIDENT_BATCH = 200;

/**
 * A monitor's outage history goes with it: incidents can carry error text
 * and a job's failure output, and their updates the owner's words. Bounded by
 * retention to 90 days of outages, which a flapping monitor can still make
 * more than one transaction should delete, so the rest go in later batches.
 */
export async function deleteIncidents(ctx: MutationCtx, kind: 'heartbeat' | 'uptime', id: string): Promise<void> {
  const rows = await ctx.db
    .query('monitorIncidents')
    .withIndex('by_monitor_and_startedAt', (q) => q.eq('monitorKind', kind).eq('monitorId', id))
    .take(INCIDENT_BATCH);
  for (const r of rows) {
    await deleteIncidentUpdates(ctx, r._id);
    await ctx.db.delete(r._id);
  }
  if (rows.length === INCIDENT_BATCH) {
    await ctx.scheduler.runAfter(0, internal.incidents.sweepMonitorIncidents, { kind, id });
  }
}

/** An incident's written updates; capped per incident (incidents.ts UPDATES_MAX). */
export async function deleteIncidentUpdates(ctx: MutationCtx, incidentId: Id<'monitorIncidents'>): Promise<void> {
  const updates = await ctx.db
    .query('incidentUpdates')
    .withIndex('by_incident_and_at', (q) => q.eq('incidentId', incidentId))
    .take(100);
  for (const u of updates) await ctx.db.delete(u._id);
}

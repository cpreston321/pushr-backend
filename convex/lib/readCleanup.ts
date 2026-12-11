import type { Doc } from '../_generated/dataModel';
import type { NotifAction } from './actionsLayout';
import type { ClearRead } from './clearRead';
import { alertStatus } from './monitors';

/** Where a push starts counting as high priority. */
const HIGH_PRIORITY = 7;

/** What Smart keeps: alarms, questions and anything sent as high priority. */
function isImportant(n: Doc<'notifications'>): boolean {
  if (n.ack || n.critical || (n.priority ?? 0) >= HIGH_PRIORITY) return true;
  return ((n.actions ?? []) as NotifAction[]).some((a) => a.kind !== 'open_url');
}

/** Whether a push was read before `cutoff`, nothing is still waiting on it, and `choice` lets it go. */
export function isDoneWith(n: Doc<'notifications'>, cutoff: number, choice: ClearRead): boolean {
  if (n.pending || n.readAt === undefined || n.readAt >= cutoff) return false;
  if (n.ack && n.acknowledgedAt === undefined) return false;
  if (choice === 'smart' && isImportant(n)) return false;
  // A monitor's "back up" push is only sent while its "down" one exists.
  const status = alertStatus(n);
  return status === undefined || status === 'recovered';
}

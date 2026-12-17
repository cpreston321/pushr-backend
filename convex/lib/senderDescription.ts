import { ConvexError } from 'convex/values';

/** One sentence on what a sender's pushes mean. The app and the dashboard count down to it. */
export const DESCRIPTION_MAX = 140;

/**
 * A description as saved: trimmed, or undefined for none. A longer one is
 * refused, except the one already saved, which predates the limit and is
 * passed back unchanged by every rename.
 */
export function cleanDescription(raw: string | undefined, saved?: string): string | undefined {
  const text = raw?.trim() || undefined;
  if (text && text.length > DESCRIPTION_MAX && text !== saved) {
    throw new ConvexError(`Keep the description to ${DESCRIPTION_MAX} characters, one sentence on what its pushes mean.`);
  }
  return text;
}

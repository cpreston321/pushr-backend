import type { Doc } from '../_generated/dataModel';
import { SELF_HOSTED } from './deployment';
import { appColor, initials } from '../mail/_layout';

/**
 * The avatar a push from a sender without a logo shows: its initials on its
 * hue, as the app draws it, from pushr.sh's /avatar.png. Null on a
 * self-hosted server, which mustn't reach pushr.sh, and for initials Inter
 * can't draw (the push keeps the app's icon, as before).
 */
export function initialsAvatarUrl(app: Pick<Doc<'sourceApps'>, '_id' | 'name'>): string | null {
  if (SELF_HOSTED) return null;
  const letters = initials(app.name);
  if (!/^[\p{Script=Latin}\p{Nd}]{1,2}$/u.test(letters)) return null;
  const origin = process.env.WEB_ORIGIN ?? 'https://pushr.sh';
  return `${origin}/avatar.png?i=${encodeURIComponent(letters)}&c=${appColor(app._id).slice(1)}`;
}

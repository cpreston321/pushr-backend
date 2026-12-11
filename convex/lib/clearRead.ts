/** Days after being read that pushes are deleted, or `smart`: routine ones after a day, the rest kept. */
export const CLEAR_READ = ['smart', 1, 3, 7, 30] as const;
export type ClearRead = (typeof CLEAR_READ)[number];

const WAITS: Record<Exclude<ClearRead, 'smart'>, string> = {
  1: 'a day',
  3: '3 days',
  7: 'a week',
  30: 'a month'
};

export const clearReadLabel = (choice: ClearRead | null) =>
  choice === null ? 'Never' : choice === 'smart' ? 'Smart' : `After ${WAITS[choice]}`;

export const clearReadAbout = (choice: ClearRead | null) =>
  choice === null
    ? 'Kept as long as your history'
    : choice === 'smart'
      ? 'Routine after a day, important kept'
      : 'On all your devices';

/** What to ask before pushes start going, or more of them do; null when the change deletes nothing new. */
export function clearReadWarning(from: ClearRead | null, to: ClearRead | null) {
  if (to === null || to === from) return null;
  if (to === 'smart') {
    if (from === 1) return null;
    return {
      title: 'Clean up routine pushes?',
      message:
        'Each routine push is deleted a day after you read it. Alarms, questions, high-priority pushes and shared senders are always kept.'
    };
  }
  if (from !== null && from !== 'smart' && to >= from) return null;
  return {
    title: `Delete pushes ${WAITS[to]} after reading?`,
    message: `Each push is deleted ${WAITS[to]} after you read it. Ones you read longer ago go in the next few hours. Alarms you haven’t acknowledged and pushes from shared senders are always kept.`
  };
}

export const CLEAR_READ_HELP = `
Clears out pushes you've read, on all your devices.
- **Never** keeps them as long as your history.
- **Smart** deletes routine ones a day after you read them, and keeps alarms, questions and high priority.
- **After a day** or longer deletes everything you read that long ago.
**Always kept:** unread pushes, alarms you haven't acknowledged, monitors that are still down, and everything in shared senders.
`;

/** For someone on an app they don't own: whose feeds their deletes reach, and that cleanup leaves it alone. */
export const sharedDeleteNote = (role: 'editor' | 'viewer', cleanup: boolean) =>
  [
    role === 'editor'
      ? 'Deleting a push here deletes it for everyone.'
      : 'Deleting a push only takes it out of your feed.',
    cleanup && 'Automatic cleanup of read pushes skips this sender.'
  ]
    .filter(Boolean)
    .join(' ');

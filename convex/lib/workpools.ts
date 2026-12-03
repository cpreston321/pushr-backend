import { Workpool } from '@convex-dev/workpool';
import { components } from '../_generated/api';

/**
 * Pool for Expo Push deliveries. Retry 3× since the Expo push API
 * occasionally 502s and we don't want one flake to drop notifications.
 *
 * At most this many deliveries run at once, across every user; the rest
 * queue. Raise PUSH_POOL_PARALLELISM only within the backend's own limit on
 * concurrent actions, or deliveries crowd out the HTTP routes.
 */
export const pushPool = new Workpool(components.pushPool, {
  maxParallelism: Number(process.env.PUSH_POOL_PARALLELISM) || 10,
  retryActionsByDefault: true,
  defaultRetryBehavior: {
    maxAttempts: 3,
    initialBackoffMs: 500,
    base: 2
  }
});

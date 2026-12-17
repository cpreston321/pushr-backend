import { Resend } from '@convex-dev/resend';
import { components, internal } from '../_generated/api';

/**
 * Resend through its Convex component: sends are queued, batched, retried
 * and kept to Resend's rate limit, and with RESEND_WEBHOOK_SECRET set the
 * webhook (http.ts `/resend-webhook`) reports deliveries, bounces and spam
 * complaints to emailEvents.ts. Made per use so it reads the key the
 * deployment has now.
 */
export function resend(): Resend {
  return new Resend(components.resend, {
    apiKey: process.env.RESEND_API_KEY ?? '',
    webhookSecret: process.env.RESEND_WEBHOOK_SECRET ?? '',
    testMode: false,
    onEmailEvent: internal.emailEvents.onEvent
  });
}

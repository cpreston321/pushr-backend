import type { Adapter } from './types';

/**
 * Stripe webhook adapter.
 *
 * Every Stripe event is `{ id, type, livemode, data: { object } }`. The events
 * people subscribe a phone to (money in, money that failed to come in,
 * subscriptions starting and ending, disputes, payouts) get written-out
 * titles; any other event still arrives, titled after its type, at low
 * priority. Each links to the object in the Dashboard.
 */
export const stripeAdapter: Adapter = (payload) => {
  if (!isObject(payload) || typeof payload.type !== 'string' || !isObject(payload.data)) return null;
  const type = payload.type;
  const obj: Record<string, any> = isObject(payload.data.object) ? payload.data.object : {};
  const live = payload.livemode === true;
  const amount = (minor: unknown, currency: unknown = obj.currency) => formatMoney(minor, currency);
  const who = customerName(obj);
  const base = { eventType: type, data: { provider: 'stripe', type, livemode: live, id: obj.id } };
  const link = (path: string) => `https://dashboard.stripe.com/${live ? '' : 'test/'}${path}`;
  const test = live ? '' : ' (test)';

  switch (type) {
    case 'payment_intent.succeeded':
    case 'charge.succeeded':
      return {
        ...base,
        title: `Payment received${test}`,
        body: join(amount(obj.amount_received ?? obj.amount), who, obj.description),
        url: link(`payments/${obj.payment_intent ?? obj.id}`)
      };
    case 'checkout.session.completed':
      return {
        ...base,
        title: `Checkout completed${test}`,
        body: join(amount(obj.amount_total), who),
        url: obj.payment_intent ? link(`payments/${obj.payment_intent}`) : undefined
      };
    case 'invoice.paid':
    case 'invoice.payment_succeeded':
      return {
        ...base,
        title: `Invoice paid${test}`,
        body: join(amount(obj.amount_paid), who, obj.number && `#${obj.number}`),
        url: link(`invoices/${obj.id}`)
      };
    case 'invoice.payment_failed':
    case 'payment_intent.payment_failed':
    case 'charge.failed': {
      const reason = obj.last_payment_error?.message ?? obj.failure_message;
      return {
        ...base,
        title: `Payment failed${test}`,
        body: join(amount(obj.amount_due ?? obj.amount), who, reason),
        priority: 7,
        url: type.startsWith('invoice') ? link(`invoices/${obj.id}`) : link(`payments/${obj.payment_intent ?? obj.id}`)
      };
    }
    case 'charge.refunded':
      return {
        ...base,
        title: `Refund issued${test}`,
        body: join(amount(obj.amount_refunded), who),
        url: link(`payments/${obj.payment_intent ?? obj.id}`)
      };
    case 'charge.dispute.created':
      return {
        ...base,
        title: `New dispute${test}`,
        body: join(amount(obj.amount), humanize(obj.reason)),
        priority: 8,
        url: link(`disputes/${obj.id}`)
      };
    case 'customer.subscription.created':
      return {
        ...base,
        title: `New subscription${test}`,
        body: join(planName(obj), planPrice(obj)),
        url: link(`subscriptions/${obj.id}`)
      };
    case 'customer.subscription.deleted':
      return {
        ...base,
        title: `Subscription canceled${test}`,
        body: join(planName(obj), humanize(obj.cancellation_details?.reason)),
        url: link(`subscriptions/${obj.id}`)
      };
    case 'customer.subscription.trial_will_end':
      return {
        ...base,
        title: `Trial ends soon${test}`,
        body: join(planName(obj), typeof obj.trial_end === 'number' && `ends ${new Date(obj.trial_end * 1000).toISOString().slice(0, 10)}`),
        url: link(`subscriptions/${obj.id}`)
      };
    case 'payout.paid':
      return { ...base, title: `Payout sent${test}`, body: amount(obj.amount) ?? '', url: link(`payouts/${obj.id}`) };
    case 'payout.failed':
      return {
        ...base,
        title: `Payout failed${test}`,
        body: join(amount(obj.amount), obj.failure_message),
        priority: 8,
        url: link(`payouts/${obj.id}`)
      };
    default:
      return {
        ...base,
        title: `${humanize(type) ?? type}${test}`,
        body: join(amount(obj.amount), who, typeof obj.id === 'string' && obj.id),
        priority: 4,
        url: link(`events/${payload.id}`)
      };
  }
};

// Amounts come in the currency's smallest unit; these have no minor unit.
const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']);

export function formatMoney(minor: unknown, currency: unknown): string | undefined {
  if (typeof minor !== 'number' || typeof currency !== 'string') return undefined;
  const code = currency.toLowerCase();
  const value = ZERO_DECIMAL.has(code) ? minor : minor / 100;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code.toUpperCase() }).format(value);
  } catch {
    return `${value.toFixed(ZERO_DECIMAL.has(code) ? 0 : 2)} ${code.toUpperCase()}`;
  }
}

function customerName(obj: Record<string, any>): string | undefined {
  const details = obj.customer_details ?? obj.billing_details;
  return firstString(details?.name, obj.customer_name, details?.email, obj.customer_email, obj.receipt_email);
}

function planName(sub: Record<string, any>): string | undefined {
  const item = sub.items?.data?.[0];
  return firstString(item?.price?.nickname, item?.plan?.nickname, item?.price?.product?.name);
}

function planPrice(sub: Record<string, any>): string | undefined {
  const price = sub.items?.data?.[0]?.price;
  const money = formatMoney(price?.unit_amount, price?.currency);
  const every = price?.recurring?.interval;
  return money && typeof every === 'string' ? `${money}/${every}` : money;
}

function humanize(s: unknown): string | undefined {
  if (typeof s !== 'string' || !s) return undefined;
  const words = s.replace(/[._]/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function join(...parts: unknown[]): string {
  return parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join(' · ');
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((v): v is string => typeof v === 'string' && v.length > 0);
}

function isObject(v: unknown): v is Record<string, any> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

import type { Adapter } from './types';

/**
 * Uptime Kuma webhook adapter (the Webhook notification type, JSON body).
 *
 * Payload: `{ heartbeat: { status, msg, ping, time } | null,
 *             monitor: { name, url, hostname, type } | null, msg }`.
 * Status 0 is down, 1 up, 2 pending, 3 maintenance. Kuma's "Test" button
 * sends only `msg`, which arrives as a plain push so setup can be checked.
 */
const STATUS: Record<number, { word: string; priority: number }> = {
  0: { word: 'is down', priority: 8 },
  1: { word: 'is up', priority: 5 },
  2: { word: 'is pending', priority: 6 },
  3: { word: 'is in maintenance', priority: 4 }
};

export const uptimeKumaAdapter: Adapter = (payload) => {
  if (!isObject(payload)) return null;
  const heartbeat: Record<string, any> | null = isObject(payload.heartbeat) ? payload.heartbeat : null;
  const monitor: Record<string, any> | null = isObject(payload.monitor) ? payload.monitor : null;
  const msg = typeof payload.msg === 'string' ? payload.msg : '';

  if (!heartbeat || !monitor) {
    if (!msg) return null;
    return { title: 'Uptime Kuma', body: msg, eventType: 'test', data: { provider: 'uptime-kuma' } };
  }

  const name = typeof monitor.name === 'string' && monitor.name ? monitor.name : 'Monitor';
  const status = typeof heartbeat.status === 'number' ? STATUS[heartbeat.status] : undefined;
  const target = typeof monitor.url === 'string' && /^https?:\/\//.test(monitor.url) ? monitor.url : undefined;
  const ping = typeof heartbeat.ping === 'number' ? `${Math.round(heartbeat.ping)} ms` : undefined;
  const detail = typeof heartbeat.msg === 'string' && heartbeat.msg ? heartbeat.msg : undefined;

  return {
    title: `${name} ${status?.word ?? 'changed status'}`,
    body: [detail, heartbeat.status === 1 ? ping : undefined].filter(Boolean).join(' · ') || msg,
    priority: status?.priority ?? 6,
    url: target,
    eventType: status ? `monitor.${status.word.split(' ').pop()}` : 'monitor.status',
    data: { provider: 'uptime-kuma', monitor: name, status: heartbeat.status }
  };
};

function isObject(v: unknown): v is Record<string, any> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

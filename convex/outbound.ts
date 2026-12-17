'use node';

import { v } from 'convex/values';
import { internalAction } from './_generated/server';
import { pinnedFetch, PrivateAddressError, UnresolvedHostError } from './lib/pinnedFetch';

/**
 * One request to an address a user chose, from a Node action so the
 * connection can be held to public addresses (lib/pinnedFetch.ts). Callers
 * check the URL itself first (lib/safeUrl.ts); this settles where it really
 * goes. Redirects come back as their 3xx, never followed. The body is read
 * only up to `maxBytes` (0 skips it), so a huge response costs nothing.
 */
export const request = internalAction({
  args: {
    url: v.string(),
    method: v.string(),
    headers: v.optional(v.record(v.string(), v.string())),
    body: v.optional(v.string()),
    timeoutMs: v.number(),
    maxBytes: v.number()
  },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      status: v.number(),
      contentType: v.union(v.string(), v.null()),
      contentLength: v.union(v.number(), v.null()),
      body: v.optional(v.bytes()),
      truncated: v.boolean(),
      latencyMs: v.number()
    }),
    v.object({
      ok: v.literal(false),
      reason: v.union(v.literal('private'), v.literal('unresolved'), v.literal('timeout'), v.literal('failed')),
      message: v.string(),
      latencyMs: v.number()
    })
  ),
  handler: async (_ctx, args) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), args.timeoutMs);
    const started = Date.now();
    try {
      const res = await pinnedFetch(args.url, { method: args.method, headers: args.headers, body: args.body, signal: controller.signal });
      const latencyMs = Date.now() - started;
      const length = res.headers.get('content-length');
      let body: ArrayBuffer | undefined;
      let truncated = false;
      if (args.maxBytes > 0 && res.body) {
        const read = await readUpTo(res.body, args.maxBytes);
        body = read.bytes.slice().buffer;
        truncated = read.truncated;
      } else {
        await res.body?.cancel().catch(() => {});
      }
      return {
        ok: true as const,
        status: res.status,
        contentType: res.headers.get('content-type'),
        contentLength: length === null ? null : Number(length),
        ...(body ? { body } : {}),
        truncated,
        latencyMs
      };
    } catch (err) {
      const latencyMs = Date.now() - started;
      const reason: 'private' | 'unresolved' | 'timeout' | 'failed' =
        err instanceof PrivateAddressError || errorCause(err) instanceof PrivateAddressError
          ? 'private'
          : err instanceof UnresolvedHostError || errorCause(err) instanceof UnresolvedHostError
            ? 'unresolved'
            : controller.signal.aborted
              ? 'timeout'
              : 'failed';
      return { ok: false as const, reason, message: (err instanceof Error ? err.message : String(err)).slice(0, 200), latencyMs };
    } finally {
      clearTimeout(timer);
    }
  }
});

const errorCause = (err: unknown) => (err instanceof Error ? err.cause : undefined);

async function readUpTo(stream: ReadableStream<Uint8Array>, max: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > max) {
      chunks.push(value.subarray(0, max - size));
      size = max;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return { bytes, truncated };
}

import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { ActionCtx } from '../_generated/server';
import { LOGO_MAX_BYTES } from './logoBlob';
import { hostToResolve, unsafeCallbackReason } from './safeUrl';

const FETCH_TIMEOUT_MS = 10_000;

/**
 * Downloads a logo an agent named by URL into storage. The same guards as
 * action callbacks (public https hosts only, no redirects), since the fetch
 * goes out from pushr's servers. The type comes from the bytes, not the
 * server's header: storage serves the blob under it, to anyone.
 */
export async function fetchLogo(ctx: ActionCtx, raw: string): Promise<Id<'_storage'>> {
  const unsafe = unsafeCallbackReason(raw)?.replace('callbackUrl', 'logo_url');
  if (unsafe) throw new Error(unsafe);
  const host = hostToResolve(raw);
  if (host) {
    const resolved = await ctx.runAction(internal.resolveHost.privateReason, { host });
    if (resolved === 'private') throw new Error('logo_url must be a public host');
    if (resolved === 'unresolved') throw new Error(`Couldn't find ${host}`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let bytes: Uint8Array;
  try {
    const res = await fetch(raw, { redirect: 'manual', signal: controller.signal, headers: { 'User-Agent': 'pushr/1.0' } });
    if (res.status >= 300 && res.status < 400) throw new Error(`logo_url redirects (HTTP ${res.status}); give the image's final address`);
    if (!res.ok) throw new Error(`logo_url answered HTTP ${res.status}`);
    if (Number(res.headers.get('content-length') ?? 0) > LOGO_MAX_BYTES) throw new Error('The logo is over 5 MB');
    bytes = await readCapped(res);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw new Error('The logo took too long to download', { cause: err });
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  const type = imageType(bytes);
  if (!type) throw new Error('The logo must be a PNG, JPEG, WebP or HEIC image');
  return await ctx.storage.store(new Blob([bytes as BlobPart], { type }));
}

async function readCapped(res: Response): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LOGO_MAX_BYTES) {
      await reader.cancel();
      throw new Error('The logo is over 5 MB');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** The image type the bytes start like, among the ones a logo may be; null for anything else. */
export function imageType(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 4) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 12 && ascii(b, 4, 8) === 'ftyp' && ['heic', 'heix', 'hevc', 'mif1', 'msf1'].includes(ascii(b, 8, 12))) {
    return 'image/heic';
  }
  return null;
}

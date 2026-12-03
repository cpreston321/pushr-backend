/**
 * Web-crypto HMAC verification for webhook signatures.
 *
 * `verifyHmacSha256` takes `sha256=<hex>` (GitHub's X-Hub-Signature-256) or
 * bare `<hex>` (Sentry). Stripe and Vercel have schemes of their own below.
 */
export async function verifyHmacSha256(rawBody: string, header: string | null, secret: string): Promise<boolean> {
  if (!header) return false;
  const provided = header.startsWith('sha256=') ? header.slice(7) : header;
  return constantTimeEqual(await hmacHex('SHA-256', secret, rawBody), provided);
}

/** Vercel: `x-vercel-signature: <hex>`, HMAC-SHA1 of the raw body. */
export async function verifyHmacSha1(rawBody: string, header: string | null, secret: string): Promise<boolean> {
  if (!header) return false;
  return constantTimeEqual(await hmacHex('SHA-1', secret, rawBody), header.trim());
}

/** How old a signed Stripe event may be, so a captured request can't be replayed later. */
export const STRIPE_TOLERANCE_SEC = 300;

/**
 * Stripe: `Stripe-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>…]`, each v1
 * an HMAC-SHA256 of `<t>.<raw body>`. More than one v1 appears while a secret
 * is being rolled; any match passes.
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowMs = Date.now()
): Promise<boolean> {
  if (!header) return false;
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2).map((s) => s.trim());
    if (k === 't') timestamp = v;
    else if (k === 'v1' && v) signatures.push(v);
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > STRIPE_TOLERANCE_SEC) return false;
  const expected = await hmacHex('SHA-256', secret, `${timestamp}.${rawBody}`);
  return signatures.some((s) => constantTimeEqual(expected, s));
}

async function hmacHex(hash: 'SHA-1' | 'SHA-256', secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqual(expected: string, provided: string): boolean {
  if (expected.length !== provided.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) {
    mismatch |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return mismatch === 0;
}

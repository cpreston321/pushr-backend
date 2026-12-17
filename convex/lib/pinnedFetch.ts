'use node';

import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { isPrivateAddress } from './safeUrl';

/** Thrown when a host resolves to an address inside a private network. */
export class PrivateAddressError extends Error {
  constructor(host: string) {
    super(`${host} resolves to a private address`);
    this.name = 'PrivateAddressError';
  }
}

/** Thrown when a host doesn't resolve at all. */
export class UnresolvedHostError extends Error {
  constructor(host: string) {
    super(`Couldn't find ${host}`);
    this.name = 'UnresolvedHostError';
  }
}

/**
 * The DNS lookup the socket connects with: refuses the connection if any
 * address the name resolves to is private. Because the check and the
 * connection use the same answer, a name can't pass with a public address and
 * then connect to a private one (DNS rebinding).
 */
export const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...(options as LookupOptions), all: true, verbatim: true }, (err, addresses: LookupAddress[]) => {
    if (err || addresses.length === 0) return callback(err ?? new UnresolvedHostError(hostname), '', 4);
    if (addresses.some((a) => isPrivateAddress(a.address))) return callback(new PrivateAddressError(hostname), '', 4);
    if ((options as LookupOptions).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

/**
 * `fetch` for addresses a user chose (uptime checks, action callbacks, logo
 * URLs): connects only to public addresses, never follows redirects (the
 * caller sees the 3xx), and returns a standard Response. Node only.
 */
export function pinnedFetch(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {}
): Promise<Response> {
  const target = new URL(url);
  const client = target.protocol === 'https:' ? https : target.protocol === 'http:' ? http : null;
  if (!client) return Promise.reject(new TypeError(`Unsupported protocol ${target.protocol}`));
  // Node connects to an IP address without a lookup, so those are checked here.
  const literal = target.hostname.replace(/^\[|\]$/g, '');
  if (isIP(literal) && isPrivateAddress(literal)) return Promise.reject(new PrivateAddressError(literal));
  return new Promise((resolve, reject) => {
    const req = client.request(
      target,
      { method: init.method ?? 'GET', headers: init.headers, lookup: publicOnlyLookup, signal: init.signal },
      (res) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) for (const v of value) headers.append(name, v);
          else if (value !== undefined) headers.set(name, value);
        }
        const status = res.statusCode ?? 0;
        // A Response can't carry a body for these statuses.
        const empty = status === 204 || status === 304 || init.method === 'HEAD';
        if (empty) res.resume();
        resolve(
          new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), {
            status: status < 200 || status > 599 ? 502 : status,
            headers
          })
        );
      }
    );
    req.on('error', reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}

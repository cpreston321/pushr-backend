import type { Adapter } from './types';

/**
 * The address for anything without its own adapter. A title and body come
 * from the address itself (`&title=Order {{name}}`, with fields of what was
 * sent filled in), else from the fields a sender would use, else the push
 * lists what arrived, by the names `{{…}}` takes.
 */
export const customAdapter: Adapter = (payload, _headers, query = new URLSearchParams()) => {
  const fields = isObject(payload) ? payload : {};
  const pick = (names: string[]) => {
    for (const name of names) {
      const value = text(fields[name]);
      if (value) return value;
    }
    return undefined;
  };
  const written = (name: string) =>
    query
      .get(name)
      ?.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, path: string) => text(at(payload, path)) ?? '')
      .trim() || undefined;

  const title = written('title') ?? pick(['title', 'subject']);
  const body =
    written('body') ??
    pick(['body', 'message', 'text', 'content']) ??
    (typeof payload === 'string' ? payload.trim() || undefined : undefined) ??
    (title ? undefined : listed(payload));
  if (!title && !body) return null;

  const priority = Number(query.get('priority') ?? text(fields.priority));
  return {
    title: title && body ? title : 'New message',
    body: body ?? title!,
    priority: priority >= 1 && priority <= 10 ? priority : undefined,
    url: written('url') ?? pick(['url', 'link']),
    image: pick(['image']),
    data: { provider: 'custom' }
  };
};

/** JSON, a form, or plain text, whichever the sender happens to use. */
export function parseLoosely(raw: string, headers: Headers): unknown {
  if (headers.get('content-type')?.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return raw;
  }
}

const LISTED = 8;

function listed(payload: unknown): string | undefined {
  const lines: string[] = [];
  const walk = (value: unknown, path: string, depth: number) => {
    if (lines.length >= LISTED) return;
    const shown = text(value);
    if (shown) lines.push(path ? `${path}: ${shown.slice(0, 80)}` : shown);
    else if (typeof value === 'object' && value !== null && depth < 4) {
      for (const [key, child] of Object.entries(value)) {
        walk(child, path ? `${path}.${key}` : key, depth + 1);
        if (lines.length >= LISTED) return;
      }
    }
  };
  walk(payload, '', 0);
  return lines.join('\n') || undefined;
}

function at(value: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (v, key) =>
        typeof v === 'object' && v !== null && Object.hasOwn(v, key)
          ? (v as Record<string, unknown>)[key]
          : undefined,
      value
    );
}

function text(v: unknown): string | undefined {
  if (typeof v === 'string') return v.trim() || undefined;
  return typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

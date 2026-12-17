export type SessionKind = 'phone' | 'tablet' | 'computer';

export type SessionLabel = {
  /** "iPhone Air", "Chrome on macOS" */
  name: string;
  /** "pushr app", "Web" */
  via: string;
  kind: SessionKind;
};

/**
 * Names a session from what signed it in. The app sends its model name
 * (deviceName); browsers only have their user agent. The app's own requests
 * carry CFNetwork/Darwin on iOS and okhttp on Android.
 */
export function describeSession({ deviceName, userAgent }: { deviceName?: string | null; userAgent?: string | null }): SessionLabel {
  const ua = userAgent ?? '';
  if (/CFNetwork|Darwin\//.test(ua) && !/Mozilla/.test(ua)) {
    const name = deviceName || 'iPhone';
    return { name, via: 'pushr app', kind: /iPad/.test(name) ? 'tablet' : /Mac/.test(name) ? 'computer' : 'phone' };
  }
  if (/okhttp/i.test(ua) || (deviceName && !/Mozilla/.test(ua))) {
    const name = deviceName || 'Android phone';
    return { name, via: 'pushr app', kind: /tablet|tab\b|pad/i.test(name) ? 'tablet' : 'phone' };
  }
  if (!/Mozilla/.test(ua)) return { name: 'Unknown device', via: 'Web', kind: 'computer' };
  const os = osOf(ua);
  return { name: `${browserOf(ua)} on ${os.name}`, via: 'Web', kind: os.kind };
}

function browserOf(ua: string): string {
  if (/Edg(A|iOS)?\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'A browser';
}

function osOf(ua: string): { name: string; kind: SessionKind } {
  if (/iPad/.test(ua)) return { name: 'iPad', kind: 'tablet' };
  if (/iPhone|iPod/.test(ua)) return { name: 'iPhone', kind: 'phone' };
  if (/Android/.test(ua)) return { name: 'Android', kind: /Mobile/.test(ua) ? 'phone' : 'tablet' };
  if (/CrOS/.test(ua)) return { name: 'ChromeOS', kind: 'computer' };
  if (/Mac OS X|Macintosh/.test(ua)) return { name: 'macOS', kind: 'computer' };
  if (/Windows/.test(ua)) return { name: 'Windows', kind: 'computer' };
  if (/Linux/.test(ua)) return { name: 'Linux', kind: 'computer' };
  return { name: 'an unknown system', kind: 'computer' };
}

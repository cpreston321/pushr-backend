const QUARTER_HOUR = 15 * 60 * 1000;
const CACHE_MAX = 5000;

const formats = new Map<string, Intl.DateTimeFormat>();
const times = new Map<string, { day: string; hour: number }>();

function formatFor(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23'
    });
    formats.set(timeZone, format);
  }
  return format;
}

/** The day ("YYYY-MM-DD") and hour a clock in `timeZone` shows at `at`; UTC when the zone is missing or unknown. */
export function localTime(at: number, timeZone = 'UTC'): { day: string; hour: number } {
  // Every zone is a whole number of quarter hours from UTC, so one answer serves the quarter.
  const quarter = Math.floor(at / QUARTER_HOUR);
  const key = `${timeZone} ${quarter}`;
  const known = times.get(key);
  if (known) return known;
  let format: Intl.DateTimeFormat;
  try {
    format = formatFor(timeZone);
  } catch {
    return localTime(at);
  }
  const part: Record<string, string> = {};
  for (const p of format.formatToParts(quarter * QUARTER_HOUR)) part[p.type] = p.value;
  const time = { day: `${part.year}-${part.month}-${part.day}`, hour: Number(part.hour) % 24 };
  if (times.size >= CACHE_MAX) times.clear();
  times.set(key, time);
  return time;
}

/** The last `count` days in `timeZone`, oldest first, ending with the one holding `at`. */
export function localDays(at: number, count: number, timeZone?: string): string[] {
  const today = Date.parse(`${localTime(at, timeZone).day}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) =>
    new Date(today - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10)
  );
}

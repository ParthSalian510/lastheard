export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Local time for one time zone. Works for half-hour zones and when the clocks change. */
export type Zone = {
  /** Milliseconds to add to UTC to get local time. */
  offset(t: number): number;
  weekend(localDay: number): boolean;
};

export function makeZone(name: string, weekend: number[] = [6, 0]): Zone {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: name, hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
  });
  const known = new Map<number, number>();
  const step = 15 * MINUTE;
  return {
    offset(t) {
      const at = Math.floor(t / step) * step;
      let found = known.get(at);
      if (found === undefined) {
        const p: Record<string, number> = {};
        for (const { type, value } of format.formatToParts(at)) p[type] = Number(value);
        found = Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute) - at;
        if (known.size > 20_000) known.clear();
        known.set(at, found);
      }
      return found;
    },
    // Day 0 (1 January 1970) was a Thursday.
    weekend: (day) => weekend.includes((((day + 4) % 7) + 7) % 7),
  };
}

export type LocalHour = { day: number; hour: number; start: number; end: number };

export function localHour(zone: Zone, t: number): LocalHour {
  const local = t + zone.offset(t);
  const into = ((local % HOUR) + HOUR) % HOUR;
  const day = Math.floor(local / DAY);
  return { day, hour: Math.floor((local - day * DAY) / HOUR), start: t - into, end: t - into + HOUR };
}

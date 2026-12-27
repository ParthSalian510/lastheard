import { HOUR, MINUTE, localHour, type Zone } from "./zone.ts";

/** What was heard from one source in one local hour. */
export type HourRecord = { start: number; first: number; last: number; longest: number };
export type Span = { from: number; to: number };

/** Hours of the day in which a source normally speaks, and its longest normal pause inside them. */
export type Rhythm = {
  hours: boolean[];
  pause: number;
  /** Set if it speaks every such day: how long after midnight a day without a word is worth reporting. */
  by?: number;
};
export type Profile = {
  weekday: Rhythm;
  weekend: Rhythm;
  /** Longest pause by the clock, for sources with no regular hours. */
  clockPause: number;
  /** A fixed limit from the settings. It replaces everything learned. */
  limit?: number;
};

export const RULE = {
  days: 10,
  /** Of the last ten such days, how many may miss an hour that still counts as normal. */
  mayMiss: 1,
  times: 3,
  least: 10 * MINUTE,
  /** A source must have spoken on this many such days, without a miss, before one silent day is reported. */
  daily: 5,
  dailyMargin: HOUR,
  /** Only for sources whose first word comes at about the same time each day. */
  dailySpread: 2 * HOUR,
};

const overlaps = (spans: Span[], from: number, to: number) => spans.some((s) => s.from < to && s.to > from);

/**
 * Learns from the complete days between `since` and `now`. `skip` holds the times that must not be
 * learned from: silences that raised an alert, maintenance, and times when nobody was listening.
 */
export function learn(records: HourRecord[], since: number, now: number, skip: Span[], zone: Zone): Profile {
  const heard = new Map(records.map((r) => [r.start, r]));
  type Cell = { hour: number; record: HourRecord | undefined; skipped: boolean };
  const days = { weekday: new Map<number, Cell[]>(), weekend: new Map<number, Cell[]>() };
  const today = localHour(zone, now).day;
  const firstDay = localHour(zone, since).day;

  // Enough days back to hold ten weekend days.
  let t = localHour(zone, Math.max(since, now - 40 * 24 * HOUR)).start;
  const oldest = localHour(zone, t).day;
  while (t < now) {
    const h = localHour(zone, t);
    if (h.day >= today) break;
    if (h.day > firstDay && h.day > oldest) {
      const kind = days[zone.weekend(h.day) ? "weekend" : "weekday"];
      if (!kind.has(h.day)) kind.set(h.day, []);
      kind.get(h.day)!.push({ hour: h.hour, record: heard.get(h.start), skipped: overlaps(skip, h.start, h.end) });
    }
    t = h.end;
  }

  // For jobs that run once a day. The margin grows with how much their start time varies.
  const spokenBy = (recent: Cell[][]): number | undefined => {
    const whole = recent.filter((day) => !day.some((c) => c.skipped));
    const firsts = whole.map((day) => {
      const c = day.find((x) => x.record);
      return c ? c.hour * HOUR + c.record!.first - c.record!.start : undefined;
    });
    if (firsts.length < RULE.daily || firsts.includes(undefined)) return undefined;
    const latest = Math.max(...(firsts as number[]));
    const spread = latest - Math.min(...(firsts as number[]));
    if (spread > RULE.dailySpread) return undefined;
    const by = latest + Math.max(RULE.dailyMargin, spread);
    return by < 24 * HOUR ? by : undefined;
  };

  const rhythm = (kind: Map<number, Cell[]>): Rhythm => {
    const recent = [...kind.values()].slice(-RULE.days);
    const seen = new Array<number>(24).fill(0);
    const spoke = new Array<number>(24).fill(0);
    for (const day of recent) for (const c of day) {
      if (c.skipped) continue;
      seen[c.hour]!++;
      if (c.record) spoke[c.hour]!++;
    }
    const hours = seen.map((n, i) => n > 0 && spoke[i]! >= (n >= RULE.days ? n - RULE.mayMiss : n));
    let pause = 0;
    let carried = 0;
    for (const day of recent) for (const c of day) {
      if (!hours[c.hour]) continue;
      if (c.skipped) carried = 0;
      else if (!c.record) carried += HOUR;
      else {
        pause = Math.max(pause, carried + c.record.first - c.record.start, c.record.longest);
        carried = c.record.start + HOUR - c.record.last;
      }
    }
    return { hours, pause, by: spokenBy(recent) };
  };

  let clockPause = 0;
  const sorted = [...records].sort((a, b) => a.start - b.start);
  sorted.forEach((r, i) => {
    const before = sorted[i - 1];
    clockPause = Math.max(clockPause, r.longest);
    if (before && !overlaps(skip, before.last, r.first)) clockPause = Math.max(clockPause, r.first - before.last);
  });
  return { weekday: rhythm(days.weekday), weekend: rhythm(days.weekend), clockPause };
}

export const hasHours = (p: Profile) => p.weekday.hours.includes(true) || p.weekend.hours.includes(true);


/**
 * When a silence that began at `last` becomes too long. Only normal hours count. A silence can run
 * from a weekday into a weekend, so each part is counted as a share of what its own rhythm allows.
 * `share` below 1 gives an earlier moment on the same scale. Returns undefined if not before `until`.
 */
export function dueAt(p: Profile, last: number, until: number, blind: Span[], zone: Zone, share = 1): number | undefined {
  const regular = p.limit === undefined && (hasHours(p) || p.weekday.by !== undefined || p.weekend.by !== undefined);
  const clock = p.limit ?? Math.max(RULE.least, RULE.times * p.clockPause);
  const spokeOn = localHour(zone, last).day;
  let used = 0;
  let t = last;
  while (t < until) {
    const away = blind.find((s) => s.from <= t && s.to > t);
    if (away) { t = away.to; continue; }
    let end = until;
    let allowed = clock;
    let counts = true;
    let daily: number | undefined;
    if (regular) {
      const h = localHour(zone, t);
      const r = zone.weekend(h.day) ? p.weekend : p.weekday;
      end = Math.min(end, h.end);
      if (hasHours(p)) {
        counts = r.hours[h.hour]!;
        allowed = Math.max(RULE.least, RULE.times * r.pause);
      }
      if (r.by !== undefined && h.day > spokeOn) {
        const at = h.start - h.hour * HOUR + r.by;
        if (at >= t && at < h.end && !overlaps(blind, h.start - h.hour * HOUR, at)) daily = at;
      }
    }
    for (const s of blind) if (s.from > t && s.from < end) end = s.from;
    if (counts) {
      const due = t + (share - used) * allowed;
      if (due <= end && due <= (daily ?? due)) return due;
      used += (end - t) / allowed;
    }
    if (daily !== undefined && daily <= until) return daily;
    t = end;
  }
  return undefined;
}

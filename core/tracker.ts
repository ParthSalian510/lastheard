import { dueAt, hasHours, learn, type HourRecord, type Profile, type Rhythm, type Span } from "./rule.ts";
import { DAY, HOUR, MINUTE, localHour, type Zone } from "./zone.ts";

export const TIMING = {
  learning: 7 * DAY,
  /** While learning, only a silence this long is reported. */
  learningLimit: 3 * DAY,
  /** A collector that cannot be read for this long is reported. A restart takes seconds. */
  collectorLost: 5 * MINUTE,
  /** Longer than this between two readings, and Lastheard was not listening. */
  blindAfter: 2 * MINUTE,
  /** After a collector recovers, the rest of its sources get this long to come back. */
  settle: 10 * MINUTE,
  keep: 40 * DAY,
  mostSources: 5000,
};

/** What the settings say about one source. */
export type Choice = { limit?: number; ignore?: boolean; learnSilences?: boolean; maintenance: Span[] };

export type Source = {
  collector: string;
  name: string;
  first: number;
  last: number;
  count: number;
  hours: HourRecord[];
  /** Silences that raised an alert. They are not learned as normal. */
  skip: Span[];
  /** Set while the source is reported as quiet. */
  alerted?: number;
};

export type Collector = {
  name: string;
  started: number;
  read: number | undefined;
  lost?: number;
  blind: Span[];
  quiet?: { since: number; members: string[] };
  settleUntil?: number;
  unnamed: number;
  full: boolean;
};

export type Event =
  | { type: "quiet"; collector: string; name: string; last: number; at: number; normal?: number; someHours: boolean; by?: number; limit?: number; learning: boolean }
  | { type: "back"; collector: string; name: string; last: number; at: number }
  | { type: "collector-lost"; collector: string; last: number | undefined; at: number }
  | { type: "collector-back"; collector: string; at: number }
  | { type: "most-quiet"; collector: string; since: number; at: number; silent: number; expected: number }
  | { type: "most-back"; collector: string; since: number; at: number };

export type State = "speaking" | "learning" | "quiet" | "ignored" | "unknown";

type Cache = { profile: Profile; day: number; due?: number; askAgain?: number };

/** Turns counts into events. The time is always passed in, so weeks can be replayed in seconds. */
export class Tracker {
  readonly sources = new Map<string, Source>();
  readonly collectors = new Map<string, Collector>();
  /** Ids of sources that changed since the last time they were saved. */
  readonly changed = new Set<string>();
  private cache = new Map<string, Cache>();
  private zone: Zone;
  private choice: (name: string) => Choice;

  constructor(zone: Zone, choice: (name: string) => Choice = () => ({ maintenance: [] })) {
    this.zone = zone;
    this.choice = choice;
  }

  static id = (collector: string, name: string) => JSON.stringify([collector, name]);

  collector(name: string, now: number): Collector {
    let c = this.collectors.get(name);
    if (!c) this.collectors.set(name, (c = { name, started: now, read: undefined, blind: [], unnamed: 0, full: false }));
    return c;
  }

  private of = (c: Collector) => [...this.sources.values()].filter((s) => s.collector === c.name);

  /** One reading of a collector. `counts` is undefined if it could not be read. */
  observe(now: number, collector: string, counts: Map<string, number> | undefined): Event[] {
    const c = this.collector(collector, now);
    const events: Event[] = [];
    if (!counts) {
      if (c.lost === undefined && now - (c.read ?? c.started) >= TIMING.collectorLost) {
        c.lost = now;
        events.push({ type: "collector-lost", collector, last: c.read, at: now });
      }
      return events;
    }

    const wasBlind = c.read !== undefined && now - c.read > TIMING.blindAfter;
    if (wasBlind) {
      c.blind.push({ from: c.read!, to: now });
      c.blind = c.blind.filter((s) => s.to > now - TIMING.keep);
      for (const s of this.of(c)) this.forgetDue(s);
    }
    if (c.lost !== undefined) {
      c.lost = undefined;
      events.push({ type: "collector-back", collector, at: now });
    }
    c.read = now;
    c.unnamed = counts.get("") ?? 0;

    for (const [name, count] of counts) {
      if (name === "" || count <= 0) continue;
      const id = Tracker.id(collector, name);
      const s = this.sources.get(id);
      if (!s) {
        if (this.sources.size >= TIMING.mostSources) { c.full = true; continue; }
        this.sources.set(id, { collector, name, first: now, last: now, count, hours: [], skip: [] });
        this.hear(this.sources.get(id)!, now, true);
      } else if (count !== s.count) {
        // Fewer than before means the collector restarted and has counted new lines since.
        s.count = count;
        if (s.alerted !== undefined) events.push({ type: "back", collector, name, last: s.last, at: now });
        this.hear(s, now, wasBlind);
      }
    }
    // After a restart the collector forgets quiet sources. Lastheard does not.
    for (const s of this.of(c)) if (s.count !== 0 && !counts.has(s.name)) {
      s.count = 0;
      this.changed.add(Tracker.id(c.name, s.name));
    }

    if (c.quiet) {
      const members = c.quiet.members;
      const heard = members.filter((m) => (this.sources.get(Tracker.id(collector, m))?.last ?? 0) > c.quiet!.since);
      if (heard.length > members.length / 2) {
        events.push({ type: "most-back", collector, since: c.quiet.since, at: now });
        c.quiet = undefined;
        c.settleUntil = now + TIMING.settle;
      }
    }
    return events;
  }

  private hear(s: Source, now: number, gapUnknown: boolean) {
    const id = Tracker.id(s.collector, s.name);
    const inGroup = this.collectors.get(s.collector)?.quiet?.members.includes(s.name);
    if ((s.alerted !== undefined || (inGroup && now - s.last > RECENT)) && !this.choice(s.name).learnSilences)
      s.skip.push({ from: s.last, to: now });
    s.alerted = undefined;
    const start = localHour(this.zone, now).start;
    const record = s.hours.at(-1);
    if (record?.start === start) {
      if (!gapUnknown) record.longest = Math.max(record.longest, now - s.last);
      record.last = now;
    } else {
      s.hours.push({ start, first: now, last: now, longest: 0 });
      if (s.hours[0]!.start < now - TIMING.keep) s.hours.shift();
      s.skip = s.skip.filter((k) => k.to > now - TIMING.keep);
    }
    s.last = now;
    this.forgetDue(s);
    this.changed.add(id);
  }

  private forgetDue(s: Source) {
    const known = this.cache.get(Tracker.id(s.collector, s.name));
    if (known) known.due = known.askAgain = undefined;
  }

  private blind(s: Source): Span[] {
    return [...(this.collectors.get(s.collector)?.blind ?? []), ...this.choice(s.name).maintenance];
  }

  isLearning = (s: Source, now: number) => this.choice(s.name).limit === undefined && now - s.first < TIMING.learning;

  private known(s: Source, now: number): Cache {
    const id = Tracker.id(s.collector, s.name);
    const day = localHour(this.zone, now).day;
    let k = this.cache.get(id);
    if (!k || k.day !== day) {
      const limit = this.choice(s.name).limit ?? (this.isLearning(s, now) ? TIMING.learningLimit : undefined);
      const skip = [...s.skip, ...this.blind(s)];
      if (this.state(s, now) === "quiet") skip.push({ from: s.last, to: now }); // Nor is a silence that is still going on.
      const learned = learn(s.hours, s.first, now, skip, this.zone);
      this.cache.set(id, (k = { day, profile: { ...learned, limit } }));
    }
    return k;
  }

  profile = (s: Source, now: number): Profile => this.known(s, now).profile;

  private isDue(s: Source, now: number): boolean {
    const k = this.known(s, now);
    if (k.askAgain === undefined) {
      const until = now + 6 * HOUR;
      k.due = dueAt(k.profile, s.last, until, this.blind(s), this.zone);
      k.askAgain = k.due ?? until;
    } else if (k.due === undefined && now >= k.askAgain) {
      k.askAgain = undefined;
      return this.isDue(s, now);
    }
    return k.due !== undefined && k.due <= now;
  }

  /** Looks for silences that have become too long. */
  check(now: number): Event[] {
    const events: Event[] = [];
    for (const c of this.collectors.values()) {
      if (c.read === undefined || now - c.read > TIMING.blindAfter || c.quiet || now < (c.settleUntil ?? 0)) continue;
      const watched = this.of(c).filter((s) => s.alerted === undefined && !this.choice(s.name).ignore);
      // A name seen in one hour only may be a typing mistake or a scan, and says nothing about a rhythm.
      const due = watched.filter((s) => (s.hours.length > 1 || this.choice(s.name).limit !== undefined) && this.isDue(s, now));
      for (const s of due) {
        const together = this.stoppedTogether(watched, s.last, now);
        if (together) {
          c.quiet = { since: together.since, members: together.members };
          events.push({ type: "most-quiet", collector: c.name, since: together.since, at: now, silent: together.members.length, expected: together.expected });
          break;
        }
        s.alerted = now;
        this.changed.add(Tracker.id(c.name, s.name));
        const p = this.profile(s, now);
        const rhythm = this.zone.weekend(localHour(this.zone, now).day) ? p.weekend : p.weekday;
        events.push({
          type: "quiet", collector: c.name, name: s.name, last: s.last, at: now,
          someHours: hasHours(p) && !rhythm.hours.every(Boolean),
          normal: (hasHours(p) ? rhythm.pause : p.clockPause) || p.clockPause || undefined,
          by: dailyJob(rhythm), limit: this.choice(s.name).limit, learning: this.isLearning(s, now),
        });
      }
    }
    return events;
  }

  /** Of the sources that should have spoken since `since`, are most of them silent too? */
  private stoppedTogether(watched: Source[], since: number, now: number) {
    const expected = watched.filter((s) => dueAt(this.profile(s, now), since, now, this.blind(s), this.zone, 1 / 3) !== undefined);
    // Close together, but never so close to now that a source which still speaks is counted.
    const near = Math.min(RECENT, (now - since) / 2);
    const members = expected.filter((s) => s.last <= since + near);
    if (expected.length < 3 || members.length <= expected.length / 2) return undefined;
    return { expected: expected.length, members: members.map((s) => s.name), since: Math.max(...members.map((s) => s.last)) };
  }

  state(s: Source, now: number): State {
    if (this.choice(s.name).ignore) return "ignored";
    const c = this.collectors.get(s.collector);
    if (s.alerted !== undefined || c?.quiet?.members.includes(s.name) && s.last <= c.quiet.since) return "quiet";
    if (c?.lost !== undefined) return "unknown";
    return this.isLearning(s, now) ? "learning" : "speaking";
  }
}

/** For a job that runs once a day: how long after midnight it is expected at the latest. */
export const dailyJob = (r: Rhythm) => (r.hours.filter(Boolean).length <= 3 ? r.by : undefined);

/** Sources that stopped at most this long of each other are taken to have stopped together. */
const RECENT = 5 * MINUTE;

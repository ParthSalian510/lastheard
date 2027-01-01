import { DAY, HOUR, MINUTE } from "../core/zone.ts";

// Made-up sources for eight weeks. Times are local, starting on a Monday at midnight.

export const WEEKS = 8;
export const LENGTH = WEEKS * 7 * DAY;
export const START = Date.UTC(2026, 0, 5);
// Two Wednesdays: office machines stay off, nobody told the tool.
export const HOLIDAYS = [23, 44];

export type Kind = "always on" | "office" | "nightly backup" | "quiet weekends" | "scheduled" | "irregular" | "weekly";
export type Outage = { from: number; to: number; missed: number };
/** `heard` holds the minutes (from the start) in which the source spoke. */
export type MadeUp = { name: string; kind: Kind; collector: string; heard: number[]; outages: Outage[] };

export function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeWorld(seed: number): MadeUp[] {
  const rnd = random(seed);
  const between = (a: number, b: number) => a + rnd() * (b - a);
  const wait = (mean: number) => -Math.log(1 - rnd()) * mean;
  const bell = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.2;

  const speak = (from: number, to: number, mean: (t: number) => number) => {
    const out: number[] = [];
    let t = from + wait(mean(from));
    while (t < to) { out.push(t); t += wait(mean(t)); }
    return out;
  };

  const make: Record<Kind, (count: number) => number[]> = {
    // Firewalls, switches, web servers. Slower at night, a short restart now and then.
    "always on": () => {
      const day = Math.exp(between(Math.log(0.3), Math.log(6)));
      const night = day * between(1, 5);
      let out = speak(0, LENGTH, (t) => { const h = (t % DAY) / HOUR; return (h > 7 && h < 21 ? day : night) * MINUTE; });
      for (let t = wait(14 * DAY); t < LENGTH; t += wait(14 * DAY)) {
        const long = between(2, 12) * MINUTE;
        out = out.filter((x) => x < t || x > t + long);
      }
      return out;
    },
    // People's computers. Off at night, at weekends, on holidays and when their owner is away.
    office: () => {
      const mean = between(1, 12) * MINUTE;
      const arrive = between(8.5, 10.5);
      const leave = between(17, 20);
      const out: number[] = [];
      for (let d = 0; d < WEEKS * 7; d++) {
        if (d % 7 > 4 || HOLIDAYS.includes(d) || rnd() < 0.03) continue;
        out.push(...speak(d * DAY + (arrive + bell() * 0.5) * HOUR, d * DAY + (leave + bell()) * HOUR, () => mean));
      }
      return out;
    },
    "nightly backup": () => {
      const at = between(0.3, 4);
      const weekdays = rnd() < 0.3;
      const out: number[] = [];
      for (let d = 0; d < WEEKS * 7; d++) {
        if (weekdays && d % 7 > 4) continue;
        const from = d * DAY + (at + Math.abs(bell()) * 0.2) * HOUR;
        out.push(...speak(from, from + between(10, 45) * MINUTE, () => 2 * MINUTE));
      }
      return out;
    },
    // Business servers: busy on weekdays, nearly silent at weekends and on holidays.
    "quiet weekends": () => {
      const mean = between(0.5, 5) * MINUTE;
      const slow = mean * between(15, 60);
      return speak(0, LENGTH, (t) => {
        const d = Math.floor(t / DAY);
        const h = (t % DAY) / HOUR;
        return d % 7 > 4 || HOLIDAYS.includes(d) ? slow : h > 8 && h < 20 ? mean : mean * 4;
      });
    },
    // Something that reports every 15 minutes, every hour or every six hours.
    scheduled: () => {
      const every = [15 * MINUTE, HOUR, 6 * HOUR][Math.floor(rnd() * 3)]!;
      const offset = rnd() * every;
      const out: number[] = [];
      for (let t = offset; t < LENGTH; t += every) out.push(t + rnd() * 2 * MINUTE);
      return out;
    },
    irregular: () => speak(0, LENGTH, ((m) => () => m)(between(2, 20) * HOUR)),
    // A job on one day of the week, such as a full backup on Sundays at 03:00.
    weekly: () => {
      const day = Math.floor(rnd() * 7);
      const at = between(0.3, 6);
      const out: number[] = [];
      for (let w = 0; w < WEEKS; w++) {
        const from = (w * 7 + day) * DAY + (at + Math.abs(bell()) * 0.2) * HOUR;
        out.push(...speak(from, from + between(10, 45) * MINUTE, () => 2 * MINUTE));
      }
      return out;
    },
  };

  const amounts: [Kind, number][] = [
    ["always on", 70], ["office", 50], ["nightly backup", 25], ["quiet weekends", 20], ["scheduled", 20], ["irregular", 15],
    // Last, so that the sources above stay as they were.
    ["weekly", 10],
  ];
  const all: MadeUp[] = [];
  for (const [kind, amount] of amounts) for (let i = 0; i < amount; i++) {
    // One in ten joins later.
    const joins = rnd() < 0.1 ? between(5, 25) * DAY : 0;
    let times = make[kind](i).filter((t) => t >= joins);
    const outages: Outage[] = [];
    // About half break once, after their first ten days.
    if (rnd() < 0.5) {
      const from = between(joins + 10 * DAY, LENGTH - 5 * DAY);
      // A weekly job misses nothing in most short outages, so it breaks for one to two weeks.
      const [shortest, longest] = kind === "weekly" ? [7 * DAY, 14 * DAY] : [2 * HOUR, 4 * DAY];
      const to = from + Math.exp(between(Math.log(shortest), Math.log(longest)));
      const missed = times.filter((t) => t >= from && t < to).length;
      if (missed > 0) {
        outages.push({ from, to, missed });
        times = times.filter((t) => t < from || t >= to);
      }
    }
    const heard = [...new Set(times.map((t) => Math.floor(t / MINUTE)))].sort((a, b) => a - b);
    all.push({ name: `${kind.replaceAll(" ", "-")}-${i + 1}`, kind, collector: `collector-${(all.length % 4) + 1}`, heard, outages });
  }
  return all;
}

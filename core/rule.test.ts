import assert from "node:assert/strict";
import { test } from "node:test";
import { dueAt, learn, type HourRecord } from "./rule.ts";
import { DAY, HOUR, MINUTE, localHour, makeZone, type Zone } from "./zone.ts";

const utc = makeZone("UTC");
const MONDAY = Date.UTC(2026, 0, 5);

/** Turns moments into hour records, the way the tracker does. */
function records(times: number[], zone: Zone = utc): HourRecord[] {
  const out: HourRecord[] = [];
  for (const t of times) {
    const { start } = localHour(zone, t);
    const r = out.at(-1);
    if (r?.start === start) { r.longest = Math.max(r.longest, t - r.last); r.last = t; } else out.push({ start, first: t, last: t, longest: 0 });
  }
  return out;
}
const every = (step: number, from: number, to: number, keep: (t: number) => boolean = () => true) => {
  const out: number[] = [];
  for (let t = from; t < to; t += step) if (keep(t)) out.push(t);
  return out;
};
const officeHours = (t: number) => { const d = new Date(t); return d.getUTCDay() % 6 !== 0 && d.getUTCHours() >= 9 && d.getUTCHours() < 18; };

test("a source that speaks every minute is due after the least wait", () => {
  const now = MONDAY + 14 * DAY;
  const p = learn(records(every(MINUTE, MONDAY, now)), MONDAY, now, [], utc);
  assert.equal(p.weekday.pause, MINUTE);
  assert.equal(dueAt(p, now, now + DAY, [], utc), now + 10 * MINUTE);
});

test("a source that speaks every 20 minutes gets three times that", () => {
  const now = MONDAY + 14 * DAY;
  const p = learn(records(every(20 * MINUTE, MONDAY, now)), MONDAY, now, [], utc);
  assert.equal(dueAt(p, now, now + DAY, [], utc), now + HOUR);
});

test("an office machine is not due at night or at the weekend, but is on Monday morning", () => {
  const now = MONDAY + 14 * DAY;
  const p = learn(records(every(5 * MINUTE, MONDAY, now, officeHours)), MONDAY, now, [], utc);
  assert.deepEqual(p.weekday.hours.flatMap((h, i) => (h ? [i] : [])), [9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.ok(!p.weekend.hours.includes(true));
  const friday = MONDAY + 4 * DAY + 17 * HOUR + 55 * MINUTE;
  const nextMonday = MONDAY + 7 * DAY + 9 * HOUR;
  const due = dueAt(p, friday, friday + 5 * DAY, [], utc)!;
  assert.ok(due > nextMonday && due < nextMonday + 20 * MINUTE, new Date(due).toISOString());
});

test("a nightly job that does not run is due the same night", () => {
  const now = MONDAY + 14 * DAY;
  const nights = every(DAY, MONDAY + 2 * HOUR, now).flatMap((t, i) => every(MINUTE, t + (i % 3) * 5 * MINUTE, t + 30 * MINUTE));
  const p = learn(records(nights), MONDAY, now, [], utc);
  assert.equal(dueAt(p, nights.at(-1)!, now + DAY, [], utc), now + 3 * HOUR + 10 * MINUTE);
});

test("one bad day in ten does not change the normal hours", () => {
  const now = MONDAY + 21 * DAY;
  const p = learn(records(every(MINUTE, MONDAY, now, (t) => !(t >= MONDAY + 15 * DAY + 3 * HOUR && t < MONDAY + 15 * DAY + 5 * HOUR))), MONDAY, now, [], utc);
  assert.ok(p.weekday.hours.every(Boolean));
});

test("a silence that raised an alert is not learned", () => {
  const now = MONDAY + 14 * DAY;
  const bad = { from: MONDAY + 9 * DAY + 3 * HOUR, to: MONDAY + 9 * DAY + 8 * HOUR };
  const times = every(MINUTE, MONDAY, now, (t) => t <= bad.from || t >= bad.to);
  assert.equal(learn(records(times), MONDAY, now, [bad], utc).weekday.pause, MINUTE);
  assert.ok(learn(records(times), MONDAY, now, [], utc).clockPause >= 5 * HOUR - MINUTE);
});

test("time when nobody was listening does not count as silence", () => {
  const now = MONDAY + 14 * DAY;
  const p = learn(records(every(MINUTE, MONDAY, now)), MONDAY, now, [], utc);
  const blind = [{ from: now + 4 * MINUTE, to: now + 3 * HOUR }];
  assert.equal(dueAt(p, now, now + DAY, blind, utc), now + 3 * HOUR + 6 * MINUTE);
});

test("a source with no regular hours is judged by the clock", () => {
  const times = [0, 5, 31, 40, 77, 81, 130, 150, 190, 215, 260, 300].map((h) => MONDAY + h * HOUR);
  const p = learn(records(times), MONDAY, MONDAY + 14 * DAY, [], utc);
  assert.equal(p.clockPause, 49 * HOUR);
  assert.equal(dueAt(p, times.at(-1)!, times.at(-1)! + 30 * DAY, [], utc), times.at(-1)! + 3 * 49 * HOUR);
});

test("a fixed limit replaces everything learned", () => {
  const p = { ...learn([], MONDAY, MONDAY, [], utc), limit: 2 * MINUTE };
  assert.equal(dueAt(p, MONDAY, MONDAY + DAY, [], utc), MONDAY + 2 * MINUTE);
});

test("local hours work in India, and when the clocks change", () => {
  const india = makeZone("Asia/Kolkata");
  assert.deepEqual(localHour(india, Date.UTC(2026, 0, 5, 3, 45)), {
    day: MONDAY / DAY, hour: 9, start: Date.UTC(2026, 0, 5, 3, 30), end: Date.UTC(2026, 0, 5, 4, 30),
  });
  // New York jumps from 02:00 to 03:00 on 8 March 2026. A minute-by-minute source must stay normal.
  const york = makeZone("America/New_York");
  const now = Date.UTC(2026, 2, 8, 6, 59);
  const from = now - 14 * DAY;
  const p = learn(records(every(MINUTE, from, now), york), from, now, [], york);
  assert.equal(dueAt(p, now, now + DAY, [], york), now + 10 * MINUTE);
  assert.equal(localHour(york, now + MINUTE).hour, 3);
});

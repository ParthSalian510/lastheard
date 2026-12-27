import assert from "node:assert/strict";
import { test } from "node:test";
import { Tracker, type Choice, type Event } from "./tracker.ts";
import { DAY, HOUR, MINUTE, makeZone } from "./zone.ts";

const zone = makeZone("UTC");
const START = Date.UTC(2026, 0, 5);

/** Runs a tracker minute by minute. `speaks` says which sources speak in that minute; undefined means the collector is down. */
class Lab {
  tracker: Tracker;
  counts = new Map<string, number>();
  events: Event[] = [];
  now = START;
  constructor(choice?: (name: string) => Choice) { this.tracker = new Tracker(zone, choice); }
  run(length: number, speaks: (minute: number) => string[] | undefined) {
    const end = this.now + length;
    for (; this.now < end; this.now += MINUTE) {
      const names = speaks((this.now - START) / MINUTE);
      for (const n of names ?? []) this.counts.set(n, (this.counts.get(n) ?? 0) + 1);
      this.events.push(...this.tracker.observe(this.now, "main", names && this.counts), ...this.tracker.check(this.now));
    }
    return this;
  }
  types() { return this.events.map((e) => e.type + ("name" in e ? ` ${e.name}` : "")); }
}
const all = ["a", "b", "c", "d", "e"];

test("one quiet source gives one alert, and one more when it speaks again", () => {
  const lab = new Lab().run(8 * DAY, () => all);
  assert.equal(lab.events.length, 0);
  lab.run(3 * HOUR, () => ["b", "c", "d", "e"]);
  assert.deepEqual(lab.types(), ["quiet a"]);
  const e = lab.events[0]!;
  assert.ok(e.type === "quiet" && e.at - e.last === 10 * MINUTE && e.normal === MINUTE);
  lab.run(HOUR, () => all);
  assert.deepEqual(lab.types(), ["quiet a", "back a"]);
});

test("a collector restart is not a silence, and a source that never returns is still missed", () => {
  const lab = new Lab().run(8 * DAY, () => all);
  lab.counts = new Map(); // Fluent Bit restarted and has forgotten everyone.
  lab.run(HOUR, () => ["b", "c", "d", "e"]);
  assert.deepEqual(lab.types(), ["quiet a"]);
});

test("the same count again after a restart still means it spoke", () => {
  const lab = new Lab().run(8 * DAY, () => all);
  const before = lab.counts.get("a")!;
  lab.counts = new Map();
  lab.run(5 * MINUTE, () => ["b"]);
  lab.counts.set("a", before - 1);
  lab.run(MINUTE, () => all);
  assert.equal(lab.tracker.sources.get(Tracker.id("main", "a"))!.last, lab.now - MINUTE);
});

test("most sources stopping together is one alert about the collector", () => {
  const lab = new Lab().run(8 * DAY, () => all).run(2 * HOUR, () => ["e"]);
  assert.deepEqual(lab.types(), ["most-quiet"]);
  const e = lab.events[0]!;
  assert.ok(e.type === "most-quiet" && e.silent === 4 && e.expected === 5);
  // Three come back. The fourth is then reported by itself.
  lab.run(HOUR, () => ["a", "b", "c", "e"]);
  assert.deepEqual(lab.types(), ["most-quiet", "most-back", "quiet d"]);
});

test("a collector that cannot be read is reported once, and its sources are not", () => {
  const lab = new Lab().run(8 * DAY, () => all).run(3 * HOUR, () => undefined).run(HOUR, () => all);
  assert.deepEqual(lab.types(), ["collector-lost", "collector-back"]);
});

test("a source that died while Lastheard was not listening is still found", () => {
  const lab = new Lab().run(8 * DAY, () => all);
  lab.now += 9 * HOUR; // Lastheard was off.
  lab.run(9 * MINUTE, () => ["b", "c", "d", "e"]);
  assert.deepEqual(lab.events, []);
  lab.run(10 * MINUTE, () => ["b", "c", "d", "e"]);
  assert.deepEqual(lab.types(), ["quiet a"]);
});

test("a new source has three days, not ten minutes", () => {
  const lab = new Lab().run(DAY, () => all).run(2 * DAY + 23 * HOUR, () => ["b", "c", "d", "e"]);
  assert.deepEqual(lab.events, []);
  lab.run(2 * HOUR, () => ["b", "c", "d", "e"]);
  assert.deepEqual(lab.types(), ["quiet a"]);
});

test("a name seen in one hour only never raises an alert", () => {
  const lab = new Lab().run(20 * DAY, (m) => (m === 5 ? [...all, "typo"] : all));
  assert.deepEqual(lab.events, []);
});

test("lines without a name are counted, not tracked", () => {
  const lab = new Lab().run(3 * MINUTE, () => ["", "a"]);
  assert.equal(lab.tracker.sources.size, 1);
  assert.equal(lab.tracker.collectors.get("main")!.unnamed, 3);
});

test("settings: ignore, a fixed limit, and maintenance", () => {
  const choice = (name: string): Choice => ({
    ignore: name === "a",
    limit: name === "b" ? 30 * MINUTE : undefined,
    maintenance: name === "c" ? [{ from: START + 8 * DAY - MINUTE, to: START + 8 * DAY + 5 * HOUR }] : [],
  });
  const lab = new Lab(choice).run(8 * DAY, () => all).run(4 * HOUR, () => ["d", "e", "f", "g", "h"]);
  assert.deepEqual(lab.types(), ["quiet b"]);
  assert.ok(lab.events[0]!.type === "quiet" && lab.events[0]!.limit === 30 * MINUTE);
  lab.run(2 * HOUR, () => ["d", "e", "f", "g", "h"]);
  assert.deepEqual(lab.types(), ["quiet b", "quiet c"]);
});

test("a silence that is still going on does not wear away what is normal", () => {
  const lab = new Lab().run(9 * DAY, () => all).run(4 * DAY, () => ["b", "c", "d", "e"]);
  const a = lab.tracker.sources.get(Tracker.id("main", "a"))!;
  assert.ok(lab.tracker.profile(a, lab.now).weekday.hours.every(Boolean));
});

test("with a limit under five minutes, sources that still speak are not blamed", () => {
  const lab = new Lab(() => ({ limit: 3 * MINUTE, maintenance: [] })).run(HOUR, () => all).run(10 * MINUTE, () => ["b", "c", "d", "e"]);
  assert.deepEqual(lab.types(), ["quiet a"]);
});

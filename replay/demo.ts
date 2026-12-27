// The page with made-up sources, for working on it without Fluent Bit: npm run demo
import { createServer } from "node:http";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Tracker } from "../core/tracker.ts";
import { DAY, HOUR, MINUTE, localHour } from "../core/zone.ts";
import { start } from "../service/main.ts";
import { readSettings } from "../service/settings.ts";
import { Store } from "../service/store.ts";
import { random } from "./world.ts";

const zone = "Asia/Kolkata";
const collector = createServer((_, res) => res.end([...counts].map(([n, c]) => `log_metric_counter_lines{host="${n}"} ${c}`).join("\n")));
await new Promise<void>((ok) => collector.listen(0, "127.0.0.1", ok));
const settings = readSettings(JSON.stringify({
  timezone: zone, every: "5s",
  collectors: [{ name: "main", url: `http://127.0.0.1:${(collector.address() as { port: number }).port}/metrics` }],
  sources: [{ match: "test-*", ignore: true }],
}));

type Habit = (hour: number, weekend: boolean) => number; // Chance of a line in one minute.
const always = (p: number): Habit => () => p;
const office = (from: number, to: number): Habit => (h, w) => (!w && h >= from && h < to ? 0.4 : 0);
const night = (at: number): Habit => (h) => (h === at ? 0.6 : 0);
const sources: [name: string, habit: Habit, days?: number, quietFor?: number][] = [
  ["fw-branch-2", always(0.9), 20, 4 * HOUR + 10 * MINUTE], ["backup-01", night(2), 20, 1.9 * DAY],
  ["fw-branch-1", always(0.9)], ["fw-head-office", always(0.95)], ["switch-3f", always(0.3)], ["web01", always(0.95)], ["web02", always(0.95)],
  ["db01", always(0.7)], ["dns01", always(0.8)], ["mail01", (h, w) => (w ? 0.1 : h > 7 && h < 21 ? 0.7 : 0.2)], ["vpn01", (h) => (h > 6 ? 0.5 : 0.08)],
  ["hr-app", office(8, 20)], ["reception-pc", office(9, 18)], ["backup-02", night(3)], ["printer-2f", (h, w) => (!w && h > 9 && h < 18 ? 0.1 : 0)],
  ["door-panel", always(0.004)], ["wifi-lobby", always(0.6), 3], ["test-vm", always(0.05)],
];

const now = Date.now();
const rnd = random(7);
const counts = new Map<string, number>();
const tracker = new Tracker(settings.zone, settings.choice);
for (let t = now - 20 * DAY; t < now; t += MINUTE) {
  const h = localHour(settings.zone, t);
  for (const [name, habit, days = 20, quietFor = 0] of sources)
    if (t >= now - days * DAY && t < now - quietFor && rnd() < habit(h.hour, settings.zone.weekend(h.day))) counts.set(name, (counts.get(name) ?? 0) + 1);
  tracker.observe(t, "main", counts);
  tracker.check(t);
}
const path = join(tmpdir(), "lastheard-demo.db");
for (const end of ["", "-wal", "-shm"]) rmSync(path + end, { force: true });
const store = new Store(path);
store.save(tracker, now, []);
// The replay saves only the newest hour of each source, so write the older ones too.
store.saveHours(tracker);
store.close();
setInterval(() => {
  const h = localHour(settings.zone, Date.now());
  for (const [name, habit, , quietFor] of sources) if (!quietFor && rnd() < habit(h.hour, settings.zone.weekend(h.day)) / 3) counts.set(name, (counts.get(name) ?? 0) + 1);
}, 5000);
start(settings, path, Number(process.env.PORT ?? 4680), "127.0.0.1");

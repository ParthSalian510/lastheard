import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { Tracker } from "../core/tracker.ts";
import { DAY, HOUR, MINUTE, makeZone } from "../core/zone.ts";
import { HOLIDAYS, LENGTH, START, WEEKS, makeWorld, type Kind, type MadeUp } from "./world.ts";

type Alarm = { source?: MadeUp; at: number };
type Score = { outages: number; found: number; waits: number[]; falseAlarms: number; onHolidays: number; byKind: Map<Kind, { outages: number; found: number; false: number }> };

/** The plain rule: report any source that has been silent for `limit`. */
function plain(world: MadeUp[], limit: number): Alarm[] {
  const alarms: Alarm[] = [];
  for (const source of world) source.heard.forEach((m, i) => {
    const next = source.heard[i + 1] ?? LENGTH / MINUTE;
    if ((next - m) * MINUTE > limit) alarms.push({ source, at: m * MINUTE + limit });
  });
  return alarms;
}

function learned(world: MadeUp[]): Alarm[] {
  const tracker = new Tracker(makeZone("UTC"));
  const byName = new Map(world.map((s) => [s.name, s]));
  const groups = new Map<string, { source: MadeUp; next: number }[]>();
  for (const source of world) {
    if (!groups.has(source.collector)) groups.set(source.collector, []);
    groups.get(source.collector)!.push({ source, next: 0 });
  }
  const counts = new Map([...groups.keys()].map((g) => [g, new Map<string, number>()]));
  const alarms: Alarm[] = [];
  for (let m = 0; m < LENGTH / MINUTE; m++) {
    const now = START + m * MINUTE;
    for (const [name, members] of groups) {
      const c = counts.get(name)!;
      for (const x of members) if (x.source.heard[x.next] === m) { x.next++; c.set(x.source.name, x.next); }
      tracker.observe(now, name, c);
    }
    for (const e of tracker.check(now)) {
      if (e.type === "quiet") alarms.push({ source: byName.get(e.name), at: now - START });
      else if (e.type === "most-quiet") alarms.push({ at: now - START });
    }
  }
  return alarms;
}

function score(world: MadeUp[], alarms: Alarm[]): Score {
  const byKind: Score["byKind"] = new Map();
  const out: Score = { outages: 0, found: 0, waits: [], falseAlarms: 0, onHolidays: 0, byKind };
  const kind = (k: Kind) => { if (!byKind.has(k)) byKind.set(k, { outages: 0, found: 0, false: 0 }); return byKind.get(k)!; };
  const right = new Set<Alarm>();
  for (const s of world) for (const o of s.outages) {
    out.outages++; kind(s.kind).outages++;
    const back = s.heard.find((m) => m * MINUTE >= o.to);
    const hit = alarms.filter((a) => a.source === s && a.at >= o.from && a.at <= o.to).sort((a, b) => a.at - b.at);
    if (hit[0]) { out.found++; kind(s.kind).found++; out.waits.push(hit[0].at - o.from); }
    // An alarm between the end of the outage and the next word is about the same silence: neither right nor false.
    for (const a of alarms) if (a.source === s && a.at >= o.from && a.at <= (back ?? Infinity) * MINUTE) right.add(a);
  }
  for (const a of alarms) if (!right.has(a)) { out.falseAlarms++; if (HOLIDAYS.includes(Math.floor(a.at / DAY))) out.onHolidays++; if (a.source) kind(a.source.kind).false++; }
  return out;
}

const seeds = (process.argv[2] ?? "101,102,103,104,105").split(",").map(Number);
const rules: [string, (w: MadeUp[]) => Alarm[]][] = [
  ["Lastheard", learned],
  ["Plain: 1 hour of silence", (w) => plain(w, HOUR)],
  ["Plain: 24 hours of silence", (w) => plain(w, DAY)],
];
const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? NaN;
const time = (ms: number) => (ms < HOUR ? `${Math.round(ms / MINUTE)} min` : `${(ms / HOUR).toFixed(1)} h`);

if (!isMainThread) {
  const world = makeWorld(workerData);
  parentPort!.postMessage(rules.map(([, rule]) => score(world, rule(world))));
  parentPort!.close();
} else report(await Promise.all(seeds.map((seed) => new Promise<Score[]>((done, fail) => {
  new Worker(new URL(import.meta.url), { workerData: seed }).once("message", done).once("error", fail);
}))));

function report(results: Score[][]) {
  const totals = new Map(rules.map(([name], i) => [name, results.map((r) => r[i]!)]));
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  console.log(`${seeds.length} made-up networks (seeds ${seeds.join(", ")}), 210 sources each, ${WEEKS} weeks\n`);
  console.log("| Rule | Outages found | Middle wait | False alarms per week, per network |\n| --- | --- | --- | --- |");
  for (const [name, s] of totals) {
    const found = sum(s.map((x) => x.found));
    const of = sum(s.map((x) => x.outages));
    console.log(`| ${name} | ${found} of ${of} (${Math.round((100 * found) / of)}%) | ${time(median(s.flatMap((x) => x.waits)))} | ${(sum(s.map((x) => x.falseAlarms)) / seeds.length / WEEKS).toFixed(1)} |`);
  }
  console.log("\n| Lastheard, by kind of source | Outages found | False alarms, all networks |\n| --- | --- | --- |");
  for (const k of ["always on", "office", "nightly backup", "quiet weekends", "scheduled", "irregular", "weekly"] as Kind[]) {
    const v = totals.get("Lastheard")!.map((s) => s.byKind.get(k));
    console.log(`| ${k} | ${sum(v.map((x) => x?.found ?? 0))} of ${sum(v.map((x) => x?.outages ?? 0))} | ${sum(v.map((x) => x?.false ?? 0))} |`);
  }

  const all = totals.get("Lastheard")!;
  console.log(`\n${Math.round((100 * sum(all.map((x) => x.onHolidays))) / sum(all.map((x) => x.falseAlarms)))}% of Lastheard's false alarms fell on the ${HOLIDAYS.length} public holidays, which it was not told about.`);

  // The pass mark was set before the first run: see "Can you trust it?" in the README.
  const [ours, hour] = [totals.get("Lastheard")!, totals.get("Plain: 1 hour of silence")!];
  const pass = sum(ours.map((x) => x.falseAlarms)) <= sum(hour.map((x) => x.falseAlarms)) / 10
    && sum(ours.map((x) => x.found)) >= 0.9 * sum(hour.map((x) => x.found));
  console.log(`\n${pass ? "PASS" : "FAIL"}: at most a tenth of the false alarms of the one-hour rule, and at least 90% of its finds.`);
  process.exitCode = pass ? 0 : 1;
}

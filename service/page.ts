import { dailyJob, type Source, type State, type Tracker } from "../core/tracker.ts";
import { DAY, HOUR, localHour } from "../core/zone.ts";
import type { Settings } from "./settings.ts";
import { clock, lasting, plainName, timeOfDay } from "./words.ts";

const html = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const DAYS = 7;

/** Seven days of windows, one for each hour. Lit means it spoke. Drawn as two shapes, so 200 rows stay light. */
function windows(s: Source, now: number, settings: Settings): string {
  const heard = new Set(s.hours.map((h) => h.start));
  let lit = "";
  let dark = "";
  let t = localHour(settings.zone, now).start;
  let x = DAYS * 24 * 5 + DAYS * 4;
  let day: number | undefined;
  for (let i = 0; i < DAYS * 24; i++) {
    const h = localHour(settings.zone, t);
    if (day !== undefined && h.day !== day) x -= 4;
    day = h.day;
    x -= 5;
    if (heard.has(h.start)) lit += `M${x} 1h4v14h-4z`;
    else if (h.end > s.first) dark += `M${x + 0.5} 1.5h3v13h-3z`;
    t = localHour(settings.zone, h.start - 1).start;
  }
  const silent = [...Array(DAYS * 24).keys()].filter((i) => {
    const at = localHour(settings.zone, now - i * HOUR);
    return at.end > s.first && !heard.has(at.start);
  }).length;
  return `<div class="strip"><svg viewBox="0 0 ${DAYS * 24 * 5 + DAYS * 4} 16" preserveAspectRatio="none" role="img" aria-label="Last 7 days: silent in ${silent} hours"><path class="dark" d="${dark}"/><path class="lit" d="${lit}"/></svg></div>`;
}

type Extra = { troubles: Map<string, string>; undelivered: number };

export function page(tracker: Tracker, settings: Settings, now: number, extra: Extra): string {
  const all = [...tracker.sources.values()].map((s) => ({ s, state: tracker.state(s, now) }));
  const of = (...states: State[]) => all.filter((x) => states.includes(x.state));
  const quiet = of("quiet").sort((a, b) => b.s.last - a.s.last);
  const byName = (a: { s: Source }, b: { s: Source }) => a.s.name.localeCompare(b.s.name, "en", { numeric: true });
  const several = settings.collectors.length > 1;

  const row = ({ s, state }: { s: Source; state: State }) => {
    const p = tracker.profile(s, now);
    const rhythm = settings.zone.weekend(localHour(settings.zone, now).day) ? p.weekend : p.weekday;
    const limit = settings.choice(s.name).limit;
    const usual = state === "ignored" ? "Ignored in the settings"
      : limit !== undefined ? `Your limit is ${lasting(limit)}`
      : state === "learning" ? `New, still learning for ${lasting(s.first + 7 * DAY - now)}`
      : dailyJob(rhythm) !== undefined ? `Expected every ${settings.zone.weekend(localHour(settings.zone, now).day) ? "weekend day" : "weekday"} by ${timeOfDay(dailyJob(rhythm)!)}`
      : rhythm.hours.includes(true) ? `Normally at least every ${lasting(Math.max(rhythm.pause, 60_000))}${rhythm.hours.every(Boolean) ? "" : " in its usual hours"}`
      : p.weekday.hours.includes(true) || p.weekend.hours.includes(true) ? "Normally silent today"
      : p.clockPause ? `No regular hours. Longest silence so far ${lasting(p.clockPause)}` : "Heard only once";
    return `<li class="${state}"><h3>${html(plainName(s.name))}${several ? ` <small>${html(plainName(s.collector))}</small>` : ""}</h3><p><b>${state === "quiet" ? "Silent for" : "Heard"} ${lasting(Math.max(0, now - s.last))}${state === "quiet" ? "" : " ago"}</b><span>${usual}</span></p>${windows(s, now, settings)}</li>`;
  };
  const section = (title: string, note: string, rows: { s: Source; state: State }[]) => rows.length ? `<section><h2>${title}</h2>${note ? `<p class="note">${note}</p>` : ""}<ul>${rows.map(row).join("")}</ul></section>` : "";

  const notes: string[] = [];
  for (const c of settings.collectors) {
    const known = tracker.collectors.get(c.name);
    const name = html(plainName(c.name));
    if (extra.troubles.has(c.name)) notes.push(`<b>${name} cannot be read</b> (${html(extra.troubles.get(c.name)!)}). ${known?.read ? `Last read ${clock(known.read, now, settings.timezone)}. ` : ""}Its sources are not being watched.`);
    else if (known?.quiet) notes.push(`<b>Most sources on ${name} stopped together</b> ${clock(known.quiet.since, now, settings.timezone)}. Check the collector or the network first.`);
    if (known?.unnamed) notes.push(`${known.unnamed.toLocaleString("en")} lines on ${name} have no source name, so nobody can say if their source goes quiet. Check the field in <code>label_field</code>.`);
    if (known?.full) notes.push(`${name} has more than 5,000 names. New ones are not watched. Is the source name really a device name?`);
  }
  if (extra.undelivered) notes.push(`<b>${extra.undelivered} alert${extra.undelivered > 1 ? "s" : ""} could not be sent yet.</b> Lastheard keeps trying. The reason is in its log.`);
  if (!settings.alerts.length) notes.push("No alerts are set up, so only this page shows what is quiet.");

  const headline = !all.length ? "No source heard yet" : quiet.length ? `${quiet.length} of ${all.length} source${all.length === 1 ? "" : "s"} ${quiet.length === 1 ? "is" : "are"} quiet`
    : extra.troubles.size ? "Not everything can be watched" : all.length === 1 ? "Your one source is as usual" : `All ${all.length} sources are as usual`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${quiet.length ? `(${quiet.length}) ` : ""}Lastheard</title>
<link rel="stylesheet" href="/style.css"><script src="/refresh.js" defer></script></head>
<body><main><header><p class="brand">Lastheard</p><h1>${headline}</h1><p class="key"><i class="on"></i> spoke in that hour <i class="off"></i> silent. The newest hour is on the right.</p></header>
<p class="old" role="status">This page has lost touch with Lastheard. What you see may be old.</p>
${notes.map((n) => `<p class="notice">${n}</p>`).join("")}
${all.length ? "" : `<p class="notice">Lastheard is running. Sources appear here by themselves when Fluent Bit counts their first line.</p>`}
${section("Quiet", "", quiet)}
${section("Not watched now", "", of("unknown").sort(byName))}
${section("As usual", "", of("speaking").sort(byName))}
${section("Learning", "Heard for less than 7 days. Until then, only a silence of 3 days is reported.", of("learning").sort(byName))}
${section("Ignored", "", of("ignored").sort(byName))}
</main></body></html>`;
}

// A building at dusk: every source is a floor, and every hour it spoke is a lit window.
export const STYLE = `
@font-face { font-family: Anek; src: url(/anek-latin.woff2) format("woff2"); font-weight: 100 800; }
:root { color-scheme: dark; --dusk: #26333b; --floor: #2e3e48; --edge: #51656f; --sky: #a9c8da; --lamp: #f2b56b; --ink: #eef4f4; }
* { box-sizing: border-box; margin: 0; }
body { background: var(--dusk); color: var(--ink); font: 400 1rem/1.45 Anek, system-ui, sans-serif; }
main { max-width: 76rem; margin: 0 auto; padding: 2rem 1.25rem 4rem; }
.brand { font-weight: 650; color: var(--sky); }
h1 { font-size: clamp(1.9rem, 5vw, 3.1rem); line-height: 1.08; font-weight: 650; letter-spacing: -0.02em; margin: .35rem 0 .7rem; text-wrap: balance; }
.key { color: var(--sky); }
.key i { display: inline-block; width: 6px; height: 15px; margin: 0 .15rem 0 0; vertical-align: -2px; }
.key .on { background: var(--lamp); } .key .off { border: 1px solid var(--edge); margin-left: .6rem; }
section { margin-top: 2.6rem; }
h2 { font-size: 1.3rem; font-weight: 650; }
.note { color: var(--sky); max-width: 60ch; }
ul { list-style: none; padding: 0; margin-top: .7rem; }
li { display: grid; grid-template-columns: minmax(9rem, 14rem) minmax(13rem, 17rem) minmax(0, 1fr); gap: .3rem 1.25rem; align-items: center; background: var(--floor); padding: .55rem .9rem; border-bottom: 3px solid var(--dusk); }
h3 { font-size: 1.05rem; font-weight: 600; overflow-wrap: anywhere; line-height: 1.25; }
small { color: var(--sky); font-weight: 400; }
li p b { font-weight: 600; display: block; } li p span { color: var(--sky); font-size: .9rem; display: block; line-height: 1.3; }
.strip { overflow: hidden; display: flex; justify-content: flex-end; } svg { flex: none; width: max(100%, 36rem); height: 1.5rem; display: block; }
.lit { fill: var(--lamp); } .dark { fill: none; stroke: var(--edge); }
.quiet { background: var(--ink); color: #1b262d; }
.quiet h3 { font-size: 1.3rem; } .quiet small, .quiet p span { color: #415761; }
.quiet .lit { fill: #9a5b12; } .quiet .dark { stroke: #8fa2ac; }
.ignored, .unknown { opacity: .8; }
.notice { background: var(--floor); padding: .7rem .9rem; margin-top: 1rem; max-width: 76ch; }
.old { display: none; background: var(--lamp); color: #1b262d; padding: .7rem .9rem; margin-top: 1rem; font-weight: 600; } .stale .old { display: block; }
code { font-size: .95em; }
@media (max-width: 52rem) { li { grid-template-columns: minmax(0, 1fr); padding: .75rem .9rem; } svg { height: 1.7rem; } }
@media (forced-colors: active) { .lit { fill: CanvasText; } .dark { stroke: GrayText; } .quiet { border: 2px solid; } }
`;

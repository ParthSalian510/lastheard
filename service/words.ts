import type { Event } from "../core/tracker.ts";
import { DAY, HOUR, MINUTE } from "../core/zone.ts";

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function lasting(ms: number): string {
  if (ms < MINUTE) return many(Math.max(1, Math.round(ms / 1000)), "second");
  if (ms < 2 * HOUR) return many(Math.round(ms / MINUTE), "minute");
  if (ms < 3 * DAY) return many(Math.round(ms / HOUR), "hour");
  return many(Math.round(ms / DAY), "day");
}

export function clock(t: number, now: number, timeZone: string): string {
  const show = (options: Intl.DateTimeFormatOptions, at: number) => new Intl.DateTimeFormat("en-GB", { timeZone, ...options }).format(at);
  const day = (at: number) => show({ day: "numeric", month: "short" }, at);
  const time = show({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, t);
  return day(t) === day(now) ? `at ${time}` : `on ${day(t)} at ${time}`;
}

export const timeOfDay = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** Source names come from log lines, which anyone can write. Keep each on one line. */
export const plainName = (name: string) => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, "?");

export function sentence(e: Event, timeZone: string): string {
  const at = (t: number) => clock(t, e.at, timeZone);
  switch (e.type) {
    case "quiet": {
      const why = e.limit !== undefined ? `Your limit for it is ${lasting(e.limit)}.`
        : e.learning ? "It is new, so its normal rhythm is not known yet."
        : e.by !== undefined ? `It was expected by ${timeOfDay(e.by)}.`
        : e.normal ? `It normally speaks at least every ${lasting(e.normal)}${e.someHours ? " in its usual hours" : ""}.` : "";
      return `${plainName(e.name)} has gone quiet. Last heard ${at(e.last)}, ${lasting(e.at - e.last)} ago. ${why}`.trim();
    }
    case "back": return `${plainName(e.name)} is speaking again, after ${lasting(e.at - e.last)}.`;
    case "collector-lost": return `Lastheard cannot read the collector ${plainName(e.collector)}. ${e.last ? `Last read ${at(e.last)}. ` : ""}Its sources are not being watched.`;
    case "collector-back": return `The collector ${plainName(e.collector)} can be read again.`;
    case "most-quiet": return `Most sources on ${plainName(e.collector)} stopped together: ${e.silent} of the ${e.expected} that should have spoken since ${at(e.since).replace(/^(at|on) /, "")} have not. Check the collector or the network first.`;
    case "most-back": return `Most sources on ${plainName(e.collector)} are speaking again.`;
  }
}

/** One message for everything found in one reading. */
export function message(events: Event[], timeZone: string): string {
  const lines = events.map((e) => sentence(e, timeZone));
  if (lines.length === 1) return lines[0]!;
  const shown = lines.slice(0, 20).map((l) => `- ${l}`);
  if (lines.length > 20) shown.push(`- and ${lines.length - 20} more, on the Lastheard page`);
  const quiet = events.filter((e) => e.type === "quiet").length;
  return `${quiet > 1 ? `${quiet} sources have gone quiet` : `${lines.length} changes`}:\n${shown.join("\n")}`;
}

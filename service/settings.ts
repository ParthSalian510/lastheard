import type { Choice } from "../core/tracker.ts";
import { DAY, HOUR, MINUTE, makeZone, type Zone } from "../core/zone.ts";

export type Target =
  | { type: "slack" | "json"; url: string }
  | { type: "email"; host: string; port: number; secure: boolean; user?: string; password?: string; from: string; to: string[] };

export type Settings = {
  timezone: string;
  zone: Zone;
  every: number;
  collectors: { name: string; url: string; metric: string; label: string }[];
  alerts: Target[];
  choice: (name: string) => Choice;
  ping?: string;
  hostnames: string[];
};

export class SettingsError extends Error {}
const wrong = (where: string, what: string): never => { throw new SettingsError(`${where}: ${what}`); };

const UNITS: Record<string, number> = { s: 1000, m: MINUTE, h: HOUR, d: DAY };
function duration(v: unknown, where: string): number {
  const m = typeof v === "string" ? /^(\d+)\s*([smhd])$/.exec(v.trim()) : null;
  if (!m || Number(m[1]) === 0) return wrong(where, `use a time such as "30m", "2h" or "1d"`);
  return Number(m![1]) * UNITS[m![2]!]!;
}

/** A small checked reader: every key must be known, so a typing mistake is reported and not ignored. */
class Part {
  private left: Set<string>;
  private data: Record<string, unknown>;
  readonly where: string;
  private env: Record<string, string | undefined>;
  constructor(data: unknown, where: string, env: Record<string, string | undefined>) {
    if (typeof data !== "object" || data === null || Array.isArray(data)) wrong(where, "should be an object, in { }");
    this.data = data as Record<string, unknown>;
    this.where = where;
    this.env = env;
    this.left = new Set(Object.keys(this.data));
  }
  has(key: string) { return key in this.data; }
  any(key: string) { this.left.delete(key); return this.data[key]; }
  text(key: string, fallback?: string): string {
    const v = this.any(key) ?? fallback;
    if (typeof v !== "string" || v === "") return wrong(`${this.where}.${key}`, "should be text");
    if (!v.startsWith("env:")) return v;
    return this.env[v.slice(4)] || wrong(`${this.where}.${key}`, `the environment variable ${v.slice(4)} is not set`);
  }
  url(key: string): string {
    const v = this.text(key);
    if (!/^https?:$/.test(URL.parse(v)?.protocol ?? "")) wrong(`${this.where}.${key}`, "should be an address starting with http:// or https://");
    return v;
  }
  flag(key: string): boolean {
    const v = this.any(key) ?? false;
    return typeof v === "boolean" ? v : wrong(`${this.where}.${key}`, "should be true or false");
  }
  texts(key: string): string[] {
    const v = this.any(key) ?? [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return wrong(`${this.where}.${key}`, "should be a list of texts, in [ ]");
    return v as string[];
  }
  parts(key: string): Part[] {
    const v = this.any(key) ?? [];
    if (!Array.isArray(v)) return wrong(`${this.where}.${key}`, "should be a list, in [ ]");
    return v.map((x, i) => new Part(x, `${this.where}.${key}[${i + 1}]`.replace(/^settings\./, ""), this.env));
  }
  done() { for (const k of this.left) wrong(this.where, `"${k}" is not a setting. Check the spelling`); }
}

const pattern = (match: string) => new RegExp(`^${match.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "s");
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function readSettings(json: string, env: Record<string, string | undefined> = {}): Settings {
  let data: unknown;
  try { data = JSON.parse(json); } catch (e) { return wrong("settings", `this is not valid JSON: ${(e as Error).message}`); }
  const top = new Part(data, "settings", env);

  const timezone = top.text("timezone", "UTC");
  const weekend = (top.has("weekend") ? top.texts("weekend") : ["sat", "sun"]).map((d) => {
    const n = DAYS.indexOf(d.toLowerCase().slice(0, 3));
    return n < 0 ? wrong("settings.weekend", `"${d}" is not a day`) : n;
  });
  let zone: Zone;
  try { zone = makeZone(timezone, weekend); } catch { return wrong("settings.timezone", `"${timezone}" is not a time zone. Use a name such as "Asia/Kolkata"`); }

  const collectors = top.parts("collectors").map((p) => {
    const c = { name: p.text("name"), url: p.url("url"), metric: p.text("metric", "log_metric_counter_lines"), label: p.text("label", "host") };
    p.done();
    return c;
  });
  if (!collectors.length) wrong("settings.collectors", "name at least one collector to read");
  if (new Set(collectors.map((c) => c.name)).size < collectors.length) wrong("settings.collectors", "two collectors have the same name");

  const alerts = top.parts("alerts").map((p): Target => {
    const type = p.text("type");
    let t: Target;
    if (type === "slack" || type === "json") t = { type, url: p.url("url") };
    else if (type === "email") {
      const port = p.any("port") ?? 587;
      if (!Number.isInteger(port)) wrong(`${p.where}.port`, "should be a whole number");
      t = {
        type, host: p.text("host"), port: port as number, secure: !p.flag("insecure"),
        user: p.has("user") ? p.text("user") : undefined, password: p.has("password") ? p.text("password") : undefined,
        from: p.text("from"), to: p.texts("to"),
      };
      if (!t.to.length) wrong(`${p.where}.to`, "name at least one address");
      for (const a of [t.from, ...t.to]) if (!/^[^\s<>@]+@[^\s<>@]+$/.test(a)) wrong(p.where, `"${a}" is not an email address`);
      if (t.user && !t.secure) wrong(p.where, "a password is only sent over a secure connection. Remove insecure, or user and password");
    } else return wrong(`${p.where}.type`, `should be "slack", "json" or "email"`);
    p.done();
    return t;
  });

  const moment = (p: Part, key: string): number => {
    const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)$/.exec(p.text(key));
    const local = m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!) : NaN;
    if (Number.isNaN(local)) return wrong(`${p.where}.${key}`, `use local time such as "2027-01-09T22:00"`);
    return local - zone.offset(local - zone.offset(local));
  };
  const rules = top.parts("sources").map((p) => {
    const r = {
      match: pattern(p.text("match")),
      limit: p.has("limit") ? duration(p.any("limit"), `${p.where}.limit`) : undefined,
      ignore: p.has("ignore") ? p.flag("ignore") : undefined,
      learnSilences: p.has("learnSilences") ? p.flag("learnSilences") : undefined,
    };
    p.done();
    return r;
  });
  const maintenance = top.parts("maintenance").map((p) => {
    const m = { match: pattern(p.text("match", "*")), from: moment(p, "from"), to: moment(p, "to") };
    if (m.to <= m.from) wrong(p.where, `"to" should be later than "from"`);
    p.done();
    return m;
  });

  const known = new Map<string, Choice>();
  const choice = (name: string): Choice => {
    let c = known.get(name);
    if (!c) {
      c = { maintenance: maintenance.filter((m) => m.match.test(name)).map(({ from, to }) => ({ from, to })) };
      for (const { match, ...r } of rules) if (match.test(name)) for (const [k, v] of Object.entries(r)) if (v !== undefined) Object.assign(c, { [k]: v });
      known.set(name, c);
    }
    return c;
  };

  const settings: Settings = {
    timezone, zone, collectors, alerts, choice,
    every: top.has("every") ? duration(top.any("every"), "settings.every") : 30_000,
    ping: top.has("ping") ? top.url("ping") : undefined,
    hostnames: top.texts("hostnames"),
  };
  if (settings.every > MINUTE) wrong("settings.every", "should be one minute or less");
  top.done();
  return settings;
}

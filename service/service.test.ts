import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Tracker, type Event } from "../core/tracker.ts";
import { DAY, HOUR, MINUTE } from "../core/zone.ts";
import { readCounts } from "./counts.ts";
import { start } from "./main.ts";
import { page } from "./page.ts";
import { forChat, send, sendWaiting } from "./send.ts";
import { readSettings } from "./settings.ts";
import { Store } from "./store.ts";
import { message } from "./words.ts";

const folder = mkdtempSync(join(tmpdir(), "lastheard-"));
after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
const listen = (s: Server | net.Server) => new Promise<number>((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as net.AddressInfo).port)));
const until = async (what: string, ok: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!ok()) { if (Date.now() > end) assert.fail(`waited too long for: ${what}`); await new Promise((r) => setTimeout(r, 20)); }
};
const basic = { collectors: [{ name: "main", url: "http://127.0.0.1:1/metrics" }] };

test("reads the counts the way Fluent Bit writes them", () => {
  const text = `# HELP log_metric_counter_lines lines per source\n# TYPE log_metric_counter_lines counter
log_metric_counter_lines{host="web01"} 3
log_metric_counter_lines{host=""} 1
log_metric_counter_lines{app="a",host="db}01, \\"x\\""} 2 1700000000000
log_metric_counter_lines{host="web01",app="b"} 4
log_metric_counter_lines_more{host="other"} 9
log_metric_counter_lines{host="broken" 5
`;
  assert.deepEqual([...readCounts(text, "log_metric_counter_lines", "host")], [["web01", 7], ["", 1], [`db}01, "x"`, 2]]);
});

test("settings: mistakes are explained, not ignored", () => {
  const bad = (extra: object, env = {}) => { try { readSettings(JSON.stringify({ ...basic, ...extra }), env); } catch (e) { return (e as Error).message; } return "no complaint"; };
  assert.equal(bad({}), "no complaint");
  assert.match(bad({ colectors: [] }), /"colectors" is not a setting/);
  assert.match(bad({ timezone: "Mumbai" }), /"Mumbai" is not a time zone/);
  assert.match(bad({ sources: [{ match: "a", limit: "30" }] }), /sources\[1\]\.limit: use a time such as/);
  assert.match(bad({ sources: [{ match: "a", limt: "30m" }] }), /"limt" is not a setting/);
  assert.match(bad({ alerts: [{ type: "slack", url: "env:HOOK" }] }), /variable HOOK is not set/);
  assert.match(bad({ alerts: [{ type: "email", host: "m", from: "a@example.com", to: ["b@example.com\r\nX: y"] }] }), /is not an email address/);
  assert.match(bad({ alerts: [{ type: "email", host: "m", user: "u", password: "p", insecure: true, from: "a@example.com", to: ["b@example.com"] }] }), /secure connection/);
  assert.match(bad({ maintenance: [{ from: "2027-01-02T10:00", to: "2027-01-01T10:00" }] }), /later/);
});

test("settings: names, limits and local maintenance times", () => {
  const s = readSettings(JSON.stringify({
    ...basic, timezone: "Asia/Kolkata",
    sources: [{ match: "fw-*", limit: "30m" }, { match: "fw-lab", ignore: true }],
    maintenance: [{ match: "db*", from: "2027-01-09T22:00", to: "2027-01-10T02:30" }],
  }));
  assert.equal(s.choice("fw-1").limit, 30 * MINUTE);
  assert.deepEqual(s.choice("fw-lab"), { maintenance: [], limit: 30 * MINUTE, ignore: true });
  assert.equal(s.choice("xfw-1").limit, undefined);
  assert.deepEqual(s.choice("db01").maintenance, [{ from: Date.UTC(2027, 0, 9, 16, 30), to: Date.UTC(2027, 0, 9, 21) }]);
});

const quiet = (name: string, more = {}): Event => ({ type: "quiet", collector: "main", name, last: Date.UTC(2026, 11, 27, 8, 32), at: Date.UTC(2026, 11, 27, 8, 57), normal: 4 * MINUTE, someHours: false, learning: false, ...more });

test("the alert says who, since when, and what is normal", () => {
  assert.equal(message([quiet("fw-branch-2")], "Asia/Kolkata"), "fw-branch-2 has gone quiet. Last heard at 14:02, 25 minutes ago. It normally speaks at least every 4 minutes.");
  assert.match(message([quiet("a"), quiet("b")], "UTC"), /^2 sources have gone quiet:\n- a has gone quiet/);
});

test("a source name cannot ping a channel, add a line or put markup in the page", () => {
  const name = `<!channel> @everyone\n<script>alert(1)</script>`;
  const chat = forChat(message([quiet(name)], "UTC"));
  assert.ok(!chat.includes("<") && !chat.includes("@everyone") && !chat.includes("\n"));
  const settings = readSettings(JSON.stringify(basic));
  const tracker = new Tracker(settings.zone, settings.choice);
  tracker.observe(Date.now(), "main", new Map([[name, 1]]));
  const shown = page(tracker, settings, Date.now(), { troubles: new Map(), undelivered: 0 });
  assert.ok(!shown.includes("<script>alert") && shown.includes("&#60;script&#62;"));
});

test("memory: a restart keeps the rhythm, and time spent off is not silence", () => {
  const path = join(folder, "memory.db");
  const settings = readSettings(JSON.stringify(basic));
  const names = ["a", "b", "c", "d"];
  const from = Date.UTC(2026, 0, 5);
  let now = from;
  const counts = new Map<string, number>();
  const step = (t: Tracker, store: Store, speak: string[], messages: { target: string; message: string }[] = []) => {
    for (const n of speak) counts.set(n, (counts.get(n) ?? 0) + 1);
    const events = [...t.observe(now, "main", counts), ...t.check(now)];
    store.save(t, now, messages);
    now += MINUTE;
    return events;
  };
  const first = new Tracker(settings.zone, settings.choice);
  let store = new Store(path);
  while (now < from + 8 * DAY) { if (now % HOUR < 3 * MINUTE || now > from + 8 * DAY - HOUR) step(first, store, names); else now += MINUTE; }
  store.close();

  now += 5 * HOUR;
  store = new Store(path);
  const second = new Tracker(settings.zone, settings.choice);
  store.load(second, ["main"]);
  assert.equal(JSON.stringify([...second.sources].map(([, s]) => [s.name, s.last, s.count, s.hours, s.skip])), JSON.stringify([...first.sources].map(([, s]) => [s.name, s.last, s.count, s.hours, s.skip])));
  const events: Event[] = [];
  assert.deepEqual(step(second, store, ["b", "c", "d"]), []);
  while (events.length === 0 && now < from + 9 * DAY) events.push(...step(second, store, ["b", "c", "d"]));
  assert.ok(events[0]?.type === "quiet" && events[0].name === "a");
  store.close();

  // A third start, with the alert already sent, does not send it again.
  store = new Store(path);
  const third = new Tracker(settings.zone, settings.choice);
  store.load(third, ["main"]);
  for (let i = 0; i < 60; i++) assert.deepEqual(step(third, store, ["b", "c", "d"]), []);
  store.close();
});

test("an alert that cannot be delivered is kept and sent later, in order", async () => {
  const got: string[] = [];
  let up = false;
  const receiver = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => { if (up) got.push(JSON.parse(body).text); res.writeHead(up ? 200 : 500).end(); });
  });
  const url = `http://127.0.0.1:${await listen(receiver)}`;
  const settings = readSettings(JSON.stringify(basic));
  const store = new Store(join(folder, "waiting.db"));
  const note = (text: string) => ({ target: "1:slack", message: JSON.stringify({ text, events: [] }) });
  const log: string[] = [];
  store.save(new Tracker(settings.zone), 0, [note("first"), note("second")]);
  await sendWaiting(store, [{ type: "slack", url }], 0, (l) => log.push(l));
  assert.equal(store.undelivered(), 1);
  assert.ok(log[0]!.includes("answered 500") && !log[0]!.includes(url));
  up = true;
  await sendWaiting(store, [{ type: "slack", url }], 2 * MINUTE, () => {});
  assert.deepEqual(got, ["first", "second"]);
  assert.equal(store.due(Infinity).length, 0);
  store.close();
  receiver.close();
});

test("email: writes a proper message, and refuses to go on without security", async () => {
  let said = "";
  const mail = net.createServer((s) => {
    s.write("220 hello\r\n");
    let inBody = false;
    s.on("data", (d) => {
      for (const line of d.toString().split("\r\n").slice(0, -1)) {
        said += line + "\n";
        if (inBody) { if (line === ".") { inBody = false; s.write("250 ok\r\n"); } } else if (line === "DATA") { inBody = true; s.write("354 go\r\n"); } else if (line.startsWith("EHLO")) s.write("250-test\r\n250 SIZE\r\n"); else s.write("250 ok\r\n");
      }
    });
    s.on("error", () => {});
  });
  const port = await listen(mail);
  const target = { type: "email" as const, host: "127.0.0.1", port, secure: false, from: "lastheard@example.com", to: ["a@example.com", "b@example.com"] };
  await send(target, { text: "fw-é has gone quiet.\n- more", events: [] });
  assert.match(said, /MAIL FROM:<lastheard@example.com>\nRCPT TO:<a@example.com>\nRCPT TO:<b@example.com>\nDATA/);
  assert.equal(Buffer.from(/Subject: =\?UTF-8\?B\?(.*)\?=/.exec(said)![1]!, "base64").toString(), "fw-é has gone quiet.");
  assert.equal(Buffer.from(said.split("\n\n")[1]!.split("\n.")[0]!, "base64").toString(), "fw-é has gone quiet.\r\n- more");
  await assert.rejects(send({ ...target, secure: true }, { text: "x", events: [] }), /does not offer a secure connection/);
  mail.close();
});

test("the whole service: a source goes quiet, one alert arrives, then one more when it is back", async () => {
  const counts: Record<string, number> = { web01: 1, "fw-1": 1 };
  let down = false;
  let speaking = ["web01", "fw-1"];
  const talk = setInterval(() => { for (const n of speaking) counts[n]!++; }, 40);
  const collector = createServer((_, res) => { if (down) res.writeHead(500).end(); else res.end(Object.entries(counts).map(([n, c]) => `log_metric_counter_lines{host="${n}"} ${c}\n`).join("")); });
  const got: { text: string; events: Event[] }[] = [];
  const receiver = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)).on("end", () => { got.push(JSON.parse(b)); res.end(); }); });
  const settings = readSettings(JSON.stringify({
    every: "1s", collectors: [{ name: "main", url: `http://127.0.0.1:${await listen(collector)}/metrics` }],
    alerts: [{ type: "json", url: `http://127.0.0.1:${await listen(receiver)}` }],
    sources: [{ match: "fw-*", limit: "1s" }],
  }));
  settings.every = 50;
  settings.choice("fw-1").limit = 400;
  const app = start(settings, join(folder, "whole.db"), 0, "127.0.0.1");
  await until("both sources", () => app.tracker.sources.size === 2);
  const base = `http://127.0.0.1:${(app.server.address() as net.AddressInfo).port}`;

  speaking = ["web01"];
  await until("the first alert", () => got.length === 1);
  assert.match(got[0]!.text, /^fw-1 has gone quiet\./);
  const shown = await (await fetch(base)).text();
  assert.ok(shown.includes("1 of 2 sources is quiet"));
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(got.length, 1);
  speaking = ["web01", "fw-1"];
  await until("the second alert", () => got.length === 2);
  assert.match(got[1]!.text, /^fw-1 is speaking again/);

  down = true;
  await until("the page to say so", () => true);
  await new Promise((r) => setTimeout(r, 150));
  assert.match(await (await fetch(base)).text(), /main cannot be read/);

  // A page elsewhere that points its own name here gets nothing.
  const { port } = app.server.address() as net.AddressInfo;
  const answer = await new Promise<string>((ok) => {
    const s = net.connect(port, "127.0.0.1", () => s.write("GET / HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n"));
    let t = ""; s.on("data", (d) => (t += d)).on("close", () => ok(t));
  });
  assert.match(answer, /^HTTP\/1.1 403/);
  clearInterval(talk);
  await app.stop();
  collector.close(); receiver.close();
});

test("the settings in the README and the example are valid", () => {
  const file = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
  const shown = /```json\n([\s\S]*?)```/.exec(file("README.md"))![1]!;
  assert.equal(readSettings(shown, { SLACK_URL: "https://example.com/hook" }).alerts.length, 1);
  assert.equal(readSettings(file("example/lastheard.json")).choice("web01").limit, MINUTE);
});

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { Tracker, type Event } from "../core/tracker.ts";
import { fetchCounts } from "./counts.ts";
import { STYLE, page } from "./page.ts";
import { sendWaiting, targetKey } from "./send.ts";
import { SettingsError, readSettings, type Settings } from "./settings.ts";
import { Store } from "./store.ts";
import { message } from "./words.ts";

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

export function start(settings: Settings, databasePath: string, port: number, host: string) {
  const store = new Store(databasePath);
  const tracker = new Tracker(settings.zone, settings.choice);
  store.load(tracker, settings.collectors.map((c) => c.name));

  let worked = 0; // When a whole round last finished.
  let pinged = 0;
  let stopped = false;
  let sending: Promise<void> | undefined;
  const troubles = new Map<string, string>();

  async function round() {
    const readings = await Promise.all(settings.collectors.map(async (c) => {
      try {
        const counts = await fetchCounts(c.url, c.metric, c.label);
        if (troubles.delete(c.name)) log(`${c.name}: reading again`);
        return { c, counts };
      } catch (e) {
        const why = (e as Error & { cause?: { code?: string } }).cause?.code ?? (e as Error).message;
        if (troubles.get(c.name) !== why) log(`${c.name}: cannot be read (${why})`);
        troubles.set(c.name, why);
        return { c, counts: undefined };
      }
    }));
    if (stopped) return;
    const now = Date.now();
    const events: Event[] = readings.flatMap(({ c, counts }) => tracker.observe(now, c.name, counts));
    events.push(...tracker.check(now));
    const text = events.length ? message(events, settings.timezone) : "";
    if (text) log(text);
    store.save(tracker, now, text ? settings.alerts.map((t, i) => ({ target: targetKey(t, i), message: JSON.stringify({ text, events }) })) : []);
    worked = now;

    // A slow receiver must not hold up the next reading.
    sending ??= sendWaiting(store, settings.alerts, now, log).catch((e) => log(`Sending failed: ${(e as Error).message}`)).finally(() => { sending = undefined; });
    if (settings.ping && now - pinged >= 60_000) {
      pinged = now;
      fetch(settings.ping, { signal: AbortSignal.timeout(10_000) }).then((r) => r.body?.cancel(), () => log("The ping address did not answer."));
    }
  }

  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();
  const loop = () => {
    const began = Date.now();
    running = round().catch((e) => log(`This round failed: ${(e as Error).stack}`)).then(() => {
      if (!stopped) timer = setTimeout(loop, Math.max(0, settings.every - (Date.now() - began)));
    });
  };
  loop();

  const font = readFileSync(new URL("anek-latin.woff2", import.meta.url));
  const server = createServer((req, res) => {
    const reply = (status: number, type: string, body: string | Buffer, more = {}) => {
      res.writeHead(status, {
        "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'; style-src 'self'; font-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", ...more,
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    // Only answer to an address, localhost or a name from the settings. Otherwise a web page elsewhere
    // could point its own name at this computer and read the source names.
    const asked = URL.parse(`http://${req.headers.host}`)?.hostname.replace(/^\[|\]$/g, "") ?? "";
    if (!isIP(asked) && asked !== "localhost" && !settings.hostnames.includes(asked)) return reply(403, "text/plain", `Add "${asked.replace(/[^\w.-]/g, "")}" to "hostnames" in the settings to use this name.\n`);
    if (req.method !== "GET" && req.method !== "HEAD") return reply(405, "text/plain", "Read only.\n");
    const now = Date.now();
    switch (req.url?.split("?")[0]) {
      case "/": return reply(200, "text/html; charset=utf-8", page(tracker, settings, now, { troubles, undelivered: store.undelivered() }));
      case "/style.css": return reply(200, "text/css; charset=utf-8", STYLE);
      case "/refresh.js": return reply(200, "text/javascript; charset=utf-8", REFRESH);
      case "/anek-latin.woff2": return reply(200, "font/woff2", font, { "cache-control": "max-age=86400" });
      case "/healthz": {
        const ok = now - worked < Math.max(120_000, settings.every * 4);
        return reply(ok ? 200 : 503, "text/plain", ok ? "ok\n" : "no reading has finished recently\n");
      }
      default: return reply(404, "text/plain", "Not found.\n");
    }
  });
  server.listen(port, host, () => log(`Lastheard is watching ${settings.collectors.length} collector(s). Page: http://${host === "0.0.0.0" ? "localhost" : host}:${(server.address() as { port: number }).port}`));

  return {
    server, tracker,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
      await running;
      await sending;
      store.close();
    },
  };
}

const REFRESH = `setInterval(async () => {
  if (document.hidden) return;
  try {
    const text = await (await fetch("/", { signal: AbortSignal.timeout(10000) })).text();
    const next = new DOMParser().parseFromString(text, "text/html");
    document.querySelector("main").replaceWith(next.querySelector("main"));
    document.title = next.title;
    document.body.classList.remove("stale");
  } catch { document.body.classList.add("stale"); }
}, 15000);
`;

if (import.meta.main) {
  const path = process.env.LASTHEARD_SETTINGS ?? "lastheard.json";
  let settings: Settings;
  try {
    settings = readSettings(readFileSync(path, "utf8"), process.env);
  } catch (e) {
    if (e instanceof SettingsError) console.error(`There is a mistake in ${path}.\n${e.message}`);
    else console.error(`Cannot read the settings file ${path}: ${(e as Error).message}`);
    process.exit(1);
  }
  const app = start(settings, process.env.LASTHEARD_DATA ?? "lastheard.db", Number(process.env.PORT ?? 4680), process.env.HOST ?? "127.0.0.1");
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void app.stop().then(() => process.exit(0)));
}

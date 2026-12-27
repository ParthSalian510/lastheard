import { DatabaseSync } from "node:sqlite";
import { TIMING, Tracker, type Collector, type Source } from "../core/tracker.ts";
import type { HourRecord } from "../core/rule.ts";

export type Waiting = { id: number; target: string; message: string; tries: number; created: number };

/** Lastheard's memory. Everything from one reading is saved together, so a crash cannot lose an alert. */
export class Store {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS collectors (name TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hours (id TEXT, start INTEGER, first INTEGER, last INTEGER, longest INTEGER, PRIMARY KEY (id, start)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS waiting (id INTEGER PRIMARY KEY, target TEXT NOT NULL, message TEXT NOT NULL, tries INTEGER NOT NULL, created INTEGER NOT NULL, next INTEGER NOT NULL);
    `);
  }

  load(tracker: Tracker, collectors: string[]) {
    const known = new Set(collectors);
    for (const { data } of this.db.prepare("SELECT data FROM collectors").all()) {
      const c = JSON.parse(data as string) as Collector;
      if (known.has(c.name)) tracker.collectors.set(c.name, c);
    }
    const hours = this.db.prepare("SELECT start, first, last, longest FROM hours WHERE id = ? ORDER BY start");
    for (const { id, data } of this.db.prepare("SELECT id, data FROM sources").all()) {
      const s = JSON.parse(data as string) as Omit<Source, "hours">;
      if (known.has(s.collector)) tracker.sources.set(id as string, { ...s, hours: hours.all(id as string).map((h) => ({ ...h }) as HourRecord) });
    }
  }

  save(tracker: Tracker, now: number, messages: { target: string; message: string }[]) {
    this.db.exec("BEGIN");
    try {
      const collector = this.db.prepare("INSERT OR REPLACE INTO collectors VALUES (?, ?)");
      for (const c of tracker.collectors.values()) collector.run(c.name, JSON.stringify(c));
      const source = this.db.prepare("INSERT OR REPLACE INTO sources VALUES (?, ?)");
      const hour = this.db.prepare("INSERT OR REPLACE INTO hours VALUES (?, ?, ?, ?, ?)");
      const old = this.db.prepare("DELETE FROM hours WHERE id = ? AND start < ?");
      for (const id of tracker.changed) {
        const { hours, ...rest } = tracker.sources.get(id)!;
        source.run(id, JSON.stringify(rest));
        const h = hours.at(-1);
        if (h) hour.run(id, h.start, h.first, h.last, h.longest);
        if (h?.first === h?.last) old.run(id, now - TIMING.keep);
      }
      const waiting = this.db.prepare("INSERT INTO waiting (target, message, tries, created, next) VALUES (?, ?, 0, ?, ?)");
      for (const m of messages) waiting.run(m.target, m.message, now, now);
      this.db.exec("COMMIT");
      tracker.changed.clear();
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Writes every remembered hour. Only the demo needs this; normally each hour is saved as it happens. */
  saveHours(tracker: Tracker) {
    const hour = this.db.prepare("INSERT OR REPLACE INTO hours VALUES (?, ?, ?, ?, ?)");
    this.db.exec("BEGIN");
    for (const [id, s] of tracker.sources) for (const h of s.hours) hour.run(id, h.start, h.first, h.last, h.longest);
    this.db.exec("COMMIT");
  }

  due(now: number): Waiting[] {
    return this.db.prepare("SELECT id, target, message, tries, created FROM waiting WHERE next <= ? ORDER BY id LIMIT 50").all(now) as unknown as Waiting[];
  }
  sent(id: number) { this.db.prepare("DELETE FROM waiting WHERE id = ?").run(id); }
  later(id: number, next: number) { this.db.prepare("UPDATE waiting SET tries = tries + 1, next = ? WHERE id = ?").run(next, id); }
  undelivered(): number { return Number(this.db.prepare("SELECT count(*) AS n FROM waiting WHERE tries > 0").get()!.n); }
  close() { this.db.close(); }
}

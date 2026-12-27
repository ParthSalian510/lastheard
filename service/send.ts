import type { Event } from "../core/tracker.ts";
import { DAY, HOUR, MINUTE } from "../core/zone.ts";
import { sendEmail } from "./email.ts";
import type { Target } from "./settings.ts";
import type { Store } from "./store.ts";

export type Note = { text: string; events: Event[] };
const GIVE_UP = 3 * DAY;

/** Names the receiver without its address, which can hold a secret. */
export const targetKey = (t: Target, i: number) => `${i + 1}:${t.type}`;

/** Source names come from log lines. Nobody should be able to ping a whole channel with one. */
export const forChat = (text: string) => text
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("@", "@\u200b");

async function post(url: string, body: unknown) {
  const answer = await fetch(url, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000), redirect: "error",
  });
  await answer.body?.cancel();
  if (!answer.ok) throw new Error(`the receiver answered ${answer.status}`);
}

export function send(t: Target, note: Note): Promise<void> {
  if (t.type !== "email") return post(t.url, t.type === "slack" ? { text: forChat(note.text) } : note);
  return sendEmail(t, note.text.split("\n")[0]!.slice(0, 150), note.text);
}

/** Sends what is waiting. What fails is tried again: after 1 minute, then 2, 4 and so on, up to an hour. */
export async function sendWaiting(store: Store, targets: Target[], now: number, log: (line: string) => void) {
  const byKey = new Map(targets.map((t, i) => [targetKey(t, i), t]));
  const blocked = new Set<string>();
  for (const w of store.due(now)) {
    const target = byKey.get(w.target);
    if (!target) { store.sent(w.id); continue; }
    if (blocked.has(w.target)) continue; // Keep the order, and do not wait on a dead receiver again.
    try {
      await send(target, JSON.parse(w.message) as Note);
      store.sent(w.id);
    } catch (e) {
      blocked.add(w.target);
      if (now - w.created > GIVE_UP) {
        store.sent(w.id);
        log(`Alert ${w.target} could not be sent for 3 days. Gave up.`);
      } else {
        store.later(w.id, now + Math.min(HOUR, MINUTE * 2 ** w.tries));
        const cause = (e as Error & { cause?: { code?: string } }).cause?.code;
        log(`Alert ${w.target} could not be sent: ${cause ?? (e as Error).message}. Trying again.`);
      }
    }
  }
}

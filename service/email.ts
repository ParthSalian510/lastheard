import { randomUUID } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import type { Target } from "./settings.ts";

type Email = Extract<Target, { type: "email" }>;

/** Sends one plain-text email. Port 465 is secure from the start; other ports switch to TLS first. */
export async function sendEmail(t: Email, subject: string, body: string): Promise<void> {
  let socket: net.Socket = t.port === 465
    ? tls.connect({ host: t.host, port: t.port, servername: net.isIP(t.host) ? undefined : t.host })
    : net.connect(t.port, t.host);
  let waiting: { done: (line: string) => void; fail: (e: Error) => void } | undefined;
  let text = "";
  let failed: Error | undefined;

  const fail = (e: Error) => { failed ??= e; waiting?.fail(e); waiting = undefined; };
  const read = () => {
    const m = /^(?:\d{3}-.*\r?\n)*(\d{3}(?: .*)?)\r?\n/.exec(text);
    if (!m || !waiting) return;
    const all = text.slice(0, m[0].length);
    text = text.slice(m[0].length);
    waiting.done(all);
    waiting = undefined;
  };
  const listen = () => {
    socket.setTimeout(20_000, () => socket.destroy(new Error("the mail server did not answer")));
    socket.on("data", (d) => { text += d.toString("latin1"); read(); });
    socket.on("error", fail);
    socket.on("close", () => fail(new Error("the mail server closed the connection")));
  };
  const answer = (step: string, ok: string) => new Promise<string>((done, no) => {
    if (failed) return no(failed);
    waiting = { done, fail: no };
    read();
  }).then((a) => {
    // The answer can repeat what was sent, so only its number is kept.
    if (!a.startsWith(ok)) throw new Error(`the mail server refused ${step} (${a.slice(0, 3)})`);
    return a;
  });
  const say = (line: string, step: string, ok = "250") => { socket.write(line + "\r\n"); return answer(step, ok); };

  try {
    listen();
    await answer("the connection", "220");
    let offers = await say("EHLO lastheard", "the greeting");
    if (t.port !== 465 && t.secure) {
      if (!/STARTTLS/i.test(offers)) throw new Error("the mail server does not offer a secure connection");
      await say("STARTTLS", "a secure connection", "220");
      socket.removeAllListeners();
      text = ""; // Nothing said before the switch may be trusted after it.
      const plain = socket;
      socket = await new Promise<net.Socket>((done, no) => {
        const s = tls.connect({ socket: plain, servername: net.isIP(t.host) ? undefined : t.host }, () => { s.removeListener("error", no); done(s); });
        s.once("error", no);
        s.setTimeout(20_000, () => s.destroy(new Error("the mail server did not answer")));
      });
      listen();
      offers = await say("EHLO lastheard", "the greeting");
    }
    if (t.user) {
      const b64 = (v: string) => Buffer.from(v).toString("base64");
      if (/AUTH[^\r\n]*PLAIN/i.test(offers)) await say(`AUTH PLAIN ${b64(`\0${t.user}\0${t.password ?? ""}`)}`, "the user name or password", "235");
      else {
        await say("AUTH LOGIN", "to sign in", "334");
        await say(b64(t.user), "the user name", "334");
        await say(b64(t.password ?? ""), "the user name or password", "235");
      }
    }
    await say(`MAIL FROM:<${t.from}>`, "the sender");
    for (const to of t.to) await say(`RCPT TO:<${to}>`, "a receiver", "25");
    await say("DATA", "the message", "354");
    const encoded = Buffer.from(body.replaceAll("\n", "\r\n")).toString("base64").replace(/.{76}/g, "$&\r\n");
    const title = Buffer.from(subject.replace(/\s+/g, " ")).toString("base64").match(/.{1,60}/g)!.map((p) => `=?UTF-8?B?${p}?=`).join("\r\n ");
    await say([
      `From: Lastheard <${t.from}>`, `To: ${t.to.join(", ")}`, `Subject: ${title}`,
      `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`, `Message-ID: <${randomUUID()}@${t.from.split("@")[1]}>`,
      "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", encoded, ".",
    ].join("\r\n"), "the message");
    socket.write("QUIT\r\n");
  } finally {
    socket.removeAllListeners();
    socket.on("error", () => {});
    socket.end();
    setTimeout(() => socket.destroy(), 1000).unref();
  }
}

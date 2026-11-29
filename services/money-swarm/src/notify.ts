import { readFileSync } from "node:fs";

export type Notice = { title: string; body: string; url?: string; priority?: "default" | "high" };
export type Notifier = (n: Notice) => Promise<void>;

/**
 * Phone notices through ntfy (NTFY_TOPIC) and/or a Telegram bot (TELEGRAM_TOKEN_FILE plus
 * TELEGRAM_CHAT_ID). With neither set, notices are only logged. A failing channel never stops a run.
 */
export function notifierFrom(env: NodeJS.ProcessEnv, f: typeof fetch = fetch, log: (line: string) => void = console.log): { notify: Notifier; channels: string[] } {
  const channels: string[] = [];
  const senders: ((n: Notice) => Promise<void>)[] = [];
  if (env.NTFY_TOPIC) {
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(env.NTFY_TOPIC)) throw new Error("NTFY_TOPIC must be 6-64 letters, digits, - or _");
    const base = (env.NTFY_URL ?? "https://ntfy.sh").replace(/\/+$/, "");
    channels.push("ntfy");
    senders.push(async (n) => {
      const r = await f(`${base}/${env.NTFY_TOPIC}`, {
        method: "POST",
        headers: { Title: n.title.replace(/[^\x20-\x7e]/g, "?"), Priority: n.priority === "high" ? "4" : "3", ...(n.url ? { Click: n.url } : {}) },
        body: n.body,
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) throw new Error(`ntfy HTTP ${r.status}`);
    });
  }
  if (env.TELEGRAM_TOKEN_FILE && env.TELEGRAM_CHAT_ID) {
    const token = readFileSync(env.TELEGRAM_TOKEN_FILE, "utf8").trim();
    channels.push("telegram");
    senders.push(async (n) => {
      const r = await f(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: `${n.title}\n\n${n.body}${n.url ? `\n${n.url}` : ""}`.slice(0, 4000), disable_web_page_preview: true }),
        signal: AbortSignal.timeout(15_000),
      });
      // Never log the URL or body: both carry the token.
      if (!r.ok) throw new Error(`telegram HTTP ${r.status}`);
    });
  }
  const notify: Notifier = async (n) => {
    log(JSON.stringify({ t: new Date().toISOString(), event: "notice", title: n.title }));
    await Promise.all(
      senders.map((s, i) =>
        s(n).catch((e: Error) => log(JSON.stringify({ t: new Date().toISOString(), event: "notice-failed", channel: channels[i], reason: e.message }))),
      ),
    );
  };
  return { notify, channels };
}

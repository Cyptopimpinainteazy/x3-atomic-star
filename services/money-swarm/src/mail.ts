import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Outgoing = {
  from: string;
  to: string;
  subject: string;
  text: string;
  /** For a follow-up: the Message-ID it answers, so it threads under the first email. */
  inReplyTo?: string;
};

export interface Mailer {
  /** Sends, or in dry run writes the message to the outbox. Returns the Message-ID used. */
  send(message: Outgoing): Promise<{ messageId: string; dryRun: boolean; path?: string }>;
}

export function messageIdFor(from: string): string {
  const domain = from.split("@")[1]?.replace(/[>\s]/g, "") || "localhost";
  return `<money-swarm-${randomUUID()}@${domain}>`;
}

/** Writes RFC 5322 files you can open in any mail client. Nothing leaves the machine. */
export class OutboxMailer implements Mailer {
  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }
  async send(m: Outgoing) {
    mkdirSync(this.dir, { recursive: true });
    const messageId = messageIdFor(m.from);
    const headers = [
      `Message-ID: ${messageId}`,
      `Date: ${new Date().toUTCString()}`,
      `From: ${m.from}`,
      `To: ${m.to}`,
      `Subject: ${m.subject.replace(/[\r\n]+/g, " ")}`,
      ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`] : []),
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "X-Money-Swarm: dry-run",
    ];
    const path = join(this.dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${m.to.replace(/[^a-z0-9@.-]/gi, "_")}.eml`);
    writeFileSync(path, `${headers.join("\r\n")}\r\n\r\n${m.text.replace(/\r?\n/g, "\r\n")}\r\n`);
    return { messageId, dryRun: true, path };
  }
}

/** caFile: PEM bundle to trust, for a mail server on a private certificate authority. */
export type SmtpConfig = { host: string; port: number; secure: boolean; user: string; passFile: string; caFile?: string };

/** Real sending through your mail provider's SMTP, from your own address. */
export class SmtpMailer implements Mailer {
  private readonly config: SmtpConfig;
  constructor(config: SmtpConfig) {
    this.config = config;
  }
  async send(m: Outgoing) {
    const nodemailer = (await import("nodemailer")).default;
    const pass = readFileSync(this.config.passFile, "utf8").trim();
    if (!pass) throw new Error("SMTP_PASS_FILE is empty");
    const transport = nodemailer.createTransport({
      host: this.config.host,
      port: this.config.port,
      secure: this.config.secure,
      auth: { user: this.config.user, pass },
      requireTLS: !this.config.secure,
      ...(this.config.caFile ? { tls: { ca: readFileSync(this.config.caFile, "utf8") } } : {}),
    });
    const messageId = messageIdFor(m.from);
    try {
      await transport.sendMail({
        from: m.from,
        to: m.to,
        subject: m.subject,
        text: m.text,
        messageId,
        headers: { "X-Money-Swarm": "1" },
        ...(m.inReplyTo ? { inReplyTo: m.inReplyTo, references: [m.inReplyTo] } : {}),
      });
    } finally {
      transport.close();
    }
    return { messageId, dryRun: false };
  }
}

export interface ReplyChecker {
  /** Whether any message answering `messageId`, or from `fromAddress`, arrived after `since`. */
  replied(messageId: string, fromAddress: string, since: Date): Promise<boolean>;
}

export type ImapConfig = { host: string; port: number; user: string; passFile: string; mailbox?: string };

export class ImapReplyChecker implements ReplyChecker {
  private readonly config: ImapConfig;
  constructor(config: ImapConfig) {
    this.config = config;
  }
  async replied(messageId: string, fromAddress: string, since: Date): Promise<boolean> {
    const { ImapFlow } = await import("imapflow");
    const client = new ImapFlow({
      host: this.config.host,
      port: this.config.port,
      secure: true,
      auth: { user: this.config.user, pass: readFileSync(this.config.passFile, "utf8").trim() },
      logger: false,
    });
    await client.connect();
    try {
      const lock = await client.getMailboxLock(this.config.mailbox ?? "INBOX");
      try {
        const threaded = await client.search({ since, header: { "in-reply-to": messageId } });
        if (Array.isArray(threaded) && threaded.length) return true;
        const referenced = await client.search({ since, header: { references: messageId } });
        if (Array.isArray(referenced) && referenced.length) return true;
        const direct = await client.search({ since, from: fromAddress });
        return Array.isArray(direct) && direct.length > 0;
      } finally {
        lock.release();
      }
    } finally {
      await client.logout();
    }
  }
}

/** Used when no IMAP is configured: replies are only known if you mark them. */
export class NoReplyChecker implements ReplyChecker {
  async replied(): Promise<boolean> {
    return false;
  }
}

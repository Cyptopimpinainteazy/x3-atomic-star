import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer, type TLSSocket } from "node:tls";
import { SmtpMailer } from "../src/mail.ts";

type Received = { auth: string[]; from: string; rcpt: string[]; data: string };

/** A minimal implicit-TLS SMTP server (port 465 style) that records one session. */
function smtpServer(key: string, cert: string) {
  const sessions: Received[] = [];
  const server = createServer({ key, cert }, (sock: TLSSocket) => {
    const s: Received = { auth: [], from: "", rcpt: [], data: "" };
    sessions.push(s);
    let buf = "";
    let inData = false;
    const say = (line: string) => sock.write(`${line}\r\n`);
    say("220 test ESMTP");
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      for (;;) {
        if (inData) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          s.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          say("250 queued");
          continue;
        }
        const nl = buf.indexOf("\r\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO" || cmd === "HELO") say("250-test\r\n250-AUTH PLAIN\r\n250 OK");
        else if (cmd === "AUTH") {
          s.auth = Buffer.from(line.split(" ")[2] ?? "", "base64").toString("utf8").split("\0");
          say(s.auth[2] === "app-password" ? "235 ok" : "535 bad");
        } else if (cmd === "MAIL") {
          s.from = line;
          say("250 ok");
        } else if (cmd === "RCPT") {
          s.rcpt.push(line);
          say("250 ok");
        } else if (cmd === "DATA") {
          inData = true;
          say("354 go");
        } else if (cmd === "QUIT") {
          say("221 bye");
          sock.end();
        } else say("250 ok");
      }
    });
  });
  return { server, sessions };
}

test("SmtpMailer sends over TLS with auth, our Message-ID and threading headers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "money-swarm-smtp-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  writeFileSync(join(dir, "pass"), "app-password\n");
  const cert = readFileSync(join(dir, "cert.pem"), "utf8");
  const { server, sessions } = smtpServer(readFileSync(join(dir, "key.pem"), "utf8"), cert);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    const mailer = new SmtpMailer({ host: "127.0.0.1", port, secure: true, user: "Josh@x3star.net", passFile: join(dir, "pass"), caFile: join(dir, "cert.pem") });
    const r = await mailer.send({ from: "Josh <Josh@x3star.net>", to: "grants@example.org", subject: "Re: Application", text: "Hello\n.\nline after a lone dot", inReplyTo: "<first@x3star.net>" });
    assert.equal(r.dryRun, false);
    assert.match(r.messageId, /^<money-swarm-[0-9a-f-]+@x3star\.net>$/);
    const s = sessions[0];
    assert.deepEqual(s.auth.slice(1), ["Josh@x3star.net", "app-password"]);
    assert.match(s.from, /<Josh@x3star\.net>/);
    assert.deepEqual(s.rcpt.map((l) => l.match(/<(.+)>/)?.[1]), ["grants@example.org"]);
    const headers = s.data.split("\r\n\r\n")[0];
    assert.match(headers, new RegExp(`Message-ID: ${r.messageId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"));
    assert.match(headers, /In-Reply-To: <first@x3star\.net>/);
    assert.match(headers, /References: <first@x3star\.net>/);
    assert.match(headers, /X-Money-Swarm: 1/);
    assert.match(s.data, /\r\n\.\.\r\nline after a lone dot/, "a lone dot in the body is escaped, not the end of the message");

    // Without the CA the self-signed server must be refused: certificates are checked.
    const strict = new SmtpMailer({ host: "127.0.0.1", port, secure: true, user: "Josh@x3star.net", passFile: join(dir, "pass") });
    await assert.rejects(strict.send({ from: "Josh <Josh@x3star.net>", to: "grants@example.org", subject: "s", text: "t" }));
  } finally {
    server.close();
  }
});

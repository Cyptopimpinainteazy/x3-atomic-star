import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { mark, pathsFrom, statusLines } from "../src/cli.ts";
import { pageText, searchCandidates, watchPages } from "../src/discover.ts";
import { FundingLedger } from "../src/gateway.ts";
import { loadLedger, saveLedger, emptyLedger, sendsSince, record } from "../src/ledger.ts";
import { OutboxMailer } from "../src/mail.ts";
import { notifierFrom } from "../src/notify.ts";
import { followUpText } from "../src/packs.ts";
import { eligible, loadFacts, loadPrograms } from "../src/registry.ts";
import { facts, program } from "./helpers.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "money-swarm-"));
const SERVICE = new URL("..", import.meta.url).pathname;

test("the shipped registry and fact sheet load, and the fact sheet ships unreviewed", () => {
  const programs = loadPrograms(join(SERVICE, "data/programs.json"));
  assert.equal(programs.length, 20);
  const f = loadFacts(join(SERVICE, "data/facts.json"));
  assert.equal(f.reviewedBy, null);
  assert.equal(f.contact.email, "Josh@x3star.net");
  const ids = eligible(programs, 3).map((p) => p.id);
  assert.ok(ids.includes("nosana-grants"));
  assert.ok(!ids.includes("nvidia-inception"), "crypto is barred there");
  assert.ok(!ids.includes("aws-web3-dorahacks"), "closed");
});

test("the registry refuses rows that could mis-send", () => {
  const dir = tmp();
  const bad = [
    { ...program(), channel: "email" },
    { ...program(), url: "http://insecure.example" },
    { ...program(), fit: 7 },
    { ...program(), questions: [] },
  ];
  for (const row of bad) {
    writeFileSync(join(dir, "p.json"), JSON.stringify([row]));
    assert.throws(() => loadPrograms(join(dir, "p.json")));
  }
  writeFileSync(join(dir, "p.json"), JSON.stringify([program(), program()]));
  assert.throws(() => loadPrograms(join(dir, "p.json")), /duplicate/);
});

test("the ledger is written atomically and trims old events", () => {
  const path = join(tmp(), "l.json");
  const l = emptyLedger();
  for (let i = 0; i < 5100; i++) record(l, null, "x", "y", new Date("2026-01-01"));
  record(l, "a", "sent", "z", new Date("2026-12-01T10:00:00Z"));
  saveLedger(path, l);
  const back = loadLedger(path);
  assert.equal(back.events.length, 5000);
  assert.equal(sendsSince(back, new Date("2026-12-01T00:00:00Z")), 1);
  assert.deepEqual(readdirSync(join(path, "..")), ["l.json"]);
});

test("the outbox writes a threaded RFC 5322 message", async () => {
  const dir = tmp();
  const r = await new OutboxMailer(dir).send({ from: "Josh <Josh@x3star.net>", to: "g@example.org", subject: "Re: hi\r\nBcc: x", text: "line1\nline2", inReplyTo: "<a@b>" });
  assert.equal(r.dryRun, true);
  const eml = readFileSync(r.path!, "utf8");
  assert.match(eml, /^Message-ID: <money-swarm-[0-9a-f-]+@x3star\.net>/);
  assert.match(eml, /\r\nIn-Reply-To: <a@b>\r\nReferences: <a@b>\r\n/);
  assert.match(eml, /Subject: Re: hi Bcc: x\r\n/, "no header injection");
  assert.match(eml, /\r\n\r\nline1\r\nline2\r\n$/);
});

test("follow-ups are fixed text that adds no claims", () => {
  const p = program();
  const one = followUpText(p, facts(), 1, "Application to X");
  assert.equal(one.subject, "Re: Application to X");
  assert.match(one.text, /following up/);
  assert.match(one.text, /Josh@x3star\.net/);
  assert.equal(followUpText(p, facts(), 2, "Re: Application to X").subject, "Re: Application to X");
});

test("page watch ignores markup-only changes and flags real ones", async () => {
  const p = program();
  let html = "<p>Up to <b>$50,000</b></p><script>var t=1</script>";
  const f = (async () => new Response(html)) as typeof fetch;
  const [first] = await watchPages([p], {}, f);
  assert.equal(first.changed, false);
  html = "<div>Up to $50,000</div><script>var t=2</script>";
  assert.equal((await watchPages([p], { [p.id]: first.hash }, f))[0].changed, false);
  html = "<div>Up to $10,000</div>";
  assert.equal((await watchPages([p], { [p.id]: first.hash }, f))[0].changed, true);
  const broken = (async () => new Response("gone", { status: 404 })) as typeof fetch;
  assert.equal((await watchPages([p], {}, broken))[0].reason, "HTTP 404");
  assert.equal(pageText("<b>a</b>&nbsp; b"), "a b");
});

test("search keeps only https hosts the registry and earlier candidates don't already have", async () => {
  const seen: string[] = [];
  const f = (async (url: string | URL | Request) => {
    seen.push(String(url));
    return Response.json({ web: { results: [
      { url: "https://grants.example.org/other", title: "known host" },
      { url: "http://plain.example/x", title: "not https" },
      { url: "https://www.newgpu.example/grants", title: "New GPU grants", description: "<b>credits</b> for builders" },
      { url: "https://newgpu.example/again", title: "same host" },
      { url: "https://old.example/", title: "already a candidate" },
    ] } });
  }) as typeof fetch;
  const found = await searchCandidates("key", [program()], [{ url: "https://old.example/", title: "", snippet: "", query: "", foundAt: "" }], ["gpu grants"], f);
  assert.deepEqual(found.map((c) => c.url), ["https://www.newgpu.example/grants"]);
  assert.equal(found[0].snippet, "credits for builders");
  assert.match(seen[0], /q=gpu%20grants/);
});

test("the gateway mirror uses the admin token and the funding swarm routes", async () => {
  const dir = tmp();
  writeFileSync(join(dir, "token"), "s3cret\n");
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    return Response.json(String(url).endsWith("/grants") ? { grant_id: "11111111-2222-3333-4444-555555555555" } : { ok: true });
  }) as typeof fetch;
  const g = new FundingLedger("http://gw:8080/", join(dir, "token"), f);
  const id = await g.create(program());
  await g.stage(id, "draft");
  assert.equal(calls[0].url, "http://gw:8080/admin/funding-swarm/grants");
  assert.equal((calls[0].init.headers as Record<string, string>)["x-admin-token"], "s3cret");
  assert.equal(JSON.parse(String(calls[0].init.body)).external_id, "money-swarm:test-form");
  assert.equal(calls[1].url, `http://gw:8080/admin/funding-swarm/grants/${id}/draft`);
});

test("notices go to ntfy and never stop a run when a channel fails", async () => {
  const lines: string[] = [];
  const posts: string[] = [];
  const f = (async (url: string | URL | Request) => {
    posts.push(String(url));
    return new Response("", { status: 500 });
  }) as typeof fetch;
  const { notify, channels } = notifierFrom({ NTFY_TOPIC: "x3-grants-abc" }, f, (l) => lines.push(l));
  assert.deepEqual(channels, ["ntfy"]);
  await notify({ title: "t", body: "b" });
  assert.equal(posts[0], "https://ntfy.sh/x3-grants-abc");
  assert.ok(lines.some((l) => l.includes("notice-failed")));
  assert.throws(() => notifierFrom({ NTFY_TOPIC: "a b" }));
});

test("mark records submissions, refuses unknown programs and stages, and status lists everything", () => {
  const home = tmp();
  const paths = pathsFrom({ MONEY_SWARM_HOME: home });
  const ids = loadPrograms(paths.programs).map((p) => p.id);
  assert.equal(mark(paths, "nosana-grants", "submitted", "via form", ids, new Date("2026-12-01")), "nosana-grants: submitted");
  const a = loadLedger(paths.ledger).applications["nosana-grants"];
  assert.equal(a.stage, "submitted");
  assert.equal(a.submittedAt, "2026-12-01T00:00:00.000Z");
  assert.throws(() => mark(paths, "nosana-grants", "submitted", "", ids), /only an unsent application/);
  assert.throws(() => mark(paths, "nope", "closed", "", ids), /no program/);
  assert.throws(() => mark(paths, "nosana-grants", "sent", "", ids), /stage must be/);
  const lines = statusLines(paths);
  assert.equal(lines.length, 21);
  assert.ok(lines.some((l) => l.startsWith("submitted") && l.includes("nosana-grants")));
});

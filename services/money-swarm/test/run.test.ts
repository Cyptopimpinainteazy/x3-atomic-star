import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { loadLedger } from "../src/ledger.ts";
import { assertLiveReady, runCycle } from "../src/run.ts";
import { config, days, FakeMailer, fakeModel, goodDraft, program } from "./helpers.ts";

const T0 = new Date("2026-12-01T12:00:00Z");
const llmFor = (replies: string[]) => ({ baseUrl: "http://model/v1", model: "qwen", fetch: fakeModel(replies).f });

test("a form program gets a pack and a notice, then reminders, and nothing is emailed", async () => {
  const p = program();
  const clock = { t: T0 };
  const cfg = config({ programs: [p], llm: llmFor([JSON.stringify(goodDraft(p))]) }, clock);
  const s = await runCycle(cfg);
  assert.deepEqual(s.drafted, ["test-form"]);
  assert.deepEqual(s.packs, ["test-form"]);
  assert.equal(cfg.mailer.sent.length, 0);
  const a = loadLedger(cfg.ledgerPath).applications["test-form"];
  assert.equal(a.stage, "pack-ready");
  const pack = readFileSync(a.packPath!, "utf8");
  assert.match(pack, /What are you building\?/);
  assert.match(pack, /money-swarm mark test-form submitted/);
  assert.ok(cfg.notices.some((n) => n.title.startsWith("Ready to submit") && n.url === p.applyUrl));

  clock.t = days(T0, 1);
  assert.deepEqual((await runCycle(cfg)).reminders, []);
  clock.t = days(T0, 3);
  assert.deepEqual((await runCycle(cfg)).reminders, ["test-form"]);
  clock.t = days(T0, 6);
  assert.deepEqual((await runCycle(cfg)).reminders, ["test-form"]);
  clock.t = days(T0, 30);
  assert.deepEqual((await runCycle(cfg)).reminders, [], "two reminders at most");
});

test("an email program is sent once, followed up on schedule in-thread, and stops on a reply", async () => {
  const p = program({ id: "test-mail", channel: "email", applyEmail: "grants@example.org" });
  const clock = { t: T0 };
  const cfg = config({ programs: [p], llm: llmFor([JSON.stringify(goodDraft(p))]) }, clock);
  const s = await runCycle(cfg);
  assert.deepEqual(s.sent, ["test-mail"]);
  assert.equal(cfg.mailer.sent.length, 1);
  assert.equal(cfg.mailer.sent[0].to, "grants@example.org");
  assert.equal(cfg.mailer.sent[0].from, "Josh <Josh@x3star.net>");
  assert.match(cfg.mailer.sent[0].text, /What will you use the compute for\?/);

  clock.t = days(T0, 2);
  await runCycle(cfg);
  assert.equal(cfg.mailer.sent.length, 1, "nothing before day 7, and never a second application");

  clock.t = days(T0, 8);
  assert.deepEqual((await runCycle(cfg)).followedUp, ["test-mail"]);
  const fu = cfg.mailer.sent[1];
  assert.equal(fu.inReplyTo, "<m1@x3star.net>");
  assert.match(fu.subject, /^Re: /);

  cfg.replies.answered.add("<m1@x3star.net>");
  clock.t = days(T0, 15);
  const r = await runCycle(cfg);
  assert.deepEqual(r.replied, ["test-mail"]);
  assert.deepEqual(r.followedUp, []);
  assert.equal(cfg.mailer.sent.length, 2);
  assert.equal(loadLedger(cfg.ledgerPath).applications["test-mail"].stage, "replied");
});

test("the daily cap holds sends back until the window clears", async () => {
  const ps = [1, 2, 3].map((i) => program({ id: `mail-${i}`, channel: "email", applyEmail: `g${i}@example.org` }));
  const clock = { t: T0 };
  const cfg = config({ programs: ps, maxSendsPerDay: 2, llm: llmFor([JSON.stringify(goodDraft(ps[0]))]) }, clock);
  const s = await runCycle(cfg);
  assert.equal(s.sent.length, 2);
  assert.equal(s.capReached, true);
  clock.t = days(T0, 1.1);
  assert.equal((await runCycle(cfg)).sent.length, 1);
});

test("dry run writes each email once to the outbox and never marks it sent", async () => {
  const p = program({ id: "test-mail", channel: "email", applyEmail: "grants@example.org" });
  const clock = { t: T0 };
  const dry = new FakeMailer(true);
  const cfg = config({ programs: [p], live: false, mailer: dry, llm: llmFor([JSON.stringify(goodDraft(p))]) }, clock);
  assert.deepEqual((await runCycle(cfg)).dryRun, ["test-mail"]);
  await runCycle(cfg);
  assert.equal(dry.sent.length, 1);
  assert.equal(loadLedger(cfg.ledgerPath).applications["test-mail"].stage, "drafted");
});

test("a draft that needs an unsupported claim is held, the founder is told, and it is never submitted", async () => {
  const p = program({ id: "test-mail", channel: "email", applyEmail: "grants@example.org" });
  const bad = { ...goodDraft(p), body: "We already serve 4,000 users.\nJosh@x3star.net" };
  const clock = { t: T0 };
  const cfg = config({ programs: [p], llm: llmFor([JSON.stringify(bad)]) }, clock);
  const s = await runCycle(cfg);
  assert.deepEqual(s.blocked, ["test-mail"]);
  assert.equal(cfg.mailer.sent.length, 0);
  assert.ok(cfg.notices.some((n) => n.title.startsWith("Proposal held") && n.body.includes("4,000")));
  // Same facts: not redrafted every run.
  assert.deepEqual((await runCycle(cfg)).drafted.concat((await runCycle(cfg)).blocked), []);
  // New facts: tried again.
  cfg.facts.facts.push({ id: "new", text: "A new fact." });
  cfg.llm = llmFor([JSON.stringify(goodDraft(p))]);
  assert.deepEqual((await runCycle(cfg)).sent, ["test-mail"]);
});

test("a model outage leaves the program waiting, with no notice and no held draft", async () => {
  const p = program();
  const clock = { t: T0 };
  const cfg = config({ programs: [p], llm: { baseUrl: "http://model/v1", model: "qwen", fetch: fakeModel([new Error("down")]).f } }, clock);
  const s = await runCycle(cfg);
  assert.deepEqual(s.modelErrors, ["test-form"]);
  assert.equal(loadLedger(cfg.ledgerPath).applications["test-form"].stage, "found");
  assert.equal(cfg.notices.length, 0);
});

test("a submitted form program gets a status email when it publishes an address, else a reminder", async () => {
  const withMail = program({ id: "with-mail", statusEmail: "status@example.org" });
  const without = program({ id: "without" });
  const clock = { t: T0 };
  const cfg = config({ programs: [withMail, without] }, clock);
  for (const id of ["with-mail", "without"]) cfg.ledger.applications[id] = { programId: id, stage: "submitted", submittedAt: T0.toISOString(), followUps: [] };
  clock.t = days(T0, 8);
  const s = await runCycle(cfg);
  assert.deepEqual(s.followedUp, ["with-mail"]);
  assert.deepEqual(s.reminders, ["without"]);
  assert.equal(cfg.mailer.sent[0].to, "status@example.org");
  // The status email is now a sent thread: a reply to it ends the follow-ups.
  cfg.replies.answered.add("<m1@x3star.net>");
  clock.t = days(T0, 9);
  assert.deepEqual((await runCycle(cfg)).replied, ["with-mail"]);
});

test("the STOP file halts everything", async () => {
  const p = program({ id: "test-mail", channel: "email", applyEmail: "grants@example.org" });
  const clock = { t: T0 };
  const cfg = config({ programs: [p], llm: llmFor([JSON.stringify(goodDraft(p))]) }, clock);
  writeFileSync(cfg.stopFile, "");
  const s = await runCycle(cfg);
  assert.equal(s.stopped, true);
  assert.equal(cfg.mailer.sent.length, 0);
  assert.equal(existsSync(cfg.ledgerPath), false);
});

test("live mode refuses an unreviewed fact sheet or a From address that isn't the applicant's", async () => {
  const p = program();
  const clock = { t: T0 };
  const cfg = config({ programs: [p] }, clock);
  cfg.facts.reviewedBy = null;
  await assert.rejects(runCycle(cfg), /reviewed fact sheet/);
  cfg.facts.reviewedBy = "Josh";
  assert.throws(() => assertLiveReady({ ...cfg, mailFrom: "someone@else.com" }), /must be the applicant's own address/);
  assert.doesNotThrow(() => assertLiveReady({ ...cfg, mailFrom: "josh@X3STAR.net" }));
  assert.doesNotThrow(() => assertLiveReady({ ...cfg, live: false, facts: { ...cfg.facts, reviewedBy: null } }));
});

test("a changed program page sends an unsubmitted draft back for redrafting", async () => {
  const p = program();
  const clock = { t: T0 };
  let html = "<html><body>Up to $50,000</body></html>";
  const page = (async () => new Response(html, { status: 200 })) as typeof fetch;
  const cfg = config({ programs: [p], watch: true, fetch: page }, clock);
  cfg.ledger.applications[p.id] = { programId: p.id, stage: "drafted", draft: goodDraft(p), draftedAt: T0.toISOString(), followUps: [] };
  cfg.llm = null;
  // First sight records the hash. The drafted application becomes a pack in the same run, so hold it with a non-eligible status.
  cfg.programs[0] = { ...p, status: "Paused" };
  cfg.ledger.applications[p.id].stage = "blocked";
  cfg.ledger.applications[p.id].reason = "held";
  await runCycle(cfg);
  html = "<html><body>Up to $25,000</body></html>";
  const s = await runCycle(cfg);
  assert.deepEqual(s.pagesChanged, [p.id]);
  assert.equal(loadLedger(cfg.ledgerPath).applications[p.id].stage, "found");
  assert.ok(cfg.notices.some((n) => n.title === "Grant pages changed"));
});

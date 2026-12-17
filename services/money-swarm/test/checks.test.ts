import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDraft } from "../src/checks.ts";
import { parseDraft, writeProposal } from "../src/draft.ts";
import { facts, fakeModel, goodDraft, program } from "./helpers.ts";

test("a draft built only from the facts and the program's terms passes", () => {
  const p = program();
  assert.deepEqual(checkDraft(goodDraft(p), facts(), p), { ok: true });
});

test("a number no fact supports is refused", () => {
  const p = program();
  const d = goodDraft(p);
  d.answers[0].answer = "A layer 1 with 12,000 developers on testnet.";
  const r = checkDraft(d, facts(), p);
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.problems.some((x) => x.includes("12,000")));
});

test("claims the program's own terms mention are still refused for X3", () => {
  const p = program(); // its award text mentions investors and partners
  for (const claim of ["We are backed by investors.", "We have a partnership with a major exchange.", "Our team of five ships weekly.", "We won a hackathon."]) {
    const d = goodDraft(p);
    d.body = `${claim}\n\nJosh@x3star.net`;
    const r = checkDraft(d, facts(), p);
    assert.equal(r.ok, false, claim);
  }
});

test("missing contact address, wrong question order and placeholders are refused", () => {
  const p = program();
  const d = goodDraft(p);
  d.body = "Hello [insert name]";
  d.answers.reverse();
  const r = checkDraft(d, facts(), p);
  assert.ok(!r.ok);
  const text = !r.ok ? r.problems.join("|") : "";
  assert.match(text, /contact address/);
  assert.match(text, /different question/);
  assert.match(text, /placeholder/);
});

test("a repo name like xxxstar is not mistaken for a placeholder", () => {
  const p = program();
  const d = goodDraft(p);
  d.answers[0].answer = "A multi-VM layer 1; the code lives in the xxxstar repository.";
  assert.deepEqual(checkDraft(d, facts(), p), { ok: true });
});

test("parseDraft takes the JSON out of fenced or chatty replies", () => {
  const d = parseDraft('Sure!\n```json\n{"subject":" S ","body":"B","answers":[{"question":"Q","answer":" A "}]}\n```');
  assert.deepEqual(d, { subject: "S", body: "B", answers: [{ question: "Q", answer: "A" }] });
  assert.throws(() => parseDraft("no json here"));
});

test("writeProposal retries with the checker's problems and returns the passing draft", async () => {
  const p = program();
  const bad = { ...goodDraft(p), body: "We have 9,000 users. Josh@x3star.net" };
  const m = fakeModel([JSON.stringify(bad), JSON.stringify(goodDraft(p))]);
  const out = await writeProposal({ baseUrl: "http://model/v1", model: "qwen", fetch: m.f }, facts(), p);
  assert.equal(out.check.ok, true);
  assert.equal(m.calls.length, 2);
  assert.match(m.calls[1].body.messages[1].content, /9,000/);
});

test("writeProposal gives up after its attempts and never returns a failing draft as passing", async () => {
  const p = program();
  const bad = { ...goodDraft(p), body: "Mainnet is live. Josh@x3star.net" };
  const m = fakeModel([JSON.stringify(bad)]);
  const out = await writeProposal({ baseUrl: "http://model/v1", model: "qwen", fetch: m.f }, facts(), p, 2);
  assert.equal(out.check.ok, false);
  assert.equal(m.calls.length, 2);
  assert.notEqual(out.draft, null);
});

test("a model outage returns no draft at all", async () => {
  const p = program();
  const m = fakeModel([new Error("ECONNREFUSED")]);
  const out = await writeProposal({ baseUrl: "http://model/v1", model: "qwen", fetch: m.f }, facts(), p, 2);
  assert.equal(out.draft, null);
});

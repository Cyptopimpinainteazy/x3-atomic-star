import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Browser } from "playwright-core";
import { FormPilot, packDataFrom } from "../src/fill.ts";
import { applyLearned, cleanLabel, loadObserved, questionsFrom, saveObserved } from "../src/learn.ts";
import { emptyLedger, loadLedger, saveLedger } from "../src/ledger.ts";
import { readForm } from "../src/pilot.ts";
import { loadPrograms } from "../src/registry.ts";
import { facts, goodDraft, program } from "./helpers.ts";

const CHROME =
  process.env.BROWSER_PATH ??
  ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p)) ??
  chromium.executablePath();
const SERVICE = fileURLToPath(new URL("..", import.meta.url));
const googleForm = pathToFileURL(join(SERVICE, "test/fixtures/google-form.html")).href;
const tmp = () => mkdtempSync(join(tmpdir(), "money-swarm-learn-"));

test("labels lose required marks and placeholders; only paragraph fields become questions", () => {
  assert.equal(cleanLabel("Give us a project overview *"), "Give us a project overview");
  assert.equal(cleanLabel("Roadmap (optional) | Your answer"), "Roadmap");
  assert.deepEqual(
    questionsFrom([
      { label: "Email *", kind: "text", required: true },
      { label: "What are you building? *", kind: "long", required: true },
      { label: "Which category?", kind: "choice", required: true },
      { label: "What are you building?", kind: "long", required: false },
      { label: "How will you use the GPUs?", kind: "long", required: false },
    ]),
    ["What are you building?", "How will you use the GPUs?"],
  );
});

test("recorded fields merge across sessions, so later pages add to earlier ones", () => {
  const home = tmp();
  saveObserved(home, { programId: "p", at: "1", source: "scan", url: "u", fields: [{ label: "A", kind: "long", required: false }] });
  saveObserved(home, { programId: "p", at: "2", source: "fill", url: "u", fields: [{ label: "A", kind: "long", required: false }, { label: "B", kind: "long", required: true }] });
  const f = loadObserved(home, "p")!;
  assert.deepEqual(f.fields.map((x) => x.label), ["A", "B"]);
  assert.equal(f.source, "fill");
});

test("learning rewrites the registry safely and redrafts an application that hasn't gone out", () => {
  const dir = tmp();
  const programs = join(dir, "programs.json");
  copyFileSync(join(SERVICE, "data/programs.json"), programs);
  const ledgerPath = join(dir, "ledger.json");
  const l = emptyLedger();
  const p = loadPrograms(programs).find((x) => x.id === "nosana-grants")!;
  l.applications["nosana-grants"] = { programId: "nosana-grants", stage: "pack-ready", draft: goodDraft(p), followUps: [] };
  l.applications["modal-builders"] = { programId: "modal-builders", stage: "submitted", draft: goodDraft(p), followUps: [] };
  saveLedger(ledgerPath, l);

  const qs = ["Project overview", "How will you use Nosana compute?"];
  const r = applyLearned(programs, ledgerPath, "nosana-grants", qs);
  assert.equal(r.changed, true);
  assert.equal(r.redraft, true);
  assert.deepEqual(loadPrograms(programs).find((x) => x.id === "nosana-grants")!.questions, qs);
  const a = loadLedger(ledgerPath).applications["nosana-grants"];
  assert.equal(a.stage, "found");
  assert.equal(a.draft, undefined);

  // Already submitted: the questions update for next time, but the record of what was sent stays.
  const m = applyLearned(programs, ledgerPath, "modal-builders", ["What runs on Modal?"]);
  assert.equal(m.redraft, false);
  assert.equal(loadLedger(ledgerPath).applications["modal-builders"].stage, "submitted");

  assert.equal(applyLearned(programs, ledgerPath, "nosana-grants", qs).changed, false);
  assert.throws(() => applyLearned(programs, ledgerPath, "nosana-grants", []), /no paragraph questions/);
  // A registry that would no longer load is never written.
  const before = readFileSync(programs, "utf8");
  assert.throws(() => applyLearned(programs, ledgerPath, "nosana-grants", [""]));
  assert.equal(readFileSync(programs, "utf8"), before);
  assert.equal(existsSync(`${programs}.tmp`), false);
});

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});
after(async () => {
  await browser?.close();
});

test("a fill session records the questions of every page it passes through", async () => {
  const page = await browser.newPage();
  await page.goto(googleForm);
  const p = program({ questions: ["What are you building?", "What is your roadmap?"] });
  const pilot = new FormPilot(packDataFrom(p, facts(), goodDraft(p)));
  await pilot.scan(page);
  await page.click("#next");
  await pilot.scan(page);
  assert.deepEqual(questionsFrom(pilot.observed()), [
    "Give us a project overview: what are you building?",
    "What is your roadmap?",
    "How do you plan to use Nosana compute?",
    "Anything else we should know?",
  ]);
  await page.close();
});

test("readForm reads a form's first page headless, without typing anything", async () => {
  const fields = await readForm(googleForm, CHROME, 5000);
  assert.deepEqual(questionsFrom(fields), ["Give us a project overview: what are you building?"]);
  assert.ok(fields.some((f) => f.kind === "choice" && f.label.startsWith("Which category")));
  assert.ok(!fields.some((f) => f.label.startsWith("What is your roadmap")), "page two is hidden until someone presses Next");
});

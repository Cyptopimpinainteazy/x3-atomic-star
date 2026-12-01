import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { catalog, FormPilot, match, packDataFrom, parsePack, type PackData } from "../src/fill.ts";
import { packMarkdown } from "../src/packs.ts";
import { fillForm } from "../src/pilot.ts";
import { facts, program } from "./helpers.ts";

// A real browser is required: these tests prove the filler never clicks, so they are never skipped.
const CHROME =
  process.env.BROWSER_PATH ??
  ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p)) ??
  chromium.executablePath();
const fixture = (name: string, query = "") => pathToFileURL(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))).href + query;

const nosana = () =>
  program({
    id: "nosana-grants",
    program: "Nosana Grants Program",
    questions: ["What are you building? Give a project overview.", "What is your roadmap?", "Tell us about your team.", "How do you plan to use Nosana compute?"],
  });

function data(p = nosana()): PackData {
  const f = facts();
  f.contact.name = "Josh Example";
  f.links.push({ label: "GitHub", url: "https://github.com/Cyptopimpinainteazy" }, { label: "X", url: "https://x.com/x3starchain" });
  return packDataFrom(p, f, {
    subject: "s",
    body: "b Josh@x3star.net",
    answers: p.questions.map((question, i) => ({ question, answer: `Answer ${i + 1}: ${"X3 Chain runs X3VM, EVM and SVM side by side. ".repeat(6)}` })),
  });
}

test("a pack file round-trips into exactly what the filler types", () => {
  const p = nosana();
  const f = facts();
  f.links.push({ label: "GitHub", url: "https://github.com/Cyptopimpinainteazy" });
  const draft = { subject: "S", body: "B Josh@x3star.net", answers: p.questions.map((question) => ({ question, answer: `about ${question}\nsecond line` })) };
  const back = parsePack(packMarkdown(p, f, draft));
  assert.deepEqual(back, packDataFrom(p, f, draft));
  assert.throws(() => parsePack("# hello"), /not a money-swarm application pack/);
});

test("matching is conservative: contact by pattern, answers only with real overlap", () => {
  const entries = catalog(data());
  const used = new Set<string>();
  const m = (label: string, kind: "text" | "long" = "long", maxLength: number | null = null) => match({ label, kind, maxLength }, entries, used)?.key ?? null;
  assert.equal(m("Email address *", "text"), "email");
  assert.equal(m("Project name", "text"), "project-name");
  assert.equal(m("Full name", "text"), "name");
  assert.equal(m("First name", "text"), "first-name");
  assert.equal(m("Last name", "text"), "last-name");
  assert.equal(m("GitHub profile", "text"), "github");
  assert.equal(m("Twitter / X handle", "text"), "x-handle");
  assert.equal(m("X (Twitter) profile link", "text"), "x");
  assert.equal(m("GitHub username", "text"), "github-user");
  assert.equal(m("How do you plan to use Nosana compute?"), "answer-4");
  assert.equal(m("What is your roadmap?"), "answer-2");
  assert.equal(m("Anything else we should know?"), null);
  // Shares "about" and "team" with "Tell us about your team." but is a different question.
  assert.equal(m("Anything else to add about the team or tooling?"), null);
  assert.equal(m("Tell us about your team."), "answer-3");
  assert.equal(m("How did you hear about us?", "text"), null);
  assert.equal(m("Describe what you're building", "text", 60), null, "a long answer never goes in a short box");
});

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});
after(async () => {
  await browser?.close();
});

async function open(name: string): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(fixture(name));
  return page;
}

test("Google Forms style: fills page by page, leaves choices and uploads, never clicks, respects your edits", async () => {
  const page = await open("google-form.html");
  const pilot = new FormPilot(data());

  const first = await pilot.scan(page);
  assert.deepEqual(first.filled.map((f) => f.key).sort(), ["answer-1", "email", "project-name"]);
  assert.ok(first.needsYou.some((f) => f.kind === "choice" && f.required && f.label.startsWith("Which category")));
  assert.equal(await page.inputValue("input[type=email]"), "Josh@x3star.net");
  assert.equal(await page.evaluate(() => (window as unknown as { __clicks: number }).__clicks), 0, "the filler clicked nothing");
  assert.equal(await page.isVisible("#p2"), false, "still on page one: Next is yours to press");

  // You fix the project name; the filler must leave it alone from then on.
  await page.fill("input[aria-labelledby=q2]", "X3 Atomic Star");
  const second = await pilot.scan(page);
  assert.equal(second.filled.length, 0);
  assert.equal(second.edited.length, 1);
  assert.equal(await page.inputValue("input[aria-labelledby=q2]"), "X3 Atomic Star");

  await page.click("#next"); // the person
  const third = await pilot.scan(page);
  assert.deepEqual(third.filled.map((f) => f.key).sort(), ["answer-2", "answer-4"]);
  assert.ok(third.needsYou.some((f) => f.kind === "file"));
  assert.ok(third.needsYou.some((f) => f.label.startsWith("Anything else")));
  assert.equal(await page.inputValue("textarea[aria-labelledby=q8]"), "");
  assert.equal(third.confirmed, false);

  await page.click("#submit"); // the person
  assert.equal((await pilot.scan(page)).confirmed, true);
  assert.equal(await page.evaluate(() => (window as unknown as { __clicks: number }).__clicks), 2, "only the person's two clicks");
  await page.close();
});

test("Fillout style: labels by for=, long answers only in long boxes, prefilled values kept", async () => {
  const p = program({ id: "modal-builders", program: "Modal for Builders", questions: ["What are you building?", "What will run on Modal: inference, training, Sandboxes or batch jobs?"] });
  const page = await open("fillout-form.html");
  const r = await new FormPilot(data(p)).scan(page);
  const byKey = Object.fromEntries(r.filled.map((f) => [f.key, f.label]));
  assert.deepEqual(Object.keys(byKey).sort(), ["answer-1", "answer-2", "email", "github", "name", "x-handle"]);
  assert.match(byKey["answer-1"], /Tell us more/);
  assert.equal(await page.inputValue("#short"), "", "the 60-character box is left for you");
  assert.equal(await page.inputValue("#n"), "Josh Example");
  assert.equal(await page.inputValue("#x"), "@x3starchain");
  assert.equal(await page.inputValue("#pre"), "https://already.example");
  assert.ok(r.needsYou.some((f) => f.label === "Team size" && f.kind === "choice"));
  assert.ok(r.needsYou.some((f) => f.label === "How did you hear about us?"));
  await page.close();
});

test("fillForm launches Chrome, follows the form to its confirmation and keeps a screenshot", async () => {
  const home = mkdtempSync(join(tmpdir(), "money-swarm-fill-"));
  const lines: string[] = [];
  const r = await fillForm({
    data: data(),
    url: fixture("google-form.html", "?auto=1"),
    browserPath: CHROME,
    headless: true,
    profileDir: join(home, "profile"),
    screensDir: join(home, "screens"),
    timeoutMinutes: 1,
    pollMs: 100,
    log: (l) => lines.push(l),
  });
  assert.equal(r.confirmed, true);
  assert.ok(r.filled >= 3);
  assert.ok(r.screenshot && existsSync(r.screenshot));
  assert.ok(lines.some((l) => l.includes("NEEDED") && l.includes("Which category")));
});

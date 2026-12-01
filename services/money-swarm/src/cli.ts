#!/usr/bin/env -S node --experimental-strip-types --no-warnings
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { packDataFrom, parsePack, type PackData } from "./fill.ts";
import { FundingLedger } from "./gateway.ts";
import { application, loadLedger, record, saveLedger } from "./ledger.ts";
import { ImapReplyChecker, NoReplyChecker, OutboxMailer, SmtpMailer } from "./mail.ts";
import { notifierFrom } from "./notify.ts";
import { eligible, loadFacts, loadPrograms } from "./registry.ts";
import { applyLearned, loadObserved, questionsFrom, saveObserved } from "./learn.ts";
import { fillForm, readForm } from "./pilot.ts";
import { assertLiveReady, runCycle, type RunConfig } from "./run.ts";
import type { Stage } from "./types.ts";

const SERVICE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOUR = 3_600_000;

export type Paths = { home: string; ledger: string; packs: string; outbox: string; stop: string; lock: string; programs: string; facts: string };

export function pathsFrom(env: NodeJS.ProcessEnv): Paths {
  const home = resolve(env.MONEY_SWARM_HOME ?? join(SERVICE, "state"));
  return {
    home,
    ledger: join(home, "ledger.json"),
    packs: join(home, "packs"),
    outbox: join(home, "outbox"),
    stop: join(home, "STOP"),
    lock: join(home, "run.lock"),
    programs: resolve(env.PROGRAMS_FILE ?? join(SERVICE, "data", "programs.json")),
    facts: resolve(env.FACTS_FILE ?? join(SERVICE, "data", "facts.json")),
  };
}

function int(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${key} must be a whole number from ${min} to ${max}`);
  return n;
}

function secret(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const path = env[key];
  if (!path) return undefined;
  const value = readFileSync(path, "utf8").trim();
  if (!value) throw new Error(`${key} points at an empty file`);
  return value;
}

/** Everything a run needs, from the environment. Live mode refuses to start without complete mail settings. */
export function configFrom(env: NodeJS.ProcessEnv, paths: Paths): RunConfig {
  const programs = loadPrograms(paths.programs);
  const facts = loadFacts(paths.facts);
  const live = env.MONEY_SWARM_LIVE === "1";
  const mailFrom = env.MAIL_FROM ?? `${facts.contact.name} <${facts.contact.email}>`;
  const fromAddress = mailFrom.match(/<([^>]+)>/)?.[1] ?? mailFrom;
  const followUpDays = (env.FOLLOW_UP_DAYS ?? "7,14").split(",").map((d) => Number(d.trim()));
  if (!followUpDays.length || followUpDays.some((d, i) => !Number.isInteger(d) || d < 1 || d > 120 || (i > 0 && d <= followUpDays[i - 1])))
    throw new Error("FOLLOW_UP_DAYS must be rising whole days, e.g. 7,14");

  let mailer: RunConfig["mailer"] = new OutboxMailer(paths.outbox);
  if (live) {
    if (!env.SMTP_HOST || !env.SMTP_PASS_FILE) throw new Error("MONEY_SWARM_LIVE=1 needs SMTP_HOST and SMTP_PASS_FILE");
    const port = int(env, "SMTP_PORT", 465, 1, 65535);
    mailer = new SmtpMailer({ host: env.SMTP_HOST, port, secure: port === 465, user: env.SMTP_USER ?? fromAddress, passFile: env.SMTP_PASS_FILE, caFile: env.SMTP_CA_FILE });
  }
  const imapPass = env.IMAP_PASS_FILE ?? env.SMTP_PASS_FILE;
  const replies = env.IMAP_HOST && imapPass
    ? new ImapReplyChecker({ host: env.IMAP_HOST, port: int(env, "IMAP_PORT", 993, 1, 65535), user: env.IMAP_USER ?? env.SMTP_USER ?? fromAddress, passFile: imapPass, mailbox: env.IMAP_MAILBOX })
    : new NoReplyChecker();

  const llm = env.LLM_BASE_URL && env.LLM_MODEL
    ? { baseUrl: env.LLM_BASE_URL, model: env.LLM_MODEL, apiKey: secret(env, "LLM_API_KEY_FILE"), timeoutMs: int(env, "LLM_TIMEOUT_SECONDS", 180, 10, 1800) * 1000 }
    : null;
  if (env.FUNDING_SWARM_GATEWAY && !env.FUNDING_SWARM_ADMIN_TOKEN_FILE) throw new Error("FUNDING_SWARM_GATEWAY needs FUNDING_SWARM_ADMIN_TOKEN_FILE");
  const gateway = env.FUNDING_SWARM_GATEWAY && env.FUNDING_SWARM_ADMIN_TOKEN_FILE ? new FundingLedger(env.FUNDING_SWARM_GATEWAY, env.FUNDING_SWARM_ADMIN_TOKEN_FILE) : null;

  return {
    programs,
    facts,
    ledger: loadLedger(paths.ledger),
    ledgerPath: paths.ledger,
    packsDir: paths.packs,
    live,
    mailFrom,
    minFit: int(env, "MIN_FIT", 3, 1, 5),
    maxSendsPerDay: int(env, "MAX_SENDS_PER_DAY", 5, 0, 100),
    maxDraftsPerRun: int(env, "MAX_DRAFTS_PER_RUN", 3, 0, 50),
    followUpDays,
    stopFile: paths.stop,
    watch: env.WATCH_PAGES !== "0",
    searchKey: secret(env, "BRAVE_API_KEY_FILE"),
    llm,
    mailer,
    replies,
    notify: notifierFrom(env).notify,
    gateway,
  };
}

/** One run at a time. A lock older than two hours is from a crashed run and is taken over. */
function withLock<T>(lock: string, fn: () => Promise<T>): Promise<T> {
  mkdirSync(dirname(lock), { recursive: true });
  if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 2 * HOUR) unlinkSync(lock);
  let fd: number;
  try {
    fd = openSync(lock, "wx");
  } catch {
    throw new Error(`another run holds ${lock}`);
  }
  writeSync(fd, String(process.pid));
  closeSync(fd);
  return fn().finally(() => unlinkSync(lock));
}

const MARKABLE: readonly Stage[] = ["submitted", "replied", "closed", "skipped", "found"];

export function mark(paths: Paths, programId: string, stage: string, note: string, programIds: string[], now = new Date()): string {
  if (!programIds.includes(programId)) throw new Error(`no program ${programId} in ${paths.programs}`);
  if (!MARKABLE.includes(stage as Stage)) throw new Error(`stage must be one of ${MARKABLE.join(", ")}`);
  const ledger = loadLedger(paths.ledger);
  const a = application(ledger, programId);
  if (stage === "submitted") {
    if (!["drafted", "pack-ready", "blocked", "found"].includes(a.stage)) throw new Error(`${programId} is ${a.stage}; only an unsent application can be marked submitted`);
    a.submittedAt = now.toISOString();
    a.followUps = [];
    a.dryRunFollowUps = undefined;
  }
  if (stage === "replied") a.repliedAt = now.toISOString();
  if (stage === "found") {
    a.draft = undefined;
    a.reason = undefined;
  }
  a.stage = stage as Stage;
  record(ledger, programId, stage, note || "marked by hand", now);
  saveLedger(paths.ledger, ledger);
  return `${programId}: ${stage}`;
}

export function statusLines(paths: Paths): string[] {
  const programs = loadPrograms(paths.programs);
  const ledger = loadLedger(paths.ledger);
  const lines = programs.map((p) => {
    const a = ledger.applications[p.id];
    const when = a?.repliedAt ?? a?.submittedAt ?? a?.sentAt ?? a?.packReadyAt ?? a?.draftedAt ?? "";
    return `${(a?.stage ?? "found").padEnd(12)} ${p.id.padEnd(24)} fit ${p.fit}  ${p.channel.padEnd(10)} ${when.slice(0, 10).padEnd(10)} ${a?.reason ? a.reason.slice(0, 80) : ""}`.trimEnd();
  });
  const pending = ledger.candidates.length;
  return [`${programs.length} programs, ${pending} candidates to review, ledger ${paths.ledger}`, ...lines];
}

export function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (!v || v.startsWith("--")) throw new Error(`${name} needs a value`);
  args.splice(i, 2);
  return v;
}

/** Loads what to type: from the ledger on the machine running the swarm, or from a copied pack file. */
export function fillData(args: string[], paths: Paths): { data: PackData; fromPack: boolean } {
  const pack = flag(args, "--pack");
  if (pack) return { data: parsePack(readFileSync(pack, "utf8")), fromPack: true };
  const id = args[0];
  if (!id) throw new Error("usage: fill <id> | fill --pack <file>");
  const program = loadPrograms(paths.programs).find((p) => p.id === id);
  if (!program) throw new Error(`no program ${id} in ${paths.programs}`);
  const a = loadLedger(paths.ledger).applications[id];
  if (!a?.draft) throw new Error(`no draft for ${id} yet; run first, or pass --pack`);
  if (a.stage !== "pack-ready" && a.stage !== "drafted") throw new Error(`${id} is ${a.stage}, not waiting to be submitted`);
  return { data: packDataFrom(program, loadFacts(paths.facts), a.draft), fromPack: false };
}

async function fill(args: string[], env: NodeJS.ProcessEnv, paths: Paths): Promise<number> {
  const cdp = flag(args, "--cdp");
  const url = flag(args, "--url");
  const { data, fromPack } = fillData(args, paths);
  const result = await fillForm({
    data,
    url: url ?? data.applyUrl,
    cdp,
    browserPath: env.BROWSER_PATH,
    profileDir: join(paths.home, "browser-profile"),
    screensDir: join(paths.home, "screens"),
    timeoutMinutes: int(env, "FILL_TIMEOUT_MINUTES", 60, 1, 600),
    log: (l) => console.log(l),
  });
  if (result.observed.length) {
    const saved = saveObserved(paths.home, { programId: data.programId, at: new Date().toISOString(), source: "fill", url: url ?? data.applyUrl, fields: result.observed });
    const asked = questionsFrom(result.observed);
    const drafted = data.answers.map((a) => a.question);
    if (asked.length && JSON.stringify(asked) !== JSON.stringify(drafted))
      console.log(`The form asks ${asked.length} paragraph questions that differ from the draft's. Fields saved to ${saved}.\nRun "money-swarm learn ${data.programId}" so the next draft answers them exactly.`);
  }
  if (!result.confirmed) {
    console.log(`Stopped (${result.reason}) after typing ${result.filled} fields. Nothing was recorded.`);
    return result.reason === "timeout" ? 1 : 0;
  }
  console.log(`The site shows a confirmation. Screenshot: ${result.screenshot}`);
  const command = `money-swarm mark ${data.programId} submitted "form-filler; screenshot ${result.screenshot}"`;
  if (fromPack) {
    console.log(`Record it where Money Swarm runs:\n  ${command}`);
    return 0;
  }
  if (await ask(`Record ${data.programId} as submitted, so follow-ups start? [Y/n] `)) {
    console.log(mark(paths, data.programId, "submitted", `submitted with the form-filler; screenshot ${result.screenshot}`, loadPrograms(paths.programs).map((p) => p.id)));
  } else console.log(`Not recorded. Later: ${command}`);
  return 0;
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(question)).trim().toLowerCase();
  rl.close();
  return answer === "" || answer === "y" || answer === "yes";
}

async function learn(args: string[], env: NodeJS.ProcessEnv, paths: Paths): Promise<number> {
  const scan = args.includes("--scan");
  const yes = args.includes("--yes");
  const id = args.find((a) => !a.startsWith("--"));
  if (!id) throw new Error("usage: learn <id> [--scan] [--yes]");
  const program = loadPrograms(paths.programs).find((p) => p.id === id);
  if (!program) throw new Error(`no program ${id} in ${paths.programs}`);
  if (scan) {
    const fields = await readForm(program.applyUrl, env.BROWSER_PATH);
    if (!fields.length) throw new Error(`no form fields appeared at ${program.applyUrl}; it may need a sign-in. Use fill instead`);
    saveObserved(paths.home, { programId: id, at: new Date().toISOString(), source: "scan", url: program.applyUrl, fields });
  }
  const form = loadObserved(paths.home, id);
  if (!form) throw new Error(`nothing recorded for ${id} yet: run "money-swarm fill ${id}" or "money-swarm learn ${id} --scan"`);
  const after = questionsFrom(form.fields);
  console.log(`Form fields seen (${form.source}, ${form.at.slice(0, 10)}):`);
  for (const f of form.fields) console.log(`  ${f.required ? "*" : " "} ${f.kind.padEnd(6)} ${f.label.slice(0, 100)}`);
  if (form.source === "scan") console.log("  (first page only: later pages are recorded during a fill)");
  console.log(`\nQuestions now:\n${program.questions.map((q) => `  - ${q}`).join("\n")}\nFrom the form:\n${after.map((q) => `  - ${q}`).join("\n") || "  (none)"}`);
  if (!after.length) {
    console.log("Nothing to learn: the form has no paragraph questions on the pages seen.");
    return 1;
  }
  if (JSON.stringify(after) === JSON.stringify(program.questions)) {
    console.log("Already matching.");
    return 0;
  }
  if (!yes && !(await ask(`Use the form's questions for ${id}? [Y/n] `))) return 0;
  const r = applyLearned(paths.programs, paths.ledger, id, after);
  console.log(`Updated ${paths.programs}.${r.redraft ? " The old draft is dropped; the next run writes one for these questions." : " The application is already out, so its draft is kept."}`);
  console.log("Commit data/programs.json so the server and your desktop agree.");
  return 0;
}

const HELP = `money-swarm: compute grant applications for X3 Chain

  run                      one cycle: watch pages, draft, submit or pack, check up
  status                   where every program stands
  show <id>                print the current draft for a program
  fill <id> | --pack <file> [--cdp <url>] [--url <form>]
                           open the form in Chrome and type the application in; you click Next and Submit
  learn <id> [--scan] [--yes]
                           make the program's questions the ones its real form asks, then redraft
                           (--scan reads the form's first page headless, no screen needed)
  mark <id> <stage> [note] record what happened outside: submitted, replied, closed, skipped, found
  candidates               new programs found by search, for adding to programs.json
  check                    validate the registry, fact sheet and settings, and say what live mode still needs

Nothing is emailed for real unless MONEY_SWARM_LIVE=1 and facts.json has been reviewed.
While the STOP file exists in MONEY_SWARM_HOME, run does nothing.`;

export async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const [cmd, ...rest] = argv;
  const paths = pathsFrom(env);
  switch (cmd) {
    case "run": {
      const cfg = configFrom(env, paths);
      await withLock(paths.lock, () => runCycle(cfg));
      return 0;
    }
    case "status":
      console.log(statusLines(paths).join("\n"));
      return 0;
    case "show": {
      const id = rest[0];
      const a = id ? loadLedger(paths.ledger).applications[id] : undefined;
      if (!a?.draft) {
        console.error(id ? `no draft for ${id}` : "usage: show <id>");
        return 1;
      }
      console.log(`Subject: ${a.draft.subject}\n\n${a.draft.body}\n\n${a.draft.answers.map((x) => `## ${x.question}\n${x.answer}`).join("\n\n")}`);
      return 0;
    }
    case "mark": {
      const [id, stage, ...note] = rest;
      if (!id || !stage) {
        console.error("usage: mark <id> <stage> [note]");
        return 1;
      }
      console.log(mark(paths, id, stage, note.join(" "), loadPrograms(paths.programs).map((p) => p.id)));
      return 0;
    }
    case "fill":
      return fill(rest, env, paths);
    case "learn":
      return learn(rest, env, paths);
    case "candidates": {
      const c = loadLedger(paths.ledger).candidates;
      console.log(c.length ? c.map((x) => `${x.foundAt.slice(0, 10)}  ${x.title}\n            ${x.url}\n            ${x.snippet}`).join("\n") : "no candidates yet (set BRAVE_API_KEY_FILE to search)");
      return 0;
    }
    case "check": {
      const cfg = configFrom(env, paths);
      const out = [
        `programs: ${cfg.programs.length}, eligible at fit ${cfg.minFit}+: ${eligible(cfg.programs, cfg.minFit).map((p) => p.id).join(", ") || "none"}`,
        `email-channel programs: ${cfg.programs.filter((p) => p.channel === "email").length}`,
        `facts: ${cfg.facts.facts.length}, reviewed: ${cfg.facts.reviewedBy ? `yes, by ${cfg.facts.reviewedBy}` : "NO"}`,
        `model: ${cfg.llm ? `${cfg.llm.model} at ${cfg.llm.baseUrl}` : "not set (LLM_BASE_URL, LLM_MODEL)"}`,
        `mail: ${cfg.live ? `LIVE from ${cfg.mailFrom}` : `dry run, written to ${paths.outbox}`}`,
        `replies: ${cfg.replies instanceof ImapReplyChecker ? "IMAP" : "not checked (IMAP_HOST)"}`,
        `notices: ${notifierFrom(env).channels.join(", ") || "log only (NTFY_TOPIC or TELEGRAM_TOKEN_FILE + TELEGRAM_CHAT_ID)"}`,
        `gateway: ${cfg.gateway ? env.FUNDING_SWARM_GATEWAY : "off"}`,
        `stop file: ${existsSync(paths.stop) ? "PRESENT, runs are paused" : "absent"}`,
      ];
      try {
        assertLiveReady({ ...cfg, live: true });
        out.push("live mode: ready");
      } catch (error) {
        out.push(`live mode: not ready: ${(error as Error).message}`);
      }
      console.log(out.join("\n"));
      return 0;
    }
    default:
      console.log(HELP);
      return cmd && cmd !== "help" && cmd !== "--help" ? 1 : 0;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (error: Error) => {
      console.error(JSON.stringify({ t: new Date().toISOString(), event: "fatal", reason: error.message }));
      process.exit(1);
    },
  );
}

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { watchPages, searchCandidates } from "./discover.ts";
import { writeProposal, type LlmConfig } from "./draft.ts";
import type { FundingLedger } from "./gateway.ts";
import { application, record, saveLedger, sendsSince, setStage } from "./ledger.ts";
import type { Mailer, ReplyChecker } from "./mail.ts";
import type { Notifier } from "./notify.ts";
import { followUpText, writePack } from "./packs.ts";
import { eligible } from "./registry.ts";
import type { ApplicationState, FactSheet, Ledger, Program } from "./types.ts";

export type RunConfig = {
  programs: Program[];
  facts: FactSheet;
  ledger: Ledger;
  ledgerPath: string;
  packsDir: string;
  /** Real email. Off: emails are written to the outbox as .eml files instead. */
  live: boolean;
  mailFrom: string;
  minFit: number;
  maxSendsPerDay: number;
  maxDraftsPerRun: number;
  /** Days after submission for each follow-up, e.g. [7, 14]. */
  followUpDays: number[];
  /** While this file exists, nothing is drafted or sent. */
  stopFile: string;
  watch: boolean;
  searchKey?: string;
  llm: LlmConfig | null;
  mailer: Mailer;
  replies: ReplyChecker;
  notify: Notifier;
  gateway: FundingLedger | null;
  fetch?: typeof fetch;
  now?: () => Date;
  log?: (event: string, fields?: Record<string, unknown>) => void;
};

export type RunSummary = {
  stopped: boolean;
  pagesChanged: string[];
  pagesBroken: string[];
  newCandidates: number;
  drafted: string[];
  blocked: string[];
  sent: string[];
  dryRun: string[];
  packs: string[];
  replied: string[];
  followedUp: string[];
  reminders: string[];
  modelErrors: string[];
  capReached: boolean;
};

const DAY = 86_400_000;
export const factsHash = (f: FactSheet) => createHash("sha256").update(JSON.stringify({ ...f, reviewedAt: null })).digest("hex").slice(0, 16);

/** Refuses to send for real with an unreviewed fact sheet or a From address that isn't the applicant's. */
export function assertLiveReady(cfg: Pick<RunConfig, "live" | "facts" | "mailFrom">): void {
  if (!cfg.live) return;
  if (!cfg.facts.reviewedBy) throw new Error("Live sending needs a reviewed fact sheet: set reviewedBy and reviewedAt in facts.json after checking every fact.");
  const from = cfg.mailFrom.match(/<([^>]+)>/)?.[1] ?? cfg.mailFrom;
  if (from.toLowerCase() !== cfg.facts.contact.email.toLowerCase())
    throw new Error(`MAIL_FROM (${from}) must be the applicant's own address in facts.json (${cfg.facts.contact.email}).`);
}

export async function runCycle(cfg: RunConfig): Promise<RunSummary> {
  const now = cfg.now ?? (() => new Date());
  const log = cfg.log ?? ((event, fields = {}) => console.log(JSON.stringify({ t: now().toISOString(), event, ...fields })));
  const s: RunSummary = { stopped: false, pagesChanged: [], pagesBroken: [], newCandidates: 0, drafted: [], blocked: [], sent: [], dryRun: [], packs: [], replied: [], followedUp: [], reminders: [], modelErrors: [], capReached: false };
  const save = () => saveLedger(cfg.ledgerPath, cfg.ledger);
  const capLeft = () => cfg.maxSendsPerDay - sendsSince(cfg.ledger, new Date(now().getTime() - DAY));

  if (existsSync(cfg.stopFile)) {
    log("stopped", { stopFile: cfg.stopFile });
    return { ...s, stopped: true };
  }
  assertLiveReady(cfg);

  // 1. Discovery: has any program page changed or gone, and are there new programs?
  if (cfg.watch) {
    const prev = Object.fromEntries(cfg.programs.map((p) => [p.id, cfg.ledger.applications[p.id]?.pageHash]));
    for (const c of await watchPages(cfg.programs, prev, cfg.fetch)) {
      const a = application(cfg.ledger, c.programId);
      a.pageCheckedAt = now().toISOString();
      if (!c.ok) {
        s.pagesBroken.push(c.programId);
        record(cfg.ledger, c.programId, "page-broken", c.reason ?? "unreachable", now());
        continue;
      }
      if (c.changed) {
        s.pagesChanged.push(c.programId);
        record(cfg.ledger, c.programId, "page-changed", "the program page changed since the last run", now());
        // Terms may have moved: redraft anything not yet out the door.
        if (a.stage === "drafted" || a.stage === "blocked") setStage(cfg.ledger, c.programId, "found", "redrafting after a page change", now());
      }
      a.pageHash = c.hash;
    }
    save();
    if (s.pagesChanged.length || s.pagesBroken.length)
      await cfg.notify({
        title: "Grant pages changed",
        body: [s.pagesChanged.length ? `Changed: ${s.pagesChanged.join(", ")}` : "", s.pagesBroken.length ? `Unreachable: ${s.pagesBroken.join(", ")}` : "", "Check the terms before the next application."].filter(Boolean).join("\n"),
      });
  }
  if (cfg.searchKey) {
    try {
      const found = await searchCandidates(cfg.searchKey, cfg.programs, cfg.ledger.candidates, undefined, cfg.fetch, now());
      cfg.ledger.candidates.push(...found);
      s.newCandidates = found.length;
      if (found.length) {
        record(cfg.ledger, null, "candidates", `${found.length} new programs to review`, now());
        await cfg.notify({ title: `${found.length} possible new compute programs`, body: found.slice(0, 5).map((c) => `${c.title} ${c.url}`).join("\n") + "\nReview with: money-swarm candidates" });
      }
      save();
    } catch (error) {
      log("search-error", { reason: (error as Error).message });
    }
  }

  // 2. Draft every eligible program that has none, or whose fact sheet changed since it was blocked.
  const fh = factsHash(cfg.facts);
  const toDraft = eligible(cfg.programs, cfg.minFit).filter((p) => {
    const a = cfg.ledger.applications[p.id];
    return !a || a.stage === "found" || (a.stage === "blocked" && a.reason?.startsWith("facts:") === true && a.factsHash !== fh);
  });
  if (toDraft.length && !cfg.llm) log("no-model", { waiting: toDraft.map((p) => p.id), hint: "set LLM_BASE_URL and LLM_MODEL" });
  for (const p of cfg.llm ? toDraft.slice(0, cfg.maxDraftsPerRun) : []) {
    const out = await writeProposal(cfg.llm!, cfg.facts, p);
    const a = application(cfg.ledger, p.id);
    const draft = out.draft;
    if (draft === null) {
      // The model never produced a usable reply: an outage, not a fact problem. Try again next run.
      record(cfg.ledger, p.id, "model-error", out.check.ok ? "no draft" : out.check.problems.join("; "), now());
      s.modelErrors.push(p.id);
      save();
      continue;
    }
    a.factsHash = fh;
    if (out.check.ok) {
      a.draft = draft;
      a.draftedAt = now().toISOString();
      a.reason = undefined;
      setStage(cfg.ledger, p.id, "drafted", `drafted: ${draft.subject}`, now());
      s.drafted.push(p.id);
      await mirror(cfg, p, a, ["research", "draft"], log);
    } else {
      a.draft = draft;
      a.reason = `facts: ${out.check.problems.join("; ")}`;
      setStage(cfg.ledger, p.id, "blocked", a.reason, now());
      s.blocked.push(p.id);
      await cfg.notify({ title: `Proposal held: ${p.program}`, body: `It needs something the fact sheet doesn't say:\n- ${out.check.problems.join("\n- ")}\nAdd the facts (or confirm they are not true) in facts.json.` });
    }
    save();
  }

  // 3. Submit through each program's channel.
  for (const p of cfg.programs) {
    const a = cfg.ledger.applications[p.id];
    if (!a || a.stage !== "drafted" || !a.draft) continue;
    if (p.channel === "email") {
      if (cfg.live && capLeft() <= 0) {
        s.capReached = true;
        continue;
      }
      if (!cfg.live && a.dryRunAt === a.draftedAt) continue;
      const sent = await cfg.mailer.send({ from: cfg.mailFrom, to: p.applyEmail!, subject: a.draft.subject, text: a.draft.body + "\n\n" + a.draft.answers.map((x) => `${x.question}\n${x.answer}`).join("\n\n") });
      if (sent.dryRun) {
        a.dryRunAt = a.draftedAt;
        record(cfg.ledger, p.id, "dry-run", `written to ${sent.path}`, now());
        s.dryRun.push(p.id);
      } else {
        a.sentAt = now().toISOString();
        a.messageId = sent.messageId;
        a.to = p.applyEmail;
        setStage(cfg.ledger, p.id, "sent", `emailed ${p.applyEmail}`, now());
        s.sent.push(p.id);
        await mirror(cfg, p, a, ["approve"], log);
        await cfg.notify({ title: `Sent: ${p.program}`, body: `Emailed ${p.applyEmail} from ${cfg.mailFrom}. Follow-ups after ${cfg.followUpDays.join(" and ")} days without a reply.` });
      }
    } else {
      a.packPath = writePack(cfg.packsDir, p, cfg.facts, a.draft, now());
      a.packReadyAt = now().toISOString();
      setStage(cfg.ledger, p.id, "pack-ready", `pack at ${a.packPath}`, now());
      s.packs.push(p.id);
      await mirror(cfg, p, a, ["approve"], log);
      await cfg.notify({ title: `Ready to submit: ${p.program}`, body: `${p.channel === "governance" ? "Governance post" : "Application"} is written: ${a.packPath}\nSubmit, then run: money-swarm mark ${p.id} submitted`, url: p.applyUrl, priority: "high" });
    }
    save();
  }

  // 4. Check up: replies, follow-ups and reminders.
  for (const p of cfg.programs) {
    const a = cfg.ledger.applications[p.id];
    if (!a) continue;
    const t = now().getTime();
    if ((a.stage === "sent" || a.stage === "followed-up") && a.messageId && a.to && a.sentAt) {
      let replied = false;
      try {
        replied = await cfg.replies.replied(a.messageId, a.to, new Date(a.sentAt));
      } catch (error) {
        log("reply-check-error", { programId: p.id, reason: (error as Error).message });
        continue;
      }
      if (replied) {
        a.repliedAt = now().toISOString();
        setStage(cfg.ledger, p.id, "replied", `reply from ${a.to}`, now());
        s.replied.push(p.id);
        await cfg.notify({ title: `Reply: ${p.program}`, body: `${a.to} answered your application. Read it in your inbox; no more follow-ups will go out.`, priority: "high" });
        save();
        continue;
      }
      const emails = a.followUps.filter((f) => f.kind === "email");
      const dueDay = cfg.followUpDays[emails.length];
      if (dueDay === undefined || t - Date.parse(a.sentAt) < dueDay * DAY) continue;
      if (cfg.live && capLeft() <= 0) {
        s.capReached = true;
        continue;
      }
      if (!cfg.live && (a.dryRunFollowUps ?? 0) > a.followUps.length) continue;
      const fu = followUpText(p, cfg.facts, emails.length + 1, a.draft?.subject ?? p.program);
      const sent = await cfg.mailer.send({ from: cfg.mailFrom, to: a.to, subject: fu.subject, text: fu.text, inReplyTo: a.messageId });
      if (sent.dryRun) {
        a.dryRunFollowUps = a.followUps.length + 1;
        record(cfg.ledger, p.id, "dry-run", `follow-up written to ${sent.path}`, now());
        s.dryRun.push(p.id);
        save();
        continue;
      }
      a.followUps.push({ at: now().toISOString(), messageId: sent.messageId, kind: "email" });
      setStage(cfg.ledger, p.id, "followed-up", `follow-up ${emails.length + 1} to ${a.to}`, now());
      s.followedUp.push(p.id);
      save();
    } else if (a.stage === "submitted" && a.submittedAt) {
      const done = a.followUps.length;
      const dueDay = cfg.followUpDays[done];
      if (dueDay === undefined || t - Date.parse(a.submittedAt) < dueDay * DAY) continue;
      if (p.statusEmail) {
        if (cfg.live && capLeft() <= 0) {
          s.capReached = true;
          continue;
        }
        if (!cfg.live && (a.dryRunFollowUps ?? 0) > done) continue;
        const fu = followUpText(p, cfg.facts, done + 1, `Application status: ${p.program} for ${cfg.facts.project.name}`);
        const sent = await cfg.mailer.send({ from: cfg.mailFrom, to: p.statusEmail, subject: fu.subject.replace(/^Re: /, ""), text: fu.text });
        if (sent.dryRun) {
          a.dryRunFollowUps = done + 1;
          record(cfg.ledger, p.id, "dry-run", `status email written to ${sent.path}`, now());
          s.dryRun.push(p.id);
          save();
          continue;
        }
        a.followUps.push({ at: now().toISOString(), messageId: sent.messageId, kind: "email" });
        a.messageId = sent.messageId;
        a.to = p.statusEmail;
        a.sentAt = now().toISOString();
        setStage(cfg.ledger, p.id, "followed-up", `status check to ${p.statusEmail}`, now());
        s.followedUp.push(p.id);
      } else {
        a.followUps.push({ at: now().toISOString(), kind: "reminder" });
        record(cfg.ledger, p.id, "reminder", `no recorded answer ${dueDay} days after submitting`, now());
        s.reminders.push(p.id);
        await cfg.notify({ title: `Check on ${p.program}`, body: `${dueDay} days since you submitted and no answer is recorded. This program has no status address: check its portal or inbox, then run money-swarm mark ${p.id} replied (or closed).`, url: p.applyUrl });
      }
      save();
    } else if (a.stage === "pack-ready" && a.packPath) {
      const since = Date.parse(a.packReadyAt ?? "");
      const reminders = a.followUps.filter((f) => f.kind === "reminder").length;
      if (!Number.isFinite(since) || reminders >= 2 || t - since < (reminders + 1) * 3 * DAY) continue;
      a.followUps.push({ at: now().toISOString(), kind: "reminder" });
      record(cfg.ledger, p.id, "reminder", "application pack still not submitted", now());
      s.reminders.push(p.id);
      await cfg.notify({ title: `Not submitted yet: ${p.program}`, body: `The pack has been ready for ${(reminders + 1) * 3} days: ${a.packPath}`, url: p.applyUrl });
      save();
    }
  }
  if (s.capReached) log("cap-reached", { maxSendsPerDay: cfg.maxSendsPerDay });
  log("cycle", { ...s, programs: cfg.programs.length, live: cfg.live });
  return s;
}

async function mirror(cfg: RunConfig, p: Program, a: ApplicationState, steps: ("research" | "draft" | "approve")[], log: NonNullable<RunConfig["log"]>) {
  if (!cfg.gateway) return;
  try {
    a.gatewayGrantId ??= await cfg.gateway.create(p);
    for (const step of steps) await cfg.gateway.stage(a.gatewayGrantId, step);
  } catch (error) {
    log("gateway-error", { programId: p.id, reason: (error as Error).message });
  }
}

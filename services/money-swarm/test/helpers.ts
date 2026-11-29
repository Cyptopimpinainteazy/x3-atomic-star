import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyLedger } from "../src/ledger.ts";
import type { Mailer, Outgoing, ReplyChecker } from "../src/mail.ts";
import type { Notice } from "../src/notify.ts";
import type { RunConfig } from "../src/run.ts";
import type { Draft, FactSheet, Program } from "../src/types.ts";

export const facts = (): FactSheet => ({
  reviewedBy: "Josh",
  reviewedAt: "2026-11-29",
  contact: { name: "Josh", email: "Josh@x3star.net", website: "https://x3star.net" },
  project: { name: "X3 Chain", oneLiner: "a multi-VM layer 1 with x3-lang" },
  facts: [
    { id: "solo", text: "X3 Chain is built by one engineer." },
    { id: "multivm", text: "It runs X3VM, EVM and SVM side by side." },
    { id: "gpu", text: "Development runs on one GPU server." },
  ],
  links: [{ label: "Website", url: "https://x3star.net" }],
  computeNeeds: "GPU time for inference and route simulation.",
});

export const program = (over: Partial<Program> = {}): Program => ({
  id: "test-form",
  program: "Test Compute Grant",
  provider: "Test Cloud",
  type: "GPU credits",
  url: "https://grants.example.org/",
  applyUrl: "https://grants.example.org/apply",
  channel: "form",
  cryptoOk: "Yes",
  fit: 4,
  status: "Open",
  bootstrapUsd: 50000,
  fundedUsd: 50000,
  award: "Up to $50,000 in GPU credits for investors' portfolio companies and partners.",
  blocker: "Must run on the provider.",
  questions: ["What are you building?", "What will you use the compute for?"],
  source: "https://grants.example.org/",
  verifiedOn: "2026-11-29",
  ...over,
});

export const goodDraft = (p: Program): Draft => ({
  subject: `Application to ${p.program} for X3 Chain`,
  body: "Hello,\n\nI build X3 Chain alone and would like GPU credits for inference and route simulation.\n\nJosh\nJosh@x3star.net",
  answers: p.questions.map((question, i) =>
    ({ question, answer: i === 0 ? "A multi-VM layer 1 that runs X3VM, EVM and SVM side by side." : "GPU time for inference and route simulation, up to $50,000." })),
});

/** An OpenAI-compatible endpoint that answers with the given replies in turn (the last one repeats). */
export function fakeModel(replies: (string | Error)[]) {
  const calls: { body: { messages: { role: string; content: string }[] } }[] = [];
  const f = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls.push({ body: JSON.parse(String(init?.body)) });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify({ choices: [{ message: { content: r } }] }), { status: 200 });
  }) as typeof fetch;
  return { f, calls };
}

export class FakeMailer implements Mailer {
  sent: Outgoing[] = [];
  private readonly dry: boolean;
  constructor(dry = false) {
    this.dry = dry;
  }
  async send(m: Outgoing) {
    this.sent.push(m);
    return { messageId: `<m${this.sent.length}@x3star.net>`, dryRun: this.dry, path: this.dry ? `/outbox/${this.sent.length}.eml` : undefined };
  }
}

export class FakeReplies implements ReplyChecker {
  answered = new Set<string>();
  asked: string[] = [];
  async replied(messageId: string) {
    this.asked.push(messageId);
    return this.answered.has(messageId);
  }
}

export function config(over: Partial<RunConfig> & { programs: Program[] }, clock: { t: Date }): RunConfig & { notices: Notice[]; mailer: FakeMailer; replies: FakeReplies } {
  const dir = mkdtempSync(join(tmpdir(), "money-swarm-"));
  const notices: Notice[] = [];
  const base = {
    facts: facts(),
    ledger: emptyLedger(),
    ledgerPath: join(dir, "ledger.json"),
    packsDir: join(dir, "packs"),
    live: true,
    mailFrom: "Josh <Josh@x3star.net>",
    minFit: 3,
    maxSendsPerDay: 5,
    maxDraftsPerRun: 10,
    followUpDays: [7, 14],
    stopFile: join(dir, "STOP"),
    watch: false,
    llm: null,
    mailer: new FakeMailer(),
    replies: new FakeReplies(),
    notify: async (n: Notice) => {
      notices.push(n);
    },
    gateway: null,
    now: () => clock.t,
    log: () => {},
  };
  return Object.assign(base, over, { notices }) as RunConfig & { notices: Notice[]; mailer: FakeMailer; replies: FakeReplies };
}

export const days = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/** How a program takes applications. Only `email` can be sent end to end without a browser. */
export type Channel = "email" | "form" | "portal" | "governance" | "in-product";

export type Program = {
  id: string;
  program: string;
  provider: string;
  type: string;
  /** The program's own page. */
  url: string;
  /** Where an application is made: a form, a portal, a forum, or the email address below. */
  applyUrl: string;
  channel: Channel;
  /** Address that takes applications by email (channel "email"). */
  applyEmail?: string;
  /** Address that answers status questions about a submitted application, if the program publishes one. */
  statusEmail?: string;
  cryptoOk: "Yes" | "No" | "Unclear" | "Not stated";
  /** 1 to 5 for X3. Below `minFit` nothing is drafted. */
  fit: number;
  /** Starts with "Open" when applications are accepted. */
  status: string;
  bootstrapUsd: number | null;
  fundedUsd: number | null;
  award: string;
  blocker: string;
  /** Questions the application asks; drafted answers map to these one for one. */
  questions: string[];
  source: string;
  verifiedOn: string;
};

export type Fact = { id: string; text: string; source?: string };

export type FactSheet = {
  /** Who checked every fact. Live sending refuses an unreviewed sheet. */
  reviewedBy: string | null;
  reviewedAt: string | null;
  contact: { name: string; email: string; website: string; title?: string };
  project: { name: string; oneLiner: string };
  facts: Fact[];
  links: { label: string; url: string }[];
  computeNeeds: string;
};

export type Draft = {
  subject: string;
  body: string;
  /** One answer per program question, same order. */
  answers: { question: string; answer: string }[];
};

export type Stage =
  | "found"
  | "skipped"
  | "drafted"
  | "blocked"
  | "sent"
  | "pack-ready"
  | "submitted"
  | "replied"
  | "followed-up"
  | "closed";

export type ApplicationState = {
  programId: string;
  stage: Stage;
  reason?: string;
  draft?: Draft;
  draftedAt?: string;
  sentAt?: string;
  messageId?: string;
  to?: string;
  packPath?: string;
  packReadyAt?: string;
  /** Hash of the fact sheet the last draft was written from; a held draft is retried when it changes. */
  factsHash?: string;
  /** draftedAt of the draft last written to the outbox in dry run, so it is not written every cycle. */
  dryRunAt?: string;
  /** How many follow-ups have been written to the outbox in dry run. */
  dryRunFollowUps?: number;
  submittedAt?: string;
  repliedAt?: string;
  followUps: { at: string; messageId?: string; kind: "email" | "reminder" }[];
  gatewayGrantId?: string;
  pageHash?: string;
  pageCheckedAt?: string;
};

export type LedgerEvent = { at: string; programId: string | null; kind: string; detail: string };

export type Ledger = {
  version: 1;
  applications: Record<string, ApplicationState>;
  events: LedgerEvent[];
  candidates: Candidate[];
};

export type Candidate = { url: string; title: string; snippet: string; query: string; foundAt: string };

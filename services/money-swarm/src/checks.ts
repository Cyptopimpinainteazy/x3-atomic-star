import type { Draft, FactSheet, Program } from "./types.ts";

/**
 * Claims a proposal may only make when the fact sheet makes them. Each is a phrase that, written
 * by a model with nothing behind it, would misrepresent X3 to a funder.
 */
export const GUARDED_CLAIMS: readonly { label: string; pattern: RegExp }[] = Object.freeze([
  { label: "a partnership", pattern: /\bpartner(ed|ship|ships)?\b/i },
  { label: "an audit", pattern: /\baudit(ed|s)?\b/i },
  { label: "mainnet being live", pattern: /\bmainnet\b[^.]{0,40}\b(live|launched)\b|\b(live|launched)\b[^.]{0,40}\bmainnet\b/i },
  { label: "users or customers", pattern: /\b(users|customers|clients|daily active|monthly active)\b/i },
  { label: "revenue", pattern: /\brevenue\b/i },
  { label: "funding raised", pattern: /\b(raised|backed by|investors?|venture[- ]backed)\b/i },
  { label: "TVL", pattern: /\b(tvl|total value locked)\b/i },
  { label: "a team larger than one", pattern: /\b(our team of|engineers on our team|team members|co-?founders?)\b/i },
  { label: "an award or win", pattern: /\b(won|winner|award(ed)?|first place)\b/i },
]);

const NUMBER = /\$?\d[\d,]*(?:\.\d+)?\s?(?:%|k|m|b|million|billion|thousand)?/gi;

function normalizeNumber(raw: string): string {
  return raw.toLowerCase().replace(/[\s,$]/g, "").replace(/thousand$/, "k").replace(/million$/, "m").replace(/billion$/, "b");
}

/** What the applicant has said about itself. Claims about X3 may rest on this and nothing else. */
export function factsCorpus(facts: FactSheet): string {
  return [
    facts.project.name,
    facts.project.oneLiner,
    facts.computeNeeds,
    facts.contact.name,
    facts.contact.website,
    facts.contact.title ?? "",
    ...facts.facts.map((f) => f.text),
    ...facts.links.map((l) => `${l.label} ${l.url}`),
  ].join("\n");
}

/** Everything a number may come from: the fact sheet and the program's own published terms. */
export function allowedCorpus(facts: FactSheet, program: Program): string {
  return [
    factsCorpus(facts),
    program.program,
    program.provider,
    program.award,
    program.blocker,
    ...program.questions,
  ].join("\n");
}

export type CheckResult = { ok: true } | { ok: false; problems: string[] };

/**
 * Refuses a draft that states a number, or makes a guarded claim, that the fact sheet and the
 * program's terms do not contain. Also bounds length and requires the contact address.
 */
export function checkDraft(draft: Draft, facts: FactSheet, program: Program, limits = { maxBody: 6000, maxAnswer: 2500 }): CheckResult {
  const problems: string[] = [];
  const corpus = allowedCorpus(facts, program);
  const corpusNumbers = new Set((corpus.match(NUMBER) ?? []).map(normalizeNumber));
  const text = [draft.subject, draft.body, ...draft.answers.map((a) => a.answer)].join("\n");

  for (const raw of text.match(NUMBER) ?? []) {
    const n = normalizeNumber(raw);
    // Single digits are list numbering and ordinals ("step 2"); years are dates, not claims.
    if (/^\d$/.test(n) || /^(19|20)\d\d$/.test(n)) continue;
    if (!corpusNumbers.has(n)) problems.push(`states "${raw.trim()}", which no fact supports`);
  }
  // A program's terms mention investors, partners and awards; that is no licence to claim them for X3.
  const own = factsCorpus(facts);
  for (const claim of GUARDED_CLAIMS)
    if (claim.pattern.test(text) && !claim.pattern.test(own)) problems.push(`claims ${claim.label}, which no fact supports`);

  if (!draft.subject.trim() || draft.subject.length > 160) problems.push("subject must be 1 to 160 characters");
  if (!draft.body.trim() || draft.body.length > limits.maxBody) problems.push(`body must be 1 to ${limits.maxBody} characters`);
  if (!draft.body.includes(facts.contact.email)) problems.push(`body must include the contact address ${facts.contact.email}`);
  if (draft.answers.length !== program.questions.length) problems.push(`expected ${program.questions.length} answers, got ${draft.answers.length}`);
  draft.answers.forEach((a, i) => {
    if (a.question !== program.questions[i]) problems.push(`answer ${i + 1} is for a different question`);
    if (!a.answer.trim() || a.answer.length > limits.maxAnswer) problems.push(`answer ${i + 1} must be 1 to ${limits.maxAnswer} characters`);
  });
  if (/\[(?:insert|todo|tbd|your|placeholder)[^\]]*\]|lorem ipsum|\bx{3,}\b/i.test(text)) problems.push("contains placeholder text");
  return problems.length ? { ok: false, problems: [...new Set(problems)] } : { ok: true };
}

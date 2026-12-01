import { checkDraft, type CheckResult } from "./checks.ts";
import type { Draft, FactSheet, Program } from "./types.ts";

export type LlmConfig = {
  /** OpenAI-compatible base URL, e.g. http://x3gpu1:11434/v1 for Ollama. */
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

export function systemPrompt(): string {
  return [
    "You write grant applications for compute credits on behalf of a solo founder.",
    "Use only the facts given. Never invent numbers, users, partners, audits, funding, awards, team members or launch status.",
    "If a question cannot be answered from the facts, answer with what the facts do support and say plainly what is not yet in place.",
    "Plain, specific, first person singular. No hype words. No placeholders.",
    'Reply with JSON only: {"subject": string, "body": string, "answers": [{"question": string, "answer": string}]}.',
    "answers must contain one entry per question, in the order given, with the question copied exactly.",
    "body is a short cover email that ends with the contact name and email address.",
  ].join("\n");
}

export function userPrompt(facts: FactSheet, program: Program, feedback?: string[]): string {
  const lines = [
    `PROGRAM: ${program.program} (${program.provider})`,
    `WHAT IT OFFERS: ${program.award}`,
    `ITS CONDITIONS: ${program.blocker}`,
    "",
    `PROJECT: ${facts.project.name}: ${facts.project.oneLiner}`,
    `CONTACT: ${facts.contact.name}${facts.contact.title ? `, ${facts.contact.title}` : ""}, ${facts.contact.email}, ${facts.contact.website}`,
    "FACTS (the only things you may state):",
    ...facts.facts.map((f) => `- ${f.text}`),
    "LINKS:",
    ...facts.links.map((l) => `- ${l.label}: ${l.url}`),
    `COMPUTE NEEDED: ${facts.computeNeeds}`,
    "",
    "QUESTIONS:",
    ...program.questions.map((q, i) => `${i + 1}. ${q}`),
  ];
  if (feedback?.length) lines.push("", "YOUR LAST DRAFT WAS REFUSED. Fix every one of these:", ...feedback.map((p) => `- ${p}`));
  return lines.join("\n");
}

/** Pull the JSON object out of a model reply, tolerating code fences or prose around it. */
export function parseDraft(content: string): Draft {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("model reply has no JSON object");
  const d = JSON.parse(content.slice(start, end + 1)) as Draft;
  if (typeof d.subject !== "string" || typeof d.body !== "string" || !Array.isArray(d.answers)) throw new Error("model reply is missing subject, body or answers");
  for (const a of d.answers) if (typeof a?.question !== "string" || typeof a?.answer !== "string") throw new Error("model reply has a malformed answer");
  return { subject: d.subject.trim(), body: d.body.trim(), answers: d.answers.map((a) => ({ question: a.question.trim(), answer: a.answer.trim() })) };
}

export async function complete(llm: LlmConfig, system: string, user: string): Promise<string> {
  const f = llm.fetch ?? fetch;
  const res = await f(`${llm.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(llm.apiKey ? { authorization: `Bearer ${llm.apiKey}` } : {}) },
    body: JSON.stringify({
      model: llm.model,
      temperature: 0.2,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
    signal: AbortSignal.timeout(llm.timeoutMs ?? 180_000),
  });
  if (!res.ok) throw new Error(`model endpoint answered HTTP ${res.status}`);
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("model endpoint returned no content");
  return content;
}

export type DraftOutcome = { draft: Draft; check: { ok: true } } | { draft: Draft | null; check: Exclude<CheckResult, { ok: true }> };

/**
 * Draft, check against the fact sheet, and retry with the problems listed until it passes or
 * `attempts` run out. A draft that never passes is returned with its problems and is never sent.
 */
export async function writeProposal(llm: LlmConfig, facts: FactSheet, program: Program, attempts = 3): Promise<DraftOutcome> {
  let feedback: string[] | undefined;
  let last: Draft | null = null;
  for (let i = 0; i < attempts; i++) {
    let draft: Draft;
    try {
      draft = parseDraft(await complete(llm, systemPrompt(), userPrompt(facts, program, feedback)));
    } catch (error) {
      feedback = [`the reply could not be used: ${(error as Error).message}. Reply with the JSON object only.`];
      continue;
    }
    last = draft;
    const check = checkDraft(draft, facts, program);
    if (check.ok) return { draft, check };
    feedback = check.problems;
  }
  return { draft: last, check: { ok: false, problems: feedback ?? ["no usable draft"] } };
}

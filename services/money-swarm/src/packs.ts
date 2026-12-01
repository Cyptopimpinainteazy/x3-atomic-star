import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Draft, FactSheet, Program } from "./types.ts";

/**
 * An application pack: everything a form, portal or governance post needs, ready to paste. Used
 * for every channel that is not email, where submitting means signing in to the provider's site.
 */
export function packMarkdown(program: Program, facts: FactSheet, draft: Draft, at = new Date()): string {
  const how =
    program.channel === "governance"
      ? "Post this as a public discussion first, then raise the on-chain proposal once it has feedback."
      : program.channel === "in-product"
        ? "Request this from the product's own settings page."
        : program.channel === "portal"
          ? "Sign in to the provider's portal and complete its application."
          : "Open the form and paste each answer into the field with the same question.";
  return [
    `# ${program.program}: application pack`,
    "",
    `- Apply at: ${program.applyUrl}`,
    `- How: ${how}`,
    `- Offers: ${program.award}`,
    `- Catch: ${program.blocker}`,
    `- Applicant: ${facts.contact.name} <${facts.contact.email}>`,
    `- Prepared: ${at.toISOString()}`,
    "",
    "When it's submitted, record it so follow-ups start:",
    "",
    "```sh",
    `money-swarm mark ${program.id} submitted`,
    "```",
    "",
    "Or let the form-filler type it in for you (it never presses Submit):",
    "",
    "```sh",
    `money-swarm fill ${program.id}`,
    "```",
    "",
    "## Details",
    "",
    `- Program id: ${program.id}`,
    `- Name: ${facts.contact.name}`,
    `- Email: ${facts.contact.email}`,
    `- Website: ${facts.contact.website}`,
    ...(facts.contact.title ? [`- Role: ${facts.contact.title}`] : []),
    `- Project: ${facts.project.name}`,
    `- One-liner: ${facts.project.oneLiner}`,
    ...facts.links.map((l) => `- Link ${l.label}: ${l.url}`),
    "",
    "## Answers",
    "",
    ...draft.answers.flatMap((a) => [`### ${a.question}`, "", a.answer, ""]),
    "## Cover note",
    "",
    `Subject: ${draft.subject}`,
    "",
    draft.body,
    "",
  ].join("\n");
}

export function writePack(dir: string, program: Program, facts: FactSheet, draft: Draft, at = new Date()): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${at.toISOString().slice(0, 10)}-${program.id}.md`);
  writeFileSync(path, packMarkdown(program, facts, draft, at));
  return path;
}

/** A short, fixed follow-up. Templated, not generated, so it can never add a claim. */
export function followUpText(program: Program, facts: FactSheet, nth: number, originalSubject: string): { subject: string; text: string } {
  const subject = /^re:/i.test(originalSubject) ? originalSubject : `Re: ${originalSubject}`;
  const opener =
    nth === 1
      ? `I'm following up on my application to ${program.program} for ${facts.project.name}.`
      : `I'm checking in once more on my application to ${program.program} for ${facts.project.name}.`;
  return {
    subject,
    text: [
      "Hello,",
      "",
      opener,
      "If anything is missing or you need more detail on the compute plan, I can send it the same day.",
      "",
      "Thank you,",
      facts.contact.name,
      facts.contact.email,
      facts.contact.website,
    ].join("\n"),
  };
}

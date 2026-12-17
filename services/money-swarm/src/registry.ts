import { readFileSync } from "node:fs";
import type { Channel, FactSheet, Program } from "./types.ts";

const CHANNELS: readonly Channel[] = ["email", "form", "portal", "governance", "in-product"];
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i;
const HTTPS = /^https:\/\/[^\s]+$/;

/** Load and validate the program registry. Any malformed row stops the run: a bad row could mis-send. */
export function loadPrograms(path: string): Program[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!Array.isArray(raw)) throw new Error(`${path}: expected an array of programs`);
  const seen = new Set<string>();
  return raw.map((p, i) => {
    const where = `${path}[${i}]`;
    if (!p || typeof p !== "object") throw new Error(`${where}: not an object`);
    const r = p as Program;
    if (!/^[a-z0-9-]{2,64}$/.test(r.id)) throw new Error(`${where}: id must be 2-64 lowercase letters, digits or dashes`);
    if (seen.has(r.id)) throw new Error(`${where}: duplicate id ${r.id}`);
    seen.add(r.id);
    for (const k of ["program", "provider", "type", "status", "award", "blocker", "verifiedOn"] as const)
      if (typeof r[k] !== "string" || !r[k].trim()) throw new Error(`${where}: ${k} is required`);
    if (!HTTPS.test(r.url) || !HTTPS.test(r.applyUrl) || !HTTPS.test(r.source)) throw new Error(`${where}: url, applyUrl and source must be https URLs`);
    if (!CHANNELS.includes(r.channel)) throw new Error(`${where}: channel must be one of ${CHANNELS.join(", ")}`);
    if (r.channel === "email" && !(r.applyEmail && EMAIL.test(r.applyEmail))) throw new Error(`${where}: an email channel needs applyEmail`);
    if (r.applyEmail !== undefined && !EMAIL.test(r.applyEmail)) throw new Error(`${where}: applyEmail is not an address`);
    if (r.statusEmail !== undefined && !EMAIL.test(r.statusEmail)) throw new Error(`${where}: statusEmail is not an address`);
    if (!Number.isInteger(r.fit) || r.fit < 1 || r.fit > 5) throw new Error(`${where}: fit must be 1 to 5`);
    if (!Array.isArray(r.questions) || !r.questions.length || r.questions.some((q) => typeof q !== "string" || !q.trim()))
      throw new Error(`${where}: questions must be a non-empty list of strings`);
    return r;
  });
}

/** Load and validate the fact sheet. Every proposal is written from it and nothing else. */
export function loadFacts(path: string): FactSheet {
  const f = JSON.parse(readFileSync(path, "utf8")) as FactSheet;
  if (!f || typeof f !== "object") throw new Error(`${path}: not an object`);
  if (!f.contact || !EMAIL.test(f.contact.email) || !f.contact.name?.trim()) throw new Error(`${path}: contact.name and contact.email are required`);
  if (!f.project?.name?.trim() || !f.project.oneLiner?.trim()) throw new Error(`${path}: project.name and project.oneLiner are required`);
  if (!Array.isArray(f.facts) || f.facts.length < 3) throw new Error(`${path}: at least three facts are required`);
  const ids = new Set<string>();
  for (const fact of f.facts) {
    if (!fact.id || !fact.text?.trim()) throw new Error(`${path}: every fact needs an id and text`);
    if (ids.has(fact.id)) throw new Error(`${path}: duplicate fact id ${fact.id}`);
    ids.add(fact.id);
  }
  for (const l of f.links ?? []) if (!HTTPS.test(l.url)) throw new Error(`${path}: link ${l.label} must be https`);
  if (typeof f.computeNeeds !== "string" || !f.computeNeeds.trim()) throw new Error(`${path}: computeNeeds is required`);
  if (f.reviewedBy !== null && (typeof f.reviewedBy !== "string" || !f.reviewedBy.trim())) throw new Error(`${path}: reviewedBy must be a name or null`);
  return f;
}

/** Programs worth drafting for: open, not barring crypto, and at or above the fit floor. */
export function eligible(programs: Program[], minFit: number): Program[] {
  return programs.filter((p) => /^open/i.test(p.status) && p.cryptoOk !== "No" && p.fit >= minFit);
}

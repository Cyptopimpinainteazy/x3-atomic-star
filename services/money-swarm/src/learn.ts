import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SeenField } from "./fill.ts";
import { application, loadLedger, record, saveLedger } from "./ledger.ts";
import { loadPrograms } from "./registry.ts";

/**
 * Learning a form: replace a program's guessed questions with the questions its real form asks,
 * so the next draft answers each field exactly and the form-filler can place every answer.
 */

export type ObservedForm = { programId: string; at: string; source: "fill" | "scan"; url: string; fields: SeenField[] };

/** "Give us an overview * | Your answer" → "Give us an overview". */
export function cleanLabel(label: string): string {
  return label
    .split(" | ")[0]
    .replace(/\s*\((required|optional)\)\s*$/i, "")
    .replace(/\s*\*\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The questions worth drafting answers for: the form's free-text paragraph fields, in order. */
export function questionsFrom(fields: SeenField[]): string[] {
  const out: string[] = [];
  for (const f of fields) {
    if (f.kind !== "long") continue;
    const q = cleanLabel(f.label);
    if (q.length >= 3 && !out.includes(q)) out.push(q);
  }
  return out;
}

export function observedPath(home: string, programId: string): string {
  return join(home, "forms", `${programId}.json`);
}

export function saveObserved(home: string, form: ObservedForm): string {
  const path = observedPath(home, form.programId);
  mkdirSync(join(home, "forms"), { recursive: true });
  // A later session may reach pages an earlier one didn't: keep every field seen so far, first sighting first.
  const prev = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ObservedForm) : null;
  const fields = [...(prev?.fields ?? [])];
  for (const f of form.fields) if (!fields.some((g) => g.label === f.label)) fields.push(f);
  writeFileSync(path, JSON.stringify({ ...form, fields }, null, 1));
  return path;
}

export function loadObserved(home: string, programId: string): ObservedForm | null {
  const path = observedPath(home, programId);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ObservedForm) : null;
}

export type LearnResult = { before: string[]; after: string[]; changed: boolean; redraft: boolean };

const REDRAFTABLE = new Set(["found", "drafted", "blocked", "pack-ready"]);

/**
 * Writes the new questions into the registry (validated before it replaces the file) and, if the
 * application hasn't gone out yet, drops the old draft so the next run answers the real questions.
 */
export function applyLearned(programsPath: string, ledgerPath: string, programId: string, questions: string[], now = new Date()): LearnResult {
  if (!questions.length) throw new Error("the form showed no paragraph questions to learn");
  const raw = JSON.parse(readFileSync(programsPath, "utf8")) as { id: string; questions: string[] }[];
  const row = raw.find((p) => p.id === programId);
  if (!row) throw new Error(`no program ${programId} in ${programsPath}`);
  const before = row.questions;
  const changed = JSON.stringify(before) !== JSON.stringify(questions);
  if (!changed) return { before, after: questions, changed, redraft: false };
  row.questions = questions;
  const tmp = `${programsPath}.tmp`;
  writeFileSync(tmp, JSON.stringify(raw, null, 1));
  try {
    loadPrograms(tmp);
  } catch (error) {
    unlinkSync(tmp);
    throw error;
  }
  renameSync(tmp, programsPath);

  const ledger = loadLedger(ledgerPath);
  const a = ledger.applications[programId];
  let redraft = false;
  if (!a || REDRAFTABLE.has(a.stage)) {
    const app = application(ledger, programId);
    app.stage = "found";
    app.draft = undefined;
    app.reason = undefined;
    app.factsHash = undefined;
    redraft = true;
  }
  record(ledger, programId, "learned", `questions now follow the real form (${questions.length})${redraft ? "; redrafting" : ""}`, now);
  saveLedger(ledgerPath, ledger);
  return { before, after: questions, changed, redraft };
}

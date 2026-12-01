import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ApplicationState, Ledger, LedgerEvent, Stage } from "./types.ts";

const MAX_EVENTS = 5000;

export function emptyLedger(): Ledger {
  return { version: 1, applications: {}, events: [], candidates: [] };
}

export function loadLedger(path: string): Ledger {
  if (!existsSync(path)) return emptyLedger();
  const l = JSON.parse(readFileSync(path, "utf8")) as Ledger;
  if (l.version !== 1 || typeof l.applications !== "object" || !Array.isArray(l.events)) throw new Error(`${path} is not a Money Swarm ledger`);
  l.candidates ??= [];
  return l;
}

/** Written to a temporary file and renamed, so a crash never leaves half a ledger. */
export function saveLedger(path: string, ledger: Ledger): void {
  mkdirSync(dirname(path), { recursive: true });
  if (ledger.events.length > MAX_EVENTS) ledger.events.splice(0, ledger.events.length - MAX_EVENTS);
  writeFileSync(`${path}.tmp`, JSON.stringify(ledger, null, 1));
  renameSync(`${path}.tmp`, path);
}

export function application(ledger: Ledger, programId: string): ApplicationState {
  return (ledger.applications[programId] ??= { programId, stage: "found", followUps: [] });
}

export function record(ledger: Ledger, programId: string | null, kind: string, detail: string, at = new Date()): LedgerEvent {
  const e = { at: at.toISOString(), programId, kind, detail };
  ledger.events.push(e);
  return e;
}

export function setStage(ledger: Ledger, programId: string, stage: Stage, detail: string, at = new Date()): ApplicationState {
  const a = application(ledger, programId);
  a.stage = stage;
  record(ledger, programId, stage, detail, at);
  return a;
}

/** Emails actually sent (applications and follow-ups) since `since`, for the daily cap. */
export function sendsSince(ledger: Ledger, since: Date): number {
  return ledger.events.filter((e) => (e.kind === "sent" || e.kind === "followed-up") && Date.parse(e.at) >= since.getTime()).length;
}

import { readFileSync } from "node:fs";
import type { Program } from "./types.ts";

/**
 * Mirrors progress into the X3 gateway's Funding Swarm ledger (crates/x3-gateway, /admin/funding-swarm/*),
 * which feeds site/funding-swarm.html. Optional: with no gateway configured, Money Swarm's own ledger
 * is the only record. The gateway has no "submitted, awaiting decision" transition, so a submission is
 * mirrored as the draft and approval stages only; awards are recorded there by hand.
 */
export class FundingLedger {
  private readonly base: string;
  private readonly token: string;
  private readonly f: typeof fetch;
  constructor(base: string, tokenFile: string, f: typeof fetch = fetch) {
    if (!/^https?:\/\//.test(base)) throw new Error("FUNDING_SWARM_GATEWAY must be an http(s) URL");
    this.base = base.replace(/\/+$/, "");
    this.token = readFileSync(tokenFile, "utf8").trim();
    if (!this.token) throw new Error("FUNDING_SWARM_ADMIN_TOKEN_FILE is empty");
    this.f = f;
  }

  private async post(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const r = await this.f(`${this.base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-token": this.token },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error(`gateway ${path.replace(/[0-9a-f-]{36}/, ":id")} answered HTTP ${r.status}`);
    return (await r.json()) as Record<string, unknown>;
  }

  async create(program: Program): Promise<string> {
    const g = await this.post("/admin/funding-swarm/grants", {
      external_id: `money-swarm:${program.id}`,
      title: program.program,
      sponsor: program.provider,
      amount_usd: program.bootstrapUsd ?? program.fundedUsd ?? 0,
      metadata: { source: "money-swarm", url: program.url, channel: program.channel, fit: program.fit },
    });
    if (typeof g.grant_id !== "string") throw new Error("gateway returned no grant_id");
    return g.grant_id;
  }

  async stage(grantId: string, step: "research" | "draft" | "approve"): Promise<void> {
    await this.post(`/admin/funding-swarm/grants/${encodeURIComponent(grantId)}/${step}`);
  }
}

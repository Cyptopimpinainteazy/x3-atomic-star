import { createHash } from "node:crypto";
import type { Candidate, Program } from "./types.ts";

/** Strip markup and whitespace so cosmetic changes don't count as new terms. */
export function pageText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type PageCheck = { programId: string; ok: boolean; status: number; hash?: string; changed?: boolean; reason?: string };

/**
 * Fetches each program's page and compares a hash of its text with the last run. A change means the
 * terms may have moved; a broken page means the program may be gone. Both are reported, not acted on.
 */
export async function watchPages(programs: Program[], previous: Record<string, string | undefined>, f: typeof fetch = fetch, concurrency = 4): Promise<PageCheck[]> {
  const out: PageCheck[] = [];
  let next = 0;
  const worker = async () => {
    while (next < programs.length) {
      const p = programs[next++];
      try {
        const r = await f(p.url, { redirect: "follow", headers: { "user-agent": "money-swarm/0.1 (+grant tracker)" }, signal: AbortSignal.timeout(20_000) });
        if (!r.ok) {
          out.push({ programId: p.id, ok: false, status: r.status, reason: `HTTP ${r.status}` });
          continue;
        }
        const hash = createHash("sha256").update(pageText(await r.text())).digest("hex");
        const before = previous[p.id];
        out.push({ programId: p.id, ok: true, status: r.status, hash, changed: before !== undefined && before !== hash });
      } catch (error) {
        out.push({ programId: p.id, ok: false, status: 0, reason: (error as Error).name === "TimeoutError" ? "timed out" : "unreachable" });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, programs.length) }, worker));
  return out.sort((a, b) => a.programId.localeCompare(b.programId));
}

export const DEFAULT_QUERIES: readonly string[] = Object.freeze([
  "GPU compute grant blockchain builders",
  "compute credits grant web3 startup",
  "decentralized GPU network grants program apply",
  "AI agents compute grant crypto",
  "validator infrastructure grant program",
]);

/**
 * New programs from the Brave Search API, minus every host already in the registry. Candidates are
 * stored for review only: nothing is drafted or sent for one until it is added to programs.json.
 */
export async function searchCandidates(apiKey: string, programs: Program[], known: Candidate[], queries: readonly string[] = DEFAULT_QUERIES, f: typeof fetch = fetch, now = new Date()): Promise<Candidate[]> {
  const hostOf = (u: string) => {
    try {
      return new URL(u).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  };
  const skip = new Set([...programs.flatMap((p) => [hostOf(p.url), hostOf(p.applyUrl)]), ...known.map((c) => hostOf(c.url))]);
  const found: Candidate[] = [];
  for (const query of queries) {
    const r = await f(`https://api.search.brave.com/res/v1/web/search?count=10&freshness=py&q=${encodeURIComponent(query)}`, {
      headers: { accept: "application/json", "X-Subscription-Token": apiKey },
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error(`search HTTP ${r.status}`);
    const body = (await r.json()) as { web?: { results?: { url?: string; title?: string; description?: string }[] } };
    for (const hit of body.web?.results ?? []) {
      if (!hit.url?.startsWith("https://")) continue;
      const host = hostOf(hit.url);
      if (!host || skip.has(host)) continue;
      skip.add(host);
      found.push({ url: hit.url, title: (hit.title ?? "").slice(0, 200), snippet: pageText(hit.description ?? "").slice(0, 400), query, foundAt: now.toISOString() });
    }
  }
  return found;
}

import type { Draft, FactSheet, Program } from "./types.ts";

/**
 * The form-filler. It types an application into the program's real web form and never presses a
 * button: you click Next and Submit yourself. It fills only text fields it can match with
 * confidence, never overwrites what you typed, and leaves choices, uploads, dates and anything
 * unmatched to you, outlined so you can see them.
 */

/** One value the filler may type, with the words that identify the field it belongs in. */
export type Entry = { key: string; value: string; long: boolean; words: string[]; patterns: RegExp[]; once: boolean };

export type PackData = {
  programId: string;
  program: string;
  applyUrl: string;
  name: string;
  email: string;
  website: string;
  role?: string;
  project: string;
  oneLiner: string;
  links: { label: string; url: string }[];
  answers: { question: string; answer: string }[];
};

export function packDataFrom(program: Program, facts: FactSheet, draft: Draft): PackData {
  return {
    programId: program.id,
    program: program.program,
    applyUrl: program.applyUrl,
    name: facts.contact.name,
    email: facts.contact.email,
    website: facts.contact.website,
    role: facts.contact.title,
    project: facts.project.name,
    oneLiner: facts.project.oneLiner,
    links: facts.links,
    answers: draft.answers,
  };
}

/** Reads a pack written by packMarkdown, so the filler can run on a desktop that has only the pack file. */
export function parsePack(md: string): PackData {
  const line = (label: string) => md.match(new RegExp(`^- ${label}: (.+)$`, "m"))?.[1].trim();
  const need = (label: string) => {
    const v = line(label);
    if (!v) throw new Error(`pack has no "${label}" line; regenerate it with this version of money-swarm`);
    return v;
  };
  const title = md.match(/^# (.+): application pack$/m)?.[1];
  if (!title) throw new Error("not a money-swarm application pack");
  const answersBlock = md.split(/^## Answers$/m)[1]?.split(/^## Cover note$/m)[0] ?? "";
  const answers = answersBlock
    .split(/^### /m)
    .slice(1)
    .map((chunk) => {
      const [question, ...rest] = chunk.split("\n");
      return { question: question.trim(), answer: rest.join("\n").trim() };
    })
    .filter((a) => a.question && a.answer);
  if (!answers.length) throw new Error("pack has no answers");
  const links = [...md.matchAll(/^- Link (.+?): (https:\/\/\S+)$/gm)].map((m) => ({ label: m[1], url: m[2] }));
  return {
    programId: need("Program id"),
    program: title,
    applyUrl: need("Apply at"),
    name: need("Name"),
    email: need("Email"),
    website: need("Website"),
    role: line("Role"),
    project: need("Project"),
    oneLiner: need("One-liner"),
    links,
    answers,
  };
}

const STOP = new Set("a an and are as at be by can do does for from has have how i if in into is it its me my of on or our please provide should tell that the this to us we what when where which who why will with you your yours".split(" "));

export function words(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .map((w) => (w.length > 4 ? w.replace(/(ing|ies|es|s)$/, "") : w))
        .filter((w) => w.length > 1 && !STOP.has(w)),
    ),
  ];
}

/** Extra words a question tends to be asked with on real forms. */
const HINTS: { when: RegExp; add: string }[] = [
  { when: /building|build|project/i, add: "describe description overview about product idea project building summary" },
  { when: /compute|gpu|credit/i, add: "compute gpu credits resources usage workload need plan budget amount" },
  { when: /stage|today|progress/i, add: "stage progress traction status current milestone development" },
  { when: /why/i, add: "why reason motivation fit interest choose" },
  { when: /milestone|roadmap|plan/i, add: "milestones roadmap timeline plan deliverables" },
  { when: /share|demo|publish/i, add: "share demo publish showcase write blog" },
];

/** The last path segment of a profile URL: https://x.com/x3starchain → x3starchain. */
export function handle(url: string): string {
  return new URL(url).pathname.split("/").filter(Boolean)[0] ?? url;
}

export function catalog(d: PackData): Entry[] {
  const [first, ...rest] = d.name.trim().split(/\s+/);
  const link = (re: RegExp) => d.links.find((l) => re.test(l.label) || re.test(l.url))?.url;
  const github = link(/github/i);
  const x = link(/(^x$|twitter|x\.com)/i);
  const contact: Entry[] = [
    { key: "email", value: d.email, patterns: [/e-?mail/i] },
    { key: "first-name", value: first, patterns: [/\bfirst name\b|\bgiven name\b/i] },
    ...(rest.length ? [{ key: "last-name", value: rest.join(" "), patterns: [/\blast name\b|\bsurname\b|\bfamily name\b/i] }] : []),
    { key: "project-name", value: d.project, patterns: [/\b(project|company|startup|team|organi[sz]ation|product|business)('?s)? name\b|\bname of (your|the) (project|company|startup|team)\b/i] },
    { key: "name", value: d.name, patterns: [/^(your |full |contact |applicant |founder'?s? )?name\b|\bfull name\b|\byour name\b/i] },
    { key: "website", value: d.website, patterns: [/\bweb ?site\b|\bhomepage\b|\bcompany url\b|\bproject url\b|\bwebsite url\b/i] },
    ...(github
      ? [
          { key: "github-user", value: handle(github), patterns: [/github.{0,20}(username|handle|user ?name)|(username|handle).{0,20}github/i] },
          { key: "github", value: github, patterns: [/github|repo(sitory)?\b|source code/i] },
        ]
      : []),
    ...(x
      ? [
          { key: "x-handle", value: `@${handle(x)}`, patterns: [/(twitter|\bx\b).{0,20}(handle|username|user ?name)|(handle|username).{0,20}(twitter|\bx\b)/i] },
          { key: "x", value: x, patterns: [/twitter|x\.com|\bx \(|\bx profile\b|\bx account\b/i] },
        ]
      : []),
    ...(d.role ? [{ key: "role", value: d.role, patterns: [/\b(your )?(role|title|position)\b/i] }] : []),
    { key: "one-liner", value: d.oneLiner, patterns: [/one[- ]liner|tagline|in one sentence|short description|elevator pitch/i] },
  ].map((e) => ({ ...e, long: false, words: [], once: false }));
  const answers: Entry[] = d.answers.map((a, i) => ({
    key: `answer-${i + 1}`,
    value: a.answer,
    long: a.answer.length > 200,
    words: words(`${a.question} ${HINTS.filter((h) => h.when.test(a.question)).map((h) => h.add).join(" ")}`),
    patterns: [],
    once: true,
  }));
  return [...contact, ...answers];
}

export type FieldInfo = { id: string; label: string; kind: "text" | "long" | "choice" | "file" | "date" | "other"; required: boolean; value: string; maxLength: number | null };

/**
 * Picks the entry for a field, or null when nothing fits well enough. Contact fields match by
 * pattern; answers by shared words with the question, which must be at least two words and half
 * of the label's own words, so a stray "describe" never pulls in a long answer.
 */
export function match(field: Pick<FieldInfo, "label" | "kind" | "maxLength">, entries: Entry[], used: Set<string>): Entry | null {
  const label = field.label.trim();
  if (!label) return null;
  // A field asking for a link or handle on another site should not take the website.
  const fits = (e: Entry) => field.maxLength === null || e.value.length <= field.maxLength;
  for (const e of entries) if (e.patterns.some((p) => p.test(label)) && fits(e) && !(e.once && used.has(e.key))) return e;
  const lw = words(label);
  if (!lw.length) return null;
  let best: { e: Entry; score: number } | null = null;
  for (const e of entries) {
    if (!e.words.length || (e.once && used.has(e.key)) || !fits(e)) continue;
    if (e.long && field.kind !== "long") continue;
    const shared = lw.filter((w) => e.words.includes(w)).length;
    if (shared < 2 && !(shared === 1 && lw.length === 1)) continue;
    const score = shared / lw.length;
    if (score < 0.5) continue;
    if (!best || score > best.score) best = { e, score };
  }
  return best?.e ?? null;
}

/**
 * Runs in the page. Tags every visible field with a stable data-ms-id, works out its question from
 * aria-labelledby, aria-label, a <label>, or the nearest heading above it, and reports it.
 * Kept free of closures over Node code: Playwright sends its source to the browser.
 */
export function collectFieldsInPage(): FieldInfo[] {
  const w = window as unknown as { __msNext?: number };
  w.__msNext ??= 1;
  const visible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const st = getComputedStyle(el as HTMLElement);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const text = (el: Element | null | undefined) => ((el as HTMLElement | null)?.innerText ?? el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const labelOf = (el: Element): string => {
    const parts: string[] = [];
    const lb = el.getAttribute("aria-labelledby");
    if (lb) for (const id of lb.split(/\s+/)) parts.push(text(document.getElementById(id)));
    const aria = el.getAttribute("aria-label");
    if (aria) parts.push(aria);
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l) parts.push(text(l));
    }
    const wrap = el.closest("label");
    if (wrap) parts.push(text(wrap));
    if (!parts.some(Boolean)) {
      let n: Element | null = el.parentElement;
      for (let i = 0; i < 8 && n; i++, n = n.parentElement) {
        const h = n.querySelector('[role="heading"], label, legend, h1, h2, h3, h4, h5');
        if (h && text(h)) {
          parts.push(text(h));
          break;
        }
      }
    }
    const ph = el.getAttribute("placeholder");
    if (ph) parts.push(ph);
    return parts.filter(Boolean).join(" | ").slice(0, 400);
  };
  const out: FieldInfo[] = [];
  const seenGroups = new Set<string>();
  for (const el of Array.from(document.querySelectorAll("input, textarea, select, [contenteditable='true'], [role='textbox'], [role='radiogroup'], [role='listbox'], [role='checkbox']"))) {
    if (!visible(el) || (el as HTMLInputElement).disabled || el.getAttribute("aria-disabled") === "true" || (el as HTMLInputElement).readOnly) continue;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") ?? "").toLowerCase();
    if (tag === "input" && ["hidden", "submit", "button", "reset", "image", "password", "search"].includes(type)) continue;
    let kind: FieldInfo["kind"];
    if (tag === "textarea" || (el.getAttribute("contenteditable") === "true" && tag !== "input") || el.getAttribute("aria-multiline") === "true") kind = "long";
    else if (tag === "input" && ["", "text", "email", "url", "tel"].includes(type)) kind = "text";
    else if (el.getAttribute("role") === "textbox") kind = "text";
    else if (tag === "input" && ["date", "datetime-local", "month", "time"].includes(type)) kind = "date";
    else if (tag === "input" && type === "file") kind = "file";
    else if (tag === "select" || ["radio", "checkbox"].includes(type) || ["radiogroup", "listbox", "checkbox"].includes(el.getAttribute("role") ?? "")) kind = "choice";
    else kind = "other";
    if (kind === "choice" && type === "radio") {
      const g = (el as HTMLInputElement).name;
      if (g && seenGroups.has(g)) continue;
      if (g) seenGroups.add(g);
    }
    if (!el.getAttribute("data-ms-id")) el.setAttribute("data-ms-id", String(w.__msNext++));
    const label = labelOf(el);
    const value = kind === "long" || kind === "text" ? ((el as HTMLInputElement).value ?? text(el)) : "";
    const ml = (el as HTMLInputElement).maxLength;
    out.push({
      id: el.getAttribute("data-ms-id")!,
      label,
      kind,
      required: (el as HTMLInputElement).required || el.getAttribute("aria-required") === "true" || /\*\s*$|\*\s*\|/.test(label),
      value: typeof value === "string" ? value : "",
      maxLength: typeof ml === "number" && ml > 0 ? ml : null,
    });
  }
  return out;
}

/** Runs in the page: whether it is showing a "received your response" page. */
export function confirmationInPage(): boolean {
  const body = (document.body?.innerText ?? "").slice(0, 5000);
  return /formResponse/.test(location.href) || /response has been recorded|thank(s| you) for (applying|your (application|submission|interest))|application (has been |was )?(received|submitted)|we('ve| have) received your|submission (received|complete)/i.test(body);
}

/** The slice of Playwright's Frame and Page that the pilot uses, so tests can drive it with real Chrome. */
export interface FrameLike {
  evaluate<R>(fn: () => R): Promise<R>;
  locator(selector: string): { fill(value: string, options?: { timeout?: number }): Promise<void>; evaluate(fn: (el: Element, arg: string) => void, arg: string): Promise<void> };
  url(): string;
}
export interface PageLike {
  frames(): FrameLike[];
}

export type SeenField = Pick<FieldInfo, "label" | "kind" | "required">;

export type ScanReport = { filled: { key: string; label: string }[]; needsYou: { label: string; kind: string; required: boolean }[]; edited: string[]; confirmed: boolean };

export class FormPilot {
  private readonly entries: Entry[];
  /** data-ms-id per frame URL → what the pilot typed there. */
  private readonly written = new Map<string, string>();
  private readonly used = new Set<string>();
  private readonly hands = new Set<string>();
  private readonly reported = new Set<string>();
  private filledAny = false;
  /** Every field seen, in the order it first appeared, for `money-swarm learn`. */
  private readonly seen = new Map<string, SeenField>();

  constructor(data: PackData) {
    this.entries = catalog(data);
  }

  observed(): SeenField[] {
    return [...this.seen.values()];
  }

  /** One pass over every frame: fill what fits, outline what doesn't, never click. */
  async scan(page: PageLike): Promise<ScanReport> {
    const report: ScanReport = { filled: [], needsYou: [], edited: [], confirmed: false };
    for (const frame of page.frames()) {
      let fields: FieldInfo[];
      try {
        fields = await frame.evaluate(collectFieldsInPage);
      } catch {
        continue; // a frame that navigated or is cross-origin and not ready
      }
      for (const f of fields) {
        const key = `${frame.url().split("#")[0]}#${f.id}`;
        if (!this.seen.has(key) && f.label) this.seen.set(key, { label: f.label, kind: f.kind, required: f.required });
        const loc = frame.locator(`[data-ms-id="${f.id}"]`);
        const mine = this.written.get(key);
        if (mine !== undefined) {
          if (f.value.trim() !== mine.trim() && !this.hands.has(key)) {
            this.hands.add(key); // you changed it: it is yours from now on
            report.edited.push(f.label);
          }
          continue;
        }
        if (this.hands.has(key)) continue;
        const entry = f.kind === "text" || f.kind === "long" ? match(f, this.entries, this.used) : null;
        if (entry && !f.value.trim()) {
          await loc.fill(entry.value, { timeout: 5000 });
          await outline(loc, "#22c55e");
          this.written.set(key, entry.value);
          if (entry.once) this.used.add(entry.key);
          this.filledAny = true;
          report.filled.push({ key: entry.key, label: f.label });
          continue;
        }
        if (f.value.trim()) continue; // already answered, by you or the site
        if (!this.reported.has(key)) {
          this.reported.add(key);
          report.needsYou.push({ label: f.label || "(unlabelled field)", kind: f.kind, required: f.required });
          await outline(loc, f.required ? "#f59e0b" : "#94a3b8");
        }
      }
      if (this.filledAny && (await frame.evaluate(confirmationInPage).catch(() => false))) report.confirmed = true;
    }
    return report;
  }
}

/** Green: typed by the filler. Amber: required and left for you. Grey: optional and left for you. */
async function outline(loc: ReturnType<FrameLike["locator"]>, color: string): Promise<void> {
  await loc
    .evaluate((el, c) => {
      (el as HTMLElement).style.outline = `3px solid ${c}`;
      (el as HTMLElement).style.outlineOffset = "2px";
    }, color)
    .catch(() => {});
}

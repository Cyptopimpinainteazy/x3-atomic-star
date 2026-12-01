import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { collectFieldsInPage, FormPilot, type FieldInfo, type PackData, type ScanReport, type SeenField } from "./fill.ts";

export type FillOptions = {
  data: PackData;
  url: string;
  /** Attach to a Chrome you started with --remote-debugging-port, to use its sign-ins. */
  cdp?: string;
  /** Chrome or Chromium to launch. Default: the installed Google Chrome. */
  browserPath?: string;
  /** Kept between runs so a Google sign-in for Google Forms survives. */
  profileDir: string;
  screensDir: string;
  headless?: boolean;
  timeoutMinutes: number;
  pollMs?: number;
  log: (line: string) => void;
};

export type FillResult = { confirmed: boolean; screenshot?: string; filled: number; reason: "confirmed" | "closed" | "timeout" | "interrupted"; observed: SeenField[] };

export function describe(r: ScanReport): string[] {
  return [
    ...r.filled.map((f) => `  typed   ${f.key.padEnd(12)} ${f.label.slice(0, 90)}`),
    ...r.needsYou.map((f) => `  ${f.required ? "NEEDED" : "yours "}  ${f.kind.padEnd(12)} ${f.label.slice(0, 90)}`),
    ...r.edited.map((l) => `  you changed "${l.slice(0, 80)}"; the filler won't touch it again`),
  ];
}

/**
 * Opens the form and keeps it filled as you move through its pages. Returns when the site shows
 * its confirmation page, when you close the tab, on Ctrl-C, or after the timeout. It never clicks.
 */
export async function fillForm(o: FillOptions): Promise<FillResult> {
  const { chromium } = await import("playwright-core");
  if (!o.cdp && !o.headless && process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
    throw new Error("no display here. Run fill on your desktop (copy the pack and use --pack), or start Chrome with --remote-debugging-port=9222 and pass --cdp http://127.0.0.1:9222");

  const browser = o.cdp ? await chromium.connectOverCDP(o.cdp) : null;
  const context = browser
    ? (browser.contexts()[0] ?? (await browser.newContext()))
    : await chromium.launchPersistentContext(o.profileDir, {
        headless: o.headless ?? false,
        viewport: null,
        ...(o.browserPath ? { executablePath: o.browserPath } : { channel: "chrome" }),
      });
  const page = await context.newPage();
  let stop: FillResult["reason"] | null = null;
  const onSigint = () => (stop = "interrupted");
  process.once("SIGINT", onSigint);
  page.on("close", () => (stop ??= "closed"));

  const pilot = new FormPilot(o.data);
  let filled = 0;
  try {
    await page.goto(o.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    o.log(`Opened ${o.url}. Typing what fits; click Next and Submit yourself.`);
    const deadline = Date.now() + o.timeoutMinutes * 60_000;
    while (!stop) {
      if (Date.now() > deadline) {
        stop = "timeout";
        break;
      }
      const r = await pilot.scan(page).catch(() => ({ filled: [], needsYou: [], edited: [], confirmed: false }) as ScanReport);
      filled += r.filled.length;
      for (const line of describe(r)) o.log(line);
      if (r.confirmed) {
        mkdirSync(o.screensDir, { recursive: true });
        const screenshot = join(o.screensDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${o.data.programId}-confirmation.png`);
        await page.screenshot({ path: screenshot, fullPage: true });
        return { confirmed: true, screenshot, filled, reason: "confirmed", observed: pilot.observed() };
      }
      await page.waitForTimeout(o.pollMs ?? 1500).catch(() => (stop ??= "closed"));
    }
    return { confirmed: false, filled, reason: stop, observed: pilot.observed() };
  } finally {
    process.off("SIGINT", onSigint);
    if (browser) await browser.close().catch(() => {}); // detaches; your Chrome keeps running
    else await context.close().catch(() => {});
  }
}

/**
 * Reads the fields on a form's first page without a screen and without typing anything. Later
 * pages of a multi-page form only show up during a real `fill`, which records them as you go.
 */
export async function readForm(url: string, browserPath?: string, waitMs = 15_000): Promise<SeenField[]> {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true, ...(browserPath ? { executablePath: browserPath } : { channel: "chrome" }) });
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const deadline = Date.now() + waitMs;
    let fields: FieldInfo[] = [];
    // Form builders render after load: wait until fields appear and stop changing.
    let lastCount = -1;
    while (Date.now() < deadline) {
      fields = [];
      for (const frame of page.frames()) fields.push(...(await frame.evaluate(collectFieldsInPage).catch(() => [] as FieldInfo[])));
      if (fields.length && fields.length === lastCount) break;
      lastCount = fields.length;
      await page.waitForTimeout(750);
    }
    return fields.filter((f) => f.label).map((f) => ({ label: f.label, kind: f.kind, required: f.required }));
  } finally {
    await browser.close();
  }
}

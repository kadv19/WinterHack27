/// <reference lib="dom" />

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const baseUrl = "http://127.0.0.1:5199";
const screenshotsDir = path.join(repoRoot, "docs", "screens", "tour");
const ROLE_ORDER = ["shelter", "volunteer", "lead", "admin"] as const;
const ROLE_LABEL: Record<string, string> = {
  shelter: "Shelter",
  volunteer: "Volunteer",
  lead: "Lead",
  admin: "Admin",
};
const EXPECTED_IDLE_MISSING = new Set(["offer-card", "status-steps", "reroute-card", "route-map"]);

interface TourStepInfo {
  role: string;
  path: string;
  ids: string[];
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

let failures = 0;

function check(ok: boolean, message: string): void {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${message}`);
}

function parseTourSteps(file: string): TourStepInfo[] {
  const steps: TourStepInfo[] = [];
  let role = "";
  let current: TourStepInfo | null = null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const roleMatch = line.match(/^  (shelter|volunteer|lead|admin): \[/);
    if (roleMatch) {
      role = roleMatch[1]!;
      current = null;
      continue;
    }
    if (/^  \],?$/.test(line)) {
      role = "";
      current = null;
      continue;
    }
    if (!role) continue;
    const idMatch = line.match(/id: "([^"]+)"/);
    if (idMatch) {
      current = { role, path: `/${role}`, ids: [] };
      steps.push(current);
      continue;
    }
    const pathMatch = line.match(/path: "([^"]+)"/);
    if (pathMatch && current) {
      current.path = pathMatch[1]!;
      continue;
    }
    const targetsMatch = line.match(/targets: \[(.*)\]/);
    if (targetsMatch && current) {
      current.ids = Array.from(targetsMatch[1]!.matchAll(/"([^"]+)"/g), (m) => m[1]!);
    }
  }
  return steps;
}

function resolvePlaywright(): string {
  if (process.env.PLAYWRIGHT_PATH) return process.env.PLAYWRIGHT_PATH;
  const requireFromHere = createRequire(import.meta.url);
  try {
    return requireFromHere.resolve("playwright");
  } catch {
    const extensions = path.join(process.env.HOME ?? "", ".vscode", "extensions");
    if (existsSync(extensions)) {
      for (const name of readdirSync(extensions).sort().reverse()) {
        const candidate = path.join(extensions, name, "node_modules", "playwright");
        if (existsSync(path.join(candidate, "package.json"))) return candidate;
      }
    }
  }
  throw new Error("Playwright not found. Set PLAYWRIGHT_PATH to an installed playwright package.");
}

function findChromium(): string | undefined {
  const cache = path.join(process.env.HOME ?? "", ".cache", "ms-playwright");
  if (!existsSync(cache)) return undefined;
  const candidates: Array<{ rev: number; exe: string }> = [];
  for (const name of readdirSync(cache)) {
    const match = name.match(/^chromium-(\d+)$/);
    if (!match) continue;
    for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
      const exe = path.join(cache, name, sub);
      if (existsSync(exe)) candidates.push({ rev: Number(match[1]), exe });
    }
  }
  candidates.sort((a, b) => b.rev - a.rev);
  return candidates[0]?.exe;
}

function waitForServer(url: string, timeoutMs = 45000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = httpGet(url, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => {
        if (Date.now() - started > timeoutMs) reject(new Error(`Server did not start: ${url}`));
        else setTimeout(attempt, 300);
      });
      req.setTimeout(2000, () => req.destroy());
    };
    attempt();
  });
}

function startServer() {
  const child = spawn(
    "npm",
    ["--prefix", "web", "run", "dev", "--", "--port", "5199", "--strictPort", "--host", "127.0.0.1"],
    {
      cwd: repoRoot,
      env: { ...process.env, VITE_USE_MOCK: "true", BROWSER: "none" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout?.resume();
  child.stderr?.resume();
  return child;
}

async function signIn(page: any, role: string): Promise<void> {
  await page.goto(`${baseUrl}/login`, { waitUntil: "domcontentloaded" });
  await page.locator("fieldset button", { hasText: ROLE_LABEL[role] }).first().click();
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL(new RegExp(`/${role}(\\?|$)`), { timeout: 15000 });
}

function sameBox(a: Box | null, b: Box | null, tolerance = 2): boolean {
  if (!a || !b) return a === b;
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.w - b.w) <= tolerance &&
    Math.abs(a.h - b.h) <= tolerance
  );
}

function insideViewport(box: Box | null, width: number, height: number): boolean {
  if (!box) return false;
  return box.x >= -0.5 && box.y >= -0.5 && box.x + box.w <= width + 0.5 && box.y + box.h <= height + 0.5;
}

async function stepGeometry(
  page: any,
  ids: string[],
): Promise<{ card: Box | null; spot: Box | null; union: Box | null }> {
  return await page.evaluate((targetIds: string[]) => {
    const rects = targetIds
      .map((id) => {
        const el = document.querySelector(`[data-tour="${id}"]`);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
      })
      .filter((r): r is { x: number; y: number; w: number; h: number } => r !== null);
    let union = null;
    if (rects.length > 0) {
      const left = Math.min(...rects.map((r) => r.x));
      const top = Math.min(...rects.map((r) => r.y));
      const right = Math.max(...rects.map((r) => r.x + r.w));
      const bottom = Math.max(...rects.map((r) => r.y + r.h));
      union = { x: left - 8, y: top - 8, w: right - left + 16, h: bottom - top + 16 };
    }
    const cardRect = document.querySelector(".br-tour-card")?.getBoundingClientRect() ?? null;
    const spotRect = document.querySelector(".br-tour-spot")?.getBoundingClientRect() ?? null;
    return {
      card: cardRect ? { x: cardRect.x, y: cardRect.y, w: cardRect.width, h: cardRect.height } : null,
      spot: spotRect ? { x: spotRect.x, y: spotRect.y, w: spotRect.width, h: spotRect.height } : null,
      union,
    };
  }, ids);
}

async function checkTourIds(browser: any, steps: TourStepInfo[]): Promise<void> {
  console.log("\n== data-tour ids (idle screens) ==");
  for (const role of ROLE_ORDER) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await signIn(page, role);
    const roleSteps = steps.filter((step) => step.role === role);
    const paths = Array.from(new Set(roleSteps.map((step) => step.path)));
    for (const route of paths) {
      await page.goto(baseUrl + route, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1500);
      const ids = Array.from(
        new Set(roleSteps.filter((step) => step.path === route).flatMap((step) => step.ids)),
      );
      for (const id of ids) {
        const state = await page.evaluate((tourId: string) => {
          const el = document.querySelector(`[data-tour="${tourId}"]`);
          if (!el) return { exists: false, visible: false };
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const visible =
            rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
          return { exists: true, visible };
        }, id);
        const ok = state.exists && state.visible;
        const allowedMissing = EXPECTED_IDLE_MISSING.has(id);
        console.log(
          `${ok ? "FOUND  " : allowedMissing ? "ABSENT " : "MISSING"} [${role}] ${route} ${id} exists=${state.exists} visible=${state.visible}`,
        );
        if (!ok && !allowedMissing) failures += 1;
      }
    }
    await context.close();
  }
}

async function captureTour(browser: any, viewport: { width: number; height: number }, role: string, steps: TourStepInfo[]): Promise<void> {
  const context = await browser.newContext({ viewport });
  await context.addInitScript((key: string) => {
    try {
      localStorage.setItem(key, "1");
    } catch {
      // ignore
    }
  }, `br_tour_seen_${role}`);
  const page = await context.newPage();
  await signIn(page, role);
  await page.goto(`${baseUrl}/${role}`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="tour-button"]').click();

  const roleSteps = steps.filter((step) => step.role === role);
  const total = roleSteps.length;
  for (let i = 0; i < total; i += 1) {
    const label = `Step ${i + 1} of ${total}`;
    await page.locator(".br-tour-eyebrow", { hasText: label }).waitFor({ timeout: 10000 });
    await page.waitForTimeout(1300);
    const geometry = await stepGeometry(page, roleSteps[i]!.ids);
    const tag = `[${role} ${viewport.width}x${viewport.height} step ${i + 1}/${total}]`;
    check(insideViewport(geometry.card, viewport.width, viewport.height), `${tag} card fully inside viewport`);
    if (geometry.card && geometry.spot) {
      const overlapX = Math.max(
        0,
        Math.min(geometry.card.x + geometry.card.w, geometry.spot.x + geometry.spot.w) -
          Math.max(geometry.card.x, geometry.spot.x),
      );
      const overlapY = Math.max(
        0,
        Math.min(geometry.card.y + geometry.card.h, geometry.spot.y + geometry.spot.h) -
          Math.max(geometry.card.y, geometry.spot.y),
      );
      const covered = (overlapX * overlapY) / Math.max(1, geometry.spot.w * geometry.spot.h);
      check(covered <= 0.6, `${tag} card leaves the highlighted target visible (${Math.round(covered * 100)}% covered)`);
    }
    check(sameBox(geometry.spot, geometry.union), `${tag} spotlight matches the target area`);
    const file = path.join(
      screenshotsDir,
      `tour-${role}-${viewport.width}x${viewport.height}-${String(i + 1).padStart(2, "0")}.png`,
    );
    await page.screenshot({ path: file });
    if (i < total - 1) {
      await page.locator(".br-tour-btn--primary").click();
    } else {
      await page.locator(".br-tour-btn--primary").click();
      await page.locator(".br-tour-card").waitFor({ state: "detached", timeout: 5000 });
    }
  }
  await context.close();
}

async function checkBehavior(browser: any, role: string): Promise<void> {
  const key = `br_tour_seen_${role}`;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await signIn(page, role);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 1, `[${role}] layout has no horizontal overflow at 390px (${overflow}px)`);

  await page.locator(".br-tour-card").waitFor({ timeout: 6000 });
  const seenValue = await page.evaluate((k: string) => localStorage.getItem(k), key);
  check(seenValue === "1", `[${role}] first visit auto-starts and sets ${key}=1`);

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1600);
  check((await page.locator(".br-tour-card").count()) === 0, `[${role}] reload does not repeat the tour`);

  await page.locator('[data-testid="tour-button"]').click();
  await page.locator(".br-tour-card").waitFor({ timeout: 4000 });
  check(true, `[${role}] Tour button replays the tour`);

  await page.keyboard.press("Escape");
  await page.locator(".br-tour-card").waitFor({ state: "detached", timeout: 4000 });
  check(true, `[${role}] Escape closes the tour`);

  await page.locator('[data-testid="tour-button"]').click();
  await page.locator(".br-tour-card").waitFor({ timeout: 4000 });
  await page.getByRole("button", { name: "Skip tour" }).click();
  await page.locator(".br-tour-card").waitFor({ state: "detached", timeout: 4000 });
  check(true, `[${role}] Skip closes the tour`);

  await page.evaluate((k: string) => localStorage.removeItem(k), key);
  await page.goto(`${baseUrl}/${role}?tour=off`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1600);
  check((await page.locator(".br-tour-card").count()) === 0, `[${role}] ?tour=off disables auto-start`);

  await context.close();
}

async function main(): Promise<void> {
  const steps = parseTourSteps(path.join(repoRoot, "web/src/tour/tours.ts"));
  const requireFromHere = createRequire(import.meta.url);
  const { chromium } = requireFromHere(resolvePlaywright()) as { chromium: any };
  const executablePath = findChromium();

  mkdirSync(screenshotsDir, { recursive: true });
  const server = startServer();
  let browser: any;
  try {
    await waitForServer(baseUrl);
    browser = await chromium.launch({ headless: true, executablePath });

    await checkTourIds(browser, steps);

    console.log("\n== tour walkthrough screenshots ==");
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1280, height: 800 },
    ]) {
      for (const role of ROLE_ORDER) await captureTour(browser, viewport, role, steps);
    }

    console.log("\n== auto-start and controls ==");
    for (const role of ROLE_ORDER) await checkBehavior(browser, role);
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }

  console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exitCode = failures === 0 ? 0 : 1;
}

void main();

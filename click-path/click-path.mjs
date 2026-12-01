#!/usr/bin/env node
// click-path: proves a feature can be reached by clicking from the start page, at desktop and phone size, with screenshots.
// Usage: click-path <spec.json> [--out DIR] [--allow-risky]   exit 0 = passed at both sizes, 1 = failed, 2 = bad spec.
// Spec "basicAuthFile":"~/.config/x-login.txt" (600, user=/password= lines): HTTP basic auth for the start origin; the password never lands in results.
// Spec: {"name":"x","start":"https://…/","steps":[{"click":"text=Practice"},{"expect":"text=Rewrite"},{"click":"#menu","only":"phone"}]}
// Optional: spec "desktop":[1366,768] overrides the desktop viewport; an expect step with "bottom":"viewport" also measures the
// element (unscrolled) and fails unless its bottom edge is within 1px of the viewport's bottom ("bottom":"within": the whole element sits inside the first, unscrolled viewport); the numbers land in result.json (measures).
// {"print":"A4","maxPages":1}: prints the page with Chrome's own print engine (print media, page.pdf) into the run folder,
// screenshots the print-media view and fails if the PDF has more than maxPages pages (pages land in measures).
// A step may also be {"hover":sel} or {"focus":sel}: real mouse hover / element focus, then a screenshot of that state.
// {"type":"text","into":sel}: real click into the field, then real typing of the text (no value injection).
// {"gesture":"pinch-out|pinch-in|twist-cw|twist-ccw|pan|pan-up|pan-down|tap|longpress","on":sel}: real touch input through Chrome's own
// touch pipeline (CDP Input.dispatchTouchEvent, two fingers for pinch/twist), centred on the element. Needs a touch profile:
// on desktop it is skipped and listed in the run's "skipped".
// {"expectPopup":"url prefix"}: a new tab/window was opened with a URL starting with this; the tab is closed as soon as it
// appears (only its first page request can reach the external site; run field "popups"). {"expectClipboard":"text"}: the clipboard holds exactly this text.
// {"expectDownload":"name"}: a download whose suggested file name contains this started (run field "downloads").
// Spec "stubShare":["phone"]: at those sizes navigator.share/canShare are replaced by a recorder that accepts files and resolves
// (no share sheet exists in headless Chrome); what the page shared lands in the run field "shared". Clicks stay real.
// Selectors are Playwright selectors (text=, role=, css). The start URL is the only navigation; there is deliberately no goto step.
// {"capture":"label","scrollTo":sel,"wait":ms} + spec "redact" {...}: privacy-cleaned screenshot, see redact.mjs.
// Uses its own throwaway headless Chrome: no shared Chrome, no logins. Clicks are real (no force), so hidden or covered controls fail.
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { cleanInPage, pageArgs } from "./redact.mjs";

const SIZES = [
  { size: "desktop", viewport: { width: 1366, height: 850 } },
  { size: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
];
const RISKY = /\b(send|delete|remove|buy|pay|order|post|publish|submit|sign ?up|log ?out|löschen|kaufen|bestellen|senden|absenden|veröffentlichen)\b/i;
const STEP_KEYS = new Set(["expectPopup", "expectClipboard", "expectDownload", "click", "expect", "hover", "focus", "gesture", "on", "only", "risky", "bottom", "note", "print", "maxPages", "type", "into", "capture", "scrollTo", "wait"]); // note: free text, ignored
const GESTURES = new Set(["pinch-out", "pinch-in", "twist-cw", "twist-ccw", "pan", "pan-up", "pan-down", "tap", "longpress"]);

/** Finger positions per frame for a gesture around centre [x, y]: an array of frames, each an array of [x, y] per finger. */
export function gestureFrames(g, [x, y], n = 12) {
  const f = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (g === "pinch-out" || g === "pinch-in") { const r = g === "pinch-out" ? 40 + 80 * t : 120 - 80 * t; f.push([[x - r, y], [x + r, y]]); }
    else if (g === "twist-cw" || g === "twist-ccw") { const a = (g === "twist-cw" ? 1 : -1) * t * Math.PI / 2, r = 70; f.push([[x - r * Math.cos(a), y - r * Math.sin(a)], [x + r * Math.cos(a), y + r * Math.sin(a)]]); }
    else if (g === "pan") f.push([[x - 60 + 120 * t, y]]);
    else if (g === "pan-up") f.push([[x, y + 60 - 120 * t]]);
    else if (g === "pan-down") f.push([[x, y + 200 * t]]);
    else f.push([[x, y]]);
  }
  return g === "tap" || g === "longpress" ? [f[0]] : f;
}

async function gesture(page, cdp, g, loc) {
  const b = await loc.boundingBox(); if (!b) throw new Error("gesture target has no box");
  const frames = gestureFrames(g, [b.x + b.width / 2, b.y + b.height / 2]);
  const pts = (fr) => fr.map(([px, py], id) => ({ x: Math.round(px), y: Math.round(py), id, radiusX: 8, radiusY: 8, force: 1 }));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pts(frames[0]) });
  if (g === "longpress") await page.waitForTimeout(800); else if (g === "tap") await page.waitForTimeout(60);
  for (const fr of frames.slice(1)) { await page.waitForTimeout(16); await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pts(fr) }); }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(500); // let the page ease its camera before the screenshot
}

function validate(spec) {
  if (!spec || typeof spec.start !== "string" || !/^https?:\/\//.test(spec.start)) throw new Error("spec needs a start http(s) URL");
  if (typeof spec.name !== "string" || !/^[\w.-]{1,60}$/.test(spec.name)) throw new Error("spec needs a simple name");
  if (!Array.isArray(spec.steps)) throw new Error("spec needs steps");
  for (const s of spec.steps) {
    const bad = Object.keys(s).find((k) => !STEP_KEYS.has(k));
    if (bad) throw new Error(`unknown step key: ${bad}`);
    if ([s.click, s.expect, s.hover, s.focus, s.gesture, s.print, s.type, s.expectPopup, s.expectClipboard, s.expectDownload, s.capture].filter((x) => typeof x === "string" && x).length !== 1) throw new Error("a step needs exactly one of click, expect, hover, focus, gesture, type, print, expectPopup, expectClipboard, expectDownload or capture");
    if (s.capture && !/^[\w-]{1,40}$/.test(s.capture)) throw new Error("capture needs a simple label");
    if (s.type && (typeof s.type !== "string" || typeof s.into !== "string")) throw new Error('a type step needs "type" text and an "into" selector');
    if (s.gesture && (!GESTURES.has(s.gesture) || typeof s.on !== "string")) throw new Error(`unknown gesture or no "on": ${s.gesture}`);
  }
}

// Spec "basicAuthFile":"/path" (mode 600, lines user=… and password=…): HTTP basic auth for the start origin only. The password
// stays in that file: it is never written to the spec, result.json or logs.
function readBasicAuth(file, origin) {
  const kv = Object.fromEntries(readFileSync(file.replace(/^~(?=\/)/, homedir()), "utf8").split("\n").map((l) => l.split(/=(.*)/s).slice(0, 2)).filter((x) => x.length === 2));
  if (!kv.user || !kv.password) throw new Error("basicAuthFile needs user= and password= lines");
  return { username: kv.user, password: kv.password, origin, send: "always" };
}

async function walk(browser, spec, profile, opts, dir) {
  const { size, ...ctx } = profile;
  const origin = new URL(spec.start).origin;
  const context = await browser.newContext({ ...ctx, acceptDownloads: true, ...(spec.basicAuthFile ? { httpCredentials: readBasicAuth(spec.basicAuthFile, origin) } : {}) });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin }).catch(() => {});
  const shared = [];
  if ((spec.stubShare || []).includes(size)) {
    await context.exposeFunction("__clickPathShare", (d) => { shared.push(d); });
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "canShare", { configurable: true, value: (d) => !!(d && (d.files ? d.files.length : d.text || d.url)) });
      Object.defineProperty(navigator, "share", { configurable: true, value: async (d) => { await window.__clickPathShare({ files: [...(d.files || [])].map((f) => f.name), text: d.text || "" }); } });
    });
  }
  const page = await context.newPage();
  const popups = [], downloads = [];
  // Other tabs (window.open): their routed requests are aborted. Playwright does not route a popup's first navigation, so
  // its URL is recorded when the tab appears and the tab is closed at once (nothing is clicked there).
  await context.route("**/*", (route) => {
    let pg = null; try { pg = route.request().frame().page(); } catch (_) {}
    if (pg && pg !== page) return route.abort();
    return route.continue();
  });
  // The first top-level request of another tab is the URL the page opened (before any redirect, e.g. to a login).
  // (Playwright gives a popup's first request no frame yet, so "no frame + navigation" means a new tab.)
  context.on("request", (q) => {
    let f = null; try { f = q.frame(); } catch (_) {}
    const nav = (() => { try { return q.isNavigationRequest(); } catch (_) { return false; } })();
    const other = f ? !f.parentFrame() && f.page() !== page : true;
    if (nav && other && !q.redirectedFrom() && !popups.includes(q.url())) popups.push(q.url());
  });
  context.on("page", (p) => { if (p !== page) p.close().catch(() => {}); });
  page.on("download", (d) => downloads.push(d.suggestedFilename()));
  const waitFor = async (fn) => { const t = Date.now() + opts.timeoutMs; while (Date.now() < t) { if (await fn()) return true; await page.waitForTimeout(100); } return false; };
  const shots = [], pageErrors = [], consoleErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e.message).slice(0, 200)));
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(String(m.text()).slice(0, 200)); });
  const shot = async (label) => { const f = join(dir, `${size}-${String(shots.length).padStart(2, "0")}-${label}.png`); await page.screenshot({ path: f }); shots.push(f); };
  const measures = [], skipped = [];
  const res = { size, ok: false, popups, downloads, shared, screenshots: shots, pageErrors, consoleErrors, measures, skipped, error: null, steps: spec.steps.length };
  let at = "start";
  try {
    const r = await page.goto(spec.start, { waitUntil: "load", timeout: opts.timeoutMs * 4 });
    if (r && r.status() >= 400) throw new Error(`start page returned HTTP ${r.status()}`);
    await shot("start");
    let n = 0;
    for (const s of spec.steps) {
      n++; at = `step ${n}`;
      if (s.only && s.only !== size) continue;
      if (s.print) {
        const f = join(dir, `${size}-${String(shots.length).padStart(2, "0")}-print.pdf`);
        const buf = await page.pdf({ path: f, format: s.print, preferCSSPageSize: true, printBackground: true });
        const pages = (buf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || []).length;
        measures.push({ print: s.print, pdf: f, pages });
        await page.emulateMedia({ media: "print" }); await shot("print-media"); await page.emulateMedia({ media: null });
        if (s.maxPages && pages > s.maxPages) throw new Error(`print has ${pages} pages, at most ${s.maxPages} allowed`);
        continue;
      }
      if (s.expectPopup) {
        if (!(await waitFor(() => popups.some((u) => u.startsWith(s.expectPopup))))) throw new Error(`no new tab opened with ${s.expectPopup} (opened: ${JSON.stringify(popups)})`);
        continue;
      }
      if (s.expectDownload) {
        if (!(await waitFor(() => downloads.some((f) => f.includes(s.expectDownload))))) throw new Error(`no download named like ${s.expectDownload} (got: ${JSON.stringify(downloads)})`);
        continue;
      }
      if (s.expectClipboard) {
        let got = "";
        const ok = await waitFor(async () => (got = await page.evaluate(() => navigator.clipboard.readText()).catch((e) => "ERR " + e.message)) === s.expectClipboard);
        if (!ok) throw new Error(`clipboard holds ${JSON.stringify(got.slice(0, 120))}, expected ${JSON.stringify(s.expectClipboard.slice(0, 120))}`);
        continue;
      }
      if (s.capture) {
        // Privacy capture (redact.mjs): optional scroll, then the untouched shot (<label>-orig.png, keep private),
        // DOM cleaning and the cleaned shot (<label>.png). Unsafe (residual hits) fails the step.
        if (s.scrollTo) { const el = page.locator(s.scrollTo).first(); await el.waitFor({ state: "visible", timeout: opts.timeoutMs }); await el.evaluate((e) => { e.scrollIntoView({ block: "start" }); window.scrollBy(0, -12); }); }
        await page.waitForTimeout(s.wait ?? 600);
        const base = join(dir, `${size}-${s.capture}`);
        await page.screenshot({ path: `${base}-orig.png` });
        const rep = await page.evaluate(cleanInPage, pageArgs(spec.redact));
        await page.waitForTimeout(200);
        await page.screenshot({ path: `${base}.png` }); shots.push(`${base}.png`);
        measures.push({ capture: s.capture, orig: `${base}-orig.png`, clean: `${base}.png`, ...rep, safe: rep.residual.length === 0 });
        if (rep.residual.length) throw new Error(`capture ${s.capture}: still readable after cleaning: ${rep.residual.map((r) => `${r.count}x ${r.kind}`).join(", ")}`);
        continue;
      }
      if (s.gesture && !ctx.hasTouch) { skipped.push(`step ${n}: gesture needs touch`); continue; }
      const loc = page.locator(s.click ?? s.expect ?? s.hover ?? s.focus ?? s.on ?? s.into).first();
      await loc.waitFor({ state: "visible", timeout: opts.timeoutMs });
      if (s.gesture) { await gesture(page, await (page._cdp ??= context.newCDPSession(page)), s.gesture, loc); await shot(s.gesture); continue; }
      if (s.click) {
        const own = (await loc.innerText().catch(() => "")) || (await loc.getAttribute("aria-label").catch(() => "")) || (await loc.inputValue().catch(() => "")) || "";
        if (RISKY.test(own) && !(s.risky && opts.allowRisky)) throw new Error(`risky click refused: "${own.slice(0, 60)}"`);
        await loc.click({ timeout: opts.timeoutMs });
        await page.waitForLoadState("load", { timeout: opts.timeoutMs }).catch(() => {});
      }
      if (s.type) {
        await loc.click({ timeout: opts.timeoutMs });
        await page.keyboard.type(s.type, { delay: 20 });
      }
      if (s.hover || s.focus) {
        await (s.hover ? loc.hover({ timeout: opts.timeoutMs }) : loc.focus({ timeout: opts.timeoutMs }));
        await page.waitForTimeout(400); // let CSS transitions finish before the screenshot
      }
      if (s.expect && (s.bottom === "viewport" || s.bottom === "within")) {
        const m = await loc.evaluate((el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, height: Math.round(r.height * 10) / 10, viewportHeight: window.innerHeight, scrollY: window.scrollY, docOverflowX: document.documentElement.scrollWidth - window.innerWidth }; });
        measures.push({ selector: s.expect, ...m });
        if (s.bottom === "within" && (m.scrollY !== 0 || m.top < 0 || m.bottom > m.viewportHeight)) { await shot("expect"); throw new Error(`not within the first viewport: top ${m.top}, bottom ${m.bottom}px, viewport ${m.viewportHeight}px, scrollY ${m.scrollY}`); }
        if (s.bottom === "viewport" && Math.abs(m.bottom - m.viewportHeight) > 1) { await shot("expect"); throw new Error(`bottom edge at ${m.bottom}px, viewport is ${m.viewportHeight}px high (top ${m.top})`); }
      }
      await shot(s.click ? "click" : s.hover ? "hover" : s.focus ? "focus" : s.type ? "type" : "expect");
    }
    res.ok = true; res.finalUrl = page.url();
  } catch (e) {
    res.error = `${at}: ${String(e.message).split("\n")[0].slice(0, 300)}`;
    res.finalUrl = page.url();
    await shot("failed").catch(() => {});
  }
  await context.close();
  return res;
}

export async function runSpec(spec, { outDir = process.env.CLICK_PATH_OUT || join(homedir(), "click-path-runs"), timeoutMs = 10_000, allowRisky = false } = {}) {
  validate(spec);
  const dir = join(outDir, spec.name, new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CLICK_PATH_CHROME || "/usr/bin/google-chrome", headless: true });
  const runs = [];
  const sizes = SIZES.map((p) => (p.size === "desktop" && Array.isArray(spec.desktop) ? { ...p, viewport: { width: spec.desktop[0], height: spec.desktop[1] } } : p));
  try { for (const p of sizes) runs.push(await walk(browser, spec, p, { timeoutMs, allowRisky }, dir)); }
  finally { await browser.close(); }
  const result = { name: spec.name, start: spec.start, ok: runs.every((r) => r.ok), checked: "UI click path", at: new Date().toISOString(), dir, runs };
  writeFileSync(join(dir, "result.json"), JSON.stringify(result, null, 1));
  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = process.argv.slice(2), i = a.indexOf("--out");
  const opts = { allowRisky: a.includes("--allow-risky"), ...(i >= 0 ? { outDir: a[i + 1] } : {}) };
  const file = a.find((x, j) => !x.startsWith("--") && (i < 0 || j !== i + 1));
  try {
    const r = await runSpec(JSON.parse(readFileSync(file, "utf8")), opts);
    for (const x of r.runs) console.log(`${x.ok ? "PASS" : "FAIL"} ${x.size} ${x.ok ? x.finalUrl : x.error}${x.measures.length ? " " + JSON.stringify(x.measures) : ""}${x.skipped?.length ? " skipped=" + x.skipped.length : ""} pageErrors=${x.pageErrors.length} consoleErrors=${x.consoleErrors.length}${x.consoleErrors.length ? " " + JSON.stringify(x.consoleErrors.slice(0, 3)) : ""}`);
    console.log(`screenshots: ${r.dir}`);
    process.exit(r.ok ? 0 : 1);
  } catch (e) { console.error(`click-path: ${e.message}`); process.exit(2); }
}

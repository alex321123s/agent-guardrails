// redact.mjs: privacy cleaning for click-path "capture" steps.
// A capture step saves the untouched screenshot as <label>-orig.png (keep the run folder private), cleans the live DOM
// and saves <label>.png. Cleaning: built-in patterns (e-mail, phone, tailnet host/IP, non-public URL, token/key, home path)
// plus spec "redact": {"names":[…] | "namesFile":"~/x.txt", "blocks":[{"sel":"css","why":"Beitragstext"}],
// "bars":[{"sel":"css","why":"Name"}], "allowHosts":["example.com"]}.
// Text matches become solid bars (same width, nothing to un-blur). Blocks get every letter/digit replaced by random ones
// and are blurred (looks like text, carries none). Images and iframes inside blocks are blurred hard.
// After cleaning, a residual scan reads the visible text and form values again; any hit = capture not safe (listed by
// kind only, never the text). Report entries name kinds and counts, never the private text.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

export const PATTERNS = [
  ["E-Mail-Adresse", "[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+"],
  ["Tailnet-Adresse", "[\\w-]+\\.tail[0-9a-f]+\\.ts\\.net(?::\\d+)?\\S*|\\b100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d{1,3}\\.\\d{1,3}\\b"],
  ["URL", "\\bhttps?://[^\\s\"'<>)]+|\\b(?:localhost|127\\.0\\.0\\.1):\\d+\\S*"],
  ["Telefonnummer", "(?:\\+|\\b00)\\d[\\d ()/-]{7,}\\d|\\b0\\d{2,5}[ /-]?\\d{3,}[ -]?\\d{2,}\\b"],
  ["Token/Schlüssel", "\\b(?:sk|pk|ghp|gho|xox[abp]|eyJ)[\\w-]{12,}|\\b[A-Fa-f0-9]{24,}\\b|\\b(?=[\\w-]*\\d)(?=[\\w-]*[A-Za-z])[\\w-]{32,}\\b"],
  ["Dateipfad", "(?:/home/|/mnt/data/|~/)[^\\s\"'<>]*"],
];

export function loadNames(r = {}) {
  const list = [...(r.names || [])];
  if (r.namesFile) list.push(...readFileSync(r.namesFile.replace(/^~(?=\/)/, homedir()), "utf8").split("\n"));
  return [...new Set(list.map((s) => s.trim()).filter((s) => s.length >= 3 && !s.startsWith("#")))];
}

/** Node-side copy of the matcher (tests): which [kind, text] hits does a string carry? */
export function findHits(text, { names = [], allowHosts = [] } = {}) {
  const hits = [];
  for (const [kind, src] of rules(names)) for (const m of text.matchAll(new RegExp(src, "gi"))) if (!allowed(kind, m[0], allowHosts)) hits.push([kind, m[0]]);
  return hits;
}
function rules(names) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return names.length ? [...PATTERNS, ["Name", `\\b(?:${names.map(esc).sort((a, b) => b.length - a.length).join("|")})\\b`]] : PATTERNS;
}
function allowed(kind, s, allowHosts) {
  if (kind !== "URL") return false;
  try { const h = new URL(s.startsWith("http") ? s : `http://${s}`).hostname; return allowHosts.some((a) => h === a || h.endsWith(`.${a}`)); } catch { return false; }
}

/** Runs in the page: clean the DOM, return {done:[{why,count}], residual:[{kind,count}]}. */
export function cleanInPage({ rules, blocks, bars, allowHosts }) {
  const done = new Map();
  const note = (why, n = 1) => done.set(why, (done.get(why) || 0) + n);
  const okHost = (kind, s) => { if (kind !== "URL") return false; try { const h = new URL(s.startsWith("http") ? s : `http://${s}`).hostname; return allowHosts.some((a) => h === a || h.endsWith(`.${a}`)); } catch { return false; } };
  const LET = "aeonrsitlcmhudgbfkpwz", DIG = "0123456789";
  const scramble = (s) => s.replace(/\p{Lu}/gu, () => LET[Math.random() * LET.length | 0].toUpperCase()).replace(/\p{Ll}/gu, () => LET[Math.random() * LET.length | 0]).replace(/\d/g, () => DIG[Math.random() * 10 | 0]);
  const scrambleEl = (el) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t; (t = w.nextNode());) t.nodeValue = scramble(t.nodeValue);
    for (const f of el.matches("input,textarea") ? [el] : el.querySelectorAll("input,textarea")) { f.value = scramble(f.value); f.placeholder = scramble(f.placeholder || ""); }
    for (const a of [el, ...el.querySelectorAll("[title],[aria-label],[alt]")]) for (const k of ["title", "aria-label", "alt"]) if (a.getAttribute?.(k)) a.setAttribute(k, "");
  };
  const mark = (el, how, why) => { el.dataset.cpRedacted = how; el.dataset.cpWhy = why; };
  for (const b of blocks) for (const el of document.querySelectorAll(b.sel)) {
    if (el.closest("[data-cp-redacted]")) continue;
    scrambleEl(el); el.style.filter = "blur(4px)"; mark(el, "block", b.why); note(b.why);
    for (const m of el.querySelectorAll("img,video,canvas,iframe,svg image")) m.style.filter = "blur(16px)";
  }
  for (const b of bars) for (const el of document.querySelectorAll(b.sel)) {
    if (el.closest("[data-cp-redacted]")) continue;
    scrambleEl(el); Object.assign(el.style, { background: "#8a8a8a", color: "transparent", borderRadius: "3px", textShadow: "none" }); mark(el, "bar", b.why); note(b.why);
    for (const m of el.querySelectorAll("img,svg")) m.style.visibility = "hidden";
  }
  for (const f of document.querySelectorAll("iframe")) if (!f.closest("[data-cp-redacted]")) { f.style.filter = "blur(16px)"; mark(f, "block", "Eingebettete Seite (iframe)"); note("Eingebettete Seite (iframe)"); }
  const skip = (n) => !n.parentElement || n.parentElement.closest("script,style,noscript,template,[data-cp-redacted]");
  const texts = () => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const out = []; for (let t; (t = w.nextNode());) if (!skip(t) && t.nodeValue.trim()) out.push(t); return out; };
  for (const t of texts()) {
    const s = t.nodeValue, spans = [];
    for (const [kind, src] of rules) for (const m of s.matchAll(new RegExp(src, "giu"))) if (m[0] && !okHost(kind, m[0])) spans.push([m.index, m.index + m[0].length, kind]);
    if (!spans.length) continue;
    spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const merged = [];
    for (const sp of spans) { const l = merged[merged.length - 1]; if (l && sp[0] < l[1]) l[1] = Math.max(l[1], sp[1]); else merged.push([...sp]); }
    const frag = document.createDocumentFragment(); let at = 0;
    for (const [a, b, kind] of merged) {
      frag.append(s.slice(at, a));
      const bar = document.createElement("span");
      bar.textContent = scramble(s.slice(a, b)); mark(bar, "bar", kind);
      Object.assign(bar.style, { background: "#8a8a8a", color: "transparent", borderRadius: "3px", textShadow: "none" });
      frag.append(bar); note(kind); at = b;
    }
    frag.append(s.slice(at)); t.replaceWith(frag);
  }
  for (const f of document.querySelectorAll("input,textarea")) {
    if (f.closest("[data-cp-redacted]") || !f.value) continue;
    if (rules.some(([kind, src]) => [...f.value.matchAll(new RegExp(src, "giu"))].some((m) => !okHost(kind, m[0])))) { f.value = scramble(f.value); f.style.filter = "blur(4px)"; mark(f, "block", "Formularfeld"); note("Formularfeld"); }
  }
  // Residual scan: everything still readable (visible text, form values, link targets shown as text).
  const residual = new Map();
  const scan = (s) => { for (const [kind, src] of rules) for (const m of s.matchAll(new RegExp(src, "giu"))) if (!okHost(kind, m[0])) residual.set(kind, (residual.get(kind) || 0) + 1); };
  for (const t of texts()) scan(t.nodeValue);
  for (const f of document.querySelectorAll("input,textarea")) if (!f.closest("[data-cp-redacted]")) scan(f.value || "");
  // What is actually in the picture: redacted elements that are rendered and intersect the viewport.
  const inView = new Map();
  for (const el of document.querySelectorAll("[data-cp-redacted]")) {
    const r = el.getBoundingClientRect();
    if (r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth) inView.set(el.dataset.cpWhy, (inView.get(el.dataset.cpWhy) || 0) + 1);
  }
  return { inView: [...inView].map(([why, count]) => ({ why, count })), done: [...done].map(([why, count]) => ({ why, count })), residual: [...residual].map(([kind, count]) => ({ kind, count })) };
}

export function pageArgs(r = {}) {
  return { rules: rules(loadNames(r)), blocks: r.blocks || [], bars: r.bars || [], allowHosts: r.allowHosts || [] };
}

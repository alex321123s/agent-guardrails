// node --test click-path.test.mjs  (real headless Chrome against a local fixture site)
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSpec } from "./click-path.mjs";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
const cli = (...a) => new Promise((d) => execFile(process.execPath, ["click-path.mjs", ...a], { cwd: import.meta.dirname }, (e, so, se) => d({ code: e ? e.code : 0, out: so + se })));

const PAGE = (body) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><style>@media(max-width:600px){.desk{display:none}}</style><title>t</title>${body}`;
const pages = {
  "/": PAGE(`<a href="/feature">Practice</a> <a class=desk href="/feature">Deskonly</a> <button id=del>Delete account</button>
    <div style="position:relative;margin-top:80px"><a id=cov href="/feature">Covered</a><div style="position:absolute;inset:-20px;background:#000"></div></div>`),
  "/feature": PAGE(`<h1>Rewrite</h1>`),
  // new-tab / clipboard / download fixture: one click opens an external tab, copies text, downloads a file
  "/pop": PAGE(`<button id=go>Go</button><p id=done></p><script>
    document.getElementById("go").onclick = () => {
      const ta = document.createElement("textarea"); ta.value = "Hallo #Example\\nZeile 2"; document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove();
      const a = document.createElement("a"); a.href = "/file.txt"; a.download = "example-x-1.png"; document.body.append(a); a.click();
      window.open("https://bsky.app/intent/compose?text=Hallo%20%23Example", "_blank"); document.getElementById("done").textContent = "ok"; };
  </script>`),
  "/file.txt": "FILE",
  "/priv": PAGE(`<h1>Liste</h1><p>Kontakt a.b@example.org, Tel. +49 170 1234567, von Erika Muster</p><div class=msg>Geheime Nachricht an dich</div><p>Ordentlich</p>`),
  "/popredir": PAGE(`<button id=go>Go</button><script>document.getElementById("go").onclick = () => window.open("/redir?text=a%20b", "_blank");</script>`),
  // share fixture: uses navigator.share only when files can be shared
  "/share": PAGE(`<button id=sh>Teilen</button><p id=log>none</p><script>
    document.getElementById("sh").onclick = async () => { const f = new File(["x"], "a.png", { type: "image/png" });
      if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], text: "T" }); document.getElementById("log").textContent = "shared"; }
      else document.getElementById("log").textContent = "fallback"; };
  </script>`),
  // gesture fixture: logs what the browser really delivered (pointer events by type, max touches at once, page zoom untouched)
  "/touch": PAGE(`<div id=pad style="touch-action:none;width:300px;height:300px;background:#ccc"></div><p id=log>none</p><script>
    const pad = document.getElementById("pad"), log = document.getElementById("log"), down = new Map(); let max = 0, kinds = new Set(), moves = 0, start = null, last = null, t0 = 0;
    pad.addEventListener("pointerdown", (e) => { down.set(e.pointerId, [e.clientX, e.clientY]); max = Math.max(max, down.size); kinds.add(e.pointerType); t0 = performance.now(); if (down.size === 2) start = [...down.values()]; });
    pad.addEventListener("pointermove", (e) => { if (!down.has(e.pointerId)) return; down.set(e.pointerId, [e.clientX, e.clientY]); moves++; if (down.size === 2) last = [...down.values()]; });
    pad.addEventListener("pointerup", (e) => { down.delete(e.pointerId); if (down.size) return;
      const d = (p) => p ? Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) : 0, a = (p) => p ? Math.atan2(p[1][1] - p[0][1], p[1][0] - p[0][0]) * 180 / Math.PI : 0;
      const g = max < 2 ? (moves > 3 ? "pan" : performance.now() - t0 > 450 ? "longpress" : "tap") : Math.abs(a(last) - a(start)) > 30 ? "twist" : d(last) > d(start) ? "pinch-out" : "pinch-in";
      log.textContent = g + " " + [...kinds].join(",") + " " + max; moves = 0; max = 0; kinds = new Set(); start = last = null; });
  </script>`),
};
let srv, base, out;
before(async () => {
  srv = http.createServer((q, r) => { if (q.url.startsWith("/redir")) { r.writeHead(302, { location: "/feature" }); return r.end(); } if (q.url === "/boom") { r.writeHead(500); return r.end("x"); } const p = pages[q.url]; r.writeHead(p ? 200 : 404, { "content-type": "text/html" }); r.end(p ?? "nope"); });
  await new Promise((d) => srv.listen(0, "127.0.0.1", d));
  base = `http://127.0.0.1:${srv.address().port}`;
  out = mkdtempSync(join(tmpdir(), "cp-"));
});
after(() => srv.close());
const go = (steps, extra = {}) => runSpec({ name: "t", start: `${base}/`, steps, ...extra }, { outDir: out, timeoutMs: 2500 });

test("feature reached by clicking passes at both sizes, screenshots saved", async () => {
  const r = await go([{ click: "text=Practice" }, { expect: "text=Rewrite" }]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.runs.map((x) => x.size), ["desktop", "phone"]);
  for (const x of r.runs) { assert.ok(x.screenshots.length >= 3); for (const s of x.screenshots) assert.ok(existsSync(s), s); }
  assert.ok(existsSync(join(r.dir, "result.json")));
});
test("the incident: the page exists but nothing links to it", async () => {
  const r = await go([{ click: "text=Nonexistent feature" }, { expect: "text=Rewrite" }]);
  assert.equal(r.ok, false); assert.match(r.runs[0].error, /step 1/);
  assert.ok(r.runs[0].screenshots.length >= 2, "failure screenshot kept");
});
test("reachable on desktop only fails", async () => {
  const r = await go([{ click: "text=Deskonly" }, { expect: "text=Rewrite" }]);
  assert.equal(r.ok, false); assert.equal(r.runs[0].ok, true); assert.equal(r.runs[1].ok, false);
});
test("a covered element fails: no forced clicks", async () => {
  assert.equal((await go([{ click: "#cov" }])).ok, false);
});
test("a start page with HTTP 500 fails", async () => {
  const r = await runSpec({ name: "t", start: `${base}/boom`, steps: [] }, { outDir: out, timeoutMs: 2500 });
  assert.equal(r.ok, false); assert.match(r.runs[0].error, /500/);
});
test("risky click refused even when the spec marks it, unless the caller allows it", async () => {
  const r = await go([{ click: "#del", risky: true }]);
  assert.equal(r.ok, false); assert.match(r.runs[0].error, /risky/);
});
test("note: a free-text key on a step is allowed and ignored", async () => {
  const r = await go([{ click: "text=Practice", note: "added by a migration" }, { expect: "text=Rewrite" }]);
  assert.equal(r.ok, true);
});
test("only: a step can apply to one size", async () => {
  const r = await go([{ click: "text=Deskonly", only: "desktop" }, { click: "text=Practice", only: "phone" }, { expect: "text=Rewrite" }]);
  assert.equal(r.ok, true, JSON.stringify(r));
});
test("specs with a goto or no start are rejected", async () => {
  await assert.rejects(runSpec({ name: "t", start: `${base}/`, steps: [{ goto: "/feature" }] }, { outDir: out }), /unknown step/);
  await assert.rejects(runSpec({ name: "t", steps: [] }, { outDir: out }), /start/);
});
test("command line: spec alone, and spec with --out, exit 0 on pass", async () => {
  const f = join(out, "spec.json"); writeFileSync(f, JSON.stringify({ name: "cli", start: `${base}/`, steps: [{ click: "text=Practice" }] }));
  const a = await cli(f); assert.equal(a.code, 0, a.out); assert.match(a.out, /PASS desktop/);
  const b = await cli(f, "--out", out); assert.equal(b.code, 0, b.out);
});
test("command line: exit 1 on a failed path, 2 on a bad spec", async () => {
  const f = join(out, "spec2.json"); writeFileSync(f, JSON.stringify({ name: "cli2", start: `${base}/boom`, steps: [] }));
  assert.equal((await cli(f)).code, 1);
  const g = join(out, "spec3.json"); writeFileSync(g, "{}");
  assert.equal((await cli(g)).code, 2);
});

test("gesture: real multi-touch pinch, twist, pan, tap and long-press on touch; skipped on desktop", async () => {
  const st = (g, want) => [{ gesture: g, on: "#pad", only: "phone" }, { expect: `#log:text("${want}")`, only: "phone" }];
  const r = await runSpec({ name: "t", start: `${base}/touch`, steps: [...st("pinch-out", "pinch-out touch 2"), ...st("pinch-in", "pinch-in touch 2"), ...st("twist-cw", "twist touch 2"), ...st("pan", "pan touch 1"), ...st("tap", "tap touch 1"), ...st("longpress", "longpress touch 1")] }, { outDir: out, timeoutMs: 2500 });
  assert.equal(r.ok, true, JSON.stringify(r.runs.map((x) => x.error)));
  const d = await runSpec({ name: "t", start: `${base}/touch`, steps: [{ gesture: "pinch-out", on: "#pad" }] }, { outDir: out, timeoutMs: 2500 });
  assert.equal(d.ok, true); assert.deepEqual(d.runs[0].skipped, ["step 1: gesture needs touch"]);
  await assert.rejects(runSpec({ name: "t", start: `${base}/touch`, steps: [{ gesture: "wiggle", on: "#pad" }] }, { outDir: out }), /unknown gesture/);
});

test("type step: real typing into a field (the page sees key events)", async () => {
  pages["/form"] = PAGE(`<input id=t><p id=echo></p><script>let k=0;const t=document.getElementById("t");t.addEventListener("keydown",()=>k++);t.addEventListener("input",()=>{document.getElementById("echo").textContent=t.value+" "+k})</script>`);
  const r = await runSpec({ name: "t", start: `${base}/form`, steps: [{ type: "hello", into: "#t" }, { expect: "#echo >> text=hello 5" }] }, { outDir: out, timeoutMs: 2500 });
  assert.equal(r.ok, true, JSON.stringify(r.runs?.map((x) => x.error)));
});

test("type step needs into", async () => {
  await assert.rejects(runSpec({ name: "t", start: `${base}/`, steps: [{ type: "x" }] }, { outDir: out, timeoutMs: 2500 }), /into/);
});

test("expectPopup / expectClipboard / expectDownload check what one click did; the new tab is closed at once", async () => {
  const r = await runSpec({ name: "t", start: `${base}/pop`, steps: [{ click: "#go" }, { expectPopup: "https://bsky.app/intent/compose?text=Hallo%20%23Example" },
    { expectClipboard: "Hallo #Example\nZeile 2" }, { expectDownload: "example-x-1.png" }] }, { outDir: out, timeoutMs: 2500 });
  assert.ok(r.ok, JSON.stringify(r.runs.map((x) => x.error)));
  assert.deepEqual(r.runs[0].popups, ["https://bsky.app/intent/compose?text=Hallo%20%23Example"]);
  assert.deepEqual(r.runs[0].downloads, ["example-x-1.png"]);
});

test("expectPopup / expectClipboard / expectDownload fail when it did not happen", async () => {
  for (const st of [{ expectPopup: "https://threads.com/" }, { expectClipboard: "anders" }, { expectDownload: "zip" }]) {
    const r = await runSpec({ name: "t", start: `${base}/pop`, steps: [{ click: "#go" }, st] }, { outDir: out, timeoutMs: 1500 });
    assert.equal(r.ok, false, JSON.stringify(st));
  }
});

test("stubShare: phone size gets a recording navigator.share, desktop keeps the browser's own", async () => {
  const r = await runSpec({ name: "t", start: `${base}/share`, stubShare: ["phone"], steps: [{ click: "#sh" }, { expect: "#log:has-text('shared')", only: "phone" },
    { expect: "#log:has-text('fallback')", only: "desktop" }] }, { outDir: out, timeoutMs: 2500 });
  assert.ok(r.ok, JSON.stringify(r.runs.map((x) => x.error)));
  assert.deepEqual(r.runs.find((x) => x.size === "phone").shared, [{ files: ["a.png"], text: "T" }]);
});

test("expectPopup sees the URL the page opened, even when that site redirects (e.g. to its login)", async () => {
  const r = await runSpec({ name: "t", start: `${base}/popredir`, steps: [{ click: "#go" }, { expectPopup: `${base}/redir?text=a%20b` }] }, { outDir: out, timeoutMs: 2500 });
  assert.ok(r.ok, JSON.stringify(r.runs.map((x) => x.popups)));
});

test("capture: private bits become bars/blocks, original kept, residual scan clean", async () => {
  const { findHits } = await import("./redact.mjs");
  assert.deepEqual(findHits("mail a.b@example.org, https://box.tail0000ab.ts.net:8444/x, /home/user/notes/a.md, https://example.com/", { allowHosts: ["example.com"] }).map((h) => h[0]),
    ["E-Mail-Adresse", "Tailnet-Adresse", "URL", "Dateipfad"]);
  assert.deepEqual(findHits("Hallo Erika Muster", { names: ["Erika Muster"] }).map((h) => h[0]), ["Name"]);
  const r = await runSpec({ name: "t", start: `${base}/priv`, redact: { names: ["Erika Muster"], blocks: [{ sel: ".msg", why: "Nachricht" }] },
    steps: [{ capture: "p" }] }, { outDir: out, timeoutMs: 2500 });
  assert.ok(r.ok, JSON.stringify(r.runs.map((x) => x.error)));
  const m = r.runs[0].measures[0];
  assert.equal(m.safe, true);
  const whys = Object.fromEntries(m.done.map((d) => [d.why, d.count]));
  assert.equal(whys["Nachricht"], 1); assert.equal(whys["Name"], 1); assert.equal(whys["E-Mail-Adresse"], 1); assert.equal(whys["Telefonnummer"], 1);
  assert.ok(existsSync(m.orig) && existsSync(m.clean));
  assert.ok(!JSON.stringify(r).includes("Erika"));
});

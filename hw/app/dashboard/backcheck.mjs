#!/usr/bin/env node
// vast_backcheck.mp4 (README "ระบบหลักฐาน" ขั้นที่ 7 ลำดับ 4 · E1c) · run on our machine within 60 min of deleting
// the instance. One continuous Playwright video, ≤ 60 s, 1280 × 720, H.264:
//   Vast.ai Billing (the row of this instance: label / id · start · end · amount) → Instances (empty)
// with a UTC clock + nonce in the corner. Uses the logged-in profile of capture.mjs (never inside a repo).
//
// Video records every frame, so redaction must never lag behind the page:
//   • from the first byte of every document the body is blurred (veil) until the first redaction pass;
//   • REDACT_FN (capture.mjs) re-runs synchronously on every DOM mutation, scroll and resize, i.e. before
//     the browser paints the change.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expand, HIDE_COOKIE_BANNER_JS, insideGitRepo, loadPlaywright, REDACT_FN } from "./capture.mjs";

const VIEW = { width: 1280, height: 720 };
const MAX_BYTES = 10 * 1024 * 1024;

const HELP = `Usage: node backcheck.mjs [options]

  --label TEXT          instance label shown in Billing          default hw-11b-26wzgy
  --instance-id ID      also look for this id in Billing           [VAST_INSTANCE_ID]
  --nonce NONCE         shown next to the UTC clock                [NONCE] default 26wzgy4vof17
  --billing-url URL     default https://cloud.vast.ai/billing/
  --instances-url URL   default https://cloud.vast.ai/instances/
  --profile DIR         logged-in Chromium profile (capture.mjs --login)   default ~/.shopsnap-capture/profile
  --out FILE            default ~/.shopsnap-capture/vast_backcheck.mp4 (then copy to evidence/live/)
  --hold S              seconds on each page after it settles     default 15
  --blur PX             default 10
  --headed              show the browser
  --dry-run             fake Billing/Instances pages with late-loading secrets; checks the redaction
                        coverage during the video and the MP4 caps; no Vast.ai, no profile
  ffmpeg: $FFMPEG, else python imageio-ffmpeg ([PYTHON]), else ffmpeg on PATH
`;

function parseArgs(argv) {
  const env = process.env;
  const o = {
    label: "hw-11b-26wzgy", instanceId: env.VAST_INSTANCE_ID || "", nonce: env.NONCE || "26wzgy4vof17",
    billingUrl: "https://cloud.vast.ai/billing/", instancesUrl: "https://cloud.vast.ai/instances/",
    profile: expand("~/.shopsnap-capture/profile"), out: expand("~/.shopsnap-capture/vast_backcheck.mp4"),
    hold: 15, blur: 10, headed: false, dryRun: false,
    python: env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Error(`${k} needs a value`); return argv[++i]; };
    switch (k) {
      case "--label": o.label = val(); break;
      case "--instance-id": o.instanceId = val(); break;
      case "--nonce": o.nonce = val(); break;
      case "--billing-url": o.billingUrl = val(); break;
      case "--instances-url": o.instancesUrl = val(); break;
      case "--profile": o.profile = expand(val()); break;
      case "--out": o.out = expand(val()); break;
      case "--hold": o.hold = Number(val()); break;
      case "--blur": o.blur = Number(val()); break;
      case "--headed": o.headed = true; break;
      case "--dry-run": o.dryRun = true; break;
      case "--help": case "-h": o.help = true; break;
      default: throw new Error(`unknown option ${k}`);
    }
  }
  if (!(o.hold >= 3 && o.hold <= 25)) throw new Error("--hold must be 3..25 s (video ≤ 60 s)");
  return o;
}

const log = (...a) => console.error(`[backcheck ${new Date().toISOString().slice(11, 19)}Z]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ in-page guard (runs before any page script)
// Init scripts run before <html> exists, so the guard starts on the first child of the document.
function installGuard(redact, opts) {
  if (!document.documentElement) {
    new MutationObserver((_, mo) => {
      if (document.documentElement) { mo.disconnect(); installGuard(redact, opts); }
    }).observe(document, { childList: true });
    return;
  }
  const LAYER = "__shopsnap_redact__", CLOCK = "__bc_clock__", VEIL = "__bc_veil";
  const root = document.documentElement;
  root.classList.add(VEIL);
  const style = document.createElement("style");
  style.textContent = `html.${VEIL} body{filter:blur(18px)!important}` +
    `#${CLOCK}{position:fixed;right:10px;bottom:10px;z-index:2147483647;pointer-events:none;` +
    `font:600 15px/1.3 ui-monospace,Consolas,monospace;color:#fff;background:rgba(0,0,0,.78);padding:6px 10px;border-radius:6px}`;
  root.appendChild(style);
  const ours = (n) => {
    const el = n && (n.nodeType === 1 ? n : n.parentElement);
    return !!el && (el === style || !!el.closest?.(`#${LAYER},#${CLOCK}`));
  };
  const run = () => { try { window.__bcPasses = (window.__bcPasses || 0) + 1; redact(opts); } catch { /* page mid-update */ } };
  new MutationObserver((recs) => {
    if (recs.every((r) => ours(r.target) || (r.type === "childList" && [...r.addedNodes, ...r.removedNodes].every(ours)))) return;
    run();
  }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden", "value"] });
  addEventListener("scroll", run, { capture: true, passive: true });
  addEventListener("resize", run);
  const clock = () => {
    let c = document.getElementById(CLOCK);
    if (!c) { c = document.createElement("div"); c.id = CLOCK; root.appendChild(c); }
    c.textContent = `UTC ${new Date().toISOString().slice(0, 19).replace("T", " ")} · nonce ${opts.nonce}`;
  };
  setInterval(clock, 250);
  document.addEventListener("DOMContentLoaded", () => { clock(); run(); });
  window.__bcUnveil = () => { run(); root.classList.remove(VEIL); };
}

/** Lift the veil only after the page settled and a redaction pass ran on the settled DOM. */
async function settle(page, ms = 2500) {
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await sleep(ms);
  await page.evaluate(HIDE_COOKIE_BANNER_JS).catch(() => {});   // no consent given: the box is only hidden
  await page.evaluate(() => window.__bcUnveil?.());
}

async function highlightRow(page, needles) {
  for (const n of needles.filter(Boolean)) {
    const loc = page.getByText(n, { exact: false }).first();
    if (await loc.count().catch(() => 0)) {
      await loc.scrollIntoViewIfNeeded().catch(() => {});
      await loc.evaluate((el) => {
        // a div grid has no <tr>: climb to the full-width line (one row high) so the amount cell is inside it
        let row = el.closest("tr,[role=row],li,.row");
        if (!row) {
          row = el;
          while (row.parentElement && row.getBoundingClientRect().width < innerWidth * 0.6 &&
                 row.parentElement.getBoundingClientRect().height < 90) row = row.parentElement;
        }
        row.setAttribute("data-redact-keep", "");   // its amount stays readable (README: start · end · amount)
        row.style.outline = "3px solid #e8a000";
        row.style.outlineOffset = "2px";
      }).catch(() => {});
      return n;
    }
  }
  return null;
}

// ------------------------------------------------------------------ ffmpeg
function ffmpegExe(o) {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  const r = spawnSync(o.python, ["-c", "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : "ffmpeg";
}
function toMp4(ff, webm, out) {
  for (const crf of [28, 32, 36]) {
    const r = spawnSync(ff, ["-y", "-loglevel", "error", "-i", webm, "-t", "60", "-vf", "scale=1280:720,fps=25",
      "-c:v", "libx264", "-crf", String(crf), "-preset", "slow", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", out],
    { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr || r.error}`);
    if (fs.statSync(out).size <= MAX_BYTES) return crf;
  }
  throw new Error(`${out} is over 10 MB even at crf 36`);
}
function seconds(ff, file) {
  const e = spawnSync(ff, ["-i", file], { encoding: "utf8" }).stderr || "";
  const m = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(e);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN;
}

// ------------------------------------------------------------------ dry-run pages
// fake key for the dry-run pages, built at run time so no key-shaped literal sits in the repository
const FAKE_KEY = ["sk", "test_abcdef0123456789abcdef"].join("-");
const SECRETS = ["someone.student@example.com", "$41.27", FAKE_KEY];
const KEEP = ["$3.18"];   // the instance's own charge in its Billing row must stay readable
const page_ = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title} | Vast.ai (FAKE)</title>
<style>body{font:14px system-ui;margin:0;background:#f4f6fa}nav{display:flex;gap:18px;padding:12px 18px;background:#0b1730;color:#fff}
nav .sp{flex:1}table{margin:18px;border-collapse:collapse;width:calc(100% - 36px);background:#fff}td,th{padding:10px;border-bottom:1px solid #ddd;text-align:left}
.pad{height:900px}</style></head><body><nav><b>vast.ai (fake page for --dry-run)</b><span>${title}</span><span class="sp"></span>
<span id="acct"></span></nav>${body}
<script>setTimeout(()=>{document.getElementById('acct').textContent='someone.student@example.com · Balance $41.27'},1200)</script></body></html>`;
const FAKE_BILLING = (label) => page_("Billing", `<div class="pad"></div><table><tr><th>Instance</th><th>Label</th><th>Start</th><th>End</th><th>Amount</th></tr>
<tr><td>12345678</td><td>${label}</td><td>2026-12-19 01:02</td><td>2026-12-19 05:40</td><td id="amt"></td></tr></table>
<p style="margin:18px">API key: <span id="key"></span></p>
<script>setTimeout(()=>{amt.textContent='$3.18';key.textContent='${FAKE_KEY}'},2600)</script>`);
const FAKE_INSTANCES = page_("Instances", `<p style="margin:18px">You have no instances.</p>`);

/** In-page: visible text matches of `secrets` that no overlay of the redaction layer covers. */
const UNCOVERED_FN = (secrets) => {
  const layer = document.getElementById("__shopsnap_redact__");
  const boxes = layer ? [...layer.children].map((d) => d.getBoundingClientRect()) : [];
  const out = [];
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t = tw.nextNode(); t; t = tw.nextNode()) {
    for (const s of secrets) {
      const i = (t.nodeValue || "").indexOf(s);
      if (i < 0) continue;
      const rg = document.createRange();
      rg.setStart(t, i); rg.setEnd(t, i + s.length);
      for (const r of rg.getClientRects()) {
        if (r.bottom < 0 || r.top > innerHeight) continue;
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        if (!boxes.some((b) => cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom)) out.push(s);
      }
    }
  }
  return out;
};

// ------------------------------------------------------------------ main flow
async function record(pw, o) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "shopsnap-backcheck-"));
  const ctxOpts = { viewport: VIEW, deviceScaleFactor: 1, recordVideo: { dir: work, size: VIEW } };
  let ctx, browser, server;
  if (o.dryRun) {
    server = http.createServer((q, s) => {
      s.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      s.end(q.url.startsWith("/billing") ? FAKE_BILLING(o.label) : FAKE_INSTANCES);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;
    o.billingUrl = `${base}/billing/`;
    o.instancesUrl = `${base}/instances/`;
    browser = await pw.chromium.launch({ headless: !o.headed });
    ctx = await browser.newContext(ctxOpts);
  } else {
    const repo = insideGitRepo(o.profile);
    if (repo) throw new Error(`--profile ${o.profile} is inside the git repo ${repo}; keep the Vast.ai login outside every repository`);
    if (!fs.existsSync(o.profile)) throw new Error(`no profile at ${o.profile}: run node capture.mjs --login first`);
    ctx = await pw.chromium.launchPersistentContext(o.profile, { headless: !o.headed, ...ctxOpts });
  }
  await ctx.addInitScript({ content: `(${installGuard})(${REDACT_FN}, ${JSON.stringify({ blur: o.blur, extraSelectors: [], nonce: o.nonce })})` });
  const page = ctx.pages()[0] || await ctx.newPage();
  const problems = [];
  const checks = [];
  const check = async (when) => {
    if (!o.dryRun) return;
    const left = await page.evaluate(UNCOVERED_FN, SECRETS);
    checks.push({ when, uncovered: left });
    if (left.length) problems.push(`${when}: not blurred ${left.join(", ")}`);
    if (when.startsWith("billing · +")) {   // after the row is highlighted, its amount must be readable
      const shown = await page.evaluate(UNCOVERED_FN, KEEP);
      if (shown.length < KEEP.length) problems.push(`${when}: the instance amount is blurred`);
    }
  };
  try {
    await page.goto(o.billingUrl, { waitUntil: "domcontentloaded" });
    if (/\/(login|signin|sign-in|auth)\b/i.test(new URL(page.url()).pathname)) throw new Error("Vast.ai asks to log in: run node capture.mjs --login");
    await check("billing · while loading");
    await settle(page);
    const found = await highlightRow(page, [o.label, o.instanceId]);
    if (!found) problems.push(`Billing: neither "${o.label}" nor the instance id is on the page`);
    for (let k = 0; k < o.hold; k++) { await sleep(1000); if (k % 2 === 0) await check(`billing · +${k} s`); }
    await page.goto(o.instancesUrl, { waitUntil: "domcontentloaded" });
    await check("instances · while loading");
    await settle(page);
    const body = (await page.textContent("body").catch(() => "")) || "";
    if (body.includes(o.label) || (o.instanceId && body.includes(o.instanceId))) problems.push("Instances page still shows this instance");
    for (let k = 0; k < Math.min(o.hold, 12); k++) { await sleep(1000); if (k % 3 === 0) await check(`instances · +${k} s`); }
  } finally {
    const video = page.video();
    await ctx.close().catch(() => {});
    await browser?.close().catch(() => {});
    server?.close();
    if (video) o.webm = await video.path().catch(() => null);
  }
  return { problems, checks, work };
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`backcheck.mjs: ${e.message}`); return 2; }
  if (o.help) { process.stdout.write(HELP); return 0; }
  const pw = await loadPlaywright();
  if (!pw) { console.error("backcheck.mjs: Playwright not found (npm i -D playwright, or PLAYWRIGHT_MODULE)"); return 2; }
  if (o.dryRun) o.out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "shopsnap-backcheck-out-")), "vast_backcheck.mp4");
  const { problems, checks } = await record(pw, o);
  const ff = ffmpegExe(o);
  fs.mkdirSync(path.dirname(o.out), { recursive: true });
  const crf = toMp4(ff, o.webm, o.out);
  const secs = seconds(ff, o.out);
  const size = fs.statSync(o.out).size;
  if (!(secs <= 60.5)) problems.push(`video is ${secs} s (cap 60)`);
  log(`${o.out} · ${(size / 1024 / 1024).toFixed(2)} MB · ${secs.toFixed(1)} s · crf ${crf}`);
  if (o.dryRun) log(`redaction checks: ${checks.length} · ${checks.filter((c) => !c.uncovered.length).length} fully covered`);
  for (const p of problems) log(`PROBLEM: ${p}`);
  if (!o.dryRun) log("watch the whole MP4 before pushing: e-mail, balance and API key must stay blurred in every frame");
  log(problems.length ? `${problems.length} problem(s)` : (o.dryRun ? "[dry-run] OK" : "OK"));
  return problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => { console.error(`backcheck.mjs: ${e.stack || e}`); process.exit(1); });
}

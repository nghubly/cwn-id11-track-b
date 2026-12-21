#!/usr/bin/env node
// Live Training Dashboard capture (FR-16 · NFR-05) - runs on YOUR machine, not on the rented GPU.
//
// Every 20 s (one cycle):
//   1) Vast.ai Instances page (logged-in persistent Chromium profile) -> blur e-mails, money amounts
//      (balance/credit/$ prices) and API keys/tokens -> JPEG -> scp to the GPU machine as
//      ~/hw/dashboard/vast.jpg (upload to .part, then atomic mv) where feed.py serves it in panel 1.
//   2) The dashboard itself (http://127.0.0.1:8765/ through the SSH tunnel, 1280x720) -> same blur
//      pass -> JPEG frame saved locally (evidence of the live run) + capture-log.csv.
//
// Blurring never edits the page's own DOM: every match gets a fixed-position overlay with
// backdrop-filter: blur(), so the Vast.ai SPA is not broken between cycles.
// The Vast.ai login lives in a persistent profile OUTSIDE any git repo (refused otherwise); no
// storage state, cookies or keys are ever written next to this script.
//
// Needs Node >= 18 and Playwright (npm i -D playwright && npx playwright install chromium).
// --dry-run needs neither a GPU, a Vast.ai login nor SSH (see --help).

import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
export const expand = (p) => (p ? path.resolve(String(p).replace(/^~(?=$|\/)/, HOME)) : p);

const HELP = `Usage: node capture.mjs [options]

Captures the Vast.ai Instances page and the Live Training Dashboard every 20 s, blurs e-mails,
money amounts and API keys, uploads the Vast.ai image to the GPU machine with scp, and (with
--phase) uploads every dashboard frame as <phase>_NNNN.jpg to the timelapse folder on the GPU
machine right after it is taken (central README step 4: JPEG q70, 1280 px, <= 150 KB).

First time (log in to Vast.ai once in a visible browser; the session stays in --profile):
  node capture.mjs --login

Normal run (tunnel already open: ssh -N -L 8765:127.0.0.1:8765 -p <port> root@<host>):
  node capture.mjs --phase train --ssh root@<host> --ssh-port <port> [--ssh-key ~/.ssh/id_ed25519]
  node capture.mjs --phase eval  --ssh root@<host> --ssh-port <port>

Options (env var in brackets):
  --dashboard URL     dashboard URL through the tunnel          [CAPTURE_DASHBOARD] default http://127.0.0.1:8765/
  --vast-url URL      Vast.ai instances page                    [CAPTURE_VAST_URL]  default https://cloud.vast.ai/instances/
  --profile DIR       persistent Chromium profile (Vast.ai login; must be outside every git repo)
                                                                [CAPTURE_PROFILE]   default ~/.shopsnap-capture/profile
  --out DIR           local frames + capture-log.csv            [CAPTURE_OUT]       default ~/.shopsnap-capture/frames
  --interval S        seconds between cycles                    [CAPTURE_INTERVAL]  default 20
  --ssh DEST          user@host of the GPU machine for scp      [CAPTURE_SSH]       (no upload when empty)
  --ssh-port N        SSH port                                  [CAPTURE_SSH_PORT]  default 22
  --ssh-key PATH      identity file                             [CAPTURE_SSH_KEY]
  --remote PATH       vast.jpg path on the GPU machine          [CAPTURE_REMOTE]    default hw/dashboard/vast.jpg (relative to remote ~)
  --phase NAME        train | eval: name dashboard frames <phase>_0001.jpg, … (numbering continues
                      after the highest one already in --out) and upload each one  [CAPTURE_PHASE]
                      Frames are taken only while ~/hw/PHASE (feed /api/state) equals NAME: start
                      this any time before the phase, it waits; it exits once PHASE moves on (K15)
  --frames-remote DIR timelapse folder on the GPU machine       [CAPTURE_FRAMES_REMOTE]
                                                                default evidence/evidence/live/timelapse/frames
  --quality N         JPEG quality 1-100 (lowered per frame until it is <= 85 KB, so ~330 frames
                      stay under the README total of 30 MB; per-frame cap 150 KB)  default 70
  --blur PX           blur radius of the overlays                                   default 10
  --no-vast           skip the Vast.ai page (dashboard frames only)
  --no-dashboard      skip the dashboard frame (Vast.ai upload only)
  --once              run one cycle and exit (exit 1 if a step failed)
  --max-cycles N      stop after N cycles (0 = forever)                             default 0
  --headed            show the browser window
  --login             open a visible browser on --vast-url, wait until you close it, exit
  --dry-run           no GPU / Vast.ai / SSH: starts "python3 feed.py --dry-run" (python on Windows · [PYTHON]) on a free port and a
                      local fake Vast.ai page with a fake e-mail, balance and API key, runs --dry-run-cycles
                      cycles, checks that every secret got an overlay, "uploads" by local copy and checks
                      that panel 1 shows the image; prints the scp/ssh commands a real run would use.
                      Without Playwright installed it prints the plan and exits 0.
  --dry-run-cycles N  default 2 (with --interval 2 in dry-run unless --interval is given)
  -h, --help          this help

Files written: <out>/dash-<UTC>.jpg · <out>/vast-<UTC>.jpg · <out>/latest-dash.jpg · <out>/latest-vast.jpg
               <out>/<phase>_NNNN.jpg (with --phase; same bytes as the uploaded timelapse frame)
               <out>/capture-log.csv (ts_utc,kind,file,bytes,redactions,upload,note)
`;

// ------------------------------------------------------------------ args
function parseArgs(argv) {
  const env = process.env;
  const o = {
    dashboard: env.CAPTURE_DASHBOARD || "http://127.0.0.1:8765/",
    vastUrl: env.CAPTURE_VAST_URL || "https://cloud.vast.ai/instances/",
    profile: env.CAPTURE_PROFILE || "~/.shopsnap-capture/profile",
    out: env.CAPTURE_OUT || "~/.shopsnap-capture/frames",
    interval: env.CAPTURE_INTERVAL ? Number(env.CAPTURE_INTERVAL) : undefined,
    ssh: env.CAPTURE_SSH || "",
    sshPort: env.CAPTURE_SSH_PORT || "22",
    sshKey: env.CAPTURE_SSH_KEY || "",
    remote: env.CAPTURE_REMOTE || "hw/dashboard/vast.jpg",
    phase: env.CAPTURE_PHASE || "",
    framesRemote: env.CAPTURE_FRAMES_REMOTE || "evidence/evidence/live/timelapse/frames",
    quality: 70, blur: 10, vast: true, dash: true, once: false, maxCycles: 0,
    headed: false, login: false, dryRun: false, dryRunCycles: 2, help: false,
  };
  const need = (i, k) => {
    if (i + 1 >= argv.length) throw new Error(`${k} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i], v;
    if (a.includes("=") && a.startsWith("--")) { [a, v] = [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]; }
    const val = () => (v !== undefined ? v : need(i++, a));
    switch (a) {
      case "-h": case "--help": o.help = true; break;
      case "--dashboard": o.dashboard = val(); break;
      case "--vast-url": o.vastUrl = val(); break;
      case "--profile": o.profile = val(); break;
      case "--out": o.out = val(); break;
      case "--interval": o.interval = Number(val()); break;
      case "--ssh": o.ssh = val(); break;
      case "--ssh-port": o.sshPort = val(); break;
      case "--ssh-key": o.sshKey = val(); break;
      case "--remote": o.remote = val(); break;
      case "--quality": o.quality = Number(val()); break;
      case "--phase": o.phase = val(); break;
      case "--frames-remote": o.framesRemote = val(); break;
      case "--blur": o.blur = Number(val()); break;
      case "--no-vast": o.vast = false; break;
      case "--no-dashboard": o.dash = false; break;
      case "--once": o.once = true; break;
      case "--max-cycles": o.maxCycles = Number(val()); break;
      case "--headed": o.headed = true; break;
      case "--login": o.login = true; break;
      case "--dry-run": o.dryRun = true; break;
      case "--dry-run-cycles": o.dryRunCycles = Number(val()); break;
      default: throw new Error(`unknown option ${a} (see --help)`);
    }
  }
  if (o.interval === undefined) o.interval = o.dryRun ? 2 : 20;
  if (!(o.interval >= 1)) throw new Error("--interval must be >= 1");
  if (!(o.quality >= 1 && o.quality <= 100)) throw new Error("--quality must be 1..100");
  if (!/^\d+$/.test(String(o.sshPort))) throw new Error("--ssh-port must be a number");
  if (o.ssh && !/^[A-Za-z0-9._@-]+$/.test(o.ssh)) throw new Error("--ssh must look like user@host");
  if (!/^[A-Za-z0-9._\/~-]+$/.test(o.remote)) throw new Error("--remote has characters that are not allowed");
  if (o.phase && !["train", "eval"].includes(o.phase)) throw new Error("--phase must be train or eval");
  if (!/^[A-Za-z0-9._\/~-]+$/.test(o.framesRemote)) throw new Error("--frames-remote has characters that are not allowed");
  o.profile = expand(o.profile); o.out = expand(o.out); o.sshKey = expand(o.sshKey);
  return o;
}

const log = (...a) => console.error(`[capture ${new Date().toISOString().slice(11, 19)}Z]`, ...a);
const utcStamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function insideGitRepo(dir) {
  let d = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

// ------------------------------------------------------------------ playwright
export async function loadPlaywright() {
  const m = await findPlaywright();
  if (!m) return null;
  const pw = m.chromium ? m : m.default;
  return pw && pw.chromium ? pw : null;
}
async function findPlaywright() {
  const tries = ["playwright", "playwright-core", "@playwright/test"];
  const req = createRequire(import.meta.url);
  const roots = [process.cwd(), HERE, path.join(HERE, "..", "e2e")];
  try {
    const g = spawnSync("npm", ["root", "-g"], { encoding: "utf8", timeout: 5000 });
    if (g.status === 0 && g.stdout.trim()) roots.push(g.stdout.trim());
  } catch { /* npm not on PATH */ }
  if (process.env.PLAYWRIGHT_MODULE) {
    try { return await import(pathToFileURL(req.resolve(expand(process.env.PLAYWRIGHT_MODULE))).href); } catch { /* fall through */ }
  }
  for (const name of tries) {
    try { return await import(name); } catch { /* next */ }
    for (const r of roots) {
      try {
        const p = createRequire(path.join(r, "noop.js")).resolve(name);
        return await import(pathToFileURL(p).href);
      } catch { /* next */ }
    }
  }
  return null;
}

// ------------------------------------------------------------------ redaction (runs inside the page)
// Returns the number of overlays drawn. Exposed as a string so it also runs in every frame.
export const REDACT_FN = ({ blur, extraSelectors }) => {
  const ID = "__shopsnap_redact__";
  document.getElementById(ID)?.remove();
  const layer = document.createElement("div");
  layer.id = ID;
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
  const PATTERNS = [
    /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi,                                   // e-mail
    /(?:[-+]?\s?(?:US\s?)?[$€£¥฿]\s?-?\d[\d,]*(?:\.\d+)?(?:\s?\/\s?(?:hr|h|hour|day|mo|month|GB))?)/gi, // money
    /\b\d[\d,]*(?:\.\d+)?\s?(?:USD|credits?|THB|บาท)\b/gi,
    /\b(?:sk|pk|rk|api|key|token|secret|bearer|vast)[-_ :=]+[A-Za-z0-9._\-]{12,}/gi,           // key-like
    /\bssh-(?:rsa|ed25519|dss)\s+[A-Za-z0-9+\/=]{16,}[^\s]*/g,                                   // ssh public key
    /\b(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[A-Za-z])[A-Za-z0-9_\-]{32,}\b/g,                   // long tokens / hex keys
  ];
  const LABEL = /\b(balance|credit|credits|billing|api[\s_-]?key|token|secret|password|e-?mail)\b/i;
  const rects = [];
  const vw = innerWidth, vh = innerHeight;
  const addRect = (r, padPx = 3) => {
    if (!r || r.width < 1 || r.height < 1) return;
    if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) return;
    rects.push({ x: r.left - padPx, y: r.top - padPx, w: r.width + 2 * padPx, h: r.height + 2 * padPx });
  };
  const visible = (el) => {
    if (!el || el.closest?.(`#${ID}`)) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0";
  };

  // 1) text matches -> exact Range rects
  const roots = [document];
  const walkRoots = (root) => {
    const it = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let n = it.currentNode; n; n = it.nextNode()) if (n.shadowRoot) { roots.push(n.shadowRoot); walkRoots(n.shadowRoot); }
  };
  walkRoots(document);
  for (const root of roots) {
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = tw.nextNode(); t; t = tw.nextNode()) {
      const s = t.nodeValue;
      if (!s || s.trim().length < 3 || !visible(t.parentElement)) continue;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(t.parentElement.tagName)) continue;
      // money inside [data-redact-keep] stays readable (backcheck.mjs: the instance's own charge in Billing)
      const keep = !!t.parentElement.closest("[data-redact-keep]");
      for (const [pi, re] of PATTERNS.entries()) {
        if (keep && (pi === 1 || pi === 2)) continue;
        re.lastIndex = 0;
        for (let m = re.exec(s); m; m = re.exec(s)) {
          if (!m[0].trim()) { re.lastIndex++; continue; }
          const rg = document.createRange();
          rg.setStart(t, m.index); rg.setEnd(t, m.index + m[0].length);
          for (const r of rg.getClientRects()) addRect(r);
        }
      }
      // value right after a sensitive label inside the same small element ("Balance: 12.30")
      const host = t.parentElement;
      if (LABEL.test(s) && host && (host.textContent || "").length < 80) {
        const sib = host.nextElementSibling;
        if (sib && visible(sib) && (sib.textContent || "").trim().length && (sib.textContent || "").length < 80) addRect(sib.getBoundingClientRect());
      }
    }
  }
  // 2) form fields: passwords, keys, e-mails, anything whose value looks secret
  for (const el of document.querySelectorAll("input, textarea")) {
    if (!visible(el)) continue;
    const meta = `${el.type} ${el.name} ${el.id} ${el.placeholder} ${el.getAttribute("aria-label") || ""} ${el.autocomplete}`;
    const v = el.value || "";
    const secret = el.type === "password" || el.type === "email" || LABEL.test(meta) ||
      PATTERNS.some((re) => { re.lastIndex = 0; return re.test(v); });
    if (secret && (v || el.type === "password")) addRect(el.getBoundingClientRect(), 2);
  }
  // 3) caller-supplied selectors (e.g. an account menu) and elements marked data-redact
  for (const sel of ["[data-redact]", ...(extraSelectors || [])]) {
    try { for (const el of document.querySelectorAll(sel)) if (visible(el)) addRect(el.getBoundingClientRect(), 2); } catch { /* bad selector */ }
  }

  for (const r of rects) {
    const d = document.createElement("div");
    d.style.cssText = `position:fixed;left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;` +
      `backdrop-filter:blur(${blur}px);-webkit-backdrop-filter:blur(${blur}px);` +
      `background:rgba(128,128,128,.35);border-radius:4px;`;
    layer.appendChild(d);
  }
  document.documentElement.appendChild(layer);
  return rects.length;
};

// Hide (not answer) the Vast.ai cookie-consent box: no consent is given, it is only taken out of the picture
// (it covers the instance row: label · GPUs · uptime · $/hr). Same as track A dashboard/vast-redact.mjs.
export const HIDE_COOKIE_BANNER_JS = () => {
  for (const el of document.querySelectorAll('[class*="osano-cm-window"], [class*="osano-cm-dialog"]')) el.style.display = 'none';
  for (const el of document.querySelectorAll('body *')) {
    if (el.children.length || !/this website utilizes technologies such as cookies/i.test(el.textContent || '')) continue;
    let box = el;   // climb to the fixed/sticky box that holds the text
    while (box.parentElement && !['fixed', 'sticky'].includes(getComputedStyle(box).position)) box = box.parentElement;
    if (box !== document.body && box !== document.documentElement) box.style.display = 'none';
  }
};

export async function redactPage(page, opts) {
  let n = 0;
  await page.evaluate(HIDE_COOKIE_BANNER_JS).catch(() => {});
  for (const f of page.frames()) {
    try { n += await f.evaluate(REDACT_FN, { blur: opts.blur, extraSelectors: opts.extraSelectors || [] }); }
    catch (e) { if (f === page.mainFrame()) throw e; }
  }
  // two animation frames so the overlays are painted before the screenshot
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
  return n;
}

// ------------------------------------------------------------------ upload
function run(cmd, args, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    const t = setTimeout(() => { p.kill("SIGKILL"); err += " (timeout)"; }, timeoutMs);
    p.stderr.on("data", (d) => { err += d; });
    p.on("error", (e) => { clearTimeout(t); resolve({ ok: false, err: String(e) }); });
    p.on("close", (code) => { clearTimeout(t); resolve({ ok: code === 0, err: err.trim().split("\n").slice(-1)[0] || `exit ${code}` }); });
  });
}
function sshBase(o) {
  const cm = path.join(os.tmpdir(), "shopsnap-capture-cm-%C");
  const a = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=10"];
  // Windows OpenSSH has no ControlMaster (unix sockets): every connection then fails with "Read from remote host"
  if (process.platform !== "win32") a.push("-o", "ControlMaster=auto", "-o", `ControlPath=${cm}`, "-o", "ControlPersist=120");
  if (o.sshKey) a.push("-i", o.sshKey);
  return a;
}
function uploadCommands(o, local, remote = o.remote) {
  const part = `${remote}.part`;
  const dir = path.posix.dirname(remote);
  return {
    scp: ["scp", [...sshBase(o), "-q", "-P", String(o.sshPort), local, `${o.ssh}:${part}`]],
    mv: ["ssh", [...sshBase(o), "-p", String(o.sshPort), o.ssh, `mkdir -p ${dir} && mv -f ${part} ${remote}`]],
  };
}
const readyDirs = new Set();
/** scp to <remote>.part then mv (the recorder never hashes a half-written file) */
async function upload(o, local, remote = o.remote) {
  if (!o.ssh) return "skipped (no --ssh)";
  const c = uploadCommands(o, local, remote);
  const dir = path.posix.dirname(remote);
  if (!readyDirs.has(dir)) {
    const mk = await run("ssh", [...sshBase(o), "-p", String(o.sshPort), o.ssh, `mkdir -p ${dir}`]);
    if (!mk.ok) return `failed: ssh mkdir: ${mk.err}`;
    readyDirs.add(dir);
  }
  const s = await run(...c.scp);
  if (!s.ok) return `failed: scp: ${s.err}`;
  const m = await run(...c.mv);
  return m.ok ? "ok" : `failed: ssh mv: ${m.err}`;
}
function localUpload(target, local) {           // dry-run: same .part + rename semantics as scp + mv
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(local, `${target}.part`);
  fs.renameSync(`${target}.part`, target);
  return "ok (local copy, dry-run)";
}

// ------------------------------------------------------------------ capture log
function appendLog(o, row) {
  const f = path.join(o.out, "capture-log.csv");
  const head = fs.existsSync(f) ? "" : "ts_utc,kind,file,bytes,redactions,upload,note\n";
  const q = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  fs.appendFileSync(f, head + [row.ts, row.kind, row.file, row.bytes, row.redactions, row.upload, row.note].map(q).join(",") + "\n");
}
function saveFrame(o, kind, buf, ts) {
  const name = `${kind}-${ts}.jpg`;
  const p = path.join(o.out, name);
  fs.writeFileSync(p, buf);
  fs.writeFileSync(path.join(o.out, `latest-${kind}.jpg.part`), buf);
  fs.renameSync(path.join(o.out, `latest-${kind}.jpg.part`), path.join(o.out, `latest-${kind}.jpg`));
  return p;
}

// ------------------------------------------------------------------ timelapse frames (central README step 4)
const FRAME_MAX_BYTES = 150 * 1024;
// README also caps ALL frames at 30 MB: ≤ 150 train (50 min) + ≤ 180 eval (60 min) frames → aim for 85 KB each (≤ 28 MB)
const FRAME_TARGET_BYTES = 85 * 1024;
const FRAMES_TOTAL_MAX = 30 * 1024 * 1024;
/** bytes of every train_/eval_ frame already in --out (the local copies of what was uploaded) */
function framesTotal(o) {
  return fs.readdirSync(o.out).filter((f) => /^(train|eval)_\d{4}\.jpg$/.test(f))
    .reduce((s, f) => s + fs.statSync(path.join(o.out, f)).size, 0);
}
/** phase written in ~/hw/PHASE on the GPU machine, read through feed.py /api/state (null = unreachable) */
async function remotePhase(o) {
  try {
    const r = await fetch(new URL("api/state", o.dashboard), { signal: AbortSignal.timeout(3000) });
    return r.ok ? String((await r.json()).phase ?? "").trim() || null : null;
  } catch { return null; }
}
/** next <phase>_NNNN number: continues after the highest frame already in --out (restart-safe) */
function nextFrameNo(o) {
  const re = new RegExp("^" + o.phase + "_(\\d{4})\\.jpg$");
  let max = 0;
  for (const f of fs.readdirSync(o.out)) { const m = re.exec(f); if (m) max = Math.max(max, Number(m[1])); }
  return max + 1;
}
/** JPEG at --quality, lowered in steps of 10 (not below 30) until <= FRAME_TARGET_BYTES (README cap 150 KB per frame) */
async function shotUnderCap(p, quality) {
  let q = quality, buf;
  for (;;) {
    buf = await p.screenshot({ type: "jpeg", quality: q, animations: "disabled", caret: "hide" });
    if (buf.length <= FRAME_TARGET_BYTES || q <= 30) return { buf, q };
    q -= 10;
  }
}

// ------------------------------------------------------------------ one cycle
const LOGIN_HINT = /\/(login|signin|sign-in|auth)\b/i;
async function cycle(o, ctx, pages, n) {
  const ts = utcStamp();
  const res = { vast: null, dash: null, ok: true };
  if (o.vast) {
    try {
      let p = pages.vast;
      if (!p || p.isClosed()) { p = pages.vast = await ctx.newPage(); await p.setViewportSize({ width: 1280, height: 720 }); }
      const stale = !p.url().startsWith("http") && !p.url().startsWith("data:") || p.url() === "about:blank";
      if (o.fakeVastHtml) {
        if (n === 0 || stale) await p.setContent(o.fakeVastHtml, { waitUntil: "load" });
      } else if (stale || n % 15 === 0) {          // full reload every ~5 min; the SPA refreshes itself
        await p.goto(o.vastUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
        await p.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
      }
      if (!o.fakeVastHtml && LOGIN_HINT.test(p.url())) {
        res.vast = "not logged in (run: node capture.mjs --login)";
        res.ok = false;
        appendLog(o, { ts, kind: "vast", file: "", bytes: 0, redactions: 0, upload: "skipped", note: res.vast });
      } else {
        const red = await redactPage(p, o);
        const buf = await p.screenshot({ type: "jpeg", quality: o.quality, animations: "disabled", caret: "hide" });
        await p.evaluate(() => document.getElementById("__shopsnap_redact__")?.remove()).catch(() => {});
        const file = saveFrame(o, "vast", buf, ts);
        if (red === 0 && !o.fakeVastHtml) log("warning: Vast.ai page had nothing to blur - is the page fully loaded?");
        const up = o.dryRunTarget ? localUpload(o.dryRunTarget, file) : await upload(o, file);
        if (up.startsWith("failed")) res.ok = false;
        res.vast = `${path.basename(file)} ${buf.length} B · blurred ${red} · upload ${up}`;
        appendLog(o, { ts, kind: "vast", file: path.basename(file), bytes: buf.length, redactions: red, upload: up, note: p.url().slice(0, 80) });
        res.vastRedactions = red;
      }
    } catch (e) {
      res.ok = false; res.vast = `error: ${String(e.message || e).split("\n")[0]}`;
      appendLog(o, { ts, kind: "vast", file: "", bytes: 0, redactions: 0, upload: "skipped", note: res.vast });
    }
  }
  if (o.dash) {
    try {
      let p = pages.dash;
      if (!p || p.isClosed()) {
        p = pages.dash = await ctx.newPage();
        await p.setViewportSize({ width: 1280, height: 720 });
        await p.goto(o.dashboard, { waitUntil: "load", timeout: 20000 });
      } else if (n % 90 === 0) {
        await p.reload({ waitUntil: "load", timeout: 20000 });
      }
      const phaseNow = o.phase ? remotePhase(o) : null;   // fetched while the page settles, not after
      await p.waitForFunction(() => !/…/.test(document.getElementById("feed-text")?.textContent || "…"), null, { timeout: 8000 }).catch(() => {});
      const red = await redactPage(p, o);
      const { buf, q } = await shotUnderCap(p, o.quality);
      await p.evaluate(() => document.getElementById("__shopsnap_redact__")?.remove()).catch(() => {});
      let file = saveFrame(o, "dash", buf, ts), up = "";
      // K15: a timelapse frame must lie inside its phase → name/upload it only while ~/hw/PHASE says so;
      // wait before the phase starts, stop once it has moved on (an unreachable feed keeps the current state)
      let timelapse = Boolean(o.phase);
      if (o.phase) {
        const ph = await phaseNow;
        if (ph === o.phase) o.phaseSeen = true;
        else if (o.phaseSeen && ph) { timelapse = false; res.phaseOver = ph; }
        else if (!o.phaseSeen) { timelapse = false; res.phaseWait = ph || "feed unreachable"; }
      }
      if (timelapse) {
        if (framesTotal(o) + buf.length > FRAMES_TOTAL_MAX) { res.ok = false; log(`warning: timelapse frames pass the README total of 30 MB`); }
        const name = `${o.phase}_${String(nextFrameNo(o)).padStart(4, "0")}.jpg`;
        file = path.join(o.out, name);
        fs.writeFileSync(file, buf);
        const remote = path.posix.join(o.framesRemote, name);
        up = o.dryRunFramesDir ? localUpload(path.join(o.dryRunFramesDir, name), file) : await upload(o, file, remote);
        if (up.startsWith("failed")) {
          // reuse this number next cycle: a gap in <phase>_%04d.jpg would end the ffmpeg timelapse early
          res.ok = false;
          fs.rmSync(file, { force: true });
        }
      }
      const feed = await p.evaluate(() => document.getElementById("feed-text")?.textContent || "?").catch(() => "?");
      res.dash = `${path.basename(file)} ${buf.length} B q${q} · blurred ${red} · ${up ? `upload ${up} · ` : ""}${feed}`;
      appendLog(o, { ts, kind: "dash", file: path.basename(file), bytes: buf.length, redactions: red, upload: up, note: feed });
      if (buf.length > FRAME_MAX_BYTES) { res.ok = false; log(`warning: ${path.basename(file)} is ${buf.length} B > 150 KB even at q${q}`); }
      if (!/live/.test(feed)) res.ok = false;
    } catch (e) {
      res.ok = false; res.dash = `error: ${String(e.message || e).split("\n")[0]} (is the SSH tunnel to feed.py open?)`;
      appendLog(o, { ts, kind: "dash", file: "", bytes: 0, redactions: 0, upload: "", note: res.dash });
      if (pages.dash) { await pages.dash.close().catch(() => {}); pages.dash = null; }
    }
  }
  return res;
}

async function loop(o, ctx) {
  const pages = { vast: null, dash: null };
  let stop = false, failures = 0, n = 0;
  const onSig = () => { stop = true; log("stopping after this cycle…"); };
  process.on("SIGINT", onSig); process.on("SIGTERM", onSig);
  const t0 = Date.now();
  const max = o.once ? 1 : o.maxCycles;
  while (!stop) {
    const r = await cycle(o, ctx, pages, n);
    if (r.vast) log(`vast  ${r.vast}`);
    if (r.dash) log(`dash  ${r.dash}`);
    if (r.phaseWait) log(`waiting for PHASE=${o.phase} on the GPU machine (now: ${r.phaseWait}) - no timelapse frame yet`);
    if (r.phaseOver) { log(`PHASE moved on to "${r.phaseOver}" - ${o.phase} timelapse done`); break; }
    if (!r.ok) failures++;
    n++;
    if (max && n >= max) break;
    const next = t0 + n * o.interval * 1000;       // fixed 20 s grid; a slow cycle skips ahead, never piles up
    let wait = next - Date.now();
    if (wait < 0) { n += Math.ceil(-wait / (o.interval * 1000)); wait = t0 + n * o.interval * 1000 - Date.now(); }
    for (let w = 0; w < wait && !stop; w += 250) await sleep(Math.min(250, wait - w));
  }
  process.off("SIGINT", onSig); process.off("SIGTERM", onSig);
  return { cycles: n, failures, pages };
}

// ------------------------------------------------------------------ modes
async function launch(pw, o, { headed } = {}) {
  if (o.dryRun) {
    const browser = await pw.chromium.launch({ headless: !headed });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    return { ctx, close: () => browser.close() };
  }
  const repo = insideGitRepo(o.profile);
  if (repo) throw new Error(`--profile ${o.profile} is inside the git repo ${repo}; keep the Vast.ai login outside every repository (NFR-05)`);
  fs.mkdirSync(o.profile, { recursive: true, mode: 0o700 });
  const ctx = await pw.chromium.launchPersistentContext(o.profile, {
    headless: !headed, viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1,
  });
  return { ctx, close: () => ctx.close() };
}

async function modeLogin(pw, o) {
  const { ctx, close } = await launch(pw, o, { headed: true });
  const p = ctx.pages()[0] || await ctx.newPage();
  await p.goto(o.vastUrl, { waitUntil: "domcontentloaded" }).catch(() => {});
  log(`log in to Vast.ai in the window, open ${o.vastUrl}, then close the window (profile: ${o.profile})`);
  await new Promise((r) => ctx.on("close", r));
  await close().catch(() => {});
  return 0;
}

async function modeRun(pw, o) {
  fs.mkdirSync(o.out, { recursive: true });
  if (o.vast && !o.ssh) log("warning: no --ssh, the Vast.ai image is only saved locally (panel 1 stays empty)");
  if (o.ssh) {
    const c = uploadCommands(o, path.join(o.out, "latest-vast.jpg"));
    log(`upload: ${c.scp[0]} ... ${c.scp[1].slice(-2).join(" ")}  then  ssh ... '${c.mv[1].slice(-1)[0]}'`);
  }
  const { ctx, close } = await launch(pw, o, { headed: o.headed });
  if (o.dash && !o.phase) log("warning: no --phase, dashboard frames are not named/uploaded for the timelapse (train.mp4 / eval.mp4)");
  if (o.phase && !o.ssh) log("warning: --phase without --ssh, timelapse frames stay local (they must reach the GPU machine within 60 s)");
  log(`every ${o.interval} s · dashboard ${o.dashboard} · vast ${o.vast ? o.vastUrl : "off"} · phase ${o.phase || "-"} · out ${o.out}`);
  try {
    const r = await loop(o, ctx);
    log(`done: ${r.cycles} cycle(s), ${r.failures} with problems`);
    return o.once && r.failures ? 1 : 0;
  } finally {
    await close().catch(() => {});
  }
}

// fake key for the dry-run pages, built at run time so no key-shaped literal sits in the repository
const FAKE_KEY = ["sk", "test_abcdef0123456789abcdef"].join("-");
const FAKE_VAST = `<!doctype html><html><head><meta charset="utf-8"><title>Instances | Vast.ai (FAKE)</title>
<style>body{font:14px system-ui;margin:0;background:#f4f6fa;color:#111}nav{display:flex;gap:18px;align-items:center;
padding:12px 18px;background:#0b1730;color:#fff}nav .sp{flex:1}table{margin:18px;border-collapse:collapse;width:calc(100% - 36px);
background:#fff}td,th{padding:10px;border-bottom:1px solid #ddd;text-align:left}.lbl{color:#666;font-size:12px}
.card{margin:18px;padding:14px;background:#fff;border-radius:8px;display:flex;gap:16px;align-items:center}</style></head>
<body><nav><b>vast.ai (fake page for --dry-run)</b><span>Instances</span><span class="sp"></span>
<span class="lbl">Balance</span><span id="bal">12.34</span><span id="acct">someone.student@example.com</span></nav>
<div class="card"><span>Credit: $123.45</span><span>API key: 4f9c2d7e8b1a6f3c5d0e9a8b7c6d5e4f3a2b1c0d</span>
<label>Key <input id="k" value="${FAKE_KEY}"></label></div>
<table><tr><th>ID</th><th>GPU</th><th>Status</th><th>Price</th><th>Image</th></tr>
<tr><td>12345678</td><td>2x RTX 4090</td><td>running</td><td>$0.712/hr</td><td>vllm/vllm-openai:latest</td></tr></table>
</body></html>`;
const FAKE_SECRETS = ["#bal", "someone.student@example.com", "$123.45", "4f9c2d7e8b1a6f3c5d0e9a8b7c6d5e4f3a2b1c0d", "#k", "$0.712/hr"];

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function modeDryRun(pw, o) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shopsnap-capture-dry-"));
  o.out = path.join(tmp, "frames");
  fs.mkdirSync(o.out, { recursive: true });
  const show = { ...o, ssh: o.ssh || "root@<vast-host>", sshPort: o.sshPort };
  const c = uploadCommands(show, path.join(o.out, "vast-<UTC>.jpg"));
  console.log("[dry-run] a real run would upload each Vast.ai frame with:");
  console.log("  " + [c.scp[0], ...c.scp[1]].join(" "));
  console.log("  " + [c.mv[0], ...c.mv[1].slice(0, -1), `'${c.mv[1].slice(-1)[0]}'`].join(" "));
  if (!pw) {
    console.log("[dry-run] Playwright is not installed - browser part skipped.");
    console.log("          install: npm i -D playwright && npx playwright install chromium  (or set PLAYWRIGHT_MODULE)");
    console.log("[dry-run] OK (plan only)");
    return 0;
  }
  const port = await freePort();
  const feedPy = path.join(HERE, "feed.py");
  const py = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const feed = spawn(py, [feedPy, "--dry-run", "--port", String(port)], { stdio: ["ignore", "ignore", "pipe"] });
  let feedErr = "", vastTarget = null;
  const ready = new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error(`feed.py did not start: ${feedErr.trim()}`)), 15000);
    feed.stderr.on("data", (d) => {
      feedErr += d;
      const m = /vast=(\S+)/.exec(feedErr);
      if (m && !vastTarget) { vastTarget = m[1]; clearTimeout(to); resolve(); }
    });
    feed.on("exit", (code) => { clearTimeout(to); reject(new Error(`feed.py exited ${code}: ${feedErr.trim()}`)); });
  });
  const problems = [];
  let browserClose = null;
  try {
    await ready;
    o.dashboard = `http://127.0.0.1:${port}/`;
    o.dryRunTarget = vastTarget;
    o.fakeVastHtml = FAKE_VAST;
    o.maxCycles = Math.max(1, o.dryRunCycles);
    o.phase = o.phase || "train";
    o.dryRunFramesDir = path.join(tmp, "remote-frames");
    console.log(`[dry-run] feed.py --dry-run on ${o.dashboard} · vast.jpg -> ${vastTarget} · frames -> ${o.out}`);
    const { ctx, close } = await launch(pw, o, { headed: o.headed });
    browserClose = close;
    const r = await loop(o, ctx);

    // every fake secret must sit under an overlay
    const vp = r.pages.vast;
    await redactPage(vp, o);
    const uncovered = await vp.evaluate((secrets) => {
      const boxes = [...document.querySelectorAll("#__shopsnap_redact__ > div")].map((d) => d.getBoundingClientRect());
      const rectOf = (s) => {
        if (s.startsWith("#")) return document.querySelector(s).getBoundingClientRect();
        const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let t = tw.nextNode(); t; t = tw.nextNode()) {
          const i = t.nodeValue.indexOf(s);
          if (i >= 0) { const rg = document.createRange(); rg.setStart(t, i); rg.setEnd(t, i + s.length); return rg.getBoundingClientRect(); }
        }
        return null;
      };
      return secrets.filter((s) => {
        const r = rectOf(s);
        if (!r) return true;
        return !boxes.some((b) => b.left <= r.left + 1 && b.top <= r.top + 1 && b.right >= r.right - 1 && b.bottom >= r.bottom - 1);
      });
    }, FAKE_SECRETS);
    if (uncovered.length) problems.push(`not blurred: ${uncovered.join(", ")}`);
    const harmless = await vp.evaluate(() => {
      const boxes = [...document.querySelectorAll("#__shopsnap_redact__ > div")].map((d) => d.getBoundingClientRect());
      const td = [...document.querySelectorAll("td")].find((x) => x.textContent === "12345678").getBoundingClientRect();
      return !boxes.some((b) => b.left <= td.left && b.right >= td.right && b.top <= td.top && b.bottom >= td.bottom);
    });
    if (!harmless) problems.push("over-blurred: the instance ID column got an overlay");

    // dashboard: 1280x720, 4 panels, header fields, panel 1 shows the uploaded image
    const dp = r.pages.dash;
    await dp.waitForFunction(() => { const i = document.getElementById("vast-img"); return i && i.naturalWidth > 0 && i.offsetWidth > 100 && i.offsetHeight > 100 && getComputedStyle(i).display !== "none"; }, null, { timeout: 8000 })
      .catch(() => problems.push("panel 1 did not show the uploaded vast.jpg"));
    const info = await dp.evaluate(() => ({
      w: innerWidth, h: innerHeight, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
      panels: document.querySelectorAll("main > section").length,
      clock: document.getElementById("clock").textContent, nonce: document.getElementById("nonce").textContent,
      commit: document.getElementById("commit").textContent, phase: document.getElementById("phase").textContent,
      feed: document.getElementById("feed-text").textContent,
      gpus: document.querySelectorAll(".gpu").length, evals: document.querySelectorAll(".ev").length,
    }));
    if (info.w !== 1280 || info.h !== 720 || info.sw > 1280 || info.sh > 720) problems.push(`viewport/overflow ${info.w}x${info.h} scroll ${info.sw}x${info.sh}`);
    if (info.panels !== 4) problems.push(`${info.panels} panels instead of 4`);
    if (!/UTC$/.test(info.clock)) problems.push("no UTC clock");
    if (!info.gpus || !info.evals) problems.push("nvidia-smi or eval panel is empty");
    if (!/live/.test(info.feed)) problems.push(`feed badge: ${info.feed}`);
    // final frame after the image arrived
    const fin = await dp.screenshot({ type: "jpeg", quality: o.quality });
    saveFrame(o, "dash", fin, utcStamp());
    console.log(`[dry-run] ${r.cycles} cycle(s) · ${r.failures} with problems · dashboard ${info.w}x${info.h} · panels ${info.panels} · ` +
      `gpus ${info.gpus} · evals ${info.evals} · clock "${info.clock}" · nonce ${info.nonce} · phase ${info.phase} · feed ${info.feed}`);
    console.log(`[dry-run] frames: ${fs.readdirSync(o.out).sort().join(" ")}`);
    if (r.failures) problems.push(`${r.failures} cycle(s) reported problems (see log above)`);
    // timelapse: <phase>_0001.jpg … arrived in the "remote" frames folder, numbered 1..n, each <= 150 KB
    const got = fs.existsSync(o.dryRunFramesDir) ? fs.readdirSync(o.dryRunFramesDir).filter((f) => f.endsWith(".jpg")).sort() : [];
    const want = Array.from({ length: r.cycles }, (_, i) => `${o.phase}_${String(i + 1).padStart(4, "0")}.jpg`);
    if (got.join() !== want.join()) problems.push(`timelapse frames ${got.join(" ") || "(none)"} instead of ${want.join(" ")}`);
    const big = got.filter((f) => fs.statSync(path.join(o.dryRunFramesDir, f)).size > FRAME_MAX_BYTES);
    if (big.length) problems.push(`frames over 150 KB: ${big.join(" ")}`);
    console.log(`[dry-run] timelapse frames -> ${o.dryRunFramesDir}: ${got.join(" ")}`);
  } catch (e) {
    problems.push(String(e.message || e));
  } finally {
    if (browserClose) await browserClose().catch(() => {});
    feed.kill("SIGTERM");
  }
  if (problems.length) {
    console.log(`[dry-run] FAILED:\n  - ${problems.join("\n  - ")}\n  (frames kept in ${o.out})`);
    return 1;
  }
  console.log(`[dry-run] OK · secrets blurred: ${FAKE_SECRETS.length}/${FAKE_SECRETS.length} · frames in ${o.out}`);
  return 0;
}

// ------------------------------------------------------------------ main
async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`capture.mjs: ${e.message}`); return 2; }
  if (o.help) { process.stdout.write(HELP); return 0; }
  const pw = await loadPlaywright();
  if (o.dryRun) return modeDryRun(pw, o);
  if (!pw) {
    console.error("capture.mjs: Playwright not found. Install: npm i -D playwright && npx playwright install chromium (or set PLAYWRIGHT_MODULE=/path/to/playwright)");
    return 2;
  }
  if (o.login) return modeLogin(pw, o);
  return modeRun(pw, o);
}

// run only as a program: backcheck.mjs and e2e/gpu-scenes.mjs import the helpers above
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => { console.error(`capture.mjs: ${e.stack || e}`); process.exit(1); });
}

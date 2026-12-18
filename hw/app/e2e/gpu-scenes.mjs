#!/usr/bin/env node
// GPU scenes (README "ระบบหลักฐาน" ขั้นที่ 6) · runs on our machine against the web in GPU mode.
//
//   e2e       staff1 sends the first 10 items of ORDER through /submit → /results until every row is final
//             → admin1 /telemetry with both GPU groups `up`                         → evidence/gif/gpu-e2e.gif
//   load      admin1 /telemetry while the web keeps sending batches (run during `loadgen --config c3`)
//             → the counters of both GPU groups grow                               → evidence/gif/gpu-load.gif
//   failover  runs `loadgen.py --failover` on the GPU host over ssh (so second 0 is known), keeps the web busy
//             so web requests are in flight on GPU 1 when it is killed, cuts seconds 25–45
//             → GPU 1 turns `down`, GPU 0 keeps answering                         → evidence/gif/gpu-failover.gif
//
// Every scene checks what the GIF must show and exits 1 when it does not (the video and JSON are kept).
// The /telemetry counters only count requests the web itself sent (DESIGN 6.5), so load and failover
// feed the web with batches from --images while recording.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expand, loadPlaywright } from "../dashboard/capture.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FINAL = ["OK", "WARN", "ALERT", "INVALID", "ERROR"];
const VIEW = { width: 1280, height: 720 };
const DEFAULT_IMAGES = path.join(HERE, "fixtures", "files");

const HELP = `Usage: node gpu-scenes.mjs <e2e|load|failover> [options]

  --base URL          web on our machine               [SCENE_BASE_URL]  default http://127.0.0.1:3430
  --staff USER        default staff1 · --admin USER default admin1 · password from $SCENE_PASSWORD
                      (default: the seed password of web/db/seed.ts)
  --out-dir DIR       GIF folder                                          default <hw>/evidence/gif
  --work DIR          video + JSON of the run                             default <tmp>/shopsnap-gpu-scenes/<scene>-<UTC>
  --gpu0 TEXT         substring of GPU 0's upstream                       default :8001
  --gpu1 TEXT         substring of GPU 1's upstream                       default :8002
  --no-gif            keep only the video and JSON

  e2e       --hidden DIR      hidden_eval/ with manifest.csv (outside the repo)   [HW_HIDDEN]
            --nonce NONCE     ORDER = ids sorted by sha256("<nonce>:<id>")        [NONCE] default 26wzgy4vof17
            --ssh / --ssh-port  also count each request_id in the GPU host's nginx_access.log
  load      --images DIR      valid images the web keeps sending                  default e2e/fixtures/files/kA_f90_d100_<n>.jpg
            --seconds N       recorded window after 10 s of traffic               default 20
  failover  --ssh USER@HOST --ssh-port P   run loadgen on the GPU host (needs ~/hw/env.sh there)
            --failover-cmd CMD             instead of ssh: local command that starts the 90 s run
                                           (t0 = its "[loadgen] failover ... t0=<UTC>" line, else its start)
            --images DIR      as for load

  ffmpeg / GIF: python3 <hw>/test/tools/make_gifs.py --one ([PYTHON] · [MAKE_GIFS] · [FFMPEG])
  Playwright: npm i in hw/app/e2e (or PLAYWRIGHT_MODULE=/path/to/playwright)
`;

function parseArgs(argv) {
  const env = process.env;
  const o = {
    scene: argv[0], base: env.SCENE_BASE_URL || "http://127.0.0.1:3430",
    staff: "staff1", admin: "admin1", password: env.SCENE_PASSWORD || "Hw-test-pass",
    outDir: path.resolve(HERE, "..", "..", "evidence", "gif"), work: "",
    gpu0: ":8001", gpu1: ":8002", gif: true,
    hidden: env.HW_HIDDEN || "", nonce: env.NONCE || "26wzgy4vof17",
    images: DEFAULT_IMAGES, seconds: 20,
    ssh: "", sshPort: "", failoverCmd: "",
    python: env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
    makeGifs: env.MAKE_GIFS || path.resolve(HERE, "..", "..", "test", "tools", "make_gifs.py"),
  };
  if (!["e2e", "load", "failover"].includes(o.scene)) throw new Error("first argument: e2e | load | failover (--help)");
  for (let i = 1; i < argv.length; i++) {
    const k = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Error(`${k} needs a value`); return argv[++i]; };
    switch (k) {
      case "--base": o.base = val(); break;
      case "--staff": o.staff = val(); break;
      case "--admin": o.admin = val(); break;
      case "--out-dir": o.outDir = expand(val()); break;
      case "--work": o.work = expand(val()); break;
      case "--gpu0": o.gpu0 = val(); break;
      case "--gpu1": o.gpu1 = val(); break;
      case "--no-gif": o.gif = false; break;
      case "--hidden": o.hidden = val(); break;
      case "--nonce": o.nonce = val(); break;
      case "--images": o.images = expand(val()); break;
      case "--seconds": o.seconds = Number(val()); break;
      case "--ssh": o.ssh = val(); break;
      case "--ssh-port": o.sshPort = val(); break;
      case "--failover-cmd": o.failoverCmd = val(); break;
      default: throw new Error(`unknown option ${k}`);
    }
  }
  if (o.scene === "e2e" && !o.hidden) throw new Error("e2e needs --hidden <hidden_eval dir> (or HW_HIDDEN)");
  if (o.scene === "failover" && !o.ssh && !o.failoverCmd) throw new Error("failover needs --ssh USER@HOST or --failover-cmd");
  if (!(o.seconds > 0 && o.seconds <= 20)) throw new Error("--seconds must be 1..20 (GIF cap 20 s)");
  o.hidden = o.hidden && expand(o.hidden);
  o.work ||= path.join(os.tmpdir(), "shopsnap-gpu-scenes", `${o.scene}-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`);
  return o;
}

const log = (...a) => console.error(`[scene ${new Date().toISOString().slice(11, 19)}Z]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sshArgs = (o) => [...(o.sshPort ? ["-p", String(o.sshPort)] : []), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", o.ssh];

// ------------------------------------------------------------------ web helpers
async function login(page, user, password) {
  await page.goto("/login");
  await page.getByTestId("login-username").fill(user);
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-submit").click();
  await page.waitForURL((u) => !/\/login(\?|#|$)/.test(u.pathname), { timeout: 20_000 });
}

/** One batch through /submit (≤ 30 files). Returns the HTTP status of POST /api/batches. */
async function submit(page, files) {
  await page.goto("/submit");
  await page.getByTestId("submit-files").setInputFiles(files);
  await page.getByTestId("submit-urgent").setChecked(false);
  const resp = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/batches",
    { timeout: 120_000 });
  await page.getByTestId("submit-send").click();
  return (await resp).status();
}

const readRows = (page) => page.getByTestId("result-row").evaluateAll((els) => els.map((e) => ({
  item: e.dataset.item ?? "", status: e.dataset.status ?? "", upstream: e.dataset.upstream ?? "", requestId: e.dataset.requestId ?? "",
})));
const readUpstreams = (page) => page.getByTestId("upstream-row").evaluateAll((els) => els.map((e) => ({
  upstream: e.dataset.upstream ?? "", state: e.dataset.state ?? "", count: Number(e.dataset.count ?? "NaN"),
})));
const readPending = async (page) => Number((await page.getByTestId("telemetry-pending").textContent().catch(() => "")) || "NaN");
const group = (ups, needle) => ups.find((u) => u.upstream.split(",").some((x) => x.trim().includes(needle)));

/** Keeps the normal queue at 40–70 items so web requests are always in flight on both GPU groups. */
function startFeeder(staffPage, adminPage, images) {
  let stop = false, sent = 0, i = 0;
  const done = (async () => {
    while (!stop) {
      const pending = await readPending(adminPage);
      if (!(pending >= 40)) {
        const files = Array.from({ length: 30 }, () => images[i++ % images.length]);
        const st = await submit(staffPage, files).catch((e) => `error ${e.message.split("\n")[0]}`);
        if (st === 201) sent += 30; else log(`feeder: POST /api/batches → ${st}`);
      }
      await sleep(2000);
    }
  })();
  return { stop: async () => { stop = true; await done; return sent; } };
}

function listImages(dir) {
  // the fixture folder also holds files made to be rejected (G2); one of them fails a whole batch
  const ok = dir === DEFAULT_IMAGES ? /^kA_f90_d100_\d+\.jpg$/ : /\.(jpe?g|png)$/i;
  const files = fs.readdirSync(dir).filter((f) => ok.test(f)).sort().map((f) => path.join(dir, f));
  if (!files.length) throw new Error(`no .jpg/.png in ${dir}`);
  return files;
}

/** README "ORDER": manifest ids sorted by sha256("<nonce>:<id>") as hex. */
export function orderIds(ids, nonce) {
  const h = (id) => crypto.createHash("sha256").update(`${nonce}:${id}`).digest("hex");
  return [...ids].sort((a, b) => (h(a) < h(b) ? -1 : h(a) > h(b) ? 1 : 0));
}

// ------------------------------------------------------------------ recording
async function recorded(browser, o) {
  const ctx = await browser.newContext({ baseURL: o.base, viewport: VIEW, recordVideo: { dir: o.work, size: VIEW } });
  const page = await ctx.newPage();
  return { ctx, page, t0: Date.now() };   // t0 ≈ first video frame
}

async function finish(o, rec, name, ss, t) {
  const video = rec.page.video();
  await rec.ctx.close();
  const webm = path.join(o.work, `${name}.webm`);
  fs.copyFileSync(await video.path(), webm);
  if (!o.gif) return { webm };
  const gif = path.join(o.outDir, `${name}.gif`);
  const args = [o.makeGifs, "--one", webm, gif, ...(ss != null ? ["--ss", ss.toFixed(2)] : []), ...(t != null ? ["--t", t.toFixed(2)] : [])];
  const r = spawnSync(o.python, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`make_gifs failed (${r.status}): ${r.stderr || r.stdout || r.error}`);
  log(`GIF ${r.stdout.trim()}`);
  return { webm, gif };
}

// ------------------------------------------------------------------ scenes
async function sceneE2E(browser, o) {
  const manifest = fs.readFileSync(path.join(o.hidden, "manifest.csv"), "utf8").trim().split(/\r?\n/).slice(1).map((l) => l.split(",")[0]);
  const ids = orderIds(manifest, o.nonce).slice(0, 10);
  const files = ids.map((id) => {
    const f = fs.readdirSync(o.hidden).find((n) => n.startsWith(`${id}.`) && n !== "manifest.csv");
    if (!f) throw new Error(`${id}: not found in ${o.hidden}`);
    return path.join(o.hidden, f);
  });
  log(`ORDER[0..9] = ${ids.join(" ")}`);
  const rec = await recorded(browser, o);
  const { page } = rec;
  await login(page, o.staff, o.password);
  const st = await submit(page, files);
  if (st !== 201) throw new Error(`POST /api/batches → ${st}`);
  await page.goto("/results");
  const stem = (s) => s.replace(/\.[^.]+$/, "");
  let mine = [];
  const until = Date.now() + 300_000;
  for (;;) {
    mine = (await readRows(page)).filter((r) => ids.includes(stem(r.item)));
    if (mine.length >= 10 && mine.every((r) => FINAL.includes(r.status))) break;
    if (Date.now() > until) throw new Error(`rows final: ${mine.filter((r) => FINAL.includes(r.status)).length}/10 after 300 s`);
    await sleep(1000);
  }
  await sleep(3000);
  await rec.ctx.clearCookies();
  await login(page, o.admin, o.password);
  await page.goto("/telemetry");
  let ups = [];
  for (let k = 0; k < 12; k++) {
    ups = await readUpstreams(page);
    if (group(ups, o.gpu0)?.state === "up" && group(ups, o.gpu1)?.state === "up") break;
    await sleep(1000);
  }
  await sleep(3000);
  const out = await finish(o, rec, "gpu-e2e");

  const rows = ids.map((id, k) => {
    const r = mine.filter((x) => stem(x.item) === id).at(-1);
    return { order: k + 1, id, status: r?.status ?? "", upstream: r?.upstream ?? "", request_id: r?.requestId ?? "" };
  });
  if (mine.length > 10) log(`warning: /results has ${mine.length} rows for these ids (earlier runs) · the latest row of each is used`);
  if (o.ssh) {   // count each request_id in the GPU host's access log (README C1)
    const want = rows.map((r) => r.request_id).filter((x) => /^[0-9a-f]{16,64}$/i.test(x));
    const g = spawnSync("ssh", [...sshArgs(o), `grep -h -o -F ${want.map((x) => `-e ${x}`).join(" ")} ~/hw/results/serving/nginx_access.log`], { encoding: "utf8" });
    const seen = new Set((g.stdout || "").split(/\s+/).filter(Boolean));
    for (const r of rows) r.in_nginx_log = seen.has(r.request_id);
  }
  const problems = [];
  if (rows.some((r) => !r.request_id)) problems.push("a row has no data-request-id");
  if (!rows.some((r) => r.upstream.includes(o.gpu0)) || !rows.some((r) => r.upstream.includes(o.gpu1))) problems.push("the 10 rows were not answered by both GPU groups");
  if (group(ups, o.gpu0)?.state !== "up" || group(ups, o.gpu1)?.state !== "up") problems.push(`telemetry not both up: ${JSON.stringify(ups)}`);
  if (rows.some((r) => r.in_nginx_log === false)) problems.push("a request_id is missing from nginx_access.log");
  const md = rows.map((r) => `| ${r.order} | \`${r.id}\` | ${r.status} | \`${r.upstream}\` | \`${r.request_id}\` | ${r.in_nginx_log === undefined ? "" : r.in_nginx_log ? "✅" : "❌"} |`).join("\n");
  fs.writeFileSync(path.join(o.work, "gpu-e2e.json"), JSON.stringify({ ids, rows, telemetry: ups, problems, ...out }, null, 2));
  fs.writeFileSync(path.join(o.work, "gpu-e2e-rows.md"), `${md}\n`);
  console.log(`rows for results/deploy/E2E.md:\n${md}`);
  return problems;
}

/** Shared by load and failover: recorded admin /telemetry + unrecorded staff feeding the web. */
async function busyTelemetry(browser, o) {
  const images = listImages(o.images);
  const staffCtx = await browser.newContext({ baseURL: o.base, viewport: VIEW });
  const staff = await staffCtx.newPage();
  await login(staff, o.staff, o.password);
  const rec = await recorded(browser, o);
  await login(rec.page, o.admin, o.password);
  await rec.page.goto("/telemetry");
  const feeder = startFeeder(staff, rec.page, images);
  return { rec, feeder, staffCtx };
}

async function sceneLoad(browser, o) {
  const { rec, feeder, staffCtx } = await busyTelemetry(browser, o);
  await sleep(10_000);
  const tStart = Date.now();
  const first = await readUpstreams(rec.page);
  await sleep(o.seconds * 1000);
  const last = await readUpstreams(rec.page);
  const sent = await feeder.stop();
  await staffCtx.close();
  const out = await finish(o, rec, "gpu-load", (tStart - rec.t0) / 1000, o.seconds);
  const grew = (needle) => (group(last, needle)?.count ?? 0) > (group(first, needle)?.count ?? Infinity);
  const problems = [];
  for (const [n, g] of [["GPU 0", o.gpu0], ["GPU 1", o.gpu1]]) if (!grew(g)) problems.push(`${n} (${g}) counter did not grow`);
  fs.writeFileSync(path.join(o.work, "gpu-load.json"), JSON.stringify({ first, last, web_items_sent: sent, problems, ...out }, null, 2));
  log(`counters ${JSON.stringify(first.map((u) => [u.upstream, u.count]))} → ${JSON.stringify(last.map((u) => [u.upstream, u.count]))}`);
  return problems;
}

function startFailover(o) {
  const cmd = o.failoverCmd
    ? { file: o.failoverCmd, args: [], shell: true }
    : { file: "ssh", args: [...sshArgs(o), "source ~/hw/env.sh && cd ~/hw/app/ai && python3 loadgen/loadgen.py --failover"], shell: false };
  const started = Date.now();
  const p = spawn(cmd.file, cmd.args, { shell: cmd.shell, stdio: ["ignore", "pipe", "pipe"] });
  let t0 = null;
  const onLine = (d) => {
    for (const line of String(d).split(/\r?\n/).filter(Boolean)) {
      console.error(`  | ${line}`);
      const m = /\[loadgen\] failover .*t0=(\S+)/.exec(line);
      if (m && t0 === null && !Number.isNaN(Date.parse(m[1]))) t0 = Date.parse(m[1]);
    }
  };
  p.stdout.on("data", onLine);
  p.stderr.on("data", onLine);
  const exit = new Promise((r) => p.on("close", r));
  return { t0: () => t0 ?? started, exit };
}

async function sceneFailover(browser, o) {
  const { rec, feeder, staffCtx } = await busyTelemetry(browser, o);
  await sleep(8_000);   // queue filled: web requests in flight on both GPU groups before second 0
  const run = startFailover(o);
  const timeline = [];
  for (;;) {
    const t = (Date.now() - run.t0()) / 1000;
    const ups = await readUpstreams(rec.page);
    timeline.push({ t: Math.round(t * 10) / 10, gpu0: group(ups, o.gpu0) ?? null, gpu1: group(ups, o.gpu1) ?? null });
    if (t >= 50) break;
    await sleep(1000);
  }
  const t0 = run.t0();
  const sent = await feeder.stop();
  await staffCtx.close();
  const out = await finish(o, rec, "gpu-failover", (t0 + 25_000 - rec.t0) / 1000, 20);
  const code = await run.exit;

  const at = (s) => timeline.filter((x) => x.t <= s).at(-1);
  const down = timeline.find((x) => x.t >= 28 && x.gpu1?.state === "down");
  const problems = [];
  if (!down) problems.push("GPU 1 never showed `down` after second 28");
  else if (down.t > 45) problems.push(`GPU 1 turned down at second ${down.t} (GIF window ends at 45)`);
  if (timeline.some((x) => x.t < 28 && x.gpu1?.state === "down")) problems.push("GPU 1 was already down before the stop");
  if (!((at(45)?.gpu0?.count ?? 0) > (at(25)?.gpu0?.count ?? Infinity))) problems.push("GPU 0 counter did not grow in seconds 25–45");
  if (at(45)?.gpu0?.state !== "up") problems.push("GPU 0 not up at second 45");
  if (code !== 0) problems.push(`failover command exit ${code}`);
  fs.writeFileSync(path.join(o.work, "gpu-failover.json"),
    JSON.stringify({ t0_utc: new Date(t0).toISOString(), gpu1_down_at_s: down?.t ?? null, web_items_sent: sent, timeline, problems, ...out }, null, 2));
  log(`GPU 1 down at second ${down?.t ?? "-"} · GPU 0 count ${at(25)?.gpu0?.count} → ${at(45)?.gpu0?.count}`);
  return problems;
}

// ------------------------------------------------------------------ main
async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) { process.stdout.write(HELP); return 0; }
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`gpu-scenes.mjs: ${e.message}`); return 2; }
  const pw = await loadPlaywright();
  if (!pw) { console.error("gpu-scenes.mjs: Playwright not found (npm i in hw/app/e2e, or PLAYWRIGHT_MODULE)"); return 2; }
  fs.mkdirSync(o.work, { recursive: true });
  fs.mkdirSync(o.outDir, { recursive: true });
  log(`${o.scene} · web ${o.base} · work ${o.work}`);
  const browser = await pw.chromium.launch();
  try {
    const problems = await { e2e: sceneE2E, load: sceneLoad, failover: sceneFailover }[o.scene](browser, o);
    for (const p of problems) log(`PROBLEM: ${p}`);
    log(problems.length ? `${o.scene}: ${problems.length} problem(s) · re-record before submitting` : `${o.scene}: OK`);
    return problems.length ? 1 : 0;
  } finally {
    await browser.close().catch(() => {});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => { console.error(`gpu-scenes.mjs: ${e.stack || e}`); process.exit(1); });
}

#!/usr/bin/env node
/**
 * SimGrid 16-iPhone Live Fleet Choreography & Stress Script
 *
 * Leases all 16 booted iPhones across multi-tenant cohorts (rork, vibecode, replit, claude-agent),
 * drives all 16 concurrently through live UI waves (appearance ripple, parallel app/URL launches,
 * synchronized swipes, accessibility-tree + screenshot probes), and reports live host telemetry.
 *
 * Usage:
 *   node scripts/choreo-16.mjs [--loop | --rounds N] [--fast] [--json out.json]
 *        [--url http://127.0.0.1:8787] [--api-key <key>]
 *
 * --json rewrites a latency report (per-stage p50/p95/max over every round so far) after each round.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";


const args = process.argv.slice(2);
function getFlag(name, fallback = null) {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : fallback;
}
const ROUNDS = Number(getFlag("--rounds", 0)) || 0;
const LOOP = args.includes("--loop") && !ROUNDS;
const JSON_OUT = getFlag("--json");
const FAST = args.includes("--fast");
const KEEP_LEASES = args.includes("--keep-leases");
const BASE_URL = (getFlag("--url") || process.env.SIMGRID_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const API_KEY = getFlag("--api-key") || process.env.SIMGRID_API_KEY || "";

const TENANT_WORKLOADS = [
  // Cohort 1: Rork
  { owner: "rork", action: { action: "openUrl", url: "https://rork.app" }, label: "rork.app" },
  { owner: "rork", action: { action: "openUrl", url: "https://news.ycombinator.com" }, label: "HN" },
  { owner: "rork", action: { action: "openUrl", url: "https://github.com/ashvinar/simgrid" }, label: "GitHub" },
  { owner: "rork", action: { action: "openUrl", url: "https://apple.com" }, label: "apple.com" },
  // Cohort 2: Vibecode
  { owner: "vibecode", action: { action: "openUrl", url: "https://mountthor.com" }, label: "mountthor.com" },
  { owner: "vibecode", action: { action: "openUrl", url: "https://simdeck.sh" }, label: "simdeck.sh" },
  { owner: "vibecode", action: { action: "openUrl", url: "https://vercel.com" }, label: "vercel.com" },
  { owner: "vibecode", action: { action: "openUrl", url: "https://linear.app" }, label: "linear.app" },
  // Cohort 3: Replit Mobile
  { owner: "replit", action: { action: "openUrl", url: "https://replit.com" }, label: "replit.com" },
  { owner: "replit", action: { action: "openUrl", url: "https://stripe.com" }, label: "stripe.com" },
  { owner: "replit", action: { action: "openUrl", url: "https://cloudflare.com" }, label: "cloudflare.com" },
  { owner: "replit", action: { action: "openUrl", url: "https://wikipedia.org" }, label: "wikipedia.org" },
  // Cohort 4: Autonomous iOS Agents (native iOS apps)
  { owner: "claude-agent", action: { action: "launch", bundleId: "com.apple.Preferences" }, label: "Settings" },
  // Not Maps: on the simslim runtime it spins reconnecting to the navigation service and logs
  // ~17k lines/s, which costs ~3.5 cores in Maps + diagnosticd (see BENCHMARK_LIVE.md).
  { owner: "claude-agent", action: { action: "launch", bundleId: "com.apple.mobilecal" }, label: "Calendar" },
  { owner: "claude-agent", action: { action: "launch", bundleId: "com.apple.MobileAddressBook" }, label: "Contacts" },
  { owner: "claude-agent", action: { action: "launch", bundleId: "com.apple.reminders" }, label: "Reminders" },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (ms) => sleep(FAST ? Math.round(ms * 0.45) : ms);

function headers(extra = {}) {
  return {
    "Content-Type": "application/json",
    ...(API_KEY ? { "X-SimGrid-Key": API_KEY, Authorization: `Bearer ${API_KEY}` } : {}),
    ...extra,
  };
}

async function api(path, options = {}) {
  const started = performance.now();
  const resp = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: headers(options.headers),
  });
  const ms = Math.round(performance.now() - started);
  const ct = resp.headers.get("content-type") || "";
  const data = ct.includes("application/json") ? await resp.json() : await resp.arrayBuffer();
  if (!resp.ok) {
    const msg = data?.error?.message || data?.error || `HTTP ${resp.status}`;
    throw new Error(`${options.method || "GET"} ${path}: ${msg}`);
  }
  return { data, ms };
}

function percentile(nums, p) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function printTelemetry(tag) {
  try {
    const { data: pool } = await api("/api/v1/pool");
    const h = pool.host || {};
    const s = pool.summary || {};
    const ramUsed = h.ramUsedGb ?? h.simulatorRamGb ?? "?";
    const ramTotal = h.ramTotalGb ?? h.hostRamGb ?? 64;
    const cpuIdle = h.cpuIdlePercent ?? "?";
    const cost = pool.economics?.costPerSimHourUsd ?? 0.0625;
    console.log(
      `[telemetry:${tag}] booted=${s.booted}/${s.total} leased=${s.leased} | RAM=${ramUsed}/${ramTotal}GB | CPU idle=${cpuIdle}% | $${cost}/sim-hr`
    );
  } catch (err) {
    console.log(`[telemetry:${tag}] unavailable (${err.message})`);
  }
}

// stage name -> every per-simulator latency (ms) recorded so far, plus failure count
const stageStats = new Map();
const runStartedAt = new Date().toISOString();
let roundsCompleted = 0;

async function writeReport() {
  if (!JSON_OUT) return;
  const stages = {};
  for (const [name, st] of stageStats) {
    stages[name] = {
      samples: st.latencies.length,
      failed: st.failed,
      p50Ms: percentile(st.latencies, 50),
      p95Ms: percentile(st.latencies, 95),
      maxMs: st.latencies.length ? Math.max(...st.latencies) : 0,
      wallMs: { p50: percentile(st.walls, 50), max: st.walls.length ? Math.max(...st.walls) : 0 },
      errors: st.errors,
    };
  }
  const report = {
    startedAt: runStartedAt,
    updatedAt: new Date().toISOString(),
    url: BASE_URL,
    simulators: activeSessions.length,
    rounds: roundsCompleted,
    fast: FAST,
    stages,
  };
  await mkdir(path.dirname(path.resolve(JSON_OUT)), { recursive: true });
  await writeFile(JSON_OUT, `${JSON.stringify(report, null, 2)}\n`);
}

async function runParallel(stage, sessions, fn) {
  const started = performance.now();
  const settled = await Promise.allSettled(
    sessions.map(async (s, i) => {
      const t0 = performance.now();
      const res = await fn(s, i);
      // Prefer the request's own latency: wall time would include a stage's deliberate stagger.
      return { name: s.name, ms: res?.ms ?? Math.round(performance.now() - t0), res };
    })
  );
  const totalMs = Math.round(performance.now() - started);
  const ok = settled.filter((r) => r.status === "fulfilled").map((r) => r.value);
  const fail = settled.filter((r) => r.status === "rejected").map((r) => r.reason?.message || String(r.reason));
  const latencies = ok.map((x) => x.ms);
  const st = stageStats.get(stage) || { latencies: [], walls: [], failed: 0, errors: [] };
  st.latencies.push(...latencies);
  st.walls.push(totalMs);
  st.failed += fail.length;
  for (const msg of fail) {
    if (st.errors.length < 5 && !st.errors.includes(msg)) st.errors.push(msg);
  }
  stageStats.set(stage, st);
  return {
    totalMs,
    succeeded: ok.length,
    failed: fail.length,
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    errors: fail.slice(0, 3),
  };
}

let activeSessions = [];
let stopping = false;

async function releaseAll() {
  if (!activeSessions.length || KEEP_LEASES) return;
  const toRelease = [...activeSessions];
  activeSessions = [];
  console.log(`\n[cleanup] Releasing ${toRelease.length} leased sessions back to warm pool...`);
  await Promise.allSettled(
    toRelease.map((s) => api(`/api/v1/sessions/${encodeURIComponent(s.sessionId)}?reset=true`, { method: "DELETE" }))
  );
  console.log("[cleanup] All sessions released.");
}

process.on("SIGINT", async () => {
  if (stopping) process.exit(130);
  stopping = true;
  await releaseAll();
  process.exit(0);
});
process.on("SIGTERM", async () => {
  if (stopping) process.exit(143);
  stopping = true;
  await releaseAll();
  process.exit(0);
});

async function main() {
  console.log("==================================================================");
  console.log("  SimGrid — All-16 Live iPhone Fleet Choreography & Stress Runner");
  const modeLabel = LOOP ? "CONTINUOUS LOOP" : ROUNDS > 1 ? `${ROUNDS} ROUNDS` : "SINGLE PASS";
  console.log(`  Target: ${BASE_URL} | Mode: ${modeLabel}${FAST ? " (FAST)" : ""}`);
  console.log("==================================================================");

  const { data: pool } = await api("/api/v1/pool");
  const booted = (pool.simulators || []).filter((s) => s.state === "Booted");
  if (booted.length === 0) {
    throw new Error("No booted simulators found in /api/v1/pool");
  }
  console.log(`[init] Discovered ${booted.length} booted simulators (mode=${pool.mode}).`);

  // Release any leftover demo leases from prior interrupted runs
  const existing = (pool.simulators || []).filter((s) => s.session || s.lease);
  if (existing.length > 0) {
    console.log(`[init] Found ${existing.length} already-leased simulator(s); using available idle sims.`);
  }

  const idleSims = booted.filter((s) => !s.session && !s.lease);
  const targetCount = Math.min(16, idleSims.length);
  console.log(`[lease] Acquiring ${targetCount} concurrent multi-tenant sessions in parallel...`);

  const leasedResults = await Promise.allSettled(
    idleSims.slice(0, targetCount).map(async (sim, i) => {
      const spec = TENANT_WORKLOADS[i % TENANT_WORKLOADS.length];
      const { data } = await api("/api/v1/sessions", {
        method: "POST",
        body: JSON.stringify({
          owner: spec.owner,
          udid: sim.udid,
          ttlSeconds: 1800,
          metadata: { choreoIndex: i + 1, workload: spec.label },
        }),
      });
      return {
        sessionId: data.session.id || data.session.sessionId,
        udid: sim.udid,
        name: sim.name,
        owner: spec.owner,
        spec,
      };
    })
  );

  activeSessions = leasedResults.filter((r) => r.status === "fulfilled").map((r) => r.value);
  console.log(`[lease] Acquired ${activeSessions.length}/${targetCount} live iPhone sessions.`);
  if (activeSessions.length === 0) {
    throw new Error("Could not acquire any simulator sessions.");
  }

  let round = 0;
  do {
    round += 1;
    console.log(`\n--- Round ${round} (${activeSessions.length} live iPhones) ---`);
    await printTelemetry(`r${round}-start`);

    // Stage 1: Home + Diagonal Dark/Light Ripple Wave across all 16
    console.log("[stage 1/5] Parallel Home + Dark/Light diagonal wave across all 16...");
    const homeRes = await runParallel("home", activeSessions, (s) =>
      api(`/api/v1/sessions/${encodeURIComponent(s.sessionId)}/action`, {
        method: "POST",
        body: JSON.stringify({ action: "home" }),
      })
    );
    console.log(`  home -> ${homeRes.succeeded}/${activeSessions.length} ok (wall=${homeRes.totalMs}ms, p50=${homeRes.p50}ms, p95=${homeRes.p95}ms)`);
    await pause(800);

    const waveRes = await runParallel("toggleAppearance", activeSessions, async (s, i) => {
      await sleep(i * (FAST ? 45 : 90));
      return api(`/api/v1/sessions/${encodeURIComponent(s.sessionId)}/action`, {
        method: "POST",
        body: JSON.stringify({ action: "toggleAppearance" }),
      });
    });
    console.log(`  appearance wave -> ${waveRes.succeeded}/${activeSessions.length} ok (wall=${waveRes.totalMs}ms)`);
    await pause(1200);

    // Stage 2: Parallel Multi-Tenant App & URL Launches on all 16
    console.log("[stage 2/5] Launching distinct web & native iOS apps across all 16 (Rork / Vibecode / Replit / Agents)...");
    const launchRes = await runParallel("launchOrOpenUrl", activeSessions, (s) =>
      api(`/api/v1/sessions/${encodeURIComponent(s.sessionId)}/action`, {
        method: "POST",
        body: JSON.stringify(s.spec.action),
      })
    );
    console.log(
      `  launch/openUrl -> ${launchRes.succeeded}/${activeSessions.length} ok (wall=${launchRes.totalMs}ms, p50=${launchRes.p50}ms, p95=${launchRes.p95}ms)`
    );
    if (launchRes.errors.length) console.log(`  notes: ${launchRes.errors.join(" | ")}`);
    await pause(3200);

    // Stage 3: Synchronized Scroll/Swipe Dance across all 16
    console.log("[stage 3/5] Synchronized scroll-down + scroll-up choreography on all 16...");
    const swipeDown = await runParallel("swipe", activeSessions, (s) =>
      api(`/api/v1/sessions/${encodeURIComponent(s.sessionId)}/action`, {
        method: "POST",
        body: JSON.stringify({
          action: "swipe",
          fromX: 0.5,
          fromY: 0.74,
          toX: 0.5,
          toY: 0.26,
          durationMs: 320,
        }),
      })
    );
    console.log(`  swipe up (scroll down) -> ${swipeDown.succeeded}/${activeSessions.length} ok (wall=${swipeDown.totalMs}ms, p50=${swipeDown.p50}ms)`);
    if (swipeDown.errors.length) console.log(`  notes: ${swipeDown.errors.join(" | ")}`);
    await pause(1400);

    const swipeUp = await runParallel("swipe", activeSessions, (s) =>
      api(`/api/v1/sessions/${encodeURIComponent(s.sessionId)}/action`, {
        method: "POST",
        body: JSON.stringify({
          action: "swipe",
          fromX: 0.5,
          fromY: 0.3,
          toX: 0.5,
          toY: 0.76,
          durationMs: 320,
        }),
      })
    );
    console.log(`  swipe down (scroll up) -> ${swipeUp.succeeded}/${activeSessions.length} ok (wall=${swipeUp.totalMs}ms, p50=${swipeUp.p50}ms)`);
    await pause(1200);

    // Stage 4: Parallel AI-Agent Accessibility Tree + Heartbeat Probe across all 16
    console.log("[stage 4/5] Parallel AI-agent accessibility-tree + heartbeat sweep on all 16...");
    const axRes = await runParallel("accessibilityTree", activeSessions, async (s) => {
      await api(`/api/v1/sessions/${encodeURIComponent(s.sessionId)}/heartbeat`, {
        method: "POST",
        body: JSON.stringify({ ttlSeconds: 1800 }),
      });
      const tree = await api(`/api/v1/sessions/${encodeURIComponent(s.sessionId)}/accessibility-tree?maxDepth=3`);
      // SimDeck answers 200 with no roots when its native AX snapshot times out; that is a failed probe.
      if (tree.data?.fallbackReason && !tree.data?.roots?.length) {
        throw new Error(`accessibility-tree empty: ${tree.data.fallbackReason}`);
      }
      return tree;
    });
    console.log(`  a11y + heartbeat -> ${axRes.succeeded}/${activeSessions.length} ok (wall=${axRes.totalMs}ms, p50=${axRes.p50}ms, p95=${axRes.p95}ms)`);
    if (axRes.errors.length) console.log(`  notes: ${axRes.errors.join(" | ")}`);
    await printTelemetry(`r${round}-peak`);
    await pause(1200);

    // Stage 5: Reverse Appearance Ripple + Home
    console.log("[stage 5/5] Reverse appearance wave + SpringBoard Home across all 16...");
    await runParallel("toggleAppearance", activeSessions, async (s, i) => {
      await sleep((activeSessions.length - 1 - i) * (FAST ? 40 : 80));
      return api(`/api/v1/sessions/${encodeURIComponent(s.sessionId)}/action`, {
        method: "POST",
        body: JSON.stringify({ action: "toggleAppearance" }),
      });
    });
    await pause(900);

    await runParallel("home", activeSessions, (s) =>
      api(`/api/v1/sessions/${encodeURIComponent(s.sessionId)}/action`, {
        method: "POST",
        body: JSON.stringify({ action: "home" }),
      })
    );
    await printTelemetry(`r${round}-end`);
    roundsCompleted = round;
    await writeReport();

    if ((LOOP || round < ROUNDS) && !stopping) {
      await pause(1800);
    }
  } while ((LOOP || round < ROUNDS) && !stopping);

  await releaseAll();
  console.log("\n[done] 16-iPhone choreography complete.");
}

main().catch(async (err) => {
  console.error(`\n[error] ${err.message}`);
  await releaseAll();
  process.exit(1);
});

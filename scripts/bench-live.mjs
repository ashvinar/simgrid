#!/usr/bin/env node
/**
 * SimGrid live stream benchmark.
 *
 * Attaches one headless viewer per booted simulator to the loopback H.264 bridge
 * (WS /api/v1/simulators/:udid/h264), measures what a browser tile would receive
 * (time to first frame, delivered fps, inter-frame gaps, stalls, bitrate), and
 * snapshots SimDeck encoder metrics, host CPU/RAM/swap and per-simulator memory
 * before and after the run. Writes one raw JSON document.
 *
 * Usage:
 *   node scripts/bench-live.mjs [--duration 30] [--profile low] [--fps 15] [--streams 16] [--codec auto|hardware|software]
 *        [--label name] [--out benchmarks/name.json]
 *        [--url http://127.0.0.1:8787] [--simdeck http://127.0.0.1:4310] [--api-key <key>]
 *        [--events-url http://127.0.0.1:8787]
 *
 * --events-url names the SimGrid server whose /api/v1/events feed (session actions) is recorded as a
 * timeline next to the stream stalls; it defaults to --url.
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import WebSocket from "ws";
import { mapPidsToSimulators, parsePsRows, topSizeToMb } from "../server/telemetry.mjs";

const execFileAsync = promisify(execFile);
const args = process.argv.slice(2);
function flag(name, fallback = null) {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : fallback;
}

const BASE_URL = (flag("--url") || process.env.SIMGRID_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const SIMDECK_URL = (flag("--simdeck") || process.env.SIMDECK_URL || "http://127.0.0.1:4310").replace(/\/+$/, "");
const SIMDECK_TOKEN = process.env.SIMDECK_TOKEN || "";
const API_KEY = flag("--api-key") || process.env.SIMGRID_API_KEY || "";
const DURATION_S = Number(flag("--duration", 30));
const PROFILE = flag("--profile", "low");
const FPS = Number(flag("--fps", 15));
const MAX_STREAMS = Number(flag("--streams", 16));
const CODEC = flag("--codec"); // omitted -> the server's SIMGRID_VIDEO_CODEC default
const LABEL = flag("--label", `${PROFILE}-${FPS}fps${CODEC ? `-${CODEC}` : ""}`);
const OUT = flag("--out");
const EVENTS_URL = (flag("--events-url") || BASE_URL).replace(/\/+$/, "");
const STALL_GAP_MS = 500;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n, d = 1) => Number(Number(n).toFixed(d));

function percentile(nums, p) {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function getJson(url, headers = {}) {
  const resp = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!resp.ok) throw new Error(`GET ${url}: HTTP ${resp.status}`);
  return resp.json();
}

async function run(cmd, cmdArgs, timeout = 20000) {
  const { stdout } = await execFileAsync(cmd, cmdArgs, { encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

/**
 * One `top` pass covers both host CPU and per-process memory. `top -l 2` is required:
 * the first sample reports averages since boot, only the second is a live interval.
 * top's MEM column is phys_footprint (what Activity Monitor shows); resident size comes from ps.
 */
async function sampleHost(simByUdid) {
  if (process.platform !== "darwin") {
    return { loadAvg: os.loadavg().map((n) => round(n, 2)), simulators: [] };
  }
  const [topRaw, vmRaw, swapRaw, psRaw] = await Promise.all([
    run("top", ["-l", "2", "-n", "5000", "-o", "cpu", "-stats", "pid,ppid,cpu,mem,command"], 30000),
    run("vm_stat", []),
    run("sysctl", ["vm.swapusage"]),
    run("ps", ["-axo", "pid=,ppid=,rss=,command="]),
  ]);

  const second = topRaw.slice(topRaw.lastIndexOf("Processes:"));
  const cpu = second.match(/CPU usage:\s*([\d.]+)% user,\s*([\d.]+)% sys,\s*([\d.]+)% idle/);
  const phys = second.match(/PhysMem:\s*(\S+) used \((\S+) wired(?:, (\S+) compressor)?\), (\S+) unused/);
  const counts = second.match(/Processes:\s*(\d+) total.*?(\d+) threads/);

  const procs = [];
  const rows = second.slice(second.indexOf("\nPID")).split("\n").slice(2);
  for (const line of rows) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(.*)$/);
    if (m) {
      procs.push({ pid: +m[1], ppid: +m[2], cpu: +m[3], memMb: topSizeToMb(m[4]), command: m[5].trim() });
    }
  }

  const psRows = parsePsRows(psRaw);
  const udidByPid = mapPidsToSimulators(psRows);
  const rssMbByPid = new Map(psRows.map((row) => [row.pid, row.rssMb]));

  const perSim = new Map();
  const byCommand = new Map();
  for (const p of procs) {
    const agg = byCommand.get(p.command) || { command: p.command, processes: 0, cpuPercent: 0, physFootprintMb: 0 };
    agg.processes += 1;
    agg.cpuPercent += p.cpu;
    agg.physFootprintMb += p.memMb;
    byCommand.set(p.command, agg);

    const udid = udidByPid.get(p.pid);
    if (!udid) continue;
    const sim = perSim.get(udid) || { udid, name: simByUdid.get(udid)?.name || null, processes: 0, physFootprintMb: 0, rssMb: 0, cpuPercent: 0 };
    sim.processes += 1;
    sim.physFootprintMb += p.memMb;
    sim.rssMb += rssMbByPid.get(p.pid) || 0;
    sim.cpuPercent += p.cpu;
    perSim.set(udid, sim);
  }
  const simulators = [...perSim.values()]
    .map((s) => ({ ...s, physFootprintMb: round(s.physFootprintMb), rssMb: round(s.rssMb), cpuPercent: round(s.cpuPercent) }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));

  const vmPages = (label) => Number(vmRaw.match(new RegExp(`^${label}:\\s*(\\d+)`, "m"))?.[1] || 0);
  const pageSize = Number(vmRaw.match(/page size of (\d+)/)?.[1] || 16384);
  const pagesToGb = (n) => round((n * pageSize) / 1024 ** 3, 2);
  const swap = swapRaw.match(/total = ([\d.]+)M\s+used = ([\d.]+)M/);

  return {
    timestamp: new Date().toISOString(),
    loadAvg: os.loadavg().map((n) => round(n, 2)),
    cpu: cpu ? { userPercent: +cpu[1], sysPercent: +cpu[2], idlePercent: +cpu[3] } : null,
    processes: counts ? { total: +counts[1], threads: +counts[2] } : null,
    physMem: phys ? { used: phys[1], wired: phys[2], compressor: phys[3] || null, unused: phys[4] } : null,
    vm: {
      freeGb: pagesToGb(vmPages("Pages free")),
      activeGb: pagesToGb(vmPages("Pages active")),
      inactiveGb: pagesToGb(vmPages("Pages inactive")),
      wiredGb: pagesToGb(vmPages("Pages wired down")),
      compressorOccupiedGb: pagesToGb(vmPages("Pages occupied by compressor")),
      storedInCompressorGb: pagesToGb(vmPages("Pages stored in compressor")),
      swapins: vmPages("Swapins"),
      swapouts: vmPages("Swapouts"),
    },
    swap: swap ? { totalMb: +swap[1], usedMb: +swap[2] } : null,
    simulatorTotals: {
      simulators: simulators.length,
      processes: simulators.reduce((a, s) => a + s.processes, 0),
      physFootprintGb: round(simulators.reduce((a, s) => a + s.physFootprintMb, 0) / 1024, 2),
      rssGb: round(simulators.reduce((a, s) => a + s.rssMb, 0) / 1024, 2),
      cpuPercent: round(simulators.reduce((a, s) => a + s.cpuPercent, 0)),
    },
    simulators,
    topCpuByCommand: [...byCommand.values()]
      .sort((a, b) => b.cpuPercent - a.cpuPercent)
      .slice(0, 15)
      .map((c) => ({ ...c, cpuPercent: round(c.cpuPercent), physFootprintMb: round(c.physFootprintMb) })),
  };
}

async function sampleSimDeck() {
  const headers = SIMDECK_TOKEN ? { Authorization: `Bearer ${SIMDECK_TOKEN}` } : {};
  const m = await getJson(`${SIMDECK_URL}/api/metrics`, headers);
  return {
    timestamp: new Date().toISOString(),
    active_streams: m.active_streams,
    frames_encoded: m.frames_encoded,
    frames_sent: m.frames_sent,
    frames_dropped_server: m.frames_dropped_server,
    keyframes_encoded: m.keyframes_encoded,
    keyframe_requests: m.keyframe_requests,
    latest_first_frame_ms: m.latest_first_frame_ms,
    avg_send_queue_depth: m.avg_send_queue_depth,
    max_send_queue_depth: m.max_send_queue_depth,
    stream_pipeline_resets: m.stream_pipeline_resets,
    encoders: (m.encoders || []).map(({ udid, encoder: e }) => ({
      udid,
      encoderMode: e.encoderMode,
      activeEncoderMode: e.activeEncoderMode,
      encoderId: e.encoderId,
      hardwareAccelerated: e.hardwareAccelerated,
      targetFps: e.localStreamTargetFps,
      overloadState: e.overloadState,
      overloadReason: e.overloadReason,
      overloaded: e.overloaded,
      overloadEvents: e.overloadEvents,
      overBudgetFrames: e.overBudgetFrames,
      encodeFailures: e.encodeFailures,
      autoSoftwareFallbacks: e.autoSoftwareFallbacks,
      averageEncodeLatencyUs: e.averageEncodeLatencyUs,
      peakEncodeLatencyUs: e.peakEncodeLatencyUs,
      averageEncoderLoadPercent: e.averageEncoderLoadPercent,
      inputFrames: e.inputFrames,
      outputFrames: e.outputFrames,
      pendingReplacements: e.pendingReplacements,
    })),
  };
}

function diffSimDeck(before, after, seconds) {
  const prev = new Map(before.encoders.map((e) => [e.udid, e]));
  const encoders = after.encoders.map((e) => {
    const b = prev.get(e.udid) || {};
    const d = (k) => (e[k] ?? 0) - (b[k] ?? 0);
    return {
      udid: e.udid,
      activeEncoderMode: e.activeEncoderMode,
      encoderId: e.encoderId,
      hardwareAccelerated: e.hardwareAccelerated,
      overloadState: e.overloadState,
      encodedFps: round(d("outputFrames") / seconds),
      capturedFps: round(d("inputFrames") / seconds),
      overloadEvents: d("overloadEvents"),
      overBudgetFrames: d("overBudgetFrames"),
      encodeFailures: d("encodeFailures"),
      averageEncodeLatencyMs: round(e.averageEncodeLatencyUs / 1000, 2),
      peakEncodeLatencyMs: round(e.peakEncodeLatencyUs / 1000, 2),
      averageEncoderLoadPercent: round(e.averageEncoderLoadPercent),
    };
  });
  const tally = (key) => encoders.reduce((acc, e) => ({ ...acc, [e[key]]: (acc[e[key]] || 0) + 1 }), {});
  return {
    activeStreamsAtEnd: after.active_streams,
    framesEncoded: after.frames_encoded - before.frames_encoded,
    framesSent: after.frames_sent - before.frames_sent,
    framesDroppedServer: after.frames_dropped_server - before.frames_dropped_server,
    keyframesEncoded: after.keyframes_encoded - before.keyframes_encoded,
    streamPipelineResets: after.stream_pipeline_resets - before.stream_pipeline_resets,
    latestFirstFrameMs: after.latest_first_frame_ms,
    encoderModes: tally("activeEncoderMode"),
    encoderIds: tally("encoderId"),
    overloadStates: tally("overloadState"),
    overloadEvents: encoders.reduce((a, e) => a + e.overloadEvents, 0),
    overBudgetFrames: encoders.reduce((a, e) => a + e.overBudgetFrames, 0),
    encodeFailures: encoders.reduce((a, e) => a + e.encodeFailures, 0),
    encoders,
  };
}

/**
 * Records fleet activity (completed session actions, heartbeats) from the server's event feed and
 * folds it into bursts: runs of the same action no more than 1.5s apart.
 */
function watchFleetEvents(t0) {
  const bursts = [];
  const qs = API_KEY ? `?apiKey=${encodeURIComponent(API_KEY)}` : "";
  const ws = new WebSocket(`${EVENTS_URL.replace(/^http/, "ws")}/api/v1/events${qs}`);
  ws.on("error", () => {});
  ws.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString("utf8"));
    } catch {
      return;
    }
    const kind = msg.type === "simulator:action" ? msg.data?.action : msg.type === "session:heartbeat" ? "heartbeat" : null;
    if (!kind) return;
    const atS = round((performance.now() - t0) / 1000, 1);
    const last = bursts.at(-1);
    if (last && last.kind === kind && atS - last.endS <= 1.5) {
      last.endS = atS;
      last.count += 1;
    } else {
      bursts.push({ kind, startS: atS, endS: atS, count: 1 });
    }
  });
  return { bursts, stop: () => ws.close() };
}

function watchStream(sim, deadline) {
  const stat = {
    udid: sim.udid,
    name: sim.name,
    wsOpenMs: null,
    configMs: null,
    firstFrameMs: null,
    codec: null,
    width: null,
    height: null,
    frames: 0,
    keyframes: 0,
    bytes: 0,
    statuses: [],
    errors: [],
    stallsAtS: [],
    closeCode: null,
  };
  const gaps = [];
  const started = performance.now();
  let lastFrameAt = null;
  let firstFrameAt = null;

  const wsBase = BASE_URL.replace(/^http/, "ws");
  const qs = new URLSearchParams({ profile: PROFILE, fps: String(FPS) });
  if (CODEC) qs.set("codec", CODEC);
  if (API_KEY) qs.set("apiKey", API_KEY);
  const ws = new WebSocket(`${wsBase}/api/v1/simulators/${encodeURIComponent(sim.udid)}/h264?${qs}`, {
    headers: API_KEY ? { "X-SimGrid-Key": API_KEY } : {},
  });

  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      const activeS = firstFrameAt ? (Math.min(performance.now(), deadline) - firstFrameAt) / 1000 : 0;
      resolve({
        ...stat,
        fps: activeS > 0 ? round((stat.frames - 1) / activeS) : 0,
        kbps: activeS > 0 ? round((stat.bytes * 8) / 1000 / activeS) : 0,
        gapMs: { p50: percentile(gaps, 50), p95: percentile(gaps, 95), p99: percentile(gaps, 99), max: gaps.length ? Math.max(...gaps) : null },
        stalls: gaps.filter((g) => g > STALL_GAP_MS).length,
        // Total time this stream spent frozen (sum of every gap over the stall threshold).
        stalledMs: Math.round(gaps.filter((g) => g > STALL_GAP_MS).reduce((a, g) => a + g, 0)),
      });
    };
    const timer = setTimeout(() => ws.close(1000), Math.max(0, deadline - performance.now()));

    ws.on("open", () => {
      stat.wsOpenMs = Math.round(performance.now() - started);
    });
    ws.on("message", (data, isBinary) => {
      const now = performance.now();
      if (!isBinary) {
        try {
          const msg = JSON.parse(data.toString("utf8"));
          if (msg.type === "config") {
            stat.configMs ??= Math.round(now - started);
            stat.codec = msg.codec;
            stat.width = msg.width;
            stat.height = msg.height;
          } else if (msg.type === "status") {
            if (stat.statuses.at(-1) !== msg.state) stat.statuses.push(msg.state);
            if (msg.state === "error") stat.errors.push(msg.detail || "unknown");
          }
        } catch {}
        return;
      }
      if (now > deadline) return;
      stat.frames += 1;
      stat.bytes += data.length;
      if (data[0] & 0x01) stat.keyframes += 1;
      if (lastFrameAt === null) {
        firstFrameAt = now;
        stat.firstFrameMs = Math.round(now - started);
      } else {
        const gap = round(now - lastFrameAt, 1);
        gaps.push(gap);
        // Seconds into the run at which a stall ended, to line stalls up across streams.
        if (gap > STALL_GAP_MS) stat.stallsAtS.push(round((now - started) / 1000, 1));
      }
      lastFrameAt = now;
    });
    ws.on("error", (err) => stat.errors.push(err.message));
    ws.on("close", (code) => {
      stat.closeCode = code;
      finish();
    });
  });
}

async function main() {
  const headers = API_KEY ? { "X-SimGrid-Key": API_KEY } : {};
  const pool = await getJson(`${BASE_URL}/api/v1/pool`, headers);
  const sims = (pool.simulators || []).filter((s) => s.state === "Booted").slice(0, MAX_STREAMS);
  if (!sims.length) throw new Error("No booted simulators in /api/v1/pool");
  const simByUdid = new Map(sims.map((s) => [s.udid, s]));

  console.log(`[bench:${LABEL}] ${sims.length} streams, profile=${PROFILE} fps=${FPS}, ${DURATION_S}s against ${BASE_URL}`);
  const [hostBefore, simdeckBefore] = await Promise.all([sampleHost(simByUdid), sampleSimDeck()]);

  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  const deadline = t0 + DURATION_S * 1000;
  const fleetEvents = watchFleetEvents(t0);
  const streamsPromise = Promise.all(sims.map((sim) => watchStream(sim, deadline)));

  // Sample SimDeck and the host while every stream is live, clear of start-up and teardown.
  await sleep(Math.max(1000, DURATION_S * 1000 * 0.5));
  const simdeckMid = await sampleSimDeck();
  const midAt = performance.now();
  const hostDuring = await sampleHost(simByUdid);
  await sleep(Math.max(0, deadline - 1500 - performance.now()));
  const simdeckLate = await sampleSimDeck();
  const lateAt = performance.now();

  // Bridge-side view (reconnects, last error) while the viewers are still attached.
  const bridge = (await getJson(`${BASE_URL}/api/v1/pool`, headers).catch(() => null))?.streams ?? null;

  const streams = await streamsPromise;
  fleetEvents.stop();
  const live = streams.filter((s) => s.frames > 1);
  const fpsList = live.map((s) => s.fps);
  const aggregate = {
    streamsRequested: sims.length,
    streamsWithVideo: live.length,
    streamsWithErrors: streams.filter((s) => s.errors.length).length,
    fps: { min: fpsList.length ? Math.min(...fpsList) : 0, p50: percentile(fpsList, 50) ?? 0, max: fpsList.length ? Math.max(...fpsList) : 0, total: round(fpsList.reduce((a, b) => a + b, 0)) },
    firstFrameMs: { p50: percentile(live.map((s) => s.firstFrameMs), 50), p95: percentile(live.map((s) => s.firstFrameMs), 95) },
    gapP95Ms: { p50: percentile(live.map((s) => s.gapMs.p95), 50), max: live.length ? Math.max(...live.map((s) => s.gapMs.p95)) : null },
    worstGapMs: live.length ? Math.max(...live.map((s) => s.gapMs.max)) : null,
    stalls: streams.reduce((a, s) => a + s.stalls, 0),
    frozenPercent: round((100 * streams.reduce((a, s) => a + s.stalledMs, 0)) / (streams.length * DURATION_S * 1000), 2),
    bridgeReconnects: bridge ? bridge.streams.reduce((a, s) => a + (s.reconnects || 0), 0) : null,
    totalKbps: round(live.reduce((a, s) => a + s.kbps, 0)),
  };

  const report = {
    label: LABEL,
    startedAt,
    config: { url: BASE_URL, simdeck: SIMDECK_URL, profile: PROFILE, fps: FPS, codec: CODEC || "server-default", durationSeconds: DURATION_S, stallGapMs: STALL_GAP_MS },
    pool: { mode: pool.mode, summary: pool.summary },
    aggregate,
    fleetActionBursts: fleetEvents.bursts,
    bridge,
    simdeck: {
      activeStreamsDuring: simdeckMid.active_streams,
      window: diffSimDeck(simdeckMid, simdeckLate, (lateAt - midAt) / 1000),
      before: simdeckBefore,
    },
    host: { before: hostBefore, during: hostDuring },
    streams,
  };

  console.log(
    `[bench:${LABEL}] video on ${aggregate.streamsWithVideo}/${aggregate.streamsRequested} | fps min/p50/max ${aggregate.fps.min}/${aggregate.fps.p50}/${aggregate.fps.max}` +
      ` | first frame p50/p95 ${aggregate.firstFrameMs.p50}/${aggregate.firstFrameMs.p95}ms | gap p95 ${aggregate.gapP95Ms.p50}ms worst ${aggregate.worstGapMs}ms | stalls ${aggregate.stalls} (${aggregate.frozenPercent}% of time frozen) | reconnects ${aggregate.bridgeReconnects ?? "n/a"}`
  );
  console.log(
    `[bench:${LABEL}] simdeck active_streams=${simdeckMid.active_streams} encoders=${JSON.stringify(report.simdeck.window.encoderModes)} overload=${JSON.stringify(report.simdeck.window.overloadStates)}` +
      ` dropped=${report.simdeck.window.framesDroppedServer} | host cpu idle ${hostDuring.cpu?.idlePercent ?? "?"}% load ${hostDuring.loadAvg?.[0]}`
  );

  if (OUT) {
    await mkdir(path.dirname(path.resolve(OUT)), { recursive: true });
    await writeFile(OUT, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`[bench:${LABEL}] wrote ${OUT}`);
  } else {
    console.log(JSON.stringify(report.aggregate, null, 2));
  }
}

main().catch((err) => {
  console.error(`[bench] ${err.stack || err.message}`);
  process.exit(1);
});

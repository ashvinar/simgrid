import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const HOURS_PER_MONTH = 730;
const CACHE_TTL_MS = 3000;

export function calculateUnitEconomics({
  concurrentSims = 16,
  simsPerNode = 16,
  hostHourlyUsd = 1.0,
  monthlySimMinutes = null,
  utilizationPercent = 50,
} = {}) {
  const safeConcurrent = Math.max(1, Number(concurrentSims) || 16);
  const safeSimsPerNode = Math.max(1, Number(simsPerNode) || 16);
  const safeHostHourly = Math.max(0.01, Number(hostHourlyUsd) || 1.0);
  const nodesRequired = Math.ceil(safeConcurrent / safeSimsPerNode);

  const simMinutes =
    monthlySimMinutes !== null && monthlySimMinutes !== undefined
      ? Math.max(1, Number(monthlySimMinutes))
      : Math.round(safeConcurrent * HOURS_PER_MONTH * 60 * (Math.max(1, Math.min(100, utilizationPercent)) / 100));

  const simgridMonthlyUsd = Number((nodesRequired * safeHostHourly * HOURS_PER_MONTH).toFixed(2));
  const simgridEffectivePerMinUsd = Number((simgridMonthlyUsd / simMinutes).toFixed(6));
  const simgridCapacityPerSimHourUsd = Number((safeHostHourly / safeSimsPerNode).toFixed(4));
  const simgridCapacityPerSimMinUsd = Number((safeHostHourly / safeSimsPerNode / 60).toFixed(7));

  const appetizeMonthlyUsd = Number((simMinutes * 0.06).toFixed(2));
  const limrunMonthlyUsd = Number((simMinutes * 0.08).toFixed(2));

  const savingsVsAppetizeUsd = Number(Math.max(0, appetizeMonthlyUsd - simgridMonthlyUsd).toFixed(2));
  const savingsVsLimrunUsd = Number(Math.max(0, limrunMonthlyUsd - simgridMonthlyUsd).toFixed(2));
  const savingsVsAppetizePercent =
    appetizeMonthlyUsd > 0 ? Number(((savingsVsAppetizeUsd / appetizeMonthlyUsd) * 100).toFixed(1)) : 0;
  const savingsVsLimrunPercent =
    limrunMonthlyUsd > 0 ? Number(((savingsVsLimrunUsd / limrunMonthlyUsd) * 100).toFixed(1)) : 0;

  return {
    concurrentSims: safeConcurrent,
    simsPerNode: safeSimsPerNode,
    nodesRequired,
    hostHourlyUsd: safeHostHourly,
    monthlySimMinutes: simMinutes,
    simgridCapacityPerSimHourUsd,
    simgridCapacityPerSimMinUsd,
    simgridEffectivePerMinUsd,
    simgridMonthlyUsd,
    appetizeMonthlyUsd,
    limrunMonthlyUsd,
    savingsVsAppetizeUsd,
    savingsVsLimrunUsd,
    savingsVsAppetizePercent,
    savingsVsLimrunPercent,
    annualSavingsVsAppetizeUsd: Number((savingsVsAppetizeUsd * 12).toFixed(2)),
    annualSavingsVsLimrunUsd: Number((savingsVsLimrunUsd * 12).toFixed(2)),
  };
}

function buildPreset({ id, name, category, description, concurrentSims, simsPerNode = 16, hostHourlyUsd = 1.0, monthlySimMinutes }) {
  return Object.freeze({
    id,
    name,
    category,
    description,
    ...calculateUnitEconomics({ concurrentSims, simsPerNode, hostHourlyUsd, monthlySimMinutes }),
  });
}

export const EMPIRICAL_BENCHMARKS = Object.freeze({
  measuredOn: Object.freeze({
    host: "ashvin-mac",
    instanceType: "m5-pro-64g",
    chip: "Apple M5 Pro",
    ramGb: 64,
    hostHourlyUsd: 1.0,
    runtime: "iOS 27.0",
    deviceType: "iPhone 17",
    simslimVersion: "0.15.0",
    simdeckVersion: "0.2.1",
  }),
  stock: Object.freeze({
    label: "Stock iPhone 17 (iOS 27.0)",
    processes: 286,
    memoryMb: 2560,
    memoryGb: 2.5,
  }),
  slimmed: Object.freeze({
    label: "Slimmed iPhone 17 (simslim 0.15.0)",
    processes: 66,
    memoryMb: 565,
    memoryGb: 0.552,
    reductionFactor: 4.5,
  }),
  fleet16: Object.freeze({
    count: 16,
    totalRamGb: 9.11,
    avgRamMb: 583,
    avgProcesses: 67,
    parallelBootSeconds: 68.93,
    cpuIdlePercent: 61.3,
    ramFreePercent: 69.0,
    swapMb: 12,
    headroomGb: 54.89,
    hostRamGb: 64,
    hostHourlyUsd: 1.0,
    costPerSimHourUsd: 0.0625,
    costPerSimMinUsd: 0.0010417,
  }),
  competitors: Object.freeze({
    simgrid16: Object.freeze({
      name: "SimGrid (16 sims / m5-pro-64g)",
      costPerSimHourUsd: 0.0625,
      costPerSimMinUsd: 0.001042,
    }),
    simgrid24: Object.freeze({
      name: "SimGrid (24 sims / m5-pro-64g)",
      costPerSimHourUsd: 0.0417,
      costPerSimMinUsd: 0.000694,
    }),
    appetize: Object.freeze({
      name: "Appetize.io",
      costPerSimHourUsd: 3.6,
      costPerSimMinUsd: 0.06,
      multiplierVsSimGrid16: 57.6,
    }),
    limrun: Object.freeze({
      name: "Limrun",
      costPerSimHourUsd: 4.8,
      costPerSimMinUsd: 0.08,
      multiplierVsSimGrid16: 76.8,
    }),
  }),
  presets: Object.freeze([
    buildPreset({
      id: "single-node",
      name: "Single Node (ashvin-mac)",
      category: "Dedicated Mac",
      description: "1x m5-pro-64g running 16 slimmed iPhone 17 simulators at $1.00/hr.",
      concurrentSims: 16,
      simsPerNode: 16,
      hostHourlyUsd: 1.0,
      monthlySimMinutes: 350400, // 50% duty cycle across 16 sims
    }),
    buildPreset({
      id: "vibecode",
      name: "Vibecode",
      category: "AI Mobile Builder",
      description: "Live iOS simulator previews for prompt-to-app mobile sessions (80 peak concurrent sims).",
      concurrentSims: 80,
      simsPerNode: 16,
      hostHourlyUsd: 1.0,
      monthlySimMinutes: 1200000,
    }),
    buildPreset({
      id: "rork",
      name: "Rork",
      category: "AI Native App Platform",
      description: "High-concurrency React Native / Expo iOS simulator fleet (160 peak concurrent sims).",
      concurrentSims: 160,
      simsPerNode: 16,
      hostHourlyUsd: 1.0,
      monthlySimMinutes: 2500000,
    }),
    buildPreset({
      id: "replit-mobile",
      name: "Replit Mobile",
      category: "Cloud Mobile IDE",
      description: "Multi-tenant cloud iOS previews & automated agent testing at scale (500 peak concurrent sims).",
      concurrentSims: 500,
      simsPerNode: 16,
      hostHourlyUsd: 1.0,
      monthlySimMinutes: 8000000,
    }),
  ]),
});

let cachedLiveTelemetry = null;
let cachedLiveTelemetryAt = 0;

const mockBootEpochMs = Date.now() - 14 * 86400 * 1000 - 6 * 3600 * 1000;

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

async function runCmd(cmd, args, timeoutMs = 1500, maxBuffer = 1024 * 512) {
  const { stdout } = await execFileAsync(cmd, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer,
  });
  return stdout;
}

/** top prints sizes such as "405M+", "4178K" or "1.2G-"; returns megabytes. */
export function topSizeToMb(text) {
  const m = String(text).match(/^([\d.]+)([BKMG])/i);
  if (!m) return 0;
  const scale = { B: 1 / (1024 * 1024), K: 1 / 1024, M: 1, G: 1024 }[m[2].toUpperCase()];
  return Number(m[1]) * scale;
}

/** Parses `ps -axo pid=,ppid=,rss=,command=` into rows (rss in MB). */
export function parsePsRows(raw) {
  const rows = [];
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
    if (m) rows.push({ pid: +m[1], ppid: +m[2], rssMb: +m[3] / 1024, command: m[4] });
  }
  return rows;
}

/**
 * Maps every simulator process to its device: pid -> UDID. A simulator's processes all descend
 * from that device's launchd_sim, whose argv carries the device UDID.
 */
export function mapPidsToSimulators(psRows) {
  const rootUdid = new Map();
  const parentOf = new Map();
  for (const row of psRows) {
    parentOf.set(row.pid, row.ppid);
    const m = row.command.match(/launchd_sim .*CoreSimulator\/Devices\/([0-9A-F-]{36})\//);
    if (m) rootUdid.set(row.pid, m[1]);
  }
  const udidByPid = new Map();
  for (const row of psRows) {
    for (let hops = 0, cur = row.pid; hops < 8 && cur > 1; hops += 1, cur = parentOf.get(cur)) {
      if (rootUdid.has(cur)) {
        udidByPid.set(row.pid, rootUdid.get(cur));
        break;
      }
    }
  }
  return udidByPid;
}

/**
 * Measures each booted simulator's process count, phys_footprint (top's MEM column, the number
 * Activity Monitor shows) and resident size: Map(udid -> { processCount, memoryMb, rssMb }).
 */
export async function collectSimulatorFootprints() {
  const [psRaw, topRaw] = await Promise.all([
    runCmd("ps", ["-axo", "pid=,ppid=,rss=,command="], 5000, 16 * 1024 * 1024),
    runCmd("top", ["-l", "1", "-n", "5000", "-stats", "pid,mem"], 15000, 16 * 1024 * 1024),
  ]);
  const footprintMbByPid = new Map();
  for (const line of topRaw.slice(topRaw.indexOf("\nPID")).split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\S+)/);
    if (m) footprintMbByPid.set(+m[1], topSizeToMb(m[2]));
  }
  const psRows = parsePsRows(psRaw);
  const udidByPid = mapPidsToSimulators(psRows);
  const bySim = new Map();
  for (const row of psRows) {
    const udid = udidByPid.get(row.pid);
    if (!udid) continue;
    const sim = bySim.get(udid) || { processCount: 0, memoryMb: 0, rssMb: 0 };
    sim.processCount += 1;
    sim.memoryMb += footprintMbByPid.get(row.pid) || 0;
    sim.rssMb += row.rssMb;
    bySim.set(udid, sim);
  }
  for (const sim of bySim.values()) {
    sim.memoryMb = round(sim.memoryMb, 1);
    sim.rssMb = round(sim.rssMb, 1);
  }
  return bySim;
}

const SIM_FOOTPRINT_TTL_MS = 30000;
const simFootprintCache = { value: null, at: 0, pending: null };

/**
 * Cached collectSimulatorFootprints(): walking ~2000 processes costs about a CPU-second, so pool
 * polls get the last measurement while a refresh runs. Resolves to null when measuring is not
 * possible (not macOS, tools missing) so callers report "unknown" rather than a canned figure.
 */
export function getSimulatorFootprints() {
  if (process.platform !== "darwin") return Promise.resolve(null);
  if (!simFootprintCache.pending && Date.now() - simFootprintCache.at > SIM_FOOTPRINT_TTL_MS) {
    simFootprintCache.pending = collectSimulatorFootprints()
      .then((value) => {
        simFootprintCache.value = value;
      })
      .catch(() => {})
      .finally(() => {
        simFootprintCache.at = Date.now();
        simFootprintCache.pending = null;
      });
  }
  return simFootprintCache.value ? Promise.resolve(simFootprintCache.value) : simFootprintCache.pending.then(() => simFootprintCache.value);
}

function parseVmStat(raw, totalBytes) {
  const pageSizeMatch = raw.match(/page size of (\d+) bytes/i);
  const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 16384;

  const getPages = (label) => {
    const regex = new RegExp(`^${label}\\s*:\\s*(\\d+)`, "im");
    const m = raw.match(regex);
    return m ? Number(m[1]) : 0;
  };

  const pagesFree = getPages("Pages free");
  const pagesSpeculative = getPages("Pages speculative");
  const pagesInactive = getPages("Pages inactive");
  const pagesPurgeable = getPages("Pages purgeable");
  const pagesActive = getPages("Pages active");
  const pagesWired = getPages("Pages wired down");
  const pagesCompressed = getPages("Pages occupied by compressor");

  const usedBytes = (pagesActive + pagesWired + pagesCompressed) * pageSize;
  const availableBytes = Math.max(0, totalBytes - usedBytes);
  const freeLikeBytes = (pagesFree + pagesSpeculative + pagesInactive + pagesPurgeable) * pageSize;

  const totalGb = totalBytes / (1024 ** 3);
  const usedGb = usedBytes / (1024 ** 3);
  const freeGb = availableBytes > 0 ? availableBytes / (1024 ** 3) : freeLikeBytes / (1024 ** 3);
  const ramFreePercent = totalGb > 0 ? clamp((freeGb / totalGb) * 100, 0, 100) : 0;

  return {
    hostRamGb: round(totalGb, 2),
    ramUsedGb: round(usedGb, 2),
    ramFreeGb: round(freeGb, 2),
    ramFreePercent: round(ramFreePercent, 1),
    ramUsedPercent: round(100 - ramFreePercent, 1),
  };
}

function cpuTimes() {
  const totals = { user: 0, sys: 0, idle: 0 };
  for (const cpu of os.cpus()) {
    totals.user += cpu.times.user + cpu.times.nice;
    totals.sys += cpu.times.sys + cpu.times.irq;
    totals.idle += cpu.times.idle;
  }
  return totals;
}

let previousCpuTimes = null;

/**
 * Host CPU split measured from kernel tick counters between two calls (or over a 250ms window on
 * the first call). Returns nulls rather than a guess when no ticks elapsed.
 */
export async function sampleCpuUsage() {
  let before = previousCpuTimes;
  if (!before) {
    before = cpuTimes();
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const after = cpuTimes();
  previousCpuTimes = after;

  const user = after.user - before.user;
  const sys = after.sys - before.sys;
  const idle = after.idle - before.idle;
  const total = user + sys + idle;
  if (total <= 0) {
    return { cpuUserPercent: null, cpuSysPercent: null, cpuIdlePercent: null, cpuUsedPercent: null };
  }
  return {
    cpuUserPercent: round((user / total) * 100, 1),
    cpuSysPercent: round((sys / total) * 100, 1),
    cpuIdlePercent: round((idle / total) * 100, 1),
    cpuUsedPercent: round(((user + sys) / total) * 100, 1),
  };
}

function parseSwapUsage(raw) {
  const usedMatch = raw.match(/used\s*=\s*([\d.]+)\s*([KMG]?)/i);
  if (!usedMatch) return 0;
  const amount = Number(usedMatch[1]);
  const unit = (usedMatch[2] || "M").toUpperCase();
  if (unit === "G") return round(amount * 1024, 1);
  if (unit === "K") return round(amount / 1024, 1);
  return round(amount, 1);
}

async function collectMacOsLiveTelemetry() {
  const now = Date.now();
  if (cachedLiveTelemetry && now - cachedLiveTelemetryAt < CACHE_TTL_MS) {
    return cachedLiveTelemetry;
  }

  const [[memRes, vmRes, swapRes], cpuStats] = await Promise.all([
    Promise.allSettled([runCmd("sysctl", ["-n", "hw.memsize"]), runCmd("vm_stat", []), runCmd("sysctl", ["vm.swapusage"])]),
    sampleCpuUsage(),
  ]);

  const totalBytes =
    memRes.status === "fulfilled" && Number(memRes.value.trim()) > 0
      ? Number(memRes.value.trim())
      : os.totalmem();

  let memStats;
  if (vmRes.status === "fulfilled") {
    memStats = parseVmStat(vmRes.value, totalBytes);
  } else {
    const totalGb = totalBytes / (1024 ** 3);
    const freeGb = os.freemem() / (1024 ** 3);
    const usedGb = Math.max(0, totalGb - freeGb);
    const freePct = totalGb > 0 ? (freeGb / totalGb) * 100 : 0;
    memStats = {
      hostRamGb: round(totalGb, 2),
      ramUsedGb: round(usedGb, 2),
      ramFreeGb: round(freeGb, 2),
      ramFreePercent: round(freePct, 1),
      ramUsedPercent: round(100 - freePct, 1),
    };
  }

  const swapMb = swapRes.status === "fulfilled" ? parseSwapUsage(swapRes.value) : 0;

  const telemetry = {
    source: "macos-live",
    hostname: os.hostname(),
    instanceType: "m5-pro-64g",
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    ...memStats,
    ...cpuStats,
    swapMb,
    headroomGb: round(Math.max(0, memStats.ramFreeGb), 2),
    uptimeSeconds: Math.floor(os.uptime()),
    loadAvg: os.loadavg().map((n) => round(n, 2)),
    timestamp: new Date(now).toISOString(),
  };

  cachedLiveTelemetry = telemetry;
  cachedLiveTelemetryAt = now;
  return telemetry;
}

function collectMockTelemetry() {
  const now = Date.now();
  const phase = now / 4500;
  const waveA = Math.sin(phase);
  const waveB = Math.cos(phase * 0.7);

  const hostRamGb = EMPIRICAL_BENCHMARKS.fleet16.hostRamGb; // 64
  const simFootprintGb = round(EMPIRICAL_BENCHMARKS.fleet16.totalRamGb + waveA * 0.06, 2); // ~9.11 GB
  const ramFreePercent = round(clamp(EMPIRICAL_BENCHMARKS.fleet16.ramFreePercent + waveB * 0.35, 65, 73), 1); // ~69.0%
  const ramUsedPercent = round(100 - ramFreePercent, 1);
  const ramFreeGb = round((hostRamGb * ramFreePercent) / 100, 2);
  const ramUsedGb = round(hostRamGb - ramFreeGb, 2);
  const headroomGb = round(hostRamGb - simFootprintGb, 2); // ~54.89 GB

  const cpuIdlePercent = round(clamp(EMPIRICAL_BENCHMARKS.fleet16.cpuIdlePercent + waveA * 1.1, 56, 67), 1); // ~61.3%
  const cpuUsedPercent = round(100 - cpuIdlePercent, 1);
  const cpuSysPercent = round(cpuUsedPercent * 0.34, 1);
  const cpuUserPercent = round(cpuUsedPercent - cpuSysPercent, 1);
  const swapMb = round(clamp(EMPIRICAL_BENCHMARKS.fleet16.swapMb + waveB * 2.5, 0, 24), 1);

  return {
    source: "empirical-mock",
    hostname: "ashvin-mac",
    instanceType: "m5-pro-64g",
    chip: "Apple M5 Pro",
    platform: "darwin",
    arch: "arm64",
    cpus: 14,
    hostRamGb,
    simFootprintGb,
    ramUsedGb,
    ramFreeGb,
    ramFreePercent,
    ramUsedPercent,
    headroomGb,
    cpuUserPercent,
    cpuSysPercent,
    cpuIdlePercent,
    cpuUsedPercent,
    swapMb,
    uptimeSeconds: Math.floor((now - mockBootEpochMs) / 1000),
    loadAvg: [round(2.14 + waveA * 0.14, 2), round(2.08 + waveB * 0.09, 2), 1.97],
    timestamp: new Date(now).toISOString(),
  };
}

/**
 * Collects host telemetry. Uses cached real macOS probes when running in live mode on darwin;
 * otherwise returns empirical ashvin-mac (m5-pro-64g) telemetry with natural subtle jitter.
 */
export async function collectHostTelemetry(mode = "mock") {
  if (mode === "live" && process.platform === "darwin") {
    return collectMacOsLiveTelemetry();
  }
  return collectMockTelemetry();
}

export function resetTelemetryCache() {
  cachedLiveTelemetry = null;
  cachedLiveTelemetryAt = 0;
  previousCpuTimes = null;
}

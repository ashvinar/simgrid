/**
 * SimGrid Unit Economics & Empirical Benchmark Visualization Dashboard
 *
 * Zero-build browser ESM module with zero external dependencies.
 * Renders custom inline SVG visualizations, an interactive unit economics
 * calculator (Single Node / Vibecode / Rork / Replit Mobile), live fleet
 * pulse telemetry, and verified ashvin-mac empirical benchmarks.
 *
 * Export contract:
 *   export function initEconomicsDashboard(containerEl, benchmarkData, getLiveState)
 *   // returns { updateLiveState(poolData) }
 */

const STYLE_ID = 'simgrid-economics-styles';

const DEFAULT_BENCHMARKS = {
  machine: {
    name: 'ashvin-mac',
    sku: 'm5-pro-64g',
    ramGb: 64,
    hourlyRate: 1.0,
    osTarget: 'iOS 27.0',
    deviceModel: 'iPhone 17',
    simslimVersion: '0.15.0',
    simdeckVersion: '0.2.1',
  },
  comparison: {
    stock: {
      ramMb: 2560,
      ramGb: 2.5,
      processes: 286,
    },
    slimmed: {
      ramMb: 565,
      ramGb: 0.552,
      processes: 66,
    },
    ramReductionMultiple: 4.5,
    processReductionMultiple: 4.3,
  },
  concurrent16: {
    simCount: 16,
    totalRamGb: 9.11,
    avgRamMb: 583,
    avgProcesses: 67,
    remainingHostRamGb: 55,
    freeRamPct: 69,
    headroomGb: 44.2,
    hostOverheadGb: 10.7,
    parallelBootSec: 68.93,
    amortizedBootSec: 4.3,
    settledCpuIdlePct: 61.3,
    swapMb: 0,
    costPerSimHr16: 0.0625,
    costPerSimMin16: 0.00104,
    costPerSimHr24: 0.0417,
    costPerSimMin24: 0.00069,
  },
  competitors: {
    limrun: {
      name: 'Limrun',
      hourly: 4.8,
      perMin: 0.08,
    },
    appetize: {
      name: 'Appetize.io',
      hourly: 3.6,
      perMin: 0.06,
    },
  },
};

const WORKLOAD_PRESETS = [
  {
    id: 'single',
    label: 'Single Node',
    tag: 'ashvin-mac',
    description: '1× m5-pro-64g · 100% active · $720/mo vs $55.3K Limrun',
    concurrentSims: 16,
    simsPerBox: 16,
    hourlyRate: 1.0,
    activeHours: 24,
    sessionMinutes: 15,
  },
  {
    id: 'vibecode',
    label: 'Vibecode Scale',
    tag: '160 sims',
    description: '20 sims/box · 8h/day peak equiv · high-density coding previews',
    concurrentSims: 160,
    simsPerBox: 20,
    hourlyRate: 1.0,
    activeHours: 8,
    sessionMinutes: 15,
  },
  {
    id: 'rork',
    label: 'Rork Scale',
    tag: '480 sims',
    description: '30× m5-pro-64g · high burst mobile AI app preview workloads',
    concurrentSims: 480,
    simsPerBox: 16,
    hourlyRate: 1.0,
    activeHours: 16,
    sessionMinutes: 15,
  },
  {
    id: 'replit',
    label: 'Replit Mobile Scale',
    tag: '1,600 sims',
    description: '100× m5-pro-64g · global 24/7 AI mobile builder fleet',
    concurrentSims: 1600,
    simsPerBox: 16,
    hourlyRate: 1.0,
    activeHours: 24,
    sessionMinutes: 15,
  },
];

const SCALING_TIERS = [
  {
    density: 16,
    badge: 'Measured Live',
    badgeTone: 'emerald',
    workloadNote: 'Warm Xcode builds + local MLX',
    selectable: true,
  },
  {
    density: 20,
    badge: 'Sweet Spot',
    badgeTone: 'cyan',
    workloadNote: 'Warm Xcode builds + local MLX',
    selectable: true,
  },
  {
    density: 24,
    badge: 'High Density',
    badgeTone: 'indigo',
    workloadNote: 'Warm incremental builds + previews',
    selectable: true,
  },
  {
    density: 32,
    badge: 'Max Packing',
    badgeTone: 'amber',
    workloadNote: 'Dedicated preview-only fleet node',
    selectable: false,
  },
];

function num(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function posNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeBenchmarks(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const machine = b.machine || b.host || {};
  const stock = b.comparison?.stock || b.stock || {};
  const slimmed = b.comparison?.slimmed || b.slimmed || {};
  const c16 = b.concurrent16 || b.concurrent || b.fleet16 || {};
  const comp = b.competitors || b.pricing || {};
  const limrun = comp.limrun || {};
  const appetize = comp.appetize || comp.appetizeIo || {};

  const stockRamMb = posNum(stock.ramMb ?? stock.physFootprintMb, DEFAULT_BENCHMARKS.comparison.stock.ramMb);
  const slimRamMb = posNum(slimmed.ramMb ?? slimmed.physFootprintMb, DEFAULT_BENCHMARKS.comparison.slimmed.ramMb);
  const stockProcs = posNum(stock.processes ?? stock.procs, DEFAULT_BENCHMARKS.comparison.stock.processes);
  const slimProcs = posNum(slimmed.processes ?? slimmed.procs, DEFAULT_BENCHMARKS.comparison.slimmed.processes);

  const ramGb = posNum(machine.ramGb ?? machine.memoryGb, DEFAULT_BENCHMARKS.machine.ramGb);
  const totalRamGb16 = posNum(c16.totalRamGb ?? c16.simRamGb, DEFAULT_BENCHMARKS.concurrent16.totalRamGb);
  const hostOverheadGb = posNum(c16.hostOverheadGb ?? b.memoryBudget?.hostOverheadGb, DEFAULT_BENCHMARKS.concurrent16.hostOverheadGb);
  const headroomGb = posNum(
    c16.headroomGb ?? b.memoryBudget?.headroomGb,
    Math.max(0, Number((ramGb - totalRamGb16 - hostOverheadGb).toFixed(1)))
  );

  return {
    machine: {
      name: machine.name || machine.hostname || DEFAULT_BENCHMARKS.machine.name,
      sku: machine.sku || machine.instanceType || DEFAULT_BENCHMARKS.machine.sku,
      ramGb,
      hourlyRate: posNum(machine.hourlyRate ?? machine.hourlyCostUsd, DEFAULT_BENCHMARKS.machine.hourlyRate),
      osTarget: machine.osTarget || machine.iosVersion || DEFAULT_BENCHMARKS.machine.osTarget,
      deviceModel: machine.deviceModel || machine.device || DEFAULT_BENCHMARKS.machine.deviceModel,
      simslimVersion: machine.simslimVersion || DEFAULT_BENCHMARKS.machine.simslimVersion,
      simdeckVersion: machine.simdeckVersion || DEFAULT_BENCHMARKS.machine.simdeckVersion,
    },
    comparison: {
      stock: {
        ramMb: stockRamMb,
        ramGb: Number((stockRamMb / 1024).toFixed(2)),
        processes: stockProcs,
      },
      slimmed: {
        ramMb: slimRamMb,
        ramGb: Number((slimRamMb / 1024).toFixed(3)),
        processes: slimProcs,
      },
      ramReductionMultiple: Number((stockRamMb / slimRamMb).toFixed(1)),
      processReductionMultiple: Number((stockProcs / slimProcs).toFixed(1)),
    },
    concurrent16: {
      simCount: posNum(c16.simCount ?? c16.count, DEFAULT_BENCHMARKS.concurrent16.simCount),
      totalRamGb: totalRamGb16,
      avgRamMb: posNum(c16.avgRamMb, DEFAULT_BENCHMARKS.concurrent16.avgRamMb),
      avgProcesses: posNum(c16.avgProcesses ?? c16.avgProcs, DEFAULT_BENCHMARKS.concurrent16.avgProcesses),
      remainingHostRamGb: posNum(c16.remainingHostRamGb, DEFAULT_BENCHMARKS.concurrent16.remainingHostRamGb),
      freeRamPct: posNum(c16.freeRamPct, DEFAULT_BENCHMARKS.concurrent16.freeRamPct),
      headroomGb,
      hostOverheadGb,
      parallelBootSec: posNum(c16.parallelBootSec ?? c16.bootTimeSec, DEFAULT_BENCHMARKS.concurrent16.parallelBootSec),
      amortizedBootSec: posNum(c16.amortizedBootSec, DEFAULT_BENCHMARKS.concurrent16.amortizedBootSec),
      settledCpuIdlePct: posNum(c16.settledCpuIdlePct ?? c16.cpuIdlePct, DEFAULT_BENCHMARKS.concurrent16.settledCpuIdlePct),
      swapMb: num(c16.swapMb, DEFAULT_BENCHMARKS.concurrent16.swapMb),
    },
    competitors: {
      limrun: {
        name: limrun.name || DEFAULT_BENCHMARKS.competitors.limrun.name,
        hourly: posNum(limrun.hourly ?? limrun.perSimHr, DEFAULT_BENCHMARKS.competitors.limrun.hourly),
        perMin: posNum(limrun.perMin ?? limrun.perSimMin, DEFAULT_BENCHMARKS.competitors.limrun.perMin),
      },
      appetize: {
        name: appetize.name || DEFAULT_BENCHMARKS.competitors.appetize.name,
        hourly: posNum(appetize.hourly ?? appetize.perSimHr, DEFAULT_BENCHMARKS.competitors.appetize.hourly),
        perMin: posNum(appetize.perMin ?? appetize.perSimMin, DEFAULT_BENCHMARKS.competitors.appetize.perMin),
      },
    },
  };
}

function extractLiveState(poolData, benchmarks) {
  const fallbackHourly = benchmarks.machine.hourlyRate;
  if (!poolData || typeof poolData !== 'object') {
    return {
      connected: false,
      hostName: benchmarks.machine.name,
      mode: 'telemetry',
      booted: benchmarks.concurrent16.simCount,
      total: benchmarks.concurrent16.simCount,
      leased: 0,
      nodes: 1,
      hourlyBurn: fallbackHourly,
      effectiveLeasedRate: null,
      capacityRate: fallbackHourly / benchmarks.concurrent16.simCount,
      ramUsedGb: benchmarks.concurrent16.totalRamGb,
      cpuIdlePct: benchmarks.concurrent16.settledCpuIdlePct,
    };
  }

  const list =
    (Array.isArray(poolData.simulators) && poolData.simulators) ||
    (Array.isArray(poolData.sims) && poolData.sims) ||
    (Array.isArray(poolData.devices) && poolData.devices) ||
    (Array.isArray(poolData.pool) && poolData.pool) ||
    null;

  const summary = poolData.summary || poolData.stats || poolData.metrics || {};
  const host = poolData.host || poolData.node || {};

  let total = posNum(summary.total ?? poolData.total ?? poolData.capacity, 0);
  let booted = num(summary.booted ?? summary.ready ?? summary.online ?? poolData.booted ?? poolData.bootedCount, -1);
  let leased = num(
    summary.leased ?? summary.activeSessions ?? summary.busy ?? poolData.leased ?? poolData.leasedCount ?? poolData.activeSessions,
    -1
  );

  if (list) {
    if (!total) total = list.length;
    if (booted < 0) {
      booted = list.filter((s) => {
        const st = String(s?.state ?? s?.status ?? '').toLowerCase();
        return st === 'booted' || st === 'ready' || st === 'leased' || st === 'busy' || st === 'running' || st === 'streaming' || s?.booted === true;
      }).length;
    }
    if (leased < 0) {
      leased = list.filter((s) => {
        const st = String(s?.state ?? s?.status ?? '').toLowerCase();
        return (
          st === 'leased' ||
          st === 'busy' ||
          st === 'active' ||
          st === 'in_use' ||
          Boolean(s?.sessionId || s?.leaseId || s?.lease || s?.leasedBy || s?.tenantId)
        );
      }).length;
    }
  }

  if (Array.isArray(poolData.sessions) && leased < 0) {
    leased = poolData.sessions.length;
  }

  if (!total) total = benchmarks.concurrent16.simCount;
  if (booted < 0) booted = total;
  if (leased < 0) leased = 0;

  const nodes = posNum(
    poolData.nodeCount ?? summary.nodes ?? (Array.isArray(poolData.nodes) ? poolData.nodes.length : 0),
    1
  );
  const hourlyRate = posNum(
    host.hourlyRate ?? poolData.hourlyRate ?? summary.hourlyRate,
    fallbackHourly
  );
  const hourlyBurn = nodes * hourlyRate;
  const effectiveLeasedRate = leased > 0 ? hourlyBurn / leased : null;
  const capacityRate = booted > 0 ? hourlyBurn / booted : hourlyBurn / Math.max(1, total);

  return {
    connected: true,
    hostName: host.name || host.hostname || poolData.hostName || benchmarks.machine.name,
    mode: String(poolData.mode || host.mode || summary.mode || 'live').toLowerCase(),
    booted,
    total,
    leased,
    nodes,
    hourlyBurn,
    effectiveLeasedRate,
    capacityRate,
    ramUsedGb: posNum(host.simRamGb ?? summary.simRamGb ?? host.ramUsedGb, benchmarks.concurrent16.totalRamGb),
    cpuIdlePct: num(host.cpuIdlePct ?? summary.cpuIdlePct, benchmarks.concurrent16.settledCpuIdlePct),
  };
}

function fmtInt(n) {
  return Math.round(n).toLocaleString('en-US');
}

function fmtCurrencyExact(amount, decimals = 2) {
  if (!Number.isFinite(amount)) return '$0.00';
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  return `${sign}$${abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function fmtCurrencyCompact(amount) {
  if (!Number.isFinite(amount)) return '$0';
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 100_000) return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
  if (abs >= 1_000) return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
  return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
}

function fmtUnitRate(rate) {
  if (!Number.isFinite(rate)) return '$0.0000';
  if (rate >= 1) return `$${rate.toFixed(2)}`;
  if (rate >= 0.01) return `$${rate.toFixed(4)}`;
  return `$${rate.toFixed(5)}`;
}

function fmtMult(val) {
  if (!Number.isFinite(val) || val <= 0) return '1×';
  if (val >= 10) return `${Math.round(val)}×`;
  return `${val.toFixed(1)}×`;
}

function computeEconomics(state, benchmarks) {
  const concurrentSims = Math.max(1, Math.round(state.concurrentSims));
  const simsPerBox = Math.max(12, Math.min(24, Math.round(state.simsPerBox)));
  const hourlyRate = Math.max(0.75, Math.min(2.5, Number(state.hourlyRate)));
  const activeHours = Math.max(4, Math.min(24, Math.round(state.activeHours)));
  const sessionMinutes = Math.max(5, Math.min(60, Math.round(state.sessionMinutes)));

  const nodes = Math.max(1, Math.ceil(concurrentSims / simsPerBox));
  const boxRamGb = benchmarks.machine.ramGb;
  const simRamEachGb = benchmarks.concurrent16.avgRamMb / 1024;
  const hostOverheadPerBoxGb = benchmarks.concurrent16.hostOverheadGb;

  const perBoxSimRamGb = simsPerBox * simRamEachGb;
  const perBoxFreeGb = Math.max(0, boxRamGb - perBoxSimRamGb - hostOverheadPerBoxGb);
  const perBoxFreePct = (perBoxFreeGb / boxRamGb) * 100;

  const clusterTotalRamGb = nodes * boxRamGb;
  const clusterSimRamGb = concurrentSims * simRamEachGb;
  const clusterHostRamGb = nodes * hostOverheadPerBoxGb;
  const clusterFreeRamGb = Math.max(0, clusterTotalRamGb - clusterSimRamGb - clusterHostRamGb);
  const clusterUsedRamGb = clusterSimRamGb + clusterHostRamGb;

  // 30-day month = 720 hours/mo for dedicated warm bare-metal Mac nodes;
  // Limrun & Appetize meter per active simulator-hour.
  const hoursPerMonth = 720;
  const activeSimHoursMonth = concurrentSims * activeHours * 30;

  const simgridMonthly = nodes * hourlyRate * hoursPerMonth;
  const appetizeMonthly = activeSimHoursMonth * benchmarks.competitors.appetize.hourly;
  const limrunMonthly = activeSimHoursMonth * benchmarks.competitors.limrun.hourly;

  const boxFloorPerSimHr = hourlyRate / simsPerBox;
  const effectiveSimHr = activeSimHoursMonth > 0 ? simgridMonthly / activeSimHoursMonth : boxFloorPerSimHr;
  const effectiveSimMin = effectiveSimHr / 60;

  const sessionHours = sessionMinutes / 60;
  const simgridPerSession = effectiveSimHr * sessionHours;
  const appetizePerSession = benchmarks.competitors.appetize.hourly * sessionHours;
  const limrunPerSession = benchmarks.competitors.limrun.hourly * sessionHours;

  const limrunMult = simgridMonthly > 0 ? limrunMonthly / simgridMonthly : 1;
  const appetizeMult = simgridMonthly > 0 ? appetizeMonthly / simgridMonthly : 1;

  const monthlySavingsLimrun = Math.max(0, limrunMonthly - simgridMonthly);
  const annualSavingsLimrun = monthlySavingsLimrun * 12;
  const monthlySavingsAppetize = Math.max(0, appetizeMonthly - simgridMonthly);
  const annualSavingsAppetize = monthlySavingsAppetize * 12;

  // $20/mo AI App Builder SaaS unit economics (20 preview sessions/user/mo)
  const saasPrice = 20;
  const sessionsPerUserMo = 20;
  const userMonthlySimHrs = (sessionsPerUserMo * sessionMinutes) / 60;
  const userSimCostSimgrid = userMonthlySimHrs * effectiveSimHr;
  const userSimCostAppetize = userMonthlySimHrs * benchmarks.competitors.appetize.hourly;
  const userSimCostLimrun = userMonthlySimHrs * benchmarks.competitors.limrun.hourly;

  const marginSimgridPct = ((saasPrice - userSimCostSimgrid) / saasPrice) * 100;
  const marginAppetizePct = ((saasPrice - userSimCostAppetize) / saasPrice) * 100;
  const marginLimrunPct = ((saasPrice - userSimCostLimrun) / saasPrice) * 100;

  let headroomTier = {
    label: `${perBoxFreeGb.toFixed(1)} GB free · Warm Xcode + MLX Headroom`,
    tone: 'emerald',
  };
  if (perBoxFreeGb < 40.5) {
    headroomTier = {
      label: `${perBoxFreeGb.toFixed(1)} GB free · Max Packing Density`,
      tone: 'amber',
    };
  } else if (perBoxFreeGb < 43) {
    headroomTier = {
      label: `${perBoxFreeGb.toFixed(1)} GB free · Balanced Xcode + MLX`,
      tone: 'cyan',
    };
  }

  return {
    concurrentSims,
    simsPerBox,
    hourlyRate,
    activeHours,
    sessionMinutes,
    nodes,
    perBoxSimRamGb,
    perBoxFreeGb,
    perBoxFreePct,
    headroomTier,
    clusterTotalRamGb,
    clusterSimRamGb,
    clusterHostRamGb,
    clusterUsedRamGb,
    clusterFreeRamGb,
    activeSimHoursMonth,
    simgridMonthly,
    appetizeMonthly,
    limrunMonthly,
    boxFloorPerSimHr,
    effectiveSimHr,
    effectiveSimMin,
    simgridPerSession,
    appetizePerSession,
    limrunPerSession,
    limrunMult,
    appetizeMult,
    monthlySavingsLimrun,
    annualSavingsLimrun,
    monthlySavingsAppetize,
    annualSavingsAppetize,
    saas: {
      price: saasPrice,
      sessionsPerUserMo,
      userMonthlySimHrs,
      userSimCostSimgrid,
      userSimCostAppetize,
      userSimCostLimrun,
      marginSimgridPct,
      marginAppetizePct,
      marginLimrunPct,
      marginBoostVsLimrunPts: marginSimgridPct - marginLimrunPct,
      marginBoostVsAppetizePts: marginSimgridPct - marginAppetizePct,
    },
  };
}

function injectStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.sg-econ {
  --sg-bg: var(--bg-primary, #070b14);
  --sg-surface: var(--bg-secondary, #0d1321);
  --sg-card: var(--bg-card, rgba(15, 23, 42, 0.78));
  --sg-card-hover: rgba(20, 30, 52, 0.92);
  --sg-border: var(--border-color, rgba(148, 163, 184, 0.16));
  --sg-border-strong: rgba(148, 163, 184, 0.28);
  --sg-text: var(--text-primary, #f1f5f9);
  --sg-text-muted: var(--text-secondary, #94a3b8);
  --sg-text-dim: #64748b;
  --sg-emerald: #10b981;
  --sg-emerald-soft: rgba(16, 185, 129, 0.14);
  --sg-cyan: var(--accent-primary, #38bdf8);
  --sg-cyan-soft: rgba(56, 189, 248, 0.14);
  --sg-indigo: #818cf8;
  --sg-indigo-soft: rgba(129, 140, 248, 0.14);
  --sg-amber: #f59e0b;
  --sg-amber-soft: rgba(245, 158, 11, 0.14);
  --sg-rose: #f43f5e;
  --sg-rose-soft: rgba(244, 63, 94, 0.14);
  --sg-mono: var(--font-mono, ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace);
  --sg-sans: var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif);
  --sg-radius: 14px;
  --sg-radius-sm: 10px;

  font-family: var(--sg-sans);
  color: var(--sg-text);
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: 100%;
  box-sizing: border-box;
  line-height: 1.45;
}

.sg-econ *, .sg-econ *::before, .sg-econ *::after {
  box-sizing: border-box;
}

.sg-econ-mono {
  font-family: var(--sg-mono);
  font-variant-numeric: tabular-nums;
}

/* Header + Live Node Pulse */
.sg-econ-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 16px 20px;
  background: linear-gradient(135deg, rgba(15, 23, 42, 0.92), rgba(12, 20, 38, 0.84));
  border: 1px solid var(--sg-border);
  border-radius: var(--sg-radius);
}

.sg-econ-title-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sg-econ-eyebrow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--sg-cyan);
}

.sg-econ-heading {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--sg-text);
}

.sg-econ-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.sg-econ-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  font-size: 11px;
  font-family: var(--sg-mono);
  color: var(--sg-text-muted);
  background: rgba(148, 163, 184, 0.08);
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 999px;
}

.sg-econ-pulse-pill {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding: 10px 16px;
  background: rgba(16, 185, 129, 0.07);
  border: 1px solid rgba(16, 185, 129, 0.28);
  border-radius: 12px;
}

.sg-econ-pulse-status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
  color: #34d399;
  padding-right: 12px;
  border-right: 1px solid rgba(148, 163, 184, 0.2);
}

.sg-econ-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #10b981;
  box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.7);
  animation: sgEconPulse 2s infinite;
}

@keyframes sgEconPulse {
  0% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.65); }
  70% { box-shadow: 0 0 0 8px rgba(16, 185, 129, 0); }
  100% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0); }
}

.sg-econ-pulse-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}

.sg-econ-pulse-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.sg-econ-pulse-label {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--sg-text-muted);
}

.sg-econ-pulse-val {
  font-size: 13px;
  font-weight: 700;
  color: var(--sg-text);
}

/* KPI Strip */
.sg-econ-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

.sg-econ-kpi {
  position: relative;
  overflow: hidden;
  padding: 18px 18px 16px;
  background: var(--sg-card);
  border: 1px solid var(--sg-border);
  border-radius: var(--sg-radius);
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: border-color 0.2s ease, transform 0.2s ease;
}

.sg-econ-kpi:hover {
  border-color: var(--sg-border-strong);
  transform: translateY(-1px);
}

.sg-econ-kpi::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--kpi-accent, var(--sg-cyan));
  opacity: 0.85;
}

.sg-econ-kpi-label {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--sg-text-muted);
}

.sg-econ-kpi-value-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
}

.sg-econ-kpi-value {
  font-size: 28px;
  font-weight: 800;
  letter-spacing: -0.03em;
  color: var(--sg-text);
  line-height: 1.1;
}

.sg-econ-kpi-unit {
  font-size: 13px;
  font-weight: 600;
  color: var(--sg-text-muted);
}

.sg-econ-kpi-sub {
  font-size: 12px;
  font-weight: 600;
  color: var(--kpi-accent, var(--sg-emerald));
}

.sg-econ-kpi-meta {
  font-size: 11.5px;
  color: var(--sg-text-dim);
}

/* Panels */
.sg-econ-panel {
  background: var(--sg-card);
  border: 1px solid var(--sg-border);
  border-radius: var(--sg-radius);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.sg-econ-panel-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.sg-econ-panel-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--sg-text);
}

.sg-econ-panel-sub {
  margin: 3px 0 0;
  font-size: 12.5px;
  color: var(--sg-text-muted);
}

/* Preset buttons */
.sg-econ-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.sg-econ-preset-btn {
  appearance: none;
  text-align: left;
  cursor: pointer;
  padding: 12px 14px;
  background: rgba(15, 23, 42, 0.55);
  border: 1px solid var(--sg-border);
  border-radius: var(--sg-radius-sm);
  color: var(--sg-text);
  transition: all 0.16s ease;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sg-econ-preset-btn:hover {
  border-color: rgba(56, 189, 248, 0.45);
  background: rgba(30, 41, 59, 0.65);
}

.sg-econ-preset-btn.is-active {
  border-color: var(--sg-cyan);
  background: linear-gradient(135deg, rgba(56, 189, 248, 0.14), rgba(16, 185, 129, 0.08));
  box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.28);
}

.sg-econ-preset-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.sg-econ-preset-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--sg-text);
}

.sg-econ-preset-tag {
  font-size: 10.5px;
  font-family: var(--sg-mono);
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.14);
  color: var(--sg-cyan);
  white-space: nowrap;
}

.sg-econ-preset-desc {
  font-size: 11px;
  color: var(--sg-text-muted);
  line-height: 1.35;
}

/* Calculator Split */
.sg-econ-calc-grid {
  display: grid;
  grid-template-columns: minmax(300px, 0.95fr) minmax(360px, 1.25fr);
  gap: 20px;
  align-items: start;
}

.sg-econ-sliders {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
  background: rgba(7, 11, 20, 0.55);
  border: 1px solid var(--sg-border);
  border-radius: var(--sg-radius-sm);
}

.sg-econ-control {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.sg-econ-control-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.sg-econ-control-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--sg-text);
}

.sg-econ-control-val {
  font-size: 14px;
  font-weight: 700;
  color: var(--sg-cyan);
}

.sg-econ-range {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.2);
  outline: none;
  cursor: pointer;
}

.sg-econ-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: #f8fafc;
  border: 3px solid var(--sg-cyan);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.45);
  cursor: pointer;
  transition: transform 0.12s ease;
}

.sg-econ-range::-webkit-slider-thumb:hover {
  transform: scale(1.12);
}

.sg-econ-range::-moz-range-thumb {
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: #f8fafc;
  border: 3px solid var(--sg-cyan);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.45);
  cursor: pointer;
}

.sg-econ-range-bounds {
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--sg-text-dim);
  font-family: var(--sg-mono);
}

.sg-econ-headroom-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 8px;
  font-size: 11.5px;
  font-weight: 600;
  font-family: var(--sg-mono);
  margin-top: 2px;
}

.sg-econ-headroom-pill.tone-emerald {
  background: var(--sg-emerald-soft);
  color: #34d399;
  border: 1px solid rgba(16, 185, 129, 0.3);
}

.sg-econ-headroom-pill.tone-cyan {
  background: var(--sg-cyan-soft);
  color: #38bdf8;
  border: 1px solid rgba(56, 189, 248, 0.3);
}

.sg-econ-headroom-pill.tone-amber {
  background: var(--sg-amber-soft);
  color: #fbbf24;
  border: 1px solid rgba(245, 158, 11, 0.3);
}

.sg-econ-calc-note {
  font-size: 11px;
  color: var(--sg-text-dim);
  line-height: 1.45;
  padding-top: 6px;
  border-top: 1px dashed var(--sg-border);
}

/* Outputs Column */
.sg-econ-outputs {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.sg-econ-stat-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.sg-econ-mini-card {
  padding: 12px 13px;
  background: rgba(7, 11, 20, 0.55);
  border: 1px solid var(--sg-border);
  border-radius: var(--sg-radius-sm);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.sg-econ-mini-label {
  font-size: 10.5px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--sg-text-muted);
}

.sg-econ-mini-val {
  font-size: 18px;
  font-weight: 800;
  color: var(--sg-text);
  letter-spacing: -0.02em;
}

.sg-econ-mini-val.is-emerald {
  color: #34d399;
}

.sg-econ-mini-val.is-cyan {
  color: var(--sg-cyan);
}

.sg-econ-mini-sub {
  font-size: 11px;
  color: var(--sg-text-dim);
}

/* Chart Card */
.sg-econ-chart-box {
  padding: 16px;
  background: rgba(7, 11, 20, 0.58);
  border: 1px solid var(--sg-border);
  border-radius: var(--sg-radius-sm);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sg-econ-chart-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.sg-econ-chart-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--sg-text);
}

.sg-econ-toggle {
  display: inline-flex;
  padding: 2px;
  background: rgba(148, 163, 184, 0.12);
  border: 1px solid var(--sg-border);
  border-radius: 8px;
}

.sg-econ-toggle-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--sg-text-muted);
  font-size: 11px;
  font-weight: 600;
  font-family: var(--sg-mono);
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.sg-econ-toggle-btn.is-active {
  background: rgba(56, 189, 248, 0.22);
  color: #e0f2fe;
}

.sg-econ-svg {
  width: 100%;
  height: auto;
  display: block;
}

/* Savings & SaaS Margin Banner */
.sg-econ-savings-grid {
  display: grid;
  grid-template-columns: 1.15fr 1fr;
  gap: 14px;
}

.sg-econ-savings-banner {
  padding: 16px 18px;
  border-radius: var(--sg-radius-sm);
  background: linear-gradient(135deg, rgba(16, 185, 129, 0.14), rgba(56, 189, 248, 0.08));
  border: 1px solid rgba(16, 185, 129, 0.34);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sg-econ-savings-title {
  font-size: 11.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: #34d399;
}

.sg-econ-savings-cols {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.sg-econ-savings-col {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.sg-econ-savings-vs {
  font-size: 11.5px;
  color: var(--sg-text-muted);
}

.sg-econ-savings-mo {
  font-size: 22px;
  font-weight: 800;
  color: #ecfdf5;
  letter-spacing: -0.02em;
}

.sg-econ-savings-yr {
  font-size: 12px;
  font-weight: 600;
  color: #6ee7b7;
}

.sg-econ-margin-card {
  padding: 16px 18px;
  border-radius: var(--sg-radius-sm);
  background: linear-gradient(135deg, rgba(129, 140, 248, 0.12), rgba(56, 189, 248, 0.07));
  border: 1px solid rgba(129, 140, 248, 0.3);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sg-econ-margin-title {
  font-size: 11.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: #a5b4fc;
}

.sg-econ-margin-rows {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.sg-econ-margin-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}

.sg-econ-margin-name {
  color: var(--sg-text-muted);
}

.sg-econ-margin-metric {
  font-weight: 700;
}

.sg-econ-margin-metric.is-good { color: #34d399; }
.sg-econ-margin-metric.is-warn { color: #fbbf24; }
.sg-econ-margin-metric.is-bad { color: #fb7185; }

.sg-econ-margin-foot {
  font-size: 11px;
  color: var(--sg-text-muted);
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.16);
}

/* Empirical Benchmarks Section */
.sg-econ-bench-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.sg-econ-bench-card {
  padding: 18px;
  background: rgba(7, 11, 20, 0.55);
  border: 1px solid var(--sg-border);
  border-radius: var(--sg-radius-sm);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.sg-econ-bench-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.sg-econ-bench-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--sg-text);
}

.sg-econ-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  font-family: var(--sg-mono);
}

.sg-econ-badge.tone-emerald {
  background: var(--sg-emerald-soft);
  color: #34d399;
  border: 1px solid rgba(16, 185, 129, 0.3);
}

.sg-econ-badge.tone-cyan {
  background: var(--sg-cyan-soft);
  color: #38bdf8;
  border: 1px solid rgba(56, 189, 248, 0.3);
}

.sg-econ-badge.tone-indigo {
  background: var(--sg-indigo-soft);
  color: #a5b4fc;
  border: 1px solid rgba(129, 140, 248, 0.3);
}

.sg-econ-badge.tone-amber {
  background: var(--sg-amber-soft);
  color: #fbbf24;
  border: 1px solid rgba(245, 158, 11, 0.3);
}

.sg-econ-mem-legend {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.sg-econ-mem-item {
  padding: 10px 12px;
  background: rgba(15, 23, 42, 0.65);
  border: 1px solid var(--sg-border);
  border-radius: 9px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.sg-econ-mem-head {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--sg-text-muted);
}

.sg-econ-swatch {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  flex-shrink: 0;
}

.sg-econ-mem-val {
  font-size: 16px;
  font-weight: 800;
  color: var(--sg-text);
}

.sg-econ-mem-sub {
  font-size: 11px;
  color: var(--sg-text-dim);
}

.sg-econ-telemetry-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 9px;
  background: rgba(15, 23, 42, 0.6);
  border: 1px solid var(--sg-border);
  font-size: 12px;
  color: var(--sg-text-muted);
}

.sg-econ-telemetry-strip strong {
  color: var(--sg-text);
  font-family: var(--sg-mono);
}

/* Scaling Table */
.sg-econ-table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--sg-border);
  border-radius: var(--sg-radius-sm);
  background: rgba(7, 11, 20, 0.55);
}

.sg-econ-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  text-align: left;
}

.sg-econ-table th {
  padding: 11px 14px;
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--sg-text-muted);
  border-bottom: 1px solid var(--sg-border);
  background: rgba(15, 23, 42, 0.72);
  white-space: nowrap;
}

.sg-econ-table td {
  padding: 12px 14px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.09);
  vertical-align: middle;
  white-space: nowrap;
}

.sg-econ-table tbody tr:last-child td {
  border-bottom: 0;
}

.sg-econ-table tbody tr.is-selectable {
  cursor: pointer;
  transition: background 0.14s ease;
}

.sg-econ-table tbody tr.is-selectable:hover {
  background: rgba(56, 189, 248, 0.08);
}

.sg-econ-table tbody tr.is-selected {
  background: rgba(16, 185, 129, 0.1);
}

.sg-econ-table-bar {
  width: 84px;
  height: 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.16);
  overflow: hidden;
  display: inline-block;
  vertical-align: middle;
  margin-right: 8px;
}

.sg-econ-table-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #10b981, #38bdf8);
}

@media (max-width: 1120px) {
  .sg-econ-kpi-grid,
  .sg-econ-presets {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .sg-econ-calc-grid,
  .sg-econ-bench-grid,
  .sg-econ-savings-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 680px) {
  .sg-econ-kpi-grid,
  .sg-econ-presets,
  .sg-econ-stat-strip,
  .sg-econ-mem-legend,
  .sg-econ-savings-cols {
    grid-template-columns: 1fr;
  }
}
`;
  document.head.appendChild(style);
}

function renderCostComparisonSvg(econ, benchmarks, scaleMode) {
  const rows = [
    {
      key: 'simgrid',
      label: `SimGrid (${fmtInt(econ.nodes)}× ${benchmarks.machine.sku})`,
      sub: `${fmtUnitRate(econ.effectiveSimHr)}/sim-hr · ${fmtCurrencyExact(econ.simgridPerSession, 4)} / ${econ.sessionMinutes}m`,
      value: econ.simgridMonthly,
      multLabel: '1× baseline',
      colorStart: '#10b981',
      colorEnd: '#38bdf8',
      pillBg: 'rgba(16, 185, 129, 0.18)',
      pillColor: '#34d399',
    },
    {
      key: 'appetize',
      label: `${benchmarks.competitors.appetize.name} ($${benchmarks.competitors.appetize.hourly.toFixed(2)}/sim-hr)`,
      sub: `${fmtCurrencyExact(econ.appetizePerSession, 2)} / ${econ.sessionMinutes}m preview`,
      value: econ.appetizeMonthly,
      multLabel: `${fmtMult(econ.appetizeMult)} cost`,
      colorStart: '#d97706',
      colorEnd: '#fbbf24',
      pillBg: 'rgba(245, 158, 11, 0.16)',
      pillColor: '#fbbf24',
    },
    {
      key: 'limrun',
      label: `${benchmarks.competitors.limrun.name} ($${benchmarks.competitors.limrun.hourly.toFixed(2)}/sim-hr)`,
      sub: `${fmtCurrencyExact(econ.limrunPerSession, 2)} / ${econ.sessionMinutes}m preview`,
      value: econ.limrunMonthly,
      multLabel: `${fmtMult(econ.limrunMult)} cost`,
      colorStart: '#e11d48',
      colorEnd: '#fb7185',
      pillBg: 'rgba(244, 63, 94, 0.18)',
      pillColor: '#fb7185',
    },
  ];

  const width = 620;
  const height = 228;
  const barX = 12;
  const maxBarW = 430;
  const maxVal = Math.max(...rows.map((r) => r.value), 1);

  const minLog = Math.max(1, Math.floor(Math.log10(Math.max(10, Math.min(...rows.map((r) => r.value))))));
  const maxLog = Math.max(minLog + 1, Math.ceil(Math.log10(maxVal * 1.15)));

  const computeWidth = (val) => {
    if (val <= 0) return 6;
    if (scaleMode === 'log') {
      const logV = Math.log10(Math.max(1, val));
      const norm = (logV - (minLog - 0.35)) / (maxLog - (minLog - 0.35));
      return Math.max(12, Math.min(maxBarW, norm * maxBarW));
    }
    return Math.max(6, (val / maxVal) * maxBarW);
  };

  // Grid ticks
  const ticks = [];
  if (scaleMode === 'log') {
    for (let exp = minLog; exp <= maxLog; exp++) {
      const v = 10 ** exp;
      const x = barX + computeWidth(v);
      if (x <= barX + maxBarW + 2) {
        ticks.push({ x, label: fmtCurrencyCompact(v) });
      }
    }
  } else {
    [0, 0.25, 0.5, 0.75, 1].forEach((f) => {
      ticks.push({
        x: barX + f * maxBarW,
        label: f === 0 ? '$0' : fmtCurrencyCompact(maxVal * f),
      });
    });
  }

  const gridLinesSvg = ticks
    .map(
      (t) => `
      <line x1="${t.x.toFixed(1)}" y1="12" x2="${t.x.toFixed(1)}" y2="198" stroke="rgba(148,163,184,0.14)" stroke-dasharray="3 3" />
      <text x="${t.x.toFixed(1)}" y="216" text-anchor="${t.x === barX ? 'start' : 'middle'}" fill="#64748b" font-size="10" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${esc(t.label)}</text>`
    )
    .join('');

  const barsSvg = rows
    .map((row, idx) => {
      const yBase = 24 + idx * 60;
      const barW = computeWidth(row.value);
      const gradId = `sg-cost-grad-${row.key}`;
      return `
      <g>
        <text x="${barX}" y="${yBase}" fill="#f1f5f9" font-size="12" font-weight="700" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif">${esc(row.label)}</text>
        <text x="${barX + maxBarW}" y="${yBase}" text-anchor="end" fill="#94a3b8" font-size="10.5" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${esc(row.sub)}</text>
        <rect x="${barX}" y="${yBase + 8}" width="${maxBarW}" height="24" rx="6" fill="rgba(148,163,184,0.08)" />
        <rect x="${barX}" y="${yBase + 8}" width="${barW.toFixed(1)}" height="24" rx="6" fill="url(#${gradId})" />
        <text x="${barX + maxBarW + 12}" y="${yBase + 19}" fill="#f8fafc" font-size="13.5" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${esc(fmtCurrencyCompact(row.value))}/mo</text>
        <rect x="${barX + maxBarW + 12}" y="${yBase + 25}" width="84" height="17" rx="8.5" fill="${row.pillBg}" />
        <text x="${barX + maxBarW + 54}" y="${yBase + 36.5}" text-anchor="middle" fill="${row.pillColor}" font-size="10" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${esc(row.multLabel)}</text>
      </g>`;
    })
    .join('');

  return `
  <svg class="sg-econ-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Monthly simulator fleet cost comparison between SimGrid, Appetize.io, and Limrun">
    <defs>
      <linearGradient id="sg-cost-grad-simgrid" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#10b981" />
        <stop offset="100%" stop-color="#38bdf8" />
      </linearGradient>
      <linearGradient id="sg-cost-grad-appetize" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#d97706" />
        <stop offset="100%" stop-color="#fbbf24" />
      </linearGradient>
      <linearGradient id="sg-cost-grad-limrun" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#e11d48" />
        <stop offset="100%" stop-color="#fb7185" />
      </linearGradient>
    </defs>
    ${gridLinesSvg}
    ${barsSvg}
  </svg>`;
}

function renderStockVsSlimmedSvg(benchmarks) {
  const { stock, slimmed, ramReductionMultiple, processReductionMultiple } = benchmarks.comparison;
  const ramPct = (slimmed.ramMb / stock.ramMb) * 100;
  const procPct = (slimmed.processes / stock.processes) * 100;

  const ramSvg = `
  <svg class="sg-econ-svg" viewBox="0 0 460 156" role="img" aria-label="Stock versus Slimmed iPhone 17 RAM footprint comparison">
    <defs>
      <linearGradient id="sg-stock-bar" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#64748b" />
        <stop offset="100%" stop-color="#94a3b8" />
      </linearGradient>
      <linearGradient id="sg-slim-bar" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#10b981" />
        <stop offset="100%" stop-color="#38bdf8" />
      </linearGradient>
    </defs>
    <text x="0" y="16" fill="#94a3b8" font-size="11.5" font-weight="600" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif">RAM Footprint (phys_footprint)</text>
    <text x="460" y="16" text-anchor="end" fill="#34d399" font-size="11.5" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${ramReductionMultiple}× smaller RAM (-${(100 - ramPct).toFixed(1)}%)</text>

    <text x="0" y="44" fill="#cbd5e1" font-size="11.5" font-weight="600">Stock ${esc(benchmarks.machine.deviceModel)}</text>
    <text x="460" y="44" text-anchor="end" fill="#f1f5f9" font-size="12" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${fmtInt(stock.ramMb)} MB (${stock.ramGb.toFixed(2)} GB)</text>
    <rect x="0" y="52" width="460" height="24" rx="6" fill="rgba(148,163,184,0.1)" />
    <rect x="0" y="52" width="460" height="24" rx="6" fill="url(#sg-stock-bar)" opacity="0.62" />

    <text x="0" y="102" fill="#e2e8f0" font-size="11.5" font-weight="700">Slimmed (simslim ${esc(benchmarks.machine.simslimVersion)})</text>
    <text x="460" y="102" text-anchor="end" fill="#34d399" font-size="12.5" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${fmtInt(slimmed.ramMb)} MB</text>
    <rect x="0" y="110" width="460" height="24" rx="6" fill="rgba(148,163,184,0.1)" />
    <rect x="0" y="110" width="${Math.max(16, (ramPct / 100) * 460).toFixed(1)}" height="24" rx="6" fill="url(#sg-slim-bar)" />
    <text x="${(Math.max(16, (ramPct / 100) * 460) + 10).toFixed(1)}" y="126" fill="#6ee7b7" font-size="11" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">Saves ${fmtInt(stock.ramMb - slimmed.ramMb)} MB per iPhone</text>
  </svg>`;

  const procSvg = `
  <svg class="sg-econ-svg" viewBox="0 0 460 156" role="img" aria-label="Stock versus Slimmed iPhone 17 running process count comparison">
    <text x="0" y="16" fill="#94a3b8" font-size="11.5" font-weight="600" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif">Active iOS Processes per Simulator</text>
    <text x="460" y="16" text-anchor="end" fill="#38bdf8" font-size="11.5" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${processReductionMultiple}× fewer procs (-${(100 - procPct).toFixed(1)}%)</text>

    <text x="0" y="44" fill="#cbd5e1" font-size="11.5" font-weight="600">Stock ${esc(benchmarks.machine.deviceModel)}</text>
    <text x="460" y="44" text-anchor="end" fill="#f1f5f9" font-size="12" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${fmtInt(stock.processes)} processes</text>
    <rect x="0" y="52" width="460" height="24" rx="6" fill="rgba(148,163,184,0.1)" />
    <rect x="0" y="52" width="460" height="24" rx="6" fill="url(#sg-stock-bar)" opacity="0.62" />

    <text x="0" y="102" fill="#e2e8f0" font-size="11.5" font-weight="700">Slimmed (simslim ${esc(benchmarks.machine.simslimVersion)})</text>
    <text x="460" y="102" text-anchor="end" fill="#38bdf8" font-size="12.5" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${fmtInt(slimmed.processes)} processes</text>
    <rect x="0" y="110" width="460" height="24" rx="6" fill="rgba(148,163,184,0.1)" />
    <rect x="0" y="110" width="${Math.max(16, (procPct / 100) * 460).toFixed(1)}" height="24" rx="6" fill="url(#sg-slim-bar)" />
    <text x="${(Math.max(16, (procPct / 100) * 460) + 10).toFixed(1)}" y="126" fill="#7dd3fc" font-size="11" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${fmtInt(stock.processes - slimmed.processes)} background daemons pruned</text>
  </svg>`;

  return { ramSvg, procSvg };
}

function renderMemoryBudgetSvg(benchmarks) {
  const total = benchmarks.machine.ramGb;
  const simsGb = benchmarks.concurrent16.totalRamGb;
  const hostGb = benchmarks.concurrent16.hostOverheadGb;
  const freeGb = Math.max(0, Number((total - simsGb - hostGb).toFixed(2)));

  const w = 520;
  const barY = 26;
  const barH = 44;

  const wSims = (simsGb / total) * w;
  const wHost = (hostGb / total) * w;
  const wFree = Math.max(0, w - wSims - wHost);

  const ticks = [0, 16, 32, 48, 64];
  const tickSvg = ticks
    .map((gb) => {
      const x = (gb / total) * w;
      const anchor = gb === 0 ? 'start' : gb === total ? 'end' : 'middle';
      return `
      <line x1="${x.toFixed(1)}" y1="${barY + barH}" x2="${x.toFixed(1)}" y2="${barY + barH + 7}" stroke="rgba(148,163,184,0.4)" />
      <text x="${x.toFixed(1)}" y="${barY + barH + 22}" text-anchor="${anchor}" fill="#94a3b8" font-size="10.5" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${gb} GB</text>`;
    })
    .join('');

  return `
  <svg class="sg-econ-svg" viewBox="0 0 ${w} 102" role="img" aria-label="64 GB Unified Memory budget breakdown across 16 slimmed iPhones, macOS plus SimDeck encoders, and free Xcode and MLX headroom">
    <defs>
      <linearGradient id="sg-mem-sims" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#10b981" />
        <stop offset="100%" stop-color="#38bdf8" />
      </linearGradient>
      <linearGradient id="sg-mem-host" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#6366f1" />
        <stop offset="100%" stop-color="#818cf8" />
      </linearGradient>
      <pattern id="sg-mem-free-hatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="10" stroke="rgba(52, 211, 153, 0.22)" stroke-width="2" />
      </pattern>
      <clipPath id="sg-mem-bar-clip">
        <rect x="0" y="${barY}" width="${w}" height="${barH}" rx="10" />
      </clipPath>
    </defs>

    <text x="0" y="15" fill="#94a3b8" font-size="11" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">16 LIVE BOOTED iPhone 17s · TOTAL UNIFIED MEMORY: ${total} GB</text>
    <text x="${w}" y="15" text-anchor="end" fill="#34d399" font-size="11.5" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${((freeGb / total) * 100).toFixed(1)}% FREE</text>

    <g clip-path="url(#sg-mem-bar-clip)">
      <rect x="0" y="${barY}" width="${wSims.toFixed(1)}" height="${barH}" fill="url(#sg-mem-sims)" />
      <rect x="${wSims.toFixed(1)}" y="${barY}" width="${wHost.toFixed(1)}" height="${barH}" fill="url(#sg-mem-host)" />
      <rect x="${(wSims + wHost).toFixed(1)}" y="${barY}" width="${wFree.toFixed(1)}" height="${barH}" fill="rgba(16, 185, 129, 0.08)" />
      <rect x="${(wSims + wHost).toFixed(1)}" y="${barY}" width="${wFree.toFixed(1)}" height="${barH}" fill="url(#sg-mem-free-hatch)" />
      <line x1="${wSims.toFixed(1)}" y1="${barY}" x2="${wSims.toFixed(1)}" y2="${barY + barH}" stroke="#070b14" stroke-width="2" />
      <line x1="${(wSims + wHost).toFixed(1)}" y1="${barY}" x2="${(wSims + wHost).toFixed(1)}" y2="${barY + barH}" stroke="#070b14" stroke-width="2" />
    </g>
    <rect x="0.5" y="${barY + 0.5}" width="${w - 1}" height="${barH - 1}" rx="10" fill="none" stroke="rgba(148,163,184,0.28)" />

    <text x="${(wSims / 2).toFixed(1)}" y="${barY + 26}" text-anchor="middle" fill="#042f2e" font-size="11" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${simsGb.toFixed(2)}G</text>
    <text x="${(wSims + wHost / 2).toFixed(1)}" y="${barY + 26}" text-anchor="middle" fill="#eef2ff" font-size="11" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${hostGb.toFixed(1)}G</text>
    <text x="${(wSims + wHost + wFree / 2).toFixed(1)}" y="${barY + 26}" text-anchor="middle" fill="#a7f3d0" font-size="12" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${freeGb.toFixed(1)} GB Free Headroom · Warm Xcode Builds + MLX</text>

    ${tickSvg}
  </svg>`;
}

function renderScalingTableRows(hourlyRate, activeSimsPerBox, benchmarks) {
  const simRamGbEach = benchmarks.concurrent16.avgRamMb / 1024;
  const hostOverheadGb = benchmarks.concurrent16.hostOverheadGb;
  const totalRam = benchmarks.machine.ramGb;
  const limrunRate = benchmarks.competitors.limrun.hourly;
  const appetizeRate = benchmarks.competitors.appetize.hourly;

  return SCALING_TIERS.map((tier) => {
    const simRamGb = tier.density === 16
      ? benchmarks.concurrent16.totalRamGb
      : tier.density * simRamGbEach;
    const freeGb = Math.max(0, totalRam - simRamGb - hostOverheadGb);
    const freePct = Math.min(100, (freeGb / totalRam) * 100);
    const perSimHr = hourlyRate / tier.density;
    const perSimMin = perSimHr / 60;
    const vsLimrun = limrunRate / perSimHr;
    const vsAppetize = appetizeRate / perSimHr;
    const isSelected = tier.selectable && activeSimsPerBox === tier.density;

    return `
      <tr class="${tier.selectable ? 'is-selectable' : ''} ${isSelected ? 'is-selected' : ''}" ${tier.selectable ? `data-density="${tier.density}" title="Click to set calculator density to ${tier.density} sims/box"` : ''}>
        <td>
          <span class="sg-econ-mono" style="font-weight:800;font-size:13.5px;color:#f8fafc;">${tier.density} / box</span>
          <span class="sg-econ-badge tone-${tier.badgeTone}" style="margin-left:8px;">${esc(tier.badge)}</span>
        </td>
        <td class="sg-econ-mono" style="color:#e2e8f0;font-weight:600;">${simRamGb.toFixed(2)} GB</td>
        <td>
          <span class="sg-econ-table-bar"><span class="sg-econ-table-bar-fill" style="width:${freePct.toFixed(1)}%;"></span></span>
          <span class="sg-econ-mono" style="color:#34d399;font-weight:700;">${freeGb.toFixed(1)} GB</span>
          <span style="color:#64748b;font-size:11px;margin-left:6px;">${esc(tier.workloadNote)}</span>
        </td>
        <td class="sg-econ-mono" style="color:#38bdf8;font-weight:800;">${fmtUnitRate(perSimHr)}</td>
        <td class="sg-econ-mono" style="color:#94a3b8;">${fmtUnitRate(perSimMin)}</td>
        <td class="sg-econ-mono" style="color:#34d399;font-weight:800;">${fmtMult(vsLimrun)} cheaper</td>
        <td class="sg-econ-mono" style="color:#a5b4fc;font-weight:700;">${fmtMult(vsAppetize)} cheaper</td>
      </tr>`;
  }).join('');
}

function setRangeTrack(inputEl) {
  if (!inputEl) return;
  const min = Number(inputEl.min);
  const max = Number(inputEl.max);
  const val = Number(inputEl.value);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  inputEl.style.background = `linear-gradient(90deg, #38bdf8 0%, #10b981 ${pct}%, rgba(148, 163, 184, 0.22) ${pct}%)`;
}

export function initEconomicsDashboard(containerEl, benchmarkData, getLiveState) {
  if (!containerEl) {
    return { updateLiveState() {} };
  }

  injectStyles();

  const benchmarks = normalizeBenchmarks(benchmarkData);
  const state = {
    activePreset: 'single',
    concurrentSims: 16,
    simsPerBox: 16,
    hourlyRate: benchmarks.machine.hourlyRate,
    activeHours: 24,
    sessionMinutes: 15,
    chartScale: 'linear',
  };

  const baseCost16 = benchmarks.machine.hourlyRate / 16;
  const baseCost24 = benchmarks.machine.hourlyRate / 24;
  const baseLimrun16 = benchmarks.competitors.limrun.hourly / baseCost16;
  const baseAppetize16 = benchmarks.competitors.appetize.hourly / baseCost16;
  const { ramSvg, procSvg } = renderStockVsSlimmedSvg(benchmarks);
  const memBudgetSvg = renderMemoryBudgetSvg(benchmarks);

  containerEl.innerHTML = `
  <div class="sg-econ">
    <!-- Executive Header & Live Node Pulse -->
    <header class="sg-econ-topbar">
      <div class="sg-econ-title-group">
        <div class="sg-econ-eyebrow">
          <span>Verified Empirical Unit Economics</span>
          <span>·</span>
          <span class="sg-econ-mono">${esc(benchmarks.machine.name)}</span>
        </div>
        <h2 class="sg-econ-heading">Apple Silicon Simulator Fleet Economics &amp; Benchmarks</h2>
        <div class="sg-econ-chip-row">
          <span class="sg-econ-chip">${esc(benchmarks.machine.sku)} · ${benchmarks.machine.ramGb} GB Unified</span>
          <span class="sg-econ-chip">${esc(benchmarks.machine.osTarget)} (${esc(benchmarks.machine.deviceModel)})</span>
          <span class="sg-econ-chip">simslim ${esc(benchmarks.machine.simslimVersion)} + simdeck ${esc(benchmarks.machine.simdeckVersion)}</span>
          <span class="sg-econ-chip">$${benchmarks.machine.hourlyRate.toFixed(2)}/hr datacenter Mac</span>
        </div>
      </div>

      <div class="sg-econ-pulse-pill" data-role="live-pulse">
        <div class="sg-econ-pulse-status">
          <span class="sg-econ-dot"></span>
          <span data-live="status-label">Live Node Pulse</span>
        </div>
        <div class="sg-econ-pulse-metrics">
          <div class="sg-econ-pulse-item">
            <span class="sg-econ-pulse-label">Booted Sims</span>
            <span class="sg-econ-pulse-val sg-econ-mono" data-live="booted">16 / 16</span>
          </div>
          <div class="sg-econ-pulse-item">
            <span class="sg-econ-pulse-label">Active Leased</span>
            <span class="sg-econ-pulse-val sg-econ-mono" data-live="leased">0 leased</span>
          </div>
          <div class="sg-econ-pulse-item">
            <span class="sg-econ-pulse-label">Fleet Burn</span>
            <span class="sg-econ-pulse-val sg-econ-mono" data-live="burn">$1.00/hr</span>
          </div>
          <div class="sg-econ-pulse-item">
            <span class="sg-econ-pulse-label">Eff. Cost / Leased</span>
            <span class="sg-econ-pulse-val sg-econ-mono" style="color:#34d399;" data-live="eff-cost">$0.0625/sim-hr cap</span>
          </div>
        </div>
      </div>
    </header>

    <!-- 1. Executive Hero Metrics Strip -->
    <section class="sg-econ-kpi-grid" aria-label="Key empirical metrics">
      <article class="sg-econ-kpi" style="--kpi-accent:#10b981;">
        <span class="sg-econ-kpi-label">Raw Simulator Cost (16/Box)</span>
        <div class="sg-econ-kpi-value-row">
          <span class="sg-econ-kpi-value sg-econ-mono">${fmtUnitRate(baseCost16)}</span>
          <span class="sg-econ-kpi-unit">/ sim-hr</span>
        </div>
        <span class="sg-econ-kpi-sub sg-econ-mono">${fmtMult(baseLimrun16)} vs Limrun · ${fmtMult(baseAppetize16)} vs Appetize</span>
        <span class="sg-econ-kpi-meta sg-econ-mono">${fmtUnitRate(baseCost16 / 60)}/sim-min · ${fmtUnitRate(baseCost24)}/hr @ 24/box</span>
      </article>

      <article class="sg-econ-kpi" style="--kpi-accent:#38bdf8;">
        <span class="sg-econ-kpi-label">Slimmed Footprint / iPhone 17</span>
        <div class="sg-econ-kpi-value-row">
          <span class="sg-econ-kpi-value sg-econ-mono">${fmtInt(benchmarks.comparison.slimmed.ramMb)} MB</span>
          <span class="sg-econ-kpi-unit">/ iPhone</span>
        </div>
        <span class="sg-econ-kpi-sub sg-econ-mono">${benchmarks.comparison.ramReductionMultiple}× vs ${benchmarks.comparison.stock.ramGb.toFixed(2)} GB Stock</span>
        <span class="sg-econ-kpi-meta sg-econ-mono">${benchmarks.comparison.slimmed.processes} procs vs ${benchmarks.comparison.stock.processes} stock (${benchmarks.comparison.processReductionMultiple}× fewer)</span>
      </article>

      <article class="sg-econ-kpi" style="--kpi-accent:#818cf8;">
        <span class="sg-econ-kpi-label">16 Concurrent Live iPhone 17s</span>
        <div class="sg-econ-kpi-value-row">
          <span class="sg-econ-kpi-value sg-econ-mono">${benchmarks.concurrent16.totalRamGb.toFixed(2)} GB</span>
          <span class="sg-econ-kpi-unit">/ ${benchmarks.machine.ramGb} GB</span>
        </div>
        <span class="sg-econ-kpi-sub sg-econ-mono">16 live iPhones · ${benchmarks.concurrent16.freeRamPct}% RAM free</span>
        <span class="sg-econ-kpi-meta sg-econ-mono">${benchmarks.concurrent16.avgRamMb} MB avg · &gt;45 GB headroom for Xcode &amp; MLX</span>
      </article>

      <article class="sg-econ-kpi" style="--kpi-accent:#f59e0b;">
        <span class="sg-econ-kpi-label">16-Sim Parallel Boot &amp; Idle</span>
        <div class="sg-econ-kpi-value-row">
          <span class="sg-econ-kpi-value sg-econ-mono">${benchmarks.concurrent16.parallelBootSec.toFixed(2)}s</span>
          <span class="sg-econ-kpi-unit">all 16</span>
        </div>
        <span class="sg-econ-kpi-sub sg-econ-mono">16-sim parallel boot · ${benchmarks.concurrent16.settledCpuIdlePct.toFixed(1)}% CPU idle</span>
        <span class="sg-econ-kpi-meta sg-econ-mono">${benchmarks.concurrent16.amortizedBootSec.toFixed(1)}s amortized/iPhone · ~${benchmarks.concurrent16.swapMb} swap</span>
      </article>
    </section>

    <!-- 2. Interactive Unit Economics Calculator -->
    <section class="sg-econ-panel" aria-label="Unit economics calculator">
      <div class="sg-econ-panel-header">
        <div>
          <h3 class="sg-econ-panel-title">Interactive Rork / Vibecode / Replit Unit Economics Calculator</h3>
          <p class="sg-econ-panel-sub">Model self-hosted SimGrid bare-metal Apple Silicon fleets against metered cloud simulator APIs (Limrun $4.80/sim-hr, Appetize.io $3.60/sim-hr).</p>
        </div>
      </div>

      <div class="sg-econ-presets" data-role="presets">
        ${WORKLOAD_PRESETS.map(
          (p) => `
          <button type="button" class="sg-econ-preset-btn ${p.id === state.activePreset ? 'is-active' : ''}" data-preset="${p.id}">
            <div class="sg-econ-preset-top">
              <span class="sg-econ-preset-name">${esc(p.label)}</span>
              <span class="sg-econ-preset-tag">${esc(p.tag)}</span>
            </div>
            <span class="sg-econ-preset-desc">${esc(p.description)}</span>
          </button>`
        ).join('')}
      </div>

      <div class="sg-econ-calc-grid">
        <!-- Sliders -->
        <div class="sg-econ-sliders">
          <div class="sg-econ-control">
            <div class="sg-econ-control-top">
              <label class="sg-econ-control-label" for="sg-ctrl-sims">Concurrent Live iOS Simulators</label>
              <span class="sg-econ-control-val sg-econ-mono" data-out="ctrl-sims">16 sims</span>
            </div>
            <input id="sg-ctrl-sims" class="sg-econ-range" type="range" min="1" max="2000" step="1" value="${state.concurrentSims}" data-input="concurrentSims" />
            <div class="sg-econ-range-bounds"><span>1 sim</span><span>500</span><span>1,000</span><span>2,000 sims</span></div>
          </div>

          <div class="sg-econ-control">
            <div class="sg-econ-control-top">
              <label class="sg-econ-control-label" for="sg-ctrl-density">Simulators per ${esc(benchmarks.machine.sku)} Box</label>
              <span class="sg-econ-control-val sg-econ-mono" data-out="ctrl-density">16 / box</span>
            </div>
            <input id="sg-ctrl-density" class="sg-econ-range" type="range" min="12" max="24" step="1" value="${state.simsPerBox}" data-input="simsPerBox" />
            <div class="sg-econ-range-bounds"><span>12 (max Xcode)</span><span>16 (verified)</span><span>20</span><span>24 (dense)</span></div>
            <div class="sg-econ-headroom-pill tone-emerald" data-out="headroom-pill">44.2 GB free · Warm Xcode + MLX Headroom</div>
          </div>

          <div class="sg-econ-control">
            <div class="sg-econ-control-top">
              <label class="sg-econ-control-label" for="sg-ctrl-rate">Mac Node Hourly Rate</label>
              <span class="sg-econ-control-val sg-econ-mono" data-out="ctrl-rate">$1.00 / hr</span>
            </div>
            <input id="sg-ctrl-rate" class="sg-econ-range" type="range" min="0.75" max="2.5" step="0.05" value="${state.hourlyRate}" data-input="hourlyRate" />
            <div class="sg-econ-range-bounds"><span>$0.75/hr</span><span>$1.00/hr (colo)</span><span>$1.75/hr</span><span>$2.50/hr</span></div>
          </div>

          <div class="sg-econ-control">
            <div class="sg-econ-control-top">
              <label class="sg-econ-control-label" for="sg-ctrl-hours">Average Active Hours / Day</label>
              <span class="sg-econ-control-val sg-econ-mono" data-out="ctrl-hours">24 hrs/day</span>
            </div>
            <input id="sg-ctrl-hours" class="sg-econ-range" type="range" min="4" max="24" step="1" value="${state.activeHours}" data-input="activeHours" />
            <div class="sg-econ-range-bounds"><span>4h/day</span><span>8h peak</span><span>16h</span><span>24h (100%)</span></div>
          </div>

          <div class="sg-econ-control">
            <div class="sg-econ-control-top">
              <label class="sg-econ-control-label" for="sg-ctrl-session">Average Preview Session Duration</label>
              <span class="sg-econ-control-val sg-econ-mono" data-out="ctrl-session">15 min</span>
            </div>
            <input id="sg-ctrl-session" class="sg-econ-range" type="range" min="5" max="60" step="1" value="${state.sessionMinutes}" data-input="sessionMinutes" />
            <div class="sg-econ-range-bounds"><span>5 min</span><span>15 min</span><span>30 min</span><span>60 min</span></div>
          </div>

          <div class="sg-econ-calc-note">
            Dedicated Mac nodes are billed 24/7 (<span class="sg-econ-mono">720 hr/mo</span>) to keep Xcode caches &amp; simulator pools warm; Limrun &amp; Appetize.io are metered per active simulator-hour.
          </div>
        </div>

        <!-- Live Computed Outputs & Cost SVG -->
        <div class="sg-econ-outputs">
          <div class="sg-econ-stat-strip">
            <div class="sg-econ-mini-card">
              <span class="sg-econ-mini-label">Nodes Required</span>
              <span class="sg-econ-mini-val sg-econ-mono is-cyan" data-out="nodes">1 box</span>
              <span class="sg-econ-mini-sub sg-econ-mono" data-out="nodes-sub">64 GB total unified RAM</span>
            </div>
            <div class="sg-econ-mini-card">
              <span class="sg-econ-mini-label">Cluster RAM Used / Free</span>
              <span class="sg-econ-mini-val sg-econ-mono" data-out="cluster-ram">19.8 / 44.2 GB</span>
              <span class="sg-econ-mini-sub sg-econ-mono" data-out="cluster-ram-sub">9.1 GB sims · 44.2 GB headroom</span>
            </div>
            <div class="sg-econ-mini-card">
              <span class="sg-econ-mini-label">SimGrid / sim-hr</span>
              <span class="sg-econ-mini-val sg-econ-mono is-emerald" data-out="sim-hr">$0.0625</span>
              <span class="sg-econ-mini-sub sg-econ-mono" data-out="sim-min">$0.00104 / sim-min</span>
            </div>
          </div>

          <div class="sg-econ-stat-strip">
            <div class="sg-econ-mini-card">
              <span class="sg-econ-mini-label" data-out="preview-label">Cost / 15m Preview</span>
              <span class="sg-econ-mini-val sg-econ-mono is-emerald" data-out="preview-sg">$0.0156</span>
              <span class="sg-econ-mini-sub sg-econ-mono" data-out="preview-vs">vs $1.20 Limrun · $0.90 Appetize</span>
            </div>
            <div class="sg-econ-mini-card">
              <span class="sg-econ-mini-label">SimGrid Monthly Spend</span>
              <span class="sg-econ-mini-val sg-econ-mono" data-out="sg-monthly">$720/mo</span>
              <span class="sg-econ-mini-sub sg-econ-mono" data-out="sg-annual">$8,640/yr dedicated fleet</span>
            </div>
            <div class="sg-econ-mini-card">
              <span class="sg-econ-mini-label">Cost Advantage</span>
              <span class="sg-econ-mini-val sg-econ-mono is-emerald" data-out="mult-limrun">77× cheaper</span>
              <span class="sg-econ-mini-sub sg-econ-mono" data-out="mult-appetize">58× cheaper vs Appetize.io</span>
            </div>
          </div>

          <div class="sg-econ-chart-box">
            <div class="sg-econ-chart-head">
              <span class="sg-econ-chart-title">Monthly Fleet Spend Comparison (SimGrid vs Appetize.io vs Limrun)</span>
              <div class="sg-econ-toggle" role="group" aria-label="Chart scale toggle">
                <button type="button" class="sg-econ-toggle-btn is-active" data-scale="linear">Linear</button>
                <button type="button" class="sg-econ-toggle-btn" data-scale="log">Log₁₀</button>
              </div>
            </div>
            <div data-role="cost-chart"></div>
          </div>
        </div>
      </div>

      <!-- Savings & SaaS Margin Impact -->
      <div class="sg-econ-savings-grid">
        <div class="sg-econ-savings-banner">
          <div class="sg-econ-savings-title">Net Infrastructure Savings with SimGrid</div>
          <div class="sg-econ-savings-cols">
            <div class="sg-econ-savings-col">
              <span class="sg-econ-savings-vs">vs Limrun ($4.80/sim-hr)</span>
              <span class="sg-econ-savings-mo sg-econ-mono" data-out="save-limrun-mo">$54,576 / mo</span>
              <span class="sg-econ-savings-yr sg-econ-mono" data-out="save-limrun-yr">$654,912 saved / year</span>
            </div>
            <div class="sg-econ-savings-col">
              <span class="sg-econ-savings-vs">vs Appetize.io ($3.60/sim-hr)</span>
              <span class="sg-econ-savings-mo sg-econ-mono" data-out="save-appetize-mo">$40,752 / mo</span>
              <span class="sg-econ-savings-yr sg-econ-mono" data-out="save-appetize-yr">$489,024 saved / year</span>
            </div>
          </div>
        </div>

        <div class="sg-econ-margin-card">
          <div class="sg-econ-margin-title">$20/mo AI App Builder SaaS Gross Margin Impact</div>
          <div class="sg-econ-margin-rows">
            <div class="sg-econ-margin-row">
              <span class="sg-econ-margin-name">SimGrid (<span class="sg-econ-mono" data-out="saas-hrs">5.0h</span> · 20 previews/user)</span>
              <span class="sg-econ-margin-metric sg-econ-mono is-good" data-out="saas-sg">$0.31/user · 98.4% margin</span>
            </div>
            <div class="sg-econ-margin-row">
              <span class="sg-econ-margin-name">Appetize.io</span>
              <span class="sg-econ-margin-metric sg-econ-mono is-warn" data-out="saas-ap">$18.00/user · 10.0% margin</span>
            </div>
            <div class="sg-econ-margin-row">
              <span class="sg-econ-margin-name">Limrun</span>
              <span class="sg-econ-margin-metric sg-econ-mono is-bad" data-out="saas-lm">$24.00/user · -20.0% margin</span>
            </div>
          </div>
          <div class="sg-econ-margin-foot" data-out="saas-foot">
            +118.4 pts gross margin lift vs Limrun (+88.4 pts vs Appetize) — turns underwater $20/mo preview tiers profitable.
          </div>
        </div>
      </div>
    </section>

    <!-- 3. Verified ashvin-mac Empirical Benchmarks -->
    <section class="sg-econ-panel" aria-label="Verified ashvin-mac empirical benchmarks">
      <div class="sg-econ-panel-header">
        <div>
          <h3 class="sg-econ-panel-title">Verified <span class="sg-econ-mono">${esc(benchmarks.machine.name)}</span> Empirical Benchmarks</h3>
          <p class="sg-econ-panel-sub">Measured live on ${esc(benchmarks.machine.sku)} (${benchmarks.machine.ramGb} GB Unified Memory) running ${esc(benchmarks.machine.osTarget)} ${esc(benchmarks.machine.deviceModel)} via simslim ${esc(benchmarks.machine.simslimVersion)} + simdeck ${esc(benchmarks.machine.simdeckVersion)}.</p>
        </div>
        <span class="sg-econ-badge tone-emerald">Empirical Hardware Run · Zero Swap</span>
      </div>

      <div class="sg-econ-bench-grid">
        <!-- Stock vs Slimmed -->
        <div class="sg-econ-bench-card">
          <div class="sg-econ-bench-top">
            <span class="sg-econ-bench-title">Stock vs. Slimmed ${esc(benchmarks.machine.deviceModel)}</span>
            <span class="sg-econ-badge tone-cyan">${benchmarks.comparison.ramReductionMultiple}× RAM · ${benchmarks.comparison.processReductionMultiple}× Procs</span>
          </div>
          ${ramSvg}
          ${procSvg}
          <div class="sg-econ-calc-note">
            <span class="sg-econ-mono">simslim ${esc(benchmarks.machine.simslimVersion)}</span> prunes non-essential background iOS daemons (CloudKit, Siri, Spotlight, Photos ML, HealthKit) while keeping SpringBoard, Metal, UIKit/SwiftUI, and WebRTC streaming intact.
          </div>
        </div>

        <!-- 64 GB Unified Memory Budget -->
        <div class="sg-econ-bench-card">
          <div class="sg-econ-bench-top">
            <span class="sg-econ-bench-title">${benchmarks.machine.ramGb} GB Unified Memory Budget (16 Live iPhones)</span>
            <span class="sg-econ-badge tone-emerald">${benchmarks.concurrent16.freeRamPct}% Host RAM Free</span>
          </div>
          ${memBudgetSvg}
          <div class="sg-econ-mem-legend">
            <div class="sg-econ-mem-item">
              <div class="sg-econ-mem-head"><span class="sg-econ-swatch" style="background:linear-gradient(135deg,#10b981,#38bdf8);"></span>16× Slimmed iPhones</div>
              <div class="sg-econ-mem-val sg-econ-mono">${benchmarks.concurrent16.totalRamGb.toFixed(2)} GB</div>
              <div class="sg-econ-mem-sub sg-econ-mono">${benchmarks.concurrent16.avgRamMb} MB · ${benchmarks.concurrent16.avgProcesses} procs avg</div>
            </div>
            <div class="sg-econ-mem-item">
              <div class="sg-econ-mem-head"><span class="sg-econ-swatch" style="background:linear-gradient(135deg,#6366f1,#818cf8);"></span>macOS + SimDeck</div>
              <div class="sg-econ-mem-val sg-econ-mono">${benchmarks.concurrent16.hostOverheadGb.toFixed(1)} GB</div>
              <div class="sg-econ-mem-sub">VideoToolbox H.264 + WebRTC</div>
            </div>
            <div class="sg-econ-mem-item">
              <div class="sg-econ-mem-head"><span class="sg-econ-swatch" style="background:rgba(16,185,129,0.4);border:1px dashed #34d399;"></span>Free Headroom</div>
              <div class="sg-econ-mem-val sg-econ-mono" style="color:#34d399;">${benchmarks.concurrent16.headroomGb.toFixed(1)} GB</div>
              <div class="sg-econ-mem-sub">Warm Xcode builds + MLX</div>
            </div>
          </div>

          <div class="sg-econ-telemetry-strip">
            <span>Parallel Boot (16×): <strong>${benchmarks.concurrent16.parallelBootSec.toFixed(2)}s</strong> (${benchmarks.concurrent16.amortizedBootSec.toFixed(1)}s/sim)</span>
            <span>·</span>
            <span>Settled Idle CPU: <strong>${benchmarks.concurrent16.settledCpuIdlePct.toFixed(1)}% idle</strong></span>
            <span>·</span>
            <span>Swap: <strong>${benchmarks.concurrent16.swapMb} MB</strong></span>
            <span>·</span>
            <span>Non-Sim RAM: <strong>~${benchmarks.concurrent16.remainingHostRamGb} GB</strong></span>
          </div>
        </div>
      </div>

      <!-- Fleet Scaling Table -->
      <div style="display:flex;flex-direction:column;gap:10px;">
        <div class="sg-econ-panel-header">
          <div>
            <h4 class="sg-econ-panel-title" style="font-size:14.5px;">Per-Box Fleet Scaling Matrix (${esc(benchmarks.machine.sku)} · ${benchmarks.machine.ramGb} GB Unified Memory)</h4>
            <p class="sg-econ-panel-sub" data-out="table-sub">Calculated at $1.00/hr box rate · 583 MB measured avg/iPhone · click 16, 20, or 24 row to apply to calculator.</p>
          </div>
        </div>
        <div class="sg-econ-table-wrap">
          <table class="sg-econ-table">
            <thead>
              <tr>
                <th>Density / Box</th>
                <th>Est. Sim RAM</th>
                <th>Free Headroom (Xcode / MLX)</th>
                <th>$ / sim-hr</th>
                <th>$ / sim-min</th>
                <th>vs Limrun ($4.80)</th>
                <th>vs Appetize ($3.60)</th>
              </tr>
            </thead>
            <tbody data-role="scaling-tbody"></tbody>
          </table>
        </div>
      </div>
    </section>
  </div>`;

  // Cached DOM references (never replaced during slider drags)
  const q = (sel) => containerEl.querySelector(sel);
  const qa = (sel) => Array.from(containerEl.querySelectorAll(sel));

  const els = {
    liveStatus: q('[data-live="status-label"]'),
    liveBooted: q('[data-live="booted"]'),
    liveLeased: q('[data-live="leased"]'),
    liveBurn: q('[data-live="burn"]'),
    liveEffCost: q('[data-live="eff-cost"]'),
    presets: qa('[data-preset]'),
    inputs: {
      concurrentSims: q('[data-input="concurrentSims"]'),
      simsPerBox: q('[data-input="simsPerBox"]'),
      hourlyRate: q('[data-input="hourlyRate"]'),
      activeHours: q('[data-input="activeHours"]'),
      sessionMinutes: q('[data-input="sessionMinutes"]'),
    },
    scaleButtons: qa('[data-scale]'),
    out: {
      ctrlSims: q('[data-out="ctrl-sims"]'),
      ctrlDensity: q('[data-out="ctrl-density"]'),
      ctrlRate: q('[data-out="ctrl-rate"]'),
      ctrlHours: q('[data-out="ctrl-hours"]'),
      ctrlSession: q('[data-out="ctrl-session"]'),
      headroomPill: q('[data-out="headroom-pill"]'),
      nodes: q('[data-out="nodes"]'),
      nodesSub: q('[data-out="nodes-sub"]'),
      clusterRam: q('[data-out="cluster-ram"]'),
      clusterRamSub: q('[data-out="cluster-ram-sub"]'),
      simHr: q('[data-out="sim-hr"]'),
      simMin: q('[data-out="sim-min"]'),
      previewLabel: q('[data-out="preview-label"]'),
      previewSg: q('[data-out="preview-sg"]'),
      previewVs: q('[data-out="preview-vs"]'),
      sgMonthly: q('[data-out="sg-monthly"]'),
      sgAnnual: q('[data-out="sg-annual"]'),
      multLimrun: q('[data-out="mult-limrun"]'),
      multAppetize: q('[data-out="mult-appetize"]'),
      saveLimrunMo: q('[data-out="save-limrun-mo"]'),
      saveLimrunYr: q('[data-out="save-limrun-yr"]'),
      saveAppetizeMo: q('[data-out="save-appetize-mo"]'),
      saveAppetizeYr: q('[data-out="save-appetize-yr"]'),
      saasHrs: q('[data-out="saas-hrs"]'),
      saasSg: q('[data-out="saas-sg"]'),
      saasAp: q('[data-out="saas-ap"]'),
      saasLm: q('[data-out="saas-lm"]'),
      saasFoot: q('[data-out="saas-foot"]'),
      tableSub: q('[data-out="table-sub"]'),
    },
    costChart: q('[data-role="cost-chart"]'),
    scalingTbody: q('[data-role="scaling-tbody"]'),
  };

  function syncPresetHighlight() {
    els.presets.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.preset === state.activePreset);
    });
  }

  function renderCalculator() {
    const econ = computeEconomics(state, benchmarks);

    els.out.ctrlSims.textContent = `${fmtInt(econ.concurrentSims)} ${econ.concurrentSims === 1 ? 'sim' : 'sims'}`;
    els.out.ctrlDensity.textContent = `${econ.simsPerBox} / box`;
    els.out.ctrlRate.textContent = `$${econ.hourlyRate.toFixed(2)} / hr`;
    els.out.ctrlHours.textContent = `${econ.activeHours} hrs/day (${Math.round((econ.activeHours / 24) * 100)}%)`;
    els.out.ctrlSession.textContent = `${econ.sessionMinutes} min`;

    els.out.headroomPill.textContent = econ.headroomTier.label;
    els.out.headroomPill.className = `sg-econ-headroom-pill tone-${econ.headroomTier.tone}`;

    Object.values(els.inputs).forEach(setRangeTrack);

    els.out.nodes.textContent = `${fmtInt(econ.nodes)} ${econ.nodes === 1 ? 'box' : 'boxes'}`;
    els.out.nodesSub.textContent = `${fmtInt(econ.clusterTotalRamGb)} GB unified RAM · ${econ.simsPerBox} sims/box`;

    els.out.clusterRam.textContent = `${econ.clusterUsedRamGb.toFixed(1)} / ${econ.clusterFreeRamGb.toFixed(1)} GB`;
    els.out.clusterRamSub.textContent = `${econ.clusterSimRamGb.toFixed(1)} GB sims · ${econ.clusterFreeRamGb.toFixed(1)} GB free headroom`;

    els.out.simHr.textContent = fmtUnitRate(econ.effectiveSimHr);
    els.out.simMin.textContent = `${fmtUnitRate(econ.effectiveSimMin)}/sim-min${
      econ.activeHours < 24 || econ.concurrentSims % econ.simsPerBox !== 0
        ? ` · ${fmtUnitRate(econ.boxFloorPerSimHr)} floor`
        : ''
    }`;

    els.out.previewLabel.textContent = `Cost / ${econ.sessionMinutes}m Preview`;
    els.out.previewSg.textContent = fmtCurrencyExact(econ.simgridPerSession, 4);
    els.out.previewVs.textContent = `vs ${fmtCurrencyExact(econ.limrunPerSession, 2)} Limrun · ${fmtCurrencyExact(econ.appetizePerSession, 2)} Appetize`;

    els.out.sgMonthly.textContent = `${fmtCurrencyCompact(econ.simgridMonthly)}/mo`;
    els.out.sgAnnual.textContent = `${fmtCurrencyCompact(econ.simgridMonthly * 12)}/yr dedicated Macs`;

    els.out.multLimrun.textContent = `${fmtMult(econ.limrunMult)} cheaper`;
    els.out.multAppetize.textContent = `${fmtMult(econ.appetizeMult)} cheaper vs Appetize.io`;

    els.out.saveLimrunMo.textContent = `${fmtCurrencyCompact(econ.monthlySavingsLimrun)} / mo`;
    els.out.saveLimrunYr.textContent = `${fmtCurrencyCompact(econ.annualSavingsLimrun)} saved / year`;
    els.out.saveAppetizeMo.textContent = `${fmtCurrencyCompact(econ.monthlySavingsAppetize)} / mo`;
    els.out.saveAppetizeYr.textContent = `${fmtCurrencyCompact(econ.annualSavingsAppetize)} saved / year`;

    els.out.saasHrs.textContent = `${econ.saas.userMonthlySimHrs.toFixed(1)}h`;
    els.out.saasSg.textContent = `${fmtCurrencyExact(econ.saas.userSimCostSimgrid, 2)}/user · ${econ.saas.marginSimgridPct.toFixed(1)}% margin`;
    els.out.saasAp.textContent = `${fmtCurrencyExact(econ.saas.userSimCostAppetize, 2)}/user · ${econ.saas.marginAppetizePct.toFixed(1)}% margin`;
    els.out.saasLm.textContent = `${fmtCurrencyExact(econ.saas.userSimCostLimrun, 2)}/user · ${econ.saas.marginLimrunPct.toFixed(1)}% margin`;
    els.out.saasFoot.textContent = `+${econ.saas.marginBoostVsLimrunPts.toFixed(1)} pts gross margin boost vs Limrun (+${econ.saas.marginBoostVsAppetizePts.toFixed(1)} pts vs Appetize) on $${econ.saas.price}/mo plans.`;

    els.costChart.innerHTML = renderCostComparisonSvg(econ, benchmarks, state.chartScale);

    els.out.tableSub.textContent = `Calculated at $${econ.hourlyRate.toFixed(2)}/hr box rate · ${benchmarks.concurrent16.avgRamMb} MB empirical avg/iPhone · click 16, 20, or 24 row to apply to calculator.`;
    els.scalingTbody.innerHTML = renderScalingTableRows(econ.hourlyRate, econ.simsPerBox, benchmarks);
  }

  function applyPreset(presetId) {
    const preset = WORKLOAD_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    state.activePreset = preset.id;
    state.concurrentSims = preset.concurrentSims;
    state.simsPerBox = preset.simsPerBox;
    state.hourlyRate = preset.hourlyRate;
    state.activeHours = preset.activeHours;
    state.sessionMinutes = preset.sessionMinutes;

    els.inputs.concurrentSims.value = String(state.concurrentSims);
    els.inputs.simsPerBox.value = String(state.simsPerBox);
    els.inputs.hourlyRate.value = String(state.hourlyRate);
    els.inputs.activeHours.value = String(state.activeHours);
    els.inputs.sessionMinutes.value = String(state.sessionMinutes);

    syncPresetHighlight();
    renderCalculator();
  }

  // Event bindings
  els.presets.forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
  });

  Object.entries(els.inputs).forEach(([key, inputEl]) => {
    if (!inputEl) return;
    inputEl.addEventListener('input', () => {
      state[key] = Number(inputEl.value);
      state.activePreset = null;
      syncPresetHighlight();
      renderCalculator();
    });
  });

  els.scaleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartScale = btn.dataset.scale === 'log' ? 'log' : 'linear';
      els.scaleButtons.forEach((b) => b.classList.toggle('is-active', b === btn));
      renderCalculator();
    });
  });

  els.scalingTbody.addEventListener('click', (evt) => {
    const tr = evt.target.closest('tr[data-density]');
    if (!tr) return;
    const density = Number(tr.dataset.density);
    if (Number.isFinite(density) && density >= 12 && density <= 24) {
      state.simsPerBox = density;
      state.activePreset = null;
      els.inputs.simsPerBox.value = String(density);
      syncPresetHighlight();
      renderCalculator();
    }
  });

  function updateLiveState(poolData) {
    const live = extractLiveState(poolData, benchmarks);
    const modeTag = live.mode === 'mock' ? 'MOCK' : live.mode === 'live' ? 'LIVE' : live.mode.toUpperCase();
    els.liveStatus.textContent = `${live.hostName} · ${modeTag}`;
    els.liveBooted.textContent = `${fmtInt(live.booted)} / ${fmtInt(live.total)}`;
    els.liveLeased.textContent = `${fmtInt(live.leased)} ${live.leased === 1 ? 'session' : 'sessions'}`;
    els.liveBurn.textContent = `${fmtCurrencyExact(live.hourlyBurn, 2)}/hr`;
    if (live.effectiveLeasedRate !== null) {
      els.liveEffCost.textContent = `${fmtUnitRate(live.effectiveLeasedRate)}/sim-hr`;
      els.liveEffCost.style.color = live.effectiveLeasedRate <= 0.125 ? '#34d399' : '#fbbf24';
    } else {
      els.liveEffCost.textContent = `Idle (${fmtUnitRate(live.capacityRate)} cap)`;
      els.liveEffCost.style.color = '#38bdf8';
    }
  }

  // Initial render
  renderCalculator();
  if (typeof getLiveState === 'function') {
    try {
      updateLiveState(getLiveState());
    } catch {
      updateLiveState(null);
    }
  } else {
    updateLiveState(null);
  }

  return {
    updateLiveState,
  };
}

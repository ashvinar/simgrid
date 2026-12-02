/**
 * SimGrid Control Plane — Main Application Orchestrator
 * Zero-build native ES Module.
 */

import { initEconomicsDashboard } from "./economics.js";
import {
  SimDeckTileController,
  STREAM_PROFILES,
  buildAuthHeaders,
  buildSimDeckUrl,
  clearIceServerCache,
} from "./webrtc-tile.js";

const API_KEY_STORAGE = "simgrid_api_key";

const state = {
  activeTab: "grid",
  density: "4x4",
  quality: "low",
  filter: "all",
  search: "",
  sdkLang: "curl",

  latestPoolData: null,
  benchmarkData: null,
  sessionsData: { active: [], history: [] },
  economicsController: null,
  economicsInitialized: false,

  /** @type {Map<string, { el: HTMLElement, controller: SimDeckTileController, sim: any, refs: any }>} */
  tileRecords: new Map(),

  focusUdid: null,
  focusController: null,
  focusA11yRaw: null,
  focusLogEntries: [],

  drawerSessionId: null,
  selectedSessionIdForSdk: null,

  eventsWs: null,
  eventsReconnectTimer: null,
  poolPollTimer: null,
  ttlTickTimer: null,
  focusDiagTimer: null,
};

// ============================================================================
// API KEY & HTTP HELPERS
// ============================================================================
function getApiKey() {
  try {
    return sessionStorage.getItem(API_KEY_STORAGE) || "";
  } catch {
    return "";
  }
}

function setApiKey(val) {
  try {
    const clean = (val || "").trim();
    if (clean) sessionStorage.setItem(API_KEY_STORAGE, clean);
    else sessionStorage.removeItem(API_KEY_STORAGE);
  } catch {}
  clearIceServerCache();
  updateApiKeyButtonUI();
}

function updateApiKeyButtonUI() {
  const key = getApiKey();
  const btn = document.getElementById("api-key-btn");
  const label = document.getElementById("api-key-btn-label");
  if (!btn || !label) return;
  btn.classList.toggle("has-key", Boolean(key));
  label.textContent = key ? "API Key ✓" : "API Key";
}

async function apiFetch(path, options = {}) {
  const apiKey = getApiKey();
  const headers = {
    ...buildAuthHeaders(apiKey),
    ...(options.headers || {}),
  };
  if (options.body && typeof options.body === "object" && !(options.body instanceof ArrayBuffer) && !(options.body instanceof Blob)) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(options.body);
  }
  const resp = await fetch(path, { ...options, headers });
  const text = await resp.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!resp.ok) {
    const msg = json?.error || json?.message || `HTTP ${resp.status}`;
    const err = new Error(msg);
    err.status = resp.status;
    err.payload = json;
    throw err;
  }
  return { status: resp.status, data: json };
}

// ============================================================================
// TOAST NOTIFICATIONS
// ============================================================================
function showToast(message, variant = "info", durationMs = 3600) {
  const stack = document.getElementById("toast-stack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast toast-${variant}`;
  el.innerHTML = `<span class="toast-dot"></span><span></span>`;
  el.querySelector("span:last-child").textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(6px)";
    el.style.transition = "all 0.18s ease";
    setTimeout(() => el.remove(), 200);
  }, durationMs);
}

// ============================================================================
// FORMATTING HELPERS
// ============================================================================
function formatOwnerClass(owner) {
  const clean = String(owner || "").toLowerCase();
  if (clean.includes("rork")) return "tenant-rork";
  if (clean.includes("vibe")) return "tenant-vibecode";
  if (clean.includes("replit")) return "tenant-replit";
  if (clean.includes("claude")) return "tenant-claude-agent";
  return "";
}

function formatTtl(msRemaining) {
  if (msRemaining <= 0) return "Expired";
  const totalSec = Math.ceil(msRemaining / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remM = mins % 60;
    return `${hrs}h ${String(remM).padStart(2, "0")}m`;
  }
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

function formatRelativeTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString([], { hour12: false });
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeSimulator(sim) {
  if (!sim) return sim;
  const session = sim.session
    ? sim.session
    : sim.lease
      ? {
          id: sim.lease.sessionId || sim.lease.id,
          owner: sim.lease.owner,
          createdAt: sim.lease.createdAt,
          expiresAt: sim.lease.expiresAt,
          url: sim.currentUrl || null,
          bundleId: sim.currentApp || null,
        }
      : null;

  const mockState = {
    ...(sim.appearance !== undefined ? { appearance: sim.appearance } : {}),
    ...(sim.orientation !== undefined ? { orientation: sim.orientation } : {}),
    ...(sim.currentApp !== undefined ? { currentApp: sim.currentApp } : {}),
    ...(sim.currentUrl !== undefined ? { currentUrl: sim.currentUrl } : {}),
    ...(sim.actionCount !== undefined ? { actionCount: sim.actionCount } : {}),
    ...(sim.lastTouch !== undefined ? { lastTouch: sim.lastTouch } : {}),
    ...(sim.recentEvents !== undefined ? { recentEvents: sim.recentEvents } : {}),
    ...(sim.mockState || {}),
  };

  return {
    ...sim,
    session,
    mockState,
  };
}

function normalizePoolPayload(pool) {
  if (!pool) return pool;
  return {
    ...pool,
    simulators: Array.isArray(pool.simulators)
      ? pool.simulators.map(normalizeSimulator)
      : [],
  };
}

// ============================================================================
// TOP TELEMETRY RIBBON
// ============================================================================
function renderTelemetryRibbon(pool) {
  if (!pool) return;
  const { mode, host = {}, simdeck = {}, economics = {}, summary = {} } = pool;

  // Mode Badge
  const modeBadge = document.getElementById("mode-badge");
  const modeText = document.getElementById("mode-badge-text");
  if (modeBadge && modeText) {
    const isLive = mode === "live";
    modeBadge.classList.toggle("mode-live", isLive);
    modeBadge.classList.toggle("mode-mock", !isLive);
    const hostname = host.hostname || "ashvin-mac";
    modeText.textContent = isLive
      ? `LIVE · ${hostname}`
      : `MOCK PREVIEW · ${hostname} profile`;
  }

  // Booted KPI
  const bootedEl = document.getElementById("kpi-booted-val");
  if (bootedEl) {
    const booted = summary.booted ?? 0;
    const total = summary.total ?? (pool.simulators?.length || 0);
    bootedEl.textContent = `${booted}/${total}`;
  }

  // Leased KPI
  const leasedEl = document.getElementById("kpi-leased-val");
  if (leasedEl) {
    leasedEl.textContent = String(summary.leased ?? summary.activeSessions ?? 0);
  }

  // Session Tab Count Badge
  const tabBadge = document.getElementById("sessions-tab-badge");
  if (tabBadge) {
    tabBadge.textContent = String(summary.activeSessions ?? summary.leased ?? 0);
  }

  // RAM KPI
  const ramEl = document.getElementById("kpi-ram-val");
  if (ramEl) {
    const simRam = Number(
      host.simulatorRamGb ?? host.simFootprintGb ?? host.ramUsedGb ?? 9.11
    ).toFixed(2);
    const totalRam = Math.round(Number(host.ramTotalGb ?? host.hostRamGb ?? 64));
    const freePct = Math.round(Number(host.ramFreePercent ?? 69));
    ramEl.textContent = `${simRam} GB / ${totalRam} GB RAM (${freePct}% Free)`;
  }

  // CPU KPI
  const cpuEl = document.getElementById("kpi-cpu-val");
  if (cpuEl) {
    cpuEl.textContent =
      host.cpuIdlePercent == null ? "CPU idle n/a" : `${Number(host.cpuIdlePercent).toFixed(1)}% CPU Idle`;
  }

  // Economics KPI
  const econEl = document.getElementById("kpi-econ-val");
  if (econEl) {
    const costHr = Number(economics.costPerSimHourUsd ?? 0.0625).toFixed(4);
    const limMult = Math.round(
      Number(economics.limrunMultiplier ?? economics.savingsMultiplierVsLimrun ?? 77)
    );
    econEl.textContent = `$${costHr}/sim-hr · ${limMult}× vs Limrun`;
  }

  // SimDeck Encoder KPI
  const encEl = document.getElementById("kpi-encoder-val");
  if (encEl) {
    const encoder = simdeck.encoder || "VideoToolbox";
    const activeStreams = simdeck.activeStreams ?? (mode === "mock" ? (summary.booted ?? 16) : 0);
    encEl.textContent = `${encoder} · ${activeStreams} streams`;
  }

  // Filter counts & broadcast button label
  const sims = pool.simulators || [];
  const totalCount = sims.length;
  const leasedCount = sims.filter((s) => Boolean(s.session)).length;
  const idleCount = totalCount - leasedCount;

  const fcAll = document.getElementById("filter-count-all");
  const fcIdle = document.getElementById("filter-count-idle");
  const fcLeased = document.getElementById("filter-count-leased");
  if (fcAll) fcAll.textContent = `(${totalCount})`;
  if (fcIdle) fcIdle.textContent = `(${idleCount})`;
  if (fcLeased) fcLeased.textContent = `(${leasedCount})`;

  const bcastLabel = document.getElementById("btn-broadcast-url-label");
  if (bcastLabel) {
    const targetCount = summary.booted || totalCount || 16;
    bcastLabel.textContent = `Open URL on All ${targetCount}`;
  }
}

// ============================================================================
// 16-IPHONE GRID MANAGEMENT (Stable DOM Mounting)
// ============================================================================
function createTileElement(sim) {
  const article = document.createElement("article");
  article.className = "sim-tile";
  article.dataset.udid = sim.udid;

  article.innerHTML = `
    <div class="tile-header">
      <div class="tile-id-group">
        <span class="status-dot booted" data-ref="statusDot"></span>
        <span class="tile-name" data-ref="name"></span>
        <span class="stream-badge transport-connecting" data-ref="streamBadge">Syncing</span>
      </div>
      <span class="lease-pill" data-ref="leasePill">Idle</span>
    </div>

    <div class="tile-stage">
      <div class="iphone-bezel">
        <div class="bezel-btn-power" aria-hidden="true"></div>
        <div class="bezel-btn-vol-up" aria-hidden="true"></div>
        <div class="bezel-btn-vol-down" aria-hidden="true"></div>
        <div class="phone-screen mode-canvas" data-ref="screen">
          <div class="dynamic-island-chrome" aria-hidden="true"></div>
          <video class="tile-video" autoplay muted playsinline data-ref="video"></video>
          <canvas class="tile-canvas" data-ref="canvas"></canvas>
          <div class="touch-ripple-layer" data-ref="ripples"></div>
          <div class="tile-overlay-telemetry" data-ref="telemetry">15fps · iOS 27</div>
          <div class="tile-paused-banner" data-ref="pausedBanner" hidden>Paused · Focus Active</div>
        </div>
      </div>
    </div>

    <div class="tile-footer">
      <span class="tile-metrics mono" data-ref="metrics">— MB · —p</span>
      <div class="tile-actions">
        <button type="button" class="tile-btn tile-btn-focus" data-action="focus" title="Open 30fps Focus Inspector">Focus</button>
        <button type="button" class="tile-btn" data-action="home" title="Press Home">Home</button>
        <button type="button" class="tile-btn tile-btn-lease" data-action="lease-toggle" title="Acquire or release lease">Lease</button>
      </div>
    </div>
  `;

  const refs = {};
  article.querySelectorAll("[data-ref]").forEach((node) => {
    refs[node.dataset.ref] = node;
  });

  // Wire tile footer buttons
  article.querySelector('[data-action="focus"]').addEventListener("click", () => {
    openFocusInspector(sim.udid);
  });

  article.querySelector('[data-action="home"]').addEventListener("click", async () => {
    const rec = state.tileRecords.get(sim.udid);
    if (!rec) return;
    rec.controller.sendControl({ type: "home" });
    try {
      await rec.controller.sendRestAction({ action: "home" });
    } catch {
      // control message already dispatched
    }
  });

  article.querySelector('[data-action="lease-toggle"]').addEventListener("click", async () => {
    const rec = state.tileRecords.get(sim.udid);
    if (!rec) return;
    if (rec.sim.session) {
      await releaseSession(rec.sim.session.id, rec.sim.name);
    } else {
      await quickLeaseSimulator(rec.sim);
    }
  });

  return { article, refs };
}

function updateTileDOM(record, sim) {
  record.sim = sim;
  const { el, refs } = record;
  const isBooted = String(sim.state || "").toLowerCase() === "booted";
  const session = sim.session;

  el.classList.toggle("is-leased", Boolean(session));
  refs.statusDot.className = `status-dot ${isBooted ? "booted" : "shutdown"}`;
  refs.name.textContent = sim.name || sim.udid.slice(0, 8);

  if (session) {
    refs.leasePill.textContent = session.owner || "Leased";
    refs.leasePill.className = `lease-pill leased ${formatOwnerClass(session.owner)}`;
    refs.leasePill.title = `Session ${session.id} · Owner: ${session.owner}`;
  } else {
    refs.leasePill.textContent = "Idle";
    refs.leasePill.className = "lease-pill";
    refs.leasePill.title = "Available for lease";
  }

  const mem = sim.memoryMb != null ? `${Math.round(sim.memoryMb)} MB` : "— MB";
  const procs = sim.processCount != null ? `${sim.processCount}p` : "—p";
  refs.metrics.textContent = `${mem} · ${procs}`;

  const leaseBtn = el.querySelector('[data-action="lease-toggle"]');
  if (leaseBtn) {
    if (session) {
      leaseBtn.textContent = "Release";
      leaseBtn.className = "tile-btn tile-btn-release";
    } else {
      leaseBtn.textContent = "Lease";
      leaseBtn.className = "tile-btn tile-btn-lease";
    }
  }
}

function syncGridFromPool(pool) {
  if (!pool) return;
  const grid = document.getElementById("sim-grid");
  const loading = document.getElementById("grid-loading-state");
  if (!grid) return;
  if (loading) loading.remove();

  const sims = pool.simulators || [];
  const seen = new Set();
  const mode = pool.mode || "mock";
  const profileCfg = STREAM_PROFILES[state.quality] || STREAM_PROFILES.low;

  for (const sim of sims) {
    seen.add(sim.udid);
    let record = state.tileRecords.get(sim.udid);

    if (!record) {
      const { article, refs } = createTileElement(sim);
      grid.appendChild(article);

      const controller = new SimDeckTileController({
        udid: sim.udid,
        name: sim.name,
        containerEl: article,
        screenEl: refs.screen,
        videoEl: refs.video,
        canvasEl: refs.canvas,
        rippleLayerEl: refs.ripples,
        captureWheel: false,
        mode,
        streamConfig: profileCfg,
        apiKeyProvider: getApiKey,
        simulatorState: sim,
        onStatusChange: (status) => {
          updateTileStreamBadge(refs, status);
        },
        onTelemetry: (tel) => {
          const fpsTxt = tel.fps ? `${tel.fps}fps` : `${tel.targetFps}fps`;
          const extra = tel.bitrateKbps
            ? `${tel.bitrateKbps} kbps`
            : tel.rttMs
              ? `${tel.rttMs}ms`
              : "iOS 27";
          refs.telemetry.textContent = `${fpsTxt} · ${extra}`;
        },
      });

      record = { el: article, refs, controller, sim };
      state.tileRecords.set(sim.udid, record);
      updateTileDOM(record, sim);

      if (state.activeTab !== "grid" || state.focusUdid === sim.udid) {
        controller.setExternalPaused(true);
      }
      controller.start();
    } else {
      record.controller.setMode(mode);
      record.controller.syncSimulatorState(sim);
      updateTileDOM(record, sim);
    }
  }

  // Clean up removed simulators
  for (const [udid, record] of state.tileRecords.entries()) {
    if (!seen.has(udid)) {
      record.controller.destroy();
      record.el.remove();
      state.tileRecords.delete(udid);
    }
  }

  applyGridFiltersAndDensity();
  syncAcquireDeviceOptions(sims);

  // Sync Focus Inspector metadata if open
  if (state.focusUdid) {
    const focusedSim = sims.find((s) => s.udid === state.focusUdid);
    if (focusedSim) {
      updateFocusHeaderFromSim(focusedSim);
      state.focusController?.syncSimulatorState(focusedSim);
    }
  }
}

function updateTileStreamBadge(refs, status) {
  const badge = refs.streamBadge;
  if (!badge) return;

  if (!status.foreground) {
    badge.textContent = "Paused";
    badge.className = "stream-badge transport-paused";
    return;
  }

  if (status.transport === "webrtc") {
    badge.textContent = "WebRTC";
    badge.className = "stream-badge transport-webrtc";
  } else if (status.transport === "ws-h264") {
    badge.textContent = "H.264";
    badge.className = "stream-badge transport-webrtc";
  } else if (status.transport === "live-frames") {
    badge.textContent = "Live";
    badge.className = "stream-badge transport-webrtc";
  } else if (status.transport === "canvas") {
    badge.textContent = "Mock";
    badge.className = "stream-badge transport-canvas";
  } else {
    badge.textContent = "Syncing";
    badge.className = "stream-badge transport-connecting";
  }
}

function applyGridFiltersAndDensity() {
  const grid = document.getElementById("sim-grid");
  const empty = document.getElementById("grid-empty-state");
  if (!grid) return;

  grid.classList.remove("density-4x4", "density-4x2", "density-2x2");
  grid.classList.add(`density-${state.density}`);

  const q = state.search.trim().toLowerCase();
  const limit = state.density === "4x2" ? 8 : state.density === "2x2" ? 4 : Infinity;
  let visibleCount = 0;
  let matchedCount = 0;

  for (const [udid, record] of state.tileRecords.entries()) {
    const sim = record.sim;
    const isLeased = Boolean(sim.session);

    let matches = true;
    if (state.filter === "idle" && isLeased) matches = false;
    if (state.filter === "leased" && !isLeased) matches = false;

    if (matches && q) {
      const hay = [
        sim.name,
        sim.udid,
        sim.session?.owner,
        sim.session?.url,
        sim.mockState?.currentUrl,
        sim.mockState?.currentApp,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) matches = false;
    }

    if (matches) matchedCount++;
    const show = matches && matchedCount <= limit;
    record.el.hidden = !show;
    record.el.classList.toggle("is-hidden-density", !show);

    const shouldPause =
      !show || state.activeTab !== "grid" || state.focusUdid === udid;
    record.controller.setExternalPaused(shouldPause);
    if (record.refs.pausedBanner) {
      record.refs.pausedBanner.hidden = state.focusUdid !== udid;
    }

    if (show) visibleCount++;
  }

  if (empty) {
    empty.hidden = visibleCount > 0 || state.tileRecords.size === 0;
  }
}

// ============================================================================
// FLEET BROADCAST ACTIONS
// ============================================================================
async function executeFleetBroadcast(payload, label) {
  const t0 = performance.now();
  try {
    const { data } = await apiFetch("/api/v1/fleet/broadcast", {
      method: "POST",
      body: payload,
    });
    const dur = data.durationMs ?? Math.round(performance.now() - t0);
    const total = data.count ?? state.tileRecords.size;
    const okCount = data.succeeded ?? total;
    const failCount = data.failed ?? 0;

    // Flash sync animation on all tiles immediately
    for (const rec of state.tileRecords.values()) {
      rec.controller.flashSync(label);
    }
    if (state.focusController) {
      state.focusController.flashSync(label);
    }

    const msg =
      failCount > 0
        ? `${okCount}/${total} synced in ${dur}ms (${failCount} failed)`
        : `${okCount}/${total} synced in ${dur}ms · ${label}`;
    showToast(msg, failCount > 0 ? "warn" : "success");
    await fetchPool();
  } catch (err) {
    showToast(`Broadcast failed: ${err.message}`, "error");
  }
}

// ============================================================================
// FOCUS INSPECTOR MODAL (Expanded 30fps Viewport + Tools)
// ============================================================================
function openFocusInspector(udid) {
  const rec = state.tileRecords.get(udid);
  const sim = rec?.sim || state.latestPoolData?.simulators?.find((s) => s.udid === udid);
  if (!sim) {
    showToast("Simulator not found in active pool", "warn");
    return;
  }

  closeFocusInspector({ silent: true });
  state.focusUdid = udid;
  state.focusLogEntries = [];
  state.focusA11yRaw = null;

  // Pause background grid stream for this UDID to avoid duplicate encoding
  if (rec) {
    rec.controller.setExternalPaused(true);
    if (rec.refs.pausedBanner) rec.refs.pausedBanner.hidden = false;
  }

  const backdrop = document.getElementById("focus-modal-backdrop");
  backdrop.hidden = false;
  backdrop.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";

  updateFocusHeaderFromSim(sim);
  renderFocusLog();

  const a11yOut = document.getElementById("a11y-tree-output");
  if (a11yOut) a11yOut.textContent = 'Click "Refresh Tree" to inspect live iOS accessibility hierarchy…';
  const uploadStatus = document.getElementById("ipa-upload-status");
  if (uploadStatus) uploadStatus.textContent = "Ready";

  const focusController = new SimDeckTileController({
    udid: sim.udid,
    name: sim.name,
    containerEl: document.getElementById("focus-phone-stage"),
    screenEl: document.getElementById("focus-screen-wrap"),
    videoEl: document.getElementById("focus-video"),
    canvasEl: document.getElementById("focus-canvas"),
    rippleLayerEl: document.getElementById("focus-ripple-layer"),
    captureWheel: true,
    mode: state.latestPoolData?.mode || "mock",
    streamConfig: STREAM_PROFILES.balanced,
    apiKeyProvider: getApiKey,
    simulatorState: sim,
    onStatusChange: (status) => {
      updateFocusDiagnosticsUI();
      const badge = document.getElementById("focus-stream-badge");
      if (badge) {
        if (status.transport === "webrtc") {
          badge.textContent = "WebRTC · 30fps";
          badge.className = "stream-badge transport-webrtc";
        } else if (status.transport === "ws-h264") {
          badge.textContent = "H.264 · 30fps";
          badge.className = "stream-badge transport-webrtc";
        } else if (status.transport === "live-frames") {
          badge.textContent = "Live · HD";
          badge.className = "stream-badge transport-webrtc";
        } else if (status.transport === "canvas") {
          badge.textContent = "Mock · 30fps";
          badge.className = "stream-badge transport-canvas";
        } else {
          badge.textContent = "Connecting…";
          badge.className = "stream-badge transport-connecting";
        }
      }
    },
    onTelemetry: () => updateFocusDiagnosticsUI(),
    onEvent: (entry) => {
      state.focusLogEntries.unshift(entry);
      if (state.focusLogEntries.length > 50) state.focusLogEntries.pop();
      renderFocusLog();
    },
  });

  state.focusController = focusController;
  focusController.start();
  updateFocusDiagnosticsUI();

  clearInterval(state.focusDiagTimer);
  state.focusDiagTimer = setInterval(updateFocusDiagnosticsUI, 1000);
}

function closeFocusInspector({ silent = false } = {}) {
  clearInterval(state.focusDiagTimer);
  state.focusDiagTimer = null;

  if (state.focusController) {
    state.focusController.destroy();
    state.focusController = null;
  }

  const prevUdid = state.focusUdid;
  state.focusUdid = null;

  if (prevUdid) {
    const rec = state.tileRecords.get(prevUdid);
    if (rec) {
      if (rec.refs.pausedBanner) rec.refs.pausedBanner.hidden = true;
      applyGridFiltersAndDensity();
    }
  }

  if (!silent) {
    const backdrop = document.getElementById("focus-modal-backdrop");
    backdrop.hidden = true;
    backdrop.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
  }
}

function updateFocusHeaderFromSim(sim) {
  const title = document.getElementById("focus-modal-title");
  const udidEl = document.getElementById("focus-udid-label");
  const dot = document.getElementById("focus-status-dot");
  const leasePill = document.getElementById("focus-lease-pill");
  const metrics = document.getElementById("focus-metrics-chip");
  const leaseBtn = document.getElementById("focus-lease-toggle-btn");

  if (title) title.textContent = sim.name || sim.udid.slice(0, 8);
  if (udidEl) udidEl.textContent = sim.udid;
  if (dot) {
    const booted = String(sim.state || "").toLowerCase() === "booted";
    dot.className = `status-dot ${booted ? "booted" : "shutdown"}`;
  }
  if (leasePill) {
    if (sim.session) {
      leasePill.textContent = `Leased · ${sim.session.owner}`;
      leasePill.className = `lease-pill leased ${formatOwnerClass(sim.session.owner)}`;
    } else {
      leasePill.textContent = "Idle";
      leasePill.className = "lease-pill";
    }
  }
  if (metrics) {
    metrics.textContent = `${Math.round(sim.memoryMb ?? 0)} MB · ${sim.processCount ?? 0}p`;
  }
  if (leaseBtn) {
    leaseBtn.textContent = sim.session ? "Release Lease" : "Lease Device";
    leaseBtn.className = sim.session
      ? "btn btn-sm btn-danger-soft"
      : "btn btn-sm btn-primary";
  }
}

function updateFocusDiagnosticsUI() {
  if (!state.focusController) return;
  const diag = state.focusController.getDiagnostics();
  const el = (id) => document.getElementById(id);

  if (el("diag-transport")) {
    el("diag-transport").textContent = `${diag.transport.toUpperCase()} (${diag.rtcState})`;
  }
  if (el("diag-fps")) {
    el("diag-fps").textContent = `${diag.telemetry.fps || diag.telemetry.targetFps} / ${diag.telemetry.targetFps} fps`;
  }
  if (el("diag-res")) {
    el("diag-res").textContent = `${diag.telemetry.width}×${diag.telemetry.height}`;
  }
  if (el("diag-ctrl")) {
    el("diag-ctrl").textContent = `WS:${diag.wsState} · DC:${diag.dcState}`;
  }
  if (el("diag-net")) {
    const rtt = diag.telemetry.rttMs ? `${diag.telemetry.rttMs}ms` : "—";
    const kbps = diag.telemetry.bitrateKbps ? `${diag.telemetry.bitrateKbps} kbps` : "local";
    el("diag-net").textContent = `${rtt} · ${kbps}`;
  }
  if (el("diag-actions")) {
    el("diag-actions").textContent = String(diag.actionCount);
  }
}

function renderFocusLog() {
  const list = document.getElementById("focus-event-log");
  if (!list) return;
  if (state.focusLogEntries.length === 0) {
    list.innerHTML = `<div class="muted">Interact with the iPhone screen or dispatch commands to see live events…</div>`;
    return;
  }
  list.innerHTML = state.focusLogEntries
    .map(
      (e) =>
        `<div class="log-entry"><span class="log-ts">${escapeHtml(e.ts)}</span><span class="log-kind">[${escapeHtml(e.kind)}]</span><span>${escapeHtml(e.message)}</span></div>`
    )
    .join("");
}

async function fetchFocusAccessibilityTree() {
  if (!state.focusUdid) return;
  const out = document.getElementById("a11y-tree-output");
  if (out) out.textContent = "Loading accessibility tree…";
  try {
    const url = buildSimDeckUrl(
      `/simdeck/api/simulators/${encodeURIComponent(state.focusUdid)}/accessibility-tree`,
      getApiKey()
    );
    const { data } = await apiFetch(url);
    state.focusA11yRaw = data;
    renderFilteredA11yTree();
  } catch (err) {
    if (out) out.textContent = `Failed to load accessibility tree: ${err.message}`;
  }
}

function renderFilteredA11yTree() {
  const out = document.getElementById("a11y-tree-output");
  if (!out || !state.focusA11yRaw) return;
  const q = (document.getElementById("a11y-filter")?.value || "").trim().toLowerCase();
  const formatted = JSON.stringify(state.focusA11yRaw, null, 2);
  if (!q) {
    out.textContent = formatted;
    return;
  }
  const matchedLines = formatted
    .split("\n")
    .filter((line) => line.toLowerCase().includes(q));
  out.textContent =
    matchedLines.length > 0
      ? matchedLines.join("\n")
      : `No nodes matching "${q}"`;
}

async function uploadIpaToFocusedDevice(file) {
  if (!state.focusUdid || !file) return;
  const statusEl = document.getElementById("ipa-upload-status");
  if (statusEl) statusEl.textContent = `Uploading ${file.name} (${(file.size / 1024).toFixed(0)} KB)…`;

  try {
    const bytes = await file.arrayBuffer();
    const url = buildSimDeckUrl(
      `/simdeck/api/simulators/${encodeURIComponent(state.focusUdid)}/install-upload`,
      getApiKey()
    );
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-SimDeck-Filename": file.name,
        ...buildAuthHeaders(getApiKey()),
      },
      body: bytes,
    });
    let payload = null;
    try {
      payload = await resp.json();
    } catch {}
    if (!resp.ok) {
      throw new Error(payload?.error || `Install HTTP ${resp.status}`);
    }
    if (statusEl) statusEl.textContent = `Installed ${file.name} ✓`;
    showToast(`Installed ${file.name} on simulator`, "success");
    state.focusLogEntries.unshift({
      ts: new Date().toLocaleTimeString([], { hour12: false }),
      kind: "ipa",
      message: `Installed ${file.name} (${bytes.byteLength} bytes)`,
    });
    renderFocusLog();
    await fetchPool();
  } catch (err) {
    if (statusEl) statusEl.textContent = `Error: ${err.message}`;
    showToast(`.ipa upload failed: ${err.message}`, "error");
  }
}

async function downloadFocusedScreenshot() {
  if (!state.focusUdid) return;
  const sim = state.tileRecords.get(state.focusUdid)?.sim;
  const filename = `${sim?.name || state.focusUdid.slice(0, 8)}-screenshot.png`;
  const url = buildSimDeckUrl(
    `/simdeck/api/simulators/${encodeURIComponent(state.focusUdid)}/screenshot.png`,
    getApiKey()
  );

  try {
    const resp = await fetch(url, { headers: buildAuthHeaders(getApiKey()) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
    showToast(`Saved ${filename}`, "success");
  } catch (err) {
    // Fallback to exporting the local interactive canvas if mock PNG unavailable
    const canvas = document.getElementById("focus-canvas");
    if (canvas && state.focusController?.transport === "canvas") {
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = filename;
      a.click();
      showToast(`Exported canvas snapshot ${filename}`, "info");
    } else {
      showToast(`Screenshot failed: ${err.message}`, "error");
    }
  }
}

// ============================================================================
// SESSION API PLAYGROUND
// ============================================================================
function syncAcquireDeviceOptions(sims) {
  const select = document.getElementById("acquire-udid");
  if (!select) return;
  const current = select.value;
  const options = ['<option value="">Auto-assign idle device</option>'];
  for (const s of sims) {
    const suffix = s.session ? ` (leased: ${s.session.owner})` : " (idle)";
    options.push(
      `<option value="${escapeHtml(s.udid)}">${escapeHtml(s.name)}${escapeHtml(suffix)}</option>`
    );
  }
  select.innerHTML = options.join("");
  if (current) select.value = current;
}

async function quickLeaseSimulator(sim) {
  const owner = document.getElementById("acquire-owner")?.value?.trim() || "rork";
  try {
    const { data } = await apiFetch("/api/v1/sessions", {
      method: "POST",
      body: {
        owner,
        udid: sim.udid,
        ttlSeconds: 600,
      },
    });
    const sessionId = data?.session?.id;
    if (sessionId) state.selectedSessionIdForSdk = sessionId;
    showToast(`Leased ${sim.name} for ${owner}`, "success");
    await Promise.all([fetchPool(), fetchSessions()]);
  } catch (err) {
    showToast(`Lease failed: ${err.message}`, "error");
  }
}

async function releaseSession(sessionId, deviceLabel = "") {
  try {
    await apiFetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}?reset=true`, {
      method: "DELETE",
    });
    if (state.drawerSessionId === sessionId) {
      state.drawerSessionId = null;
      const drawer = document.getElementById("session-action-drawer");
      if (drawer) drawer.hidden = true;
    }
    showToast(`Released session${deviceLabel ? ` on ${deviceLabel}` : ""}`, "info");
    await Promise.all([fetchPool(), fetchSessions()]);
  } catch (err) {
    showToast(`Release failed: ${err.message}`, "error");
  }
}

async function heartbeatSession(sessionId, ttlSeconds = 300) {
  try {
    await apiFetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}/heartbeat`, {
      method: "POST",
      body: { ttlSeconds },
    });
    showToast(`Extended session TTL by +${Math.round(ttlSeconds / 60)}m`, "success");
    await Promise.all([fetchPool(), fetchSessions()]);
  } catch (err) {
    showToast(`Heartbeat failed: ${err.message}`, "error");
  }
}

function renderSessionsUI() {
  const active = state.sessionsData?.active || [];
  const history = state.sessionsData?.history || [];

  const activeCountEl = document.getElementById("active-sessions-count");
  if (activeCountEl) activeCountEl.textContent = `(${active.length})`;

  const histCountEl = document.getElementById("history-sessions-count");
  if (histCountEl) histCountEl.textContent = `${history.length} records`;

  const tbody = document.getElementById("active-sessions-tbody");
  if (tbody) {
    if (active.length === 0) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="5">No active leases. Acquire a simulator on the left or click Lease on any grid tile.</td></tr>`;
    } else {
      const simsByUdid = new Map((state.latestPoolData?.simulators || []).map((s) => [s.udid, s]));
      tbody.innerHTML = active
        .map((sess) => {
          const udid = sess.udid || sess.simulatorUdid || "";
          const simName = sess.simulatorName || simsByUdid.get(udid)?.name || udid.slice(0, 8) || "—";
          const target = sess.url || sess.bundleId || "SpringBoard";
          const ownerClass = formatOwnerClass(sess.owner);
          return `
            <tr data-session-id="${escapeHtml(sess.id)}">
              <td>
                <div class="session-cell-main">
                  <span class="lease-pill leased ${ownerClass}">${escapeHtml(sess.owner || "tenant")}</span>
                  <span class="session-id-short mono" title="${escapeHtml(sess.id)}">${escapeHtml(sess.id.slice(0, 14))}</span>
                </div>
              </td>
              <td class="mono">${escapeHtml(simName)}</td>
              <td class="mono small-text" title="${escapeHtml(target)}">${escapeHtml(target.length > 28 ? `${target.slice(0, 26)}…` : target)}</td>
              <td class="ttl-cell" data-expires-at="${escapeHtml(sess.expiresAt)}" data-created-at="${escapeHtml(sess.createdAt)}">
                <div class="ttl-readout mono" data-ttl-text>—</div>
                <div class="ttl-bar"><div class="ttl-bar-fill" data-ttl-bar style="width: 100%"></div></div>
              </td>
              <td class="text-right">
                <div class="row-actions">
                  <button type="button" class="btn btn-surface btn-xs" data-sess-act="heartbeat" data-id="${escapeHtml(sess.id)}">+5m</button>
                  <button type="button" class="btn btn-surface btn-xs" data-sess-act="action" data-id="${escapeHtml(sess.id)}">Action</button>
                  <button type="button" class="btn btn-surface btn-xs" data-sess-act="focus" data-udid="${escapeHtml(udid)}">Focus</button>
                  <button type="button" class="btn btn-danger-soft btn-xs" data-sess-act="release" data-id="${escapeHtml(sess.id)}" data-name="${escapeHtml(simName)}">Release</button>
                </div>
              </td>
            </tr>
          `;
        })
        .join("");

      tbody.querySelectorAll("[data-sess-act]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const act = btn.dataset.sessAct;
          const id = btn.dataset.id;
          if (act === "heartbeat") heartbeatSession(id, 300);
          else if (act === "release") releaseSession(id, btn.dataset.name);
          else if (act === "focus") openFocusInspector(btn.dataset.udid);
          else if (act === "action") openSessionActionDrawer(id);
        });
      });
    }
  }

  const hbody = document.getElementById("history-sessions-tbody");
  if (hbody) {
    if (history.length === 0) {
      hbody.innerHTML = `<tr class="empty-row"><td colspan="4">No session history yet.</td></tr>`;
    } else {
      hbody.innerHTML = history
        .slice(0, 12)
        .map((h) => {
          const dev = h.simulatorName || (h.udid ? h.udid.slice(0, 8) : "—");
          const ended = formatRelativeTime(h.releasedAt || h.endedAt || h.expiresAt);
          return `
            <tr>
              <td class="mono small-text">${escapeHtml(String(h.id || "").slice(0, 12))}</td>
              <td><span class="lease-pill ${formatOwnerClass(h.owner)}">${escapeHtml(h.owner || "—")}</span></td>
              <td class="mono">${escapeHtml(dev)}</td>
              <td class="mono muted">${escapeHtml(ended)}</td>
            </tr>
          `;
        })
        .join("");
    }
  }

  tickSessionCountdowns();
  renderSdkSnippets();
}

function tickSessionCountdowns() {
  const now = Date.now();
  document.querySelectorAll("#active-sessions-tbody [data-expires-at]").forEach((cell) => {
    const exp = new Date(cell.dataset.expiresAt).getTime();
    const created = new Date(cell.dataset.createdAt).getTime();
    const remMs = exp - now;
    const totalMs = Math.max(1000, exp - (Number.isNaN(created) ? now - 600000 : created));
    const pct = Math.max(0, Math.min(100, (remMs / totalMs) * 100));

    const textEl = cell.querySelector("[data-ttl-text]");
    const barEl = cell.querySelector("[data-ttl-bar]");
    if (textEl) {
      textEl.textContent = formatTtl(remMs);
      textEl.classList.toggle("warn", remMs > 0 && remMs < 60000);
      textEl.classList.toggle("expired", remMs <= 0);
    }
    if (barEl) {
      barEl.style.width = `${pct.toFixed(1)}%`;
      barEl.classList.toggle("warn", remMs < 60000);
    }
  });
}

function openSessionActionDrawer(sessionId) {
  state.drawerSessionId = sessionId;
  state.selectedSessionIdForSdk = sessionId;
  const drawer = document.getElementById("session-action-drawer");
  const idEl = document.getElementById("drawer-session-id");
  if (idEl) idEl.textContent = sessionId;
  if (drawer) drawer.hidden = false;
  renderSdkSnippets();
}

function renderSdkSnippets() {
  const pre = document.getElementById("sdk-snippet-pre");
  if (!pre) return;

  const origin = window.location.origin;
  const active = state.sessionsData?.active || [];
  const activeSession =
    active.find((s) => s.id === state.selectedSessionIdForSdk) || active[0] || null;
  const sid = activeSession?.id || "<SESSION_ID>";
  const owner = document.getElementById("acquire-owner")?.value?.trim() || "rork";

  if (state.sdkLang === "curl") {
    pre.textContent = `# 1. Acquire an isolated iPhone 17 simulator
curl -sX POST "${origin}/api/v1/sessions" \\
  -H "Content-Type: application/json" \\
  -d '{"owner":"${owner}","ttlSeconds":600,"url":"https://rork.app"}' | jq

# 2. Dispatch an action to active session (${sid})
curl -sX POST "${origin}/api/v1/sessions/${sid}/action" \\
  -H "Content-Type: application/json" \\
  -d '{"action":"openUrl","url":"https://vibecode.dev"}' | jq

# 3. Extend session lease (+5m heartbeat)
curl -sX POST "${origin}/api/v1/sessions/${sid}/heartbeat" \\
  -H "Content-Type: application/json" \\
  -d '{"ttlSeconds":300}' | jq

# 4. Broadcast URL across all 16 booted simulators
curl -sX POST "${origin}/api/v1/fleet/broadcast" \\
  -H "Content-Type: application/json" \\
  -d '{"action":"openUrl","url":"https://rork.app"}' | jq

# 5. Release and clean simulator
curl -sX DELETE "${origin}/api/v1/sessions/${sid}?reset=true" | jq`;
  } else {
    pre.textContent = `const BASE = "${origin}";

// 1. Acquire a simulator session for ${owner}
const { session, simulator } = await fetch(\`\${BASE}/api/v1/sessions\`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    owner: "${owner}",
    ttlSeconds: 600,
    url: "https://rork.app",
  }),
}).then((r) => r.json());

const sessionId = session?.id ?? "${sid}";

// 2. Drive the simulator via REST actions
await fetch(\`\${BASE}/api/v1/sessions/\${sessionId}/action\`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ action: "openUrl", url: "https://vibecode.dev" }),
});

// 3. Keep lease alive & release when finished
await fetch(\`\${BASE}/api/v1/sessions/\${sessionId}/heartbeat\`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ ttlSeconds: 300 }),
});

await fetch(\`\${BASE}/api/v1/sessions/\${sessionId}?reset=true\`, {
  method: "DELETE",
});`;
  }
}

// ============================================================================
// ECONOMICS DASHBOARD INTEGRATION
// ============================================================================
function maybeInitEconomics() {
  if (state.economicsInitialized) return;
  if (!state.benchmarkData || !state.latestPoolData) return;
  const root = document.getElementById("economics-root");
  if (!root) return;

  try {
    state.economicsController = initEconomicsDashboard(
      root,
      state.benchmarkData,
      () => state.latestPoolData
    );
    state.economicsInitialized = true;
  } catch (err) {
    console.error("Failed to initialize economics dashboard:", err);
    root.innerHTML = `<div class="panel-card"><p>Unable to initialize economics dashboard: ${escapeHtml(err.message)}</p></div>`;
  }
}

// ============================================================================
// DATA FETCHING & LIVE EVENTS WEBSOCKET (/api/v1/events)
// ============================================================================
async function fetchPool() {
  try {
    const { data } = await apiFetch("/api/v1/pool");
    const normalized = normalizePoolPayload(data);
    state.latestPoolData = normalized;
    renderTelemetryRibbon(normalized);
    syncGridFromPool(normalized);
    maybeInitEconomics();
    if (state.economicsController?.updateLiveState) {
      state.economicsController.updateLiveState(normalized);
    }
  } catch (err) {
    console.warn("Pool fetch error:", err.message);
  }
}

async function fetchBenchmarks() {
  try {
    const { data } = await apiFetch("/api/v1/benchmarks");
    state.benchmarkData = data;
    maybeInitEconomics();
  } catch (err) {
    console.warn("Benchmarks fetch error:", err.message);
  }
}

async function fetchSessions() {
  try {
    const { data } = await apiFetch("/api/v1/sessions");
    const active = Array.isArray(data?.active)
      ? data.active
      : Array.isArray(data?.sessions)
        ? data.sessions.filter((s) => s.status === "active")
        : [];
    const history = Array.isArray(data?.history)
      ? data.history
      : Array.isArray(data?.sessions)
        ? data.sessions.filter((s) => s.status !== "active")
        : [];
    state.sessionsData = { active, history };
    renderSessionsUI();
  } catch (err) {
    console.warn("Sessions fetch error:", err.message);
  }
}

function connectEventsWS() {
  const pill = document.getElementById("events-ws-pill");
  const label = document.getElementById("events-ws-label");

  if (state.eventsWs) {
    try { state.eventsWs.close(); } catch {}
  }

  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${proto}//${window.location.host}/api/v1/events`;

  try {
    const ws = new WebSocket(url);
    state.eventsWs = ws;

    ws.onopen = () => {
      pill?.classList.add("connected");
      if (label) label.textContent = "Live";
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "pool" && msg.pool) {
          const normalized = normalizePoolPayload(msg.pool);
          state.latestPoolData = normalized;
          renderTelemetryRibbon(normalized);
          syncGridFromPool(normalized);
          state.economicsController?.updateLiveState?.(normalized);
          return;
        }
        // Any session / broadcast / simulator event -> trigger immediate lightweight refresh
        if (msg.type && msg.type !== "connected") {
          fetchPool();
          if (state.activeTab === "sessions" || msg.type.includes("session")) {
            fetchSessions();
          }
        }
      } catch {
        // ignore non-JSON events
      }
    };

    ws.onclose = () => {
      pill?.classList.remove("connected");
      if (label) label.textContent = "Poll";
      clearTimeout(state.eventsReconnectTimer);
      state.eventsReconnectTimer = setTimeout(connectEventsWS, 4000);
    };

    ws.onerror = () => {
      pill?.classList.remove("connected");
    };
  } catch {
    pill?.classList.remove("connected");
  }
}

// ============================================================================
// NAVIGATION & UI EVENT WIRING
// ============================================================================
function switchTab(tabName) {
  if (!["grid", "economics", "sessions"].includes(tabName)) tabName = "grid";
  state.activeTab = tabName;

  document.querySelectorAll(".tab-btn[data-tab]").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });

  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.hidden = panel.id !== `tab-${tabName}`;
  });

  applyGridFiltersAndDensity();

  if (tabName === "sessions") {
    fetchSessions();
  } else if (tabName === "economics") {
    maybeInitEconomics();
    if (state.economicsController?.updateLiveState && state.latestPoolData) {
      state.economicsController.updateLiveState(state.latestPoolData);
    }
  }

  if (window.location.hash !== `#${tabName}`) {
    history.replaceState(null, "", `#${tabName}`);
  }
}

function bindGlobalUI() {
  // Primary tabs
  document.querySelectorAll(".tab-btn[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.getElementById("brand-home-link")?.addEventListener("click", (e) => {
    e.preventDefault();
    switchTab("grid");
  });

  // API Key Popover
  const apiKeyBtn = document.getElementById("api-key-btn");
  const apiKeyPopover = document.getElementById("api-key-popover");
  const apiKeyInput = document.getElementById("api-key-input");

  apiKeyBtn?.addEventListener("click", () => {
    const open = apiKeyPopover.hidden;
    apiKeyPopover.hidden = !open;
    apiKeyBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      apiKeyInput.value = getApiKey();
      apiKeyInput.focus();
    }
  });

  document.getElementById("api-key-close")?.addEventListener("click", () => {
    apiKeyPopover.hidden = true;
    apiKeyBtn.setAttribute("aria-expanded", "false");
  });

  document.getElementById("api-key-clear")?.addEventListener("click", () => {
    apiKeyInput.value = "";
    setApiKey("");
    apiKeyPopover.hidden = true;
    showToast("Cleared SimDeck API key", "info");
  });

  document.getElementById("api-key-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    setApiKey(apiKeyInput.value);
    apiKeyPopover.hidden = true;
    showToast("Saved API key to sessionStorage — refreshing streams", "success");
    for (const rec of state.tileRecords.values()) {
      rec.controller.refreshStream();
    }
  });

  // Close API Key popover when clicking outside
  document.addEventListener("click", (e) => {
    if (!apiKeyPopover || apiKeyPopover.hidden) return;
    if (!apiKeyPopover.contains(e.target) && !apiKeyBtn.contains(e.target)) {
      apiKeyPopover.hidden = true;
      apiKeyBtn.setAttribute("aria-expanded", "false");
    }
  });

  // Grid Density Toggle
  document.querySelectorAll("#density-control .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#density-control .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.density = btn.dataset.density;
      applyGridFiltersAndDensity();
    });
  });

  // Stream Quality Selector
  document.getElementById("quality-select")?.addEventListener("change", (e) => {
    state.quality = e.target.value;
    const cfg = STREAM_PROFILES[state.quality] || STREAM_PROFILES.low;
    for (const rec of state.tileRecords.values()) {
      rec.controller.setStreamConfig(cfg, { reconnect: true });
    }
    showToast(`Stream profile updated: ${cfg.label}`, "info");
  });

  // Filter Pills
  document.querySelectorAll("#filter-control .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#filter-control .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.filter = btn.dataset.filter;
      applyGridFiltersAndDensity();
    });
  });

  // Search Box
  document.getElementById("grid-search")?.addEventListener("input", (e) => {
    state.search = e.target.value;
    applyGridFiltersAndDensity();
  });

  document.getElementById("btn-reset-filters")?.addEventListener("click", () => {
    state.filter = "all";
    state.search = "";
    const searchEl = document.getElementById("grid-search");
    if (searchEl) searchEl.value = "";
    document.querySelectorAll("#filter-control .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.filter === "all");
    });
    applyGridFiltersAndDensity();
  });

  // Fleet Broadcast Bar
  const bcastUrlInput = document.getElementById("broadcast-url-input");
  document.querySelectorAll(".preset-chip[data-url]").forEach((chip) => {
    chip.addEventListener("click", () => {
      if (bcastUrlInput) {
        bcastUrlInput.value = chip.dataset.url;
        bcastUrlInput.focus();
      }
    });
  });

  document.getElementById("broadcast-url-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = bcastUrlInput?.value?.trim();
    if (!url) return;
    await executeFleetBroadcast({ action: "openUrl", url }, url);
  });

  document.getElementById("btn-broadcast-home")?.addEventListener("click", () => {
    executeFleetBroadcast({ action: "home" }, "Home All");
  });

  document.getElementById("btn-broadcast-appearance")?.addEventListener("click", () => {
    executeFleetBroadcast({ action: "toggleAppearance" }, "Dark/Light Toggle");
  });

  document.getElementById("btn-refresh-streams")?.addEventListener("click", async () => {
    clearIceServerCache();
    await fetchPool();
    for (const rec of state.tileRecords.values()) {
      rec.controller.refreshStream();
    }
    showToast(`Refreshed ${state.tileRecords.size} simulator streams`, "info");
  });

  // Focus Inspector Modal Wiring
  const backdrop = document.getElementById("focus-modal-backdrop");
  document.getElementById("focus-modal-close")?.addEventListener("click", () => closeFocusInspector());
  backdrop?.addEventListener("click", (e) => {
    if (e.target === backdrop) closeFocusInspector();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.focusUdid) {
      closeFocusInspector();
    }
  });

  document.getElementById("focus-copy-udid")?.addEventListener("click", async () => {
    if (!state.focusUdid) return;
    try {
      await navigator.clipboard.writeText(state.focusUdid);
      showToast("Copied simulator UDID", "info");
    } catch {}
  });

  document.getElementById("focus-lease-toggle-btn")?.addEventListener("click", async () => {
    if (!state.focusUdid) return;
    const sim = state.tileRecords.get(state.focusUdid)?.sim;
    if (!sim) return;
    if (sim.session) {
      await releaseSession(sim.session.id, sim.name);
    } else {
      await quickLeaseSimulator(sim);
    }
  });

  // Hardware buttons in Focus Modal
  document.querySelectorAll(".hw-btn[data-hw]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!state.focusController) return;
      const hw = btn.dataset.hw;
      state.focusController.sendControl({ type: hw });
      if (hw === "home" || hw === "toggleAppearance") {
        state.focusController.sendRestAction({ action: hw }).catch(() => {});
      }
    });
  });

  document.getElementById("focus-screenshot-btn")?.addEventListener("click", downloadFocusedScreenshot);

  // Focus Direct Type / URL / Launch forms
  document.getElementById("focus-type-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("focus-type-input");
    const text = input?.value;
    if (!text || !state.focusController) return;
    try {
      await state.focusController.sendRestAction({ action: "type", text });
      input.value = "";
      showToast(`Typed "${text.slice(0, 28)}"`, "success");
    } catch (err) {
      showToast(`Type failed: ${err.message}`, "error");
    }
  });

  document.getElementById("focus-url-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = document.getElementById("focus-url-input")?.value?.trim();
    if (!url || !state.focusController) return;
    try {
      await state.focusController.sendRestAction({ action: "openUrl", url });
      showToast(`Opened ${url}`, "success");
      fetchPool();
    } catch (err) {
      showToast(`Open URL failed: ${err.message}`, "error");
    }
  });

  document.getElementById("focus-launch-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const bundleId = document.getElementById("focus-launch-input")?.value?.trim();
    if (!bundleId || !state.focusController) return;
    try {
      await state.focusController.sendRestAction({ action: "launch", bundleId });
      showToast(`Launched ${bundleId}`, "success");
      fetchPool();
    } catch (err) {
      showToast(`Launch failed: ${err.message}`, "error");
    }
  });

  // .ipa Drag-and-Drop Installer
  const dropzone = document.getElementById("ipa-dropzone");
  const fileInput = document.getElementById("ipa-file-input");

  dropzone?.addEventListener("click", () => fileInput?.click());
  dropzone?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileInput?.click();
    }
  });
  fileInput?.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) uploadIpaToFocusedDevice(file);
    fileInput.value = "";
  });
  dropzone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("drag-over");
  });
  dropzone?.addEventListener("dragleave", () => dropzone.classList.remove("drag-over"));
  dropzone?.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("drag-over");
    const file = e.dataTransfer?.files?.[0];
    if (file) uploadIpaToFocusedDevice(file);
  });

  // Focus Inspector Sub-tabs
  document.querySelectorAll(".subtab-btn[data-subtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.subtab;
      document.querySelectorAll(".subtab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById("subtab-diagnostics").hidden = target !== "diagnostics";
      document.getElementById("subtab-a11y").hidden = target !== "a11y";
      if (target === "a11y" && !state.focusA11yRaw) {
        fetchFocusAccessibilityTree();
      }
    });
  });

  document.getElementById("focus-clear-log")?.addEventListener("click", () => {
    state.focusLogEntries = [];
    renderFocusLog();
  });

  document.getElementById("btn-fetch-a11y")?.addEventListener("click", fetchFocusAccessibilityTree);
  document.getElementById("a11y-filter")?.addEventListener("input", renderFilteredA11yTree);

  // Session API Playground Wiring
  const ownerInput = document.getElementById("acquire-owner");
  document.querySelectorAll("#tenant-pills .tenant-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("#tenant-pills .tenant-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      if (ownerInput) ownerInput.value = chip.dataset.tenant;
      renderSdkSnippets();
    });
  });

  ownerInput?.addEventListener("input", renderSdkSnippets);

  document.querySelectorAll(".ttl-chips .mini-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const ttlInput = document.getElementById("acquire-ttl");
      if (ttlInput) ttlInput.value = chip.dataset.ttl;
    });
  });

  document.getElementById("acquire-session-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const owner = ownerInput?.value?.trim() || "rork";
    const udid = document.getElementById("acquire-udid")?.value || undefined;
    const ttlSeconds = Number(document.getElementById("acquire-ttl")?.value || 600);
    const url = document.getElementById("acquire-url")?.value?.trim() || undefined;
    const bundleId = document.getElementById("acquire-bundle")?.value?.trim() || undefined;

    const body = { owner, ttlSeconds };
    if (udid) body.udid = udid;
    if (url) body.url = url;
    if (bundleId) body.bundleId = bundleId;

    const btn = document.getElementById("btn-acquire-submit");
    if (btn) btn.disabled = true;
    const t0 = performance.now();

    try {
      const { status, data } = await apiFetch("/api/v1/sessions", {
        method: "POST",
        body,
      });
      const elapsed = Math.round(performance.now() - t0);
      const latEl = document.getElementById("last-api-latency");
      if (latEl) {
        latEl.hidden = false;
        latEl.textContent = `${status} · ${elapsed}ms`;
      }
      const respWrap = document.getElementById("session-api-response-wrap");
      const respMeta = document.getElementById("session-api-response-meta");
      const respPre = document.getElementById("session-api-response");
      if (respWrap && respMeta && respPre) {
        respWrap.hidden = false;
        respMeta.textContent = `POST /api/v1/sessions -> ${status} (${elapsed}ms)`;
        respPre.textContent = JSON.stringify(data, null, 2);
      }

      if (data?.session?.id) {
        state.selectedSessionIdForSdk = data.session.id;
      }
      showToast(
        `Acquired ${data?.simulator?.name || "simulator"} for ${owner} in ${elapsed}ms`,
        "success"
      );
      await Promise.all([fetchPool(), fetchSessions()]);
    } catch (err) {
      showToast(`Acquire failed: ${err.message}`, "error");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById("btn-copy-response")?.addEventListener("click", async () => {
    const txt = document.getElementById("session-api-response")?.textContent || "";
    try {
      await navigator.clipboard.writeText(txt);
      showToast("Copied JSON response", "info");
    } catch {}
  });

  document.querySelectorAll("#sdk-lang-control .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#sdk-lang-control .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.sdkLang = btn.dataset.lang;
      renderSdkSnippets();
    });
  });

  document.getElementById("btn-copy-sdk")?.addEventListener("click", async () => {
    const txt = document.getElementById("sdk-snippet-pre")?.textContent || "";
    try {
      await navigator.clipboard.writeText(txt);
      showToast("Copied live snippet to clipboard", "success");
    } catch {}
  });

  document.getElementById("btn-refresh-sessions")?.addEventListener("click", () => {
    fetchSessions();
    fetchPool();
  });

  // Session Action Drawer
  document.getElementById("drawer-close-btn")?.addEventListener("click", () => {
    state.drawerSessionId = null;
    document.getElementById("session-action-drawer").hidden = true;
  });

  document.getElementById("drawer-action-type")?.addEventListener("change", (e) => {
    const argInput = document.getElementById("drawer-action-arg");
    const v = e.target.value;
    if (!argInput) return;
    if (v === "openUrl") {
      argInput.hidden = false;
      argInput.placeholder = "https://rork.app";
      if (!argInput.value) argInput.value = "https://rork.app";
    } else if (v === "launch") {
      argInput.hidden = false;
      argInput.placeholder = "com.apple.mobilesafari";
      argInput.value = "com.apple.mobilesafari";
    } else if (v === "type") {
      argInput.hidden = false;
      argInput.placeholder = "Text to type into simulator";
      argInput.value = "Hello from SimGrid!";
    } else {
      argInput.hidden = true;
    }
  });

  document.getElementById("session-action-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.drawerSessionId) return;
    const action = document.getElementById("drawer-action-type").value;
    const arg = document.getElementById("drawer-action-arg").value.trim();

    const body = { action };
    if (action === "openUrl") body.url = arg;
    else if (action === "launch") body.bundleId = arg;
    else if (action === "type") body.text = arg;
    else if (action === "tap") {
      body.x = 0.5;
      body.y = 0.5;
    }

    try {
      const { data } = await apiFetch(
        `/api/v1/sessions/${encodeURIComponent(state.drawerSessionId)}/action`,
        { method: "POST", body }
      );
      showToast(`Dispatched ${action} to session`, "success");
      const respWrap = document.getElementById("session-api-response-wrap");
      const respMeta = document.getElementById("session-api-response-meta");
      const respPre = document.getElementById("session-api-response");
      if (respWrap && respMeta && respPre) {
        respWrap.hidden = false;
        respMeta.textContent = `POST /api/v1/sessions/${state.drawerSessionId}/action -> 200`;
        respPre.textContent = JSON.stringify(data, null, 2);
      }
      await fetchPool();
    } catch (err) {
      showToast(`Session action failed: ${err.message}`, "error");
    }
  });
}

// ============================================================================
// BOOTSTRAP
// ============================================================================
async function boot() {
  updateApiKeyButtonUI();
  bindGlobalUI();

  const initialHash = window.location.hash.replace(/^#/, "");
  if (["grid", "economics", "sessions"].includes(initialHash)) {
    switchTab(initialHash);
  }

  await Promise.all([fetchPool(), fetchBenchmarks(), fetchSessions()]);
  connectEventsWS();

  // Resilient background refresh & 1s TTL countdown ticker
  state.poolPollTimer = setInterval(() => {
    if (document.hidden) return;
    fetchPool();
    if (state.activeTab === "sessions") {
      fetchSessions();
    }
  }, 4000);

  state.ttlTickTimer = setInterval(() => {
    if (state.activeTab === "sessions") {
      tickSessionCountdowns();
    }
  }, 1000);
}

boot();

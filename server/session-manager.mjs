import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import zlib from "node:zlib";
import { ConcurrencyGate } from "./concurrency-gate.mjs";
import { validateControlMessage } from "./simdeck-client.mjs";
import { EMPIRICAL_BENCHMARKS, collectHostTelemetry, getSimulatorFootprints } from "./telemetry.mjs";

const MOCK_MEMORY_MB = [565, 572, 576, 579, 581, 583, 585, 588, 591, 594, 598, 602, 586, 578, 571, 579];
const MOCK_PROCESS_COUNTS = [66, 65, 67, 68, 66, 67, 69, 68, 67, 66, 68, 69, 67, 66, 65, 68];

const DEFAULT_INSTALLED_APPS = [
  "com.apple.springboard",
  "com.apple.mobilesafari",
  "com.apple.Preferences",
  "com.simgrid.demo",
];

const MAX_RECENT_EVENTS = 30;
const MAX_HISTORY_ENTRIES = 250;

// Precomputed IEEE 802.3 CRC32 table for valid PNG chunk encoding
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbPng(width, height, rgbBuffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const rowStride = width * 3;
  const raw = Buffer.alloc((rowStride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const destOffset = y * (rowStride + 1);
    raw[destOffset] = 0; // filter type: None
    rgbBuffer.copy(raw, destOffset + 1, y * rowStride, (y + 1) * rowStride);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function renderMockPhonePng(sim) {
  const landscape = sim.orientation === "landscape";
  const width = landscape ? 390 : 180;
  const height = landscape ? 180 : 390;
  const rgb = Buffer.alloc(width * height * 3);

  const isDark = sim.appearance !== "light";
  const bg = isDark ? [11, 16, 28] : [242, 245, 250];
  const card = isDark ? [24, 34, 56] : [255, 255, 255];
  const subtle = isDark ? [38, 52, 82] : [218, 226, 238];

  let accent = [99, 102, 241]; // Indigo default
  if (sim.currentApp === "com.apple.mobilesafari") accent = [14, 165, 233];
  else if (sim.currentApp === "com.simgrid.demo") accent = [16, 185, 129];
  else if (sim.currentApp === "com.apple.Preferences") accent = [100, 116, 139];

  const fillRect = (x0, y0, w, h, color) => {
    const startX = Math.max(0, Math.floor(x0));
    const startY = Math.max(0, Math.floor(y0));
    const endX = Math.min(width, Math.ceil(x0 + w));
    const endY = Math.min(height, Math.ceil(y0 + h));
    for (let y = startY; y < endY; y += 1) {
      let idx = (y * width + startX) * 3;
      for (let x = startX; x < endX; x += 1) {
        rgb[idx] = color[0];
        rgb[idx + 1] = color[1];
        rgb[idx + 2] = color[2];
        idx += 3;
      }
    }
  };

  // Base background
  fillRect(0, 0, width, height, bg);

  // Top banner / header
  fillRect(0, 0, width, landscape ? 34 : 62, accent);

  // Dynamic Island pill
  if (!landscape) {
    fillRect(Math.floor(width / 2 - 26), 10, 52, 14, [6, 8, 12]);
  } else {
    fillRect(10, Math.floor(height / 2 - 24), 14, 48, [6, 8, 12]);
  }

  // Simulated UI cards or app grid
  if (sim.currentApp === "com.apple.springboard") {
    const cols = landscape ? 6 : 4;
    const rows = landscape ? 2 : 4;
    const padX = 16;
    const startY = landscape ? 48 : 86;
    const iconSize = 26;
    const gapX = Math.floor((width - padX * 2 - cols * iconSize) / Math.max(1, cols - 1));
    const gapY = 18;
    const palette = [
      [14, 165, 233],
      [16, 185, 129],
      [245, 158, 11],
      [239, 68, 68],
      [139, 92, 246],
      [236, 72, 153],
    ];
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const col = palette[(r * cols + c + sim.index) % palette.length];
        fillRect(padX + c * (iconSize + gapX), startY + r * (iconSize + gapY), iconSize, iconSize, col);
      }
    }
    // Dock
    fillRect(12, height - 48, width - 24, 34, subtle);
  } else {
    // App view cards
    const startY = landscape ? 46 : 78;
    fillRect(14, startY, width - 28, landscape ? 44 : 88, card);
    fillRect(24, startY + 12, Math.floor((width - 48) * 0.65), 10, accent);
    fillRect(24, startY + 30, Math.floor((width - 48) * 0.85), 8, subtle);
    if (!landscape) {
      fillRect(14, startY + 102, width - 28, 72, card);
      fillRect(14, startY + 188, width - 28, 72, card);
    } else {
      fillRect(14, startY + 56, width - 28, 52, card);
    }
  }

  // Home indicator bar
  fillRect(Math.floor(width / 2 - 32), height - 9, 64, 4, isDark ? [200, 210, 225] : [60, 70, 88]);

  // Last touch marker if present
  if (sim.lastTouch && typeof sim.lastTouch.x === "number" && typeof sim.lastTouch.y === "number") {
    const nx = sim.lastTouch.x <= 1 ? sim.lastTouch.x : sim.lastTouch.x / (sim.screen?.width || 402);
    const ny = sim.lastTouch.y <= 1 ? sim.lastTouch.y : sim.lastTouch.y / (sim.screen?.height || 874);
    const cx = Math.round(Math.max(6, Math.min(width - 6, nx * width)));
    const cy = Math.round(Math.max(6, Math.min(height - 6, ny * height)));
    fillRect(cx - 5, cy - 5, 10, 10, [244, 63, 94]);
  }

  return encodeRgbPng(width, height, rgb);
}

export class SessionError extends Error {
  constructor(message, { statusCode = 400, code = "SESSION_ERROR", details = null } = {}) {
    super(message);
    this.name = "SessionError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function makeDeterministicUuid(index1Based) {
  const num = String(index1Based).padStart(4, "0");
  return `51A60100-0001-4000-8000-00000000${num}`;
}

function createMockFleet() {
  const fleet = new Map();
  const bootedAt = new Date(Date.now() - 3600 * 1000).toISOString();

  for (let i = 1; i <= 16; i += 1) {
    const idx = i - 1;
    const udid = makeDeterministicUuid(i);
    const name = `simgrid-${String(i).padStart(2, "0")}`;
    fleet.set(udid, {
      index: i,
      udid,
      name,
      deviceType: "iPhone 17",
      runtime: "iOS 27.0",
      state: "Booted",
      slimmed: true,
      memoryMb: MOCK_MEMORY_MB[idx],
      processCount: MOCK_PROCESS_COUNTS[idx],
      bootedAt,
      appearance: "dark",
      orientation: "portrait",
      currentApp: "com.apple.springboard",
      currentUrl: null,
      installedApps: [...DEFAULT_INSTALLED_APPS],
      lastTouch: null,
      actionCount: 0,
      recentEvents: [],
      frameTick: 0,
      keyboardVisible: false,
      screen: { width: 402, height: 874, scale: 3 },
      streamPaused: false,
      streamQuality: { fps: 30, scale: 0.75, preset: "balanced" },
    });
  }
  return fleet;
}

function normalizeLiveSimulators(raw) {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.simulators)
      ? raw.simulators
      : Array.isArray(raw?.devices)
        ? raw.devices
        : [];

  const normalized = list
    .filter((item) => item && (item.udid || item.id))
    .map((item, idx) => {
      const udid = item.udid || item.id;
      const name = item.name || `simulator-${idx + 1}`;
      const state = item.state || (item.booted ? "Booted" : "Shutdown");
      return {
        index: idx + 1,
        udid,
        name,
        deviceType: item.deviceType || item.deviceTypeIdentifier || item.model || "iPhone 17",
        runtime: item.runtime || item.osVersion || "iOS 27.0",
        state,
        slimmed: item.slimmed ?? name.toLowerCase().startsWith("simgrid-"),
        // Unknown until measured (see getPoolSnapshot); never the canned benchmark averages.
        memoryMb: item.memoryMb ?? item.ramMb ?? null,
        processCount: item.processCount ?? null,
        bootedAt: item.bootedAt || null,
        appearance: item.appearance || "dark",
        orientation: item.orientation || "portrait",
        currentApp: item.currentApp || "com.apple.springboard",
        currentUrl: item.currentUrl || null,
        installedApps: Array.isArray(item.installedApps) ? item.installedApps : [...DEFAULT_INSTALLED_APPS],
        lastTouch: item.lastTouch || null,
        actionCount: Number(item.actionCount || 0),
        recentEvents: [],
        frameTick: 0,
        keyboardVisible: Boolean(item.keyboardVisible),
        screen: item.screen || { width: 402, height: 874, scale: 3 },
      };
    });

  // Prioritize simgrid-* simulators first, then booted iOS simulators, then remaining
  const simgridNamed = normalized.filter((s) => /^simgrid-/i.test(s.name));
  const bootedOthers = normalized.filter(
    (s) => !/^simgrid-/i.test(s.name) && String(s.state).toLowerCase() === "booted"
  );
  const prioritized = simgridNamed.length > 0 ? [...simgridNamed, ...bootedOthers] : bootedOthers.length > 0 ? bootedOthers : normalized;

  prioritized.sort((a, b) => {
    const aGrid = /^simgrid-/i.test(a.name) ? 0 : 1;
    const bGrid = /^simgrid-/i.test(b.name) ? 0 : 1;
    if (aGrid !== bGrid) return aGrid - bGrid;
    const aBoot = String(a.state).toLowerCase() === "booted" ? 0 : 1;
    const bBoot = String(b.state).toLowerCase() === "booted" ? 0 : 1;
    if (aBoot !== bBoot) return aBoot - bBoot;
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });

  return prioritized;
}

const BROADCAST_CONCURRENCY = 4;

export class SessionManager extends EventEmitter {
  constructor({
    mode = "mock",
    simdeckClient = null,
    defaultTtlSeconds = 900,
    minTtlSeconds = 30,
    maxTtlSeconds = 7200,
  } = {}) {
    super();
    this.mode = mode;
    this.simdeckClient = simdeckClient;
    this.defaultTtlSeconds = defaultTtlSeconds;
    this.minTtlSeconds = minTtlSeconds;
    this.maxTtlSeconds = maxTtlSeconds;

    this.simulators = mode === "mock" ? createMockFleet() : new Map();
    this.sessionsById = new Map();
    this.sessionIdByUdid = new Map();
    this.history = [];
    this.totalSimMinutesServed = 0;

    this.lastFleetSyncAt = null;
    this.simdeckStatus = {
      reachable: mode === "mock",
      url: simdeckClient?.baseUrl || null,
      version: mode === "mock" ? "0.2.1-mock" : null,
      lastError: null,
    };

    this._reaperTimer = null;
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    if (mode === "mock" && this.simulators.size === 0) {
      this.simulators = createMockFleet();
      this.simdeckStatus = {
        reachable: true,
        url: this.simdeckClient?.baseUrl || null,
        version: "0.2.1-mock",
        lastError: null,
      };
    }
  }

  _clampTtl(ttlSeconds) {
    if (ttlSeconds === undefined || ttlSeconds === null || ttlSeconds === "") {
      return this.defaultTtlSeconds;
    }
    const parsed = Number(ttlSeconds);
    if (!Number.isFinite(parsed)) {
      return this.defaultTtlSeconds;
    }
    return Math.round(Math.min(this.maxTtlSeconds, Math.max(this.minTtlSeconds, parsed)));
  }

  _recordEvent(sim, type, detail = {}) {
    const entry = {
      type,
      at: new Date().toISOString(),
      ...detail,
    };
    sim.recentEvents.push(entry);
    if (sim.recentEvents.length > MAX_RECENT_EVENTS) {
      sim.recentEvents.splice(0, sim.recentEvents.length - MAX_RECENT_EVENTS);
    }
    return entry;
  }

  _serializeSimulator(sim) {
    const sessionId = this.sessionIdByUdid.get(sim.udid) || null;
    const session = sessionId ? this.sessionsById.get(sessionId) : null;
    const isBooted = String(sim.state).toLowerCase() === "booted";
    const poolStatus = !isBooted ? "shutdown" : session ? "leased" : "idle";

    return {
      udid: sim.udid,
      name: sim.name,
      deviceType: sim.deviceType,
      runtime: sim.runtime,
      state: sim.state,
      poolStatus,
      slimmed: sim.slimmed,
      memoryMb: sim.memoryMb,
      processCount: sim.processCount,
      appearance: sim.appearance,
      orientation: sim.orientation,
      currentApp: sim.currentApp,
      currentUrl: sim.currentUrl,
      installedApps: [...sim.installedApps],
      lastTouch: sim.lastTouch,
      actionCount: sim.actionCount,
      recentEvents: sim.recentEvents.slice(-10),
      frameTick: sim.frameTick,
      keyboardVisible: sim.keyboardVisible,
      screen: { ...sim.screen },
      lease: session
        ? {
            sessionId: session.id,
            owner: session.owner,
            createdAt: session.createdAt,
            expiresAt: session.expiresAt,
            ttlSeconds: session.ttlSeconds,
          }
        : null,
    };
  }

  _serializeSession(session) {
    const sim = this.simulators.get(session.udid);
    const now = Date.now();
    const remainingSeconds = Math.max(0, Math.round((session.expiresAtMs - now) / 1000));
    return {
      id: session.id,
      udid: session.udid,
      simulatorName: session.simulatorName,
      owner: session.owner,
      status: session.status,
      createdAt: session.createdAt,
      lastHeartbeatAt: session.lastHeartbeatAt,
      expiresAt: session.expiresAt,
      ttlSeconds: session.ttlSeconds,
      remainingSeconds,
      bundleId: session.bundleId,
      url: session.url,
      metadata: session.metadata,
      actionCount: session.actionCount,
      endpoints: {
        action: `/api/v1/sessions/${session.id}/action`,
        heartbeat: `/api/v1/sessions/${session.id}/heartbeat`,
        screenshot: `/api/v1/sessions/${session.id}/screenshot.png`,
        accessibilityTree: `/api/v1/sessions/${session.id}/accessibility-tree`,
        install: `/api/v1/sessions/${session.id}/install`,
        webrtcOffer: `/simdeck/api/simulators/${encodeURIComponent(session.udid)}/webrtc/offer`,
        controlWs: `/simdeck/api/simulators/${encodeURIComponent(session.udid)}/control`,
      },
      simulator: sim ? this._serializeSimulator(sim) : null,
    };
  }

  findSimulator(udidOrName) {
    if (!udidOrName) return null;
    if (this.simulators.has(udidOrName)) {
      return this.simulators.get(udidOrName);
    }
    const lower = String(udidOrName).toLowerCase();
    for (const sim of this.simulators.values()) {
      if (sim.name.toLowerCase() === lower || sim.udid.toLowerCase() === lower) {
        return sim;
      }
    }
    return null;
  }

  async syncFleet() {
    if (this.mode === "mock") {
      if (this.simulators.size === 0) {
        this.simulators = createMockFleet();
      }
      for (const sim of this.simulators.values()) {
        sim.frameTick += 1;
      }
      this.lastFleetSyncAt = new Date().toISOString();
      return Array.from(this.simulators.values()).map((s) => this._serializeSimulator(s));
    }

    if (!this.simdeckClient) {
      throw new SessionError("SimDeck client is not configured for live mode", {
        statusCode: 500,
        code: "SIMDECK_CLIENT_MISSING",
      });
    }

    try {
      const [simListRaw, healthRaw] = await Promise.allSettled([
        this.simdeckClient.listSimulators(),
        this.simdeckClient.getHealth({ timeoutMs: 2500 }),
      ]);

      if (simListRaw.status === "rejected") {
        throw simListRaw.reason;
      }

      const normalized = normalizeLiveSimulators(simListRaw.value);
      const nextMap = new Map();

      for (const item of normalized) {
        const existing = this.simulators.get(item.udid);
        if (existing) {
          nextMap.set(item.udid, {
            ...existing,
            name: item.name,
            deviceType: item.deviceType,
            runtime: item.runtime,
            state: item.state,
            memoryMb: item.memoryMb || existing.memoryMb,
            processCount: item.processCount || existing.processCount,
            frameTick: existing.frameTick + 1,
          });
        } else {
          nextMap.set(item.udid, item);
        }
      }

      this.simulators = nextMap;
      this.lastFleetSyncAt = new Date().toISOString();
      this.simdeckStatus = {
        reachable: true,
        url: this.simdeckClient.baseUrl,
        version: healthRaw.status === "fulfilled" ? healthRaw.value?.version || "0.2.1" : "0.2.1",
        lastError: null,
      };
    } catch (err) {
      this.simdeckStatus = {
        reachable: false,
        url: this.simdeckClient.baseUrl,
        version: null,
        lastError: err?.message || String(err),
      };
      throw err;
    }

    return Array.from(this.simulators.values()).map((s) => this._serializeSimulator(s));
  }

  /** Sim-minutes of released sessions plus minutes already used by live leases. */
  simMinutesServed(nowMs = Date.now()) {
    let minutes = this.totalSimMinutesServed;
    for (const session of this.sessionsById.values()) {
      minutes += Math.max(0, nowMs - session.createdAtMs) / 60000;
    }
    return Number(minutes.toFixed(4));
  }

  async getPoolSnapshot() {
    this.reapExpiredSessions();

    if (this.mode === "live") {
      try {
        await this.syncFleet();
      } catch {
        // Keep last known simulators and expose simdeckStatus.lastError
      }
    }

    let host = await collectHostTelemetry(this.mode);
    if (this.mode === "live") {
      // Real per-simulator memory and process counts from the host's process table.
      const footprints = await getSimulatorFootprints();
      if (footprints) {
        let fleetMb = 0;
        for (const sim of this.simulators.values()) {
          const measured = footprints.get(sim.udid);
          sim.memoryMb = measured?.memoryMb ?? null;
          sim.processCount = measured?.processCount ?? null;
          fleetMb += measured?.memoryMb ?? 0;
        }
        host = { ...host, simFootprintGb: Number((fleetMb / 1024).toFixed(2)) };
      }
    }
    const simulators = Array.from(this.simulators.values()).map((s) => this._serializeSimulator(s));
    const total = simulators.length;
    const booted = simulators.filter((s) => String(s.state).toLowerCase() === "booted").length;
    const leased = simulators.filter((s) => s.poolStatus === "leased").length;
    const idle = Math.max(0, booted - leased);

    const activeCount = this.sessionsById.size;
    const hostHourlyUsd = EMPIRICAL_BENCHMARKS.fleet16.hostHourlyUsd;
    const denom = Math.max(1, booted || total || 16);
    const costPerSimHourUsd = Number((hostHourlyUsd / denom).toFixed(4));
    const costPerSimMinUsd = Number((hostHourlyUsd / denom / 60).toFixed(7));

    return {
      mode: this.mode,
      timestamp: new Date().toISOString(),
      host,
      simdeck: {
        ...this.simdeckStatus,
        lastFleetSyncAt: this.lastFleetSyncAt,
      },
      economics: {
        hostHourlyUsd,
        costPerSimHourUsd,
        costPerSimMinUsd,
        appetizeCostPerSimMinUsd: EMPIRICAL_BENCHMARKS.competitors.appetize.costPerSimMinUsd,
        limrunCostPerSimMinUsd: EMPIRICAL_BENCHMARKS.competitors.limrun.costPerSimMinUsd,
        savingsMultiplierVsAppetize: Number((0.06 / costPerSimMinUsd).toFixed(1)),
        savingsMultiplierVsLimrun: Number((0.08 / costPerSimMinUsd).toFixed(1)),
        totalSimMinutesServed: this.simMinutesServed(),
      },
      summary: {
        total,
        booted,
        leased,
        idle,
        activeSessions: activeCount,
        totalSimMinutesServed: this.simMinutesServed(),
      },
      simulators,
    };
  }

  async acquireSession({
    owner = "anonymous",
    udid = null,
    name = null,
    ttlSeconds = undefined,
    bundleId = null,
    url = null,
    metadata = {},
  } = {}) {
    this.reapExpiredSessions();

    if (this.mode === "live" && this.simulators.size === 0) {
      await this.syncFleet();
    }

    let target = null;

    if (udid || name) {
      target = this.findSimulator(udid || name);
      if (!target) {
        throw new SessionError(`Simulator "${udid || name}" not found in fleet`, {
          statusCode: 404,
          code: "SIMULATOR_NOT_FOUND",
        });
      }
      if (String(target.state).toLowerCase() !== "booted") {
        throw new SessionError(`Simulator "${target.name}" (${target.udid}) is not Booted (state: ${target.state})`, {
          statusCode: 409,
          code: "SIMULATOR_NOT_BOOTED",
        });
      }
      if (this.sessionIdByUdid.has(target.udid)) {
        const currentSession = this.sessionsById.get(this.sessionIdByUdid.get(target.udid));
        throw new SessionError(
          `Simulator "${target.name}" (${target.udid}) is already leased by "${currentSession?.owner || "unknown"}"`,
          {
            statusCode: 409,
            code: "SIMULATOR_BUSY",
            details: { udid: target.udid, existingSessionId: currentSession?.id },
          }
        );
      }
    } else {
      for (const sim of this.simulators.values()) {
        if (String(sim.state).toLowerCase() === "booted" && !this.sessionIdByUdid.has(sim.udid)) {
          target = sim;
          break;
        }
      }
      if (!target) {
        throw new SessionError("No idle booted simulators available in pool", {
          statusCode: 409,
          code: "POOL_EXHAUSTED",
          details: { total: this.simulators.size, leased: this.sessionIdByUdid.size },
        });
      }
    }

    const clampedTtl = this._clampTtl(ttlSeconds);
    const nowMs = Date.now();
    const expiresAtMs = nowMs + clampedTtl * 1000;
    const sessionId = `sg_${crypto.randomBytes(6).toString("hex")}`;

    const session = {
      id: sessionId,
      udid: target.udid,
      simulatorName: target.name,
      owner: String(owner || "anonymous").slice(0, 128),
      status: "active",
      createdAtMs: nowMs,
      createdAt: new Date(nowMs).toISOString(),
      lastHeartbeatAt: new Date(nowMs).toISOString(),
      expiresAtMs,
      expiresAt: new Date(expiresAtMs).toISOString(),
      ttlSeconds: clampedTtl,
      bundleId: bundleId || null,
      url: url || null,
      metadata: metadata && typeof metadata === "object" ? metadata : {},
      actionCount: 0,
    };

    this.sessionsById.set(sessionId, session);
    this.sessionIdByUdid.set(target.udid, sessionId);
    this._recordEvent(target, "lease:acquired", { sessionId, owner: session.owner });

    // Dispatch initial URL or app launch if requested
    if (url) {
      await this.executeAction(target.udid, { action: "openUrl", url });
    }
    if (bundleId) {
      await this.executeAction(target.udid, { action: "launch", bundleId });
    }

    const serializedSession = this._serializeSession(session);
    const serializedSimulator = this._serializeSimulator(target);

    this.emit("session:acquired", { session: serializedSession, simulator: serializedSimulator });
    return { session: serializedSession, simulator: serializedSimulator };
  }

  listSessions({ includeHistory = false } = {}) {
    this.reapExpiredSessions();
    const active = Array.from(this.sessionsById.values()).map((s) => this._serializeSession(s));
    const result = {
      count: active.length,
      sessions: active,
      active,
      totalSimMinutesServed: this.simMinutesServed(),
    };
    if (includeHistory) {
      result.history = [...this.history];
    }
    return result;
  }

  getSession(sessionId) {
    this.reapExpiredSessions();
    const session = this.sessionsById.get(sessionId);
    if (!session) return null;
    return this._serializeSession(session);
  }

  heartbeatSession(sessionId, ttlSeconds = undefined) {
    this.reapExpiredSessions();
    const session = this.sessionsById.get(sessionId);
    if (!session) {
      throw new SessionError(`Session "${sessionId}" not found or expired`, {
        statusCode: 404,
        code: "SESSION_NOT_FOUND",
      });
    }

    const nextTtl = ttlSeconds !== undefined ? this._clampTtl(ttlSeconds) : session.ttlSeconds;
    const nowMs = Date.now();
    session.ttlSeconds = nextTtl;
    session.lastHeartbeatAt = new Date(nowMs).toISOString();
    session.expiresAtMs = nowMs + nextTtl * 1000;
    session.expiresAt = new Date(session.expiresAtMs).toISOString();

    const serialized = this._serializeSession(session);
    this.emit("session:heartbeat", { session: serialized });
    return serialized;
  }

  async releaseSession(sessionId, { reset = true, reason = "released" } = {}) {
    const session = this.sessionsById.get(sessionId);
    if (!session) {
      throw new SessionError(`Session "${sessionId}" not found`, {
        statusCode: 404,
        code: "SESSION_NOT_FOUND",
      });
    }

    const nowMs = Date.now();
    const durationMs = Math.max(0, nowMs - session.createdAtMs);
    const durationSeconds = Number((durationMs / 1000).toFixed(2));
    const durationMinutes = Number((durationMs / 60000).toFixed(6));

    this.totalSimMinutesServed += durationMinutes;
    this.sessionsById.delete(sessionId);
    if (this.sessionIdByUdid.get(session.udid) === sessionId) {
      this.sessionIdByUdid.delete(session.udid);
    }

    const record = {
      id: session.id,
      udid: session.udid,
      simulatorName: session.simulatorName,
      owner: session.owner,
      status: reason,
      createdAt: session.createdAt,
      releasedAt: new Date(nowMs).toISOString(),
      durationSeconds,
      durationMinutes,
      actionCount: session.actionCount,
      metadata: session.metadata,
    };

    this.history.unshift(record);
    if (this.history.length > MAX_HISTORY_ENTRIES) {
      this.history.length = MAX_HISTORY_ENTRIES;
    }

    const sim = this.simulators.get(session.udid);
    if (sim) {
      this._recordEvent(sim, `lease:${reason}`, { sessionId, durationSeconds });
    }

    if (reset && sim && String(sim.state).toLowerCase() === "booted") {
      try {
        await this.executeAction(session.udid, { action: "home" });
      } catch {
        // Best-effort reset on release
      }
    }

    const eventName = reason === "expired" ? "session:expired" : "session:released";
    this.emit(eventName, { session: record });
    return {
      ok: true,
      released: true,
      session: record,
      totalSimMinutesServed: Number(this.totalSimMinutesServed.toFixed(4)),
    };
  }

  async executeAction(udidOrSessionId, payload, { isSession = false } = {}) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new SessionError("Action payload must be a JSON object", {
        statusCode: 400,
        code: "INVALID_ACTION_PAYLOAD",
      });
    }

    let udid = udidOrSessionId;
    let session = null;

    if (isSession) {
      this.reapExpiredSessions();
      session = this.sessionsById.get(udidOrSessionId);
      if (!session) {
        throw new SessionError(`Session "${udidOrSessionId}" not found or expired`, {
          statusCode: 404,
          code: "SESSION_NOT_FOUND",
        });
      }
      udid = session.udid;
    } else {
      const simMatch = this.findSimulator(udidOrSessionId);
      if (simMatch) {
        udid = simMatch.udid;
      }
      const leasedId = this.sessionIdByUdid.get(udid);
      if (leasedId) {
        session = this.sessionsById.get(leasedId) || null;
      }
    }

    const actionName = payload.action || payload.type;
    if (!actionName || typeof actionName !== "string") {
      throw new SessionError('Action payload requires a string "action" field', {
        statusCode: 400,
        code: "MISSING_ACTION",
      });
    }

    if (this.mode === "live") {
      if (!this.simdeckClient) {
        throw new SessionError("SimDeck client not configured", { statusCode: 500 });
      }
      const response = await this.simdeckClient.postAction(udid, payload);
      if (session) session.actionCount += 1;
      const sim = this.simulators.get(udid);
      if (sim) {
        sim.actionCount += 1;
        sim.frameTick += 1;
        this._recordEvent(sim, `action:${actionName}`, { payload });
      }
      this.emit("simulator:action", { udid, action: actionName, mode: "live", sessionId: session?.id || null });
      return {
        ok: true,
        mode: "live",
        udid,
        action: actionName,
        result: response,
      };
    }

    // Mock mode execution
    const sim = this.findSimulator(udid);
    if (!sim) {
      throw new SessionError(`Simulator "${udid}" not found`, {
        statusCode: 404,
        code: "SIMULATOR_NOT_FOUND",
      });
    }

    const actionResult = await this._applyMockAction(sim, actionName, payload);
    sim.actionCount += 1;
    sim.frameTick += 1;
    if (session) session.actionCount += 1;

    const serializedSim = this._serializeSimulator(sim);
    this.emit("simulator:action", {
      udid: sim.udid,
      action: actionName,
      mode: "mock",
      sessionId: session?.id || null,
      simState: serializedSim,
    });

    return {
      ok: true,
      mode: "mock",
      udid: sim.udid,
      action: actionName,
      result: actionResult,
      simState: serializedSim,
    };
  }

  async _applyMockAction(sim, actionName, payload) {
    const now = new Date().toISOString();

    switch (actionName) {
      case "openUrl": {
        const url = String(payload.url || "https://example.com");
        sim.currentUrl = url;
        sim.currentApp = "com.apple.mobilesafari";
        this._recordEvent(sim, "openUrl", { url });
        return { opened: true, url, currentApp: sim.currentApp };
      }

      case "launch": {
        const bundleId = String(payload.bundleId || payload.app || "com.simgrid.demo");
        sim.currentApp = bundleId;
        if (!sim.installedApps.includes(bundleId)) {
          sim.installedApps.push(bundleId);
        }
        this._recordEvent(sim, "launch", { bundleId });
        return { launched: true, bundleId };
      }

      case "terminate": {
        const prev = sim.currentApp;
        sim.currentApp = "com.apple.springboard";
        sim.keyboardVisible = false;
        this._recordEvent(sim, "terminate", { bundleId: payload.bundleId || prev });
        return { terminated: true, bundleId: payload.bundleId || prev };
      }

      case "home": {
        sim.currentApp = "com.apple.springboard";
        sim.keyboardVisible = false;
        this._recordEvent(sim, "home");
        return { currentApp: sim.currentApp };
      }

      case "toggleAppearance": {
        if (payload.appearance === "dark" || payload.appearance === "light") {
          sim.appearance = payload.appearance;
        } else {
          sim.appearance = sim.appearance === "dark" ? "light" : "dark";
        }
        this._recordEvent(sim, "toggleAppearance", { appearance: sim.appearance });
        return { appearance: sim.appearance };
      }

      case "rotateLeft":
      case "rotateRight": {
        sim.orientation = sim.orientation === "portrait" ? "landscape" : "portrait";
        sim.screen =
          sim.orientation === "landscape"
            ? { width: 874, height: 402, scale: 3 }
            : { width: 402, height: 874, scale: 3 };
        this._recordEvent(sim, actionName, { orientation: sim.orientation });
        return { orientation: sim.orientation, screen: { ...sim.screen } };
      }

      case "tap":
      case "doubleTap":
      case "longPress": {
        const x = Number(payload.x ?? 0.5);
        const y = Number(payload.y ?? 0.5);
        sim.lastTouch = { type: actionName, x, y, at: now };
        this._recordEvent(sim, actionName, { x, y });
        return { touched: true, x, y };
      }

      case "swipe":
      case "drag": {
        const fromX = Number(payload.fromX ?? payload.startX ?? 0.5);
        const fromY = Number(payload.fromY ?? payload.startY ?? 0.7);
        const toX = Number(payload.toX ?? payload.endX ?? 0.5);
        const toY = Number(payload.toY ?? payload.endY ?? 0.3);
        sim.lastTouch = { type: actionName, x: toX, y: toY, fromX, fromY, toX, toY, at: now };
        this._recordEvent(sim, actionName, { fromX, fromY, toX, toY });
        return { swiped: true, fromX, fromY, toX, toY };
      }

      case "type": {
        const text = String(payload.text ?? "");
        sim.keyboardVisible = true;
        this._recordEvent(sim, "type", { text: text.slice(0, 120) });
        return { typed: true, length: text.length };
      }

      case "dismissKeyboard": {
        sim.keyboardVisible = false;
        this._recordEvent(sim, "dismissKeyboard");
        return { keyboardVisible: false };
      }

      case "toggleSoftwareKeyboard": {
        sim.keyboardVisible = !sim.keyboardVisible;
        this._recordEvent(sim, "toggleSoftwareKeyboard", { keyboardVisible: sim.keyboardVisible });
        return { keyboardVisible: sim.keyboardVisible };
      }

      case "install": {
        const rawRef = String(payload.bundleId || payload.appPath || payload.filename || "com.simgrid.uploaded");
        const bundleId = rawRef.includes("/") || rawRef.endsWith(".ipa") || rawRef.endsWith(".app")
          ? `com.simgrid.${rawRef.split("/").pop().replace(/\.(ipa|app|zip)$/i, "").replace(/[^a-zA-Z0-9.-]/g, "") || "app"}`
          : rawRef;
        if (!sim.installedApps.includes(bundleId)) {
          sim.installedApps.push(bundleId);
        }
        this._recordEvent(sim, "install", { bundleId, source: rawRef });
        return { installed: true, bundleId, installedApps: [...sim.installedApps] };
      }

      case "uninstall": {
        const bundleId = String(payload.bundleId || "");
        sim.installedApps = sim.installedApps.filter((id) => id !== bundleId);
        if (sim.currentApp === bundleId) sim.currentApp = "com.apple.springboard";
        this._recordEvent(sim, "uninstall", { bundleId });
        return { uninstalled: true, bundleId };
      }

      case "query": {
        const tree = this.getMockAccessibilityTree(sim.udid);
        const matches = this._queryAccessibilityTree(tree, payload);
        this._recordEvent(sim, "query", { count: matches.length });
        return { matches, count: matches.length };
      }

      case "assert": {
        const tree = this.getMockAccessibilityTree(sim.udid);
        const matches = this._queryAccessibilityTree(tree, payload);
        const expectedApp = payload.bundleId || payload.currentApp;
        const appMatches = expectedApp ? sim.currentApp === expectedApp : true;
        const hasElementMatcher = Boolean(payload.text || payload.label || payload.identifier || payload.role);
        const passed = appMatches && (!hasElementMatcher || matches.length > 0);
        this._recordEvent(sim, "assert", { passed });
        return { passed, matchCount: matches.length, currentApp: sim.currentApp };
      }

      case "waitFor": {
        const tree = this.getMockAccessibilityTree(sim.udid);
        const matches = this._queryAccessibilityTree(tree, payload);
        this._recordEvent(sim, "waitFor", { found: true });
        return { found: matches.length > 0 || !payload.text, elapsedMs: 12, matches };
      }

      case "sleep": {
        const ms = Math.min(2000, Math.max(0, Number(payload.ms || payload.durationMs || 0)));
        if (ms > 0) {
          await new Promise((resolve) => setTimeout(resolve, ms));
        }
        this._recordEvent(sim, "sleep", { ms });
        return { sleptMs: ms };
      }

      case "batch": {
        const steps = Array.isArray(payload.actions) ? payload.actions : [];
        const results = [];
        for (const step of steps) {
          const stepName = step?.action || step?.type;
          if (!stepName) continue;
          const stepResult = await this._applyMockAction(sim, stepName, step);
          results.push({ action: stepName, ok: true, result: stepResult });
        }
        return { count: results.length, results };
      }

      default: {
        this._recordEvent(sim, actionName, { payload });
        return { acknowledged: true, action: actionName };
      }
    }
  }

  _queryAccessibilityTree(node, criteria = {}, acc = []) {
    if (!node) return acc;
    const textNeedle = criteria.text ? String(criteria.text).toLowerCase() : null;
    const labelNeedle = criteria.label ? String(criteria.label).toLowerCase() : null;
    const idNeedle = criteria.identifier ? String(criteria.identifier).toLowerCase() : null;
    const roleNeedle = criteria.role ? String(criteria.role).toLowerCase() : null;

    const nodeLabel = String(node.label || "").toLowerCase();
    const nodeValue = String(node.value || "").toLowerCase();
    const nodeId = String(node.identifier || "").toLowerCase();
    const nodeRole = String(node.role || "").toLowerCase();

    const matchesText = !textNeedle || nodeLabel.includes(textNeedle) || nodeValue.includes(textNeedle);
    const matchesLabel = !labelNeedle || nodeLabel.includes(labelNeedle);
    const matchesId = !idNeedle || nodeId === idNeedle || nodeId.includes(idNeedle);
    const matchesRole = !roleNeedle || nodeRole === roleNeedle;

    if (matchesText && matchesLabel && matchesId && matchesRole && node.role !== "Root") {
      acc.push({
        role: node.role,
        label: node.label,
        identifier: node.identifier,
        value: node.value ?? null,
        frame: node.frame,
      });
    }

    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        this._queryAccessibilityTree(child, criteria, acc);
      }
    }
    return acc;
  }

  handleControlMessage(udid, msg) {
    const validation = validateControlMessage(msg);
    if (!validation.valid) {
      return {
        ok: false,
        udid,
        error: validation.error,
      };
    }

    const sim = this.findSimulator(udid);
    if (!sim) {
      return {
        ok: false,
        udid,
        error: `Simulator "${udid}" not found`,
      };
    }

    const now = new Date().toISOString();
    switch (msg.type) {
      case "touch":
      case "edgeTouch": {
        sim.lastTouch = {
          type: msg.type,
          phase: msg.phase || "tap",
          x: msg.x ?? 0.5,
          y: msg.y ?? 0.5,
          edge: msg.edge || null,
          at: now,
        };
        break;
      }
      case "multiTouch": {
        const pts = msg.touches || msg.points || [];
        const first = pts[0] || { x: 0.5, y: 0.5 };
        sim.lastTouch = { type: "multiTouch", x: first.x, y: first.y, count: pts.length, at: now };
        break;
      }
      case "key": {
        sim.keyboardVisible = true;
        break;
      }
      case "button": {
        if (msg.button === "home") {
          sim.currentApp = "com.apple.springboard";
          sim.keyboardVisible = false;
        }
        break;
      }
      case "home": {
        sim.currentApp = "com.apple.springboard";
        sim.keyboardVisible = false;
        break;
      }
      case "appSwitcher": {
        sim.keyboardVisible = false;
        break;
      }
      case "dismissKeyboard": {
        sim.keyboardVisible = false;
        break;
      }
      case "toggleSoftwareKeyboard": {
        sim.keyboardVisible = !sim.keyboardVisible;
        break;
      }
      case "rotateLeft":
      case "rotateRight": {
        sim.orientation = sim.orientation === "portrait" ? "landscape" : "portrait";
        sim.screen =
          sim.orientation === "landscape"
            ? { width: 874, height: 402, scale: 3 }
            : { width: 402, height: 874, scale: 3 };
        break;
      }
      case "toggleAppearance": {
        sim.appearance = sim.appearance === "dark" ? "light" : "dark";
        break;
      }
      case "streamControl": {
        if (msg.action === "pause" || msg.paused === true) sim.streamPaused = true;
        if (msg.action === "resume" || msg.action === "start" || msg.paused === false) sim.streamPaused = false;
        break;
      }
      case "streamQuality": {
        sim.streamQuality = { ...(sim.streamQuality || {}), ...msg };
        delete sim.streamQuality.type;
        break;
      }
      default:
        break;
    }

    sim.actionCount += 1;
    sim.frameTick += 1;
    this._recordEvent(sim, `control:${msg.type}`, { message: msg });

    const leasedId = this.sessionIdByUdid.get(sim.udid);
    if (leasedId) {
      const session = this.sessionsById.get(leasedId);
      if (session) session.actionCount += 1;
    }

    const simState = this._serializeSimulator(sim);
    this.emit("simulator:control", { udid: sim.udid, received: msg, simState });
    return {
      ok: true,
      udid: sim.udid,
      received: msg,
      simState,
    };
  }

  async broadcastAction({ action, targetUdids = null, ...rest } = {}) {
    if (!action || typeof action !== "string") {
      throw new SessionError('Broadcast requires a string "action" field', {
        statusCode: 400,
        code: "MISSING_ACTION",
      });
    }

    let targets;
    if (Array.isArray(targetUdids) && targetUdids.length > 0) {
      targets = targetUdids.map((id) => {
        const sim = this.findSimulator(id);
        return sim ? sim.udid : id;
      });
    } else {
      targets = Array.from(this.simulators.values())
        .filter((s) => String(s.state).toLowerCase() === "booted")
        .map((s) => s.udid);
    }

    const startedAt = Date.now();
    const payload = { action, ...rest };

    // Fan out a few simulators at a time. Measured on ashvin-mac: pressing home on all 16 at once
    // froze every live stream for 1.4-2.5s; 4 at a time caused no stall and each action finished
    // sooner (p50 959ms vs 1370ms), for a fleet-wide wall time of 4.1s instead of 2.7s.
    const gate = new ConcurrencyGate(BROADCAST_CONCURRENCY);
    const settled = await Promise.allSettled(
      targets.map((udid) =>
        gate.run(async () => {
          const res = await this.executeAction(udid, payload);
          return { udid, ok: true, result: res.result, simState: res.simState || null };
        })
      )
    );

    const durationMs = Date.now() - startedAt;
    const results = settled.map((item, idx) => {
      const udid = targets[idx];
      if (item.status === "fulfilled") {
        return item.value;
      }
      return {
        udid,
        ok: false,
        error: item.reason?.message || String(item.reason),
      };
    });

    const succeeded = results.filter((r) => r.ok).length;
    const failed = results.length - succeeded;

    const summary = {
      ok: failed === 0,
      action,
      count: results.length,
      succeeded,
      failed,
      durationMs,
      results,
    };

    this.emit("fleet:broadcast", {
      action,
      count: summary.count,
      succeeded,
      failed,
      durationMs,
    });
    return summary;
  }

  getMockAccessibilityTree(udid) {
    const sim = this.findSimulator(udid);
    if (!sim) {
      throw new SessionError(`Simulator "${udid}" not found`, {
        statusCode: 404,
        code: "SIMULATOR_NOT_FOUND",
      });
    }

    const { width, height } = sim.screen;
    const children = [
      {
        role: "StatusBar",
        identifier: "statusBar",
        label: "9:41 AM, 5G, 100% battery",
        frame: { x: 0, y: 0, width, height: 54 },
      },
    ];

    if (sim.currentApp === "com.apple.mobilesafari") {
      children.push(
        {
          role: "TextField",
          identifier: "TabBarItemTitle",
          label: "Address",
          value: sim.currentUrl || "https://apple.com",
          frame: { x: 16, y: 64, width: width - 32, height: 44 },
        },
        {
          role: "WebArea",
          identifier: "WebView",
          label: sim.currentUrl || "Start Page",
          value: sim.currentUrl || "about:blank",
          frame: { x: 0, y: 116, width, height: height - 180 },
          children: [
            {
              role: "StaticText",
              identifier: "pageTitle",
              label: sim.currentUrl ? `Loaded ${sim.currentUrl}` : "Safari Start Page",
              frame: { x: 24, y: 140, width: width - 48, height: 32 },
            },
          ],
        }
      );
    } else if (sim.currentApp === "com.apple.springboard") {
      children.push({
        role: "Group",
        identifier: "HomeScreenIcons",
        label: "Home Screen",
        frame: { x: 16, y: 80, width: width - 32, height: height - 190 },
        children: sim.installedApps
          .filter((a) => a !== "com.apple.springboard")
          .map((bundleId, idx) => ({
            role: "Icon",
            identifier: bundleId,
            label: bundleId.split(".").pop(),
            frame: { x: 24 + (idx % 4) * 90, y: 96 + Math.floor(idx / 4) * 100, width: 64, height: 64 },
          })),
      });
    } else {
      children.push(
        {
          role: "NavigationBar",
          identifier: "navBar",
          label: sim.currentApp,
          frame: { x: 0, y: 54, width, height: 44 },
        },
        {
          role: "Button",
          identifier: "primaryAction",
          label: "Continue",
          frame: { x: 24, y: 160, width: width - 48, height: 50 },
        },
        {
          role: "StaticText",
          identifier: "appStatus",
          label: `${sim.name} (${sim.appearance}, ${sim.orientation})`,
          frame: { x: 24, y: 116, width: width - 48, height: 28 },
        }
      );
    }

    if (sim.keyboardVisible) {
      children.push({
        role: "Keyboard",
        identifier: "softwareKeyboard",
        label: "On-Screen Keyboard",
        frame: { x: 0, y: height - 290, width, height: 290 },
      });
    }

    return {
      role: "Root",
      udid: sim.udid,
      name: sim.name,
      bundleId: sim.currentApp,
      appearance: sim.appearance,
      orientation: sim.orientation,
      currentUrl: sim.currentUrl,
      frame: { x: 0, y: 0, width, height },
      children,
      timestamp: new Date().toISOString(),
    };
  }

  getMockScreenshotPng(udid) {
    const sim = this.findSimulator(udid);
    if (!sim) {
      throw new SessionError(`Simulator "${udid}" not found`, {
        statusCode: 404,
        code: "SIMULATOR_NOT_FOUND",
      });
    }
    return renderMockPhonePng(sim);
  }

  reapExpiredSessions() {
    const now = Date.now();
    const expiredIds = [];
    for (const [id, session] of this.sessionsById.entries()) {
      if (now >= session.expiresAtMs) {
        expiredIds.push(id);
      }
    }
    for (const id of expiredIds) {
      this.releaseSession(id, { reset: true, reason: "expired" }).catch(() => {});
    }
    return expiredIds.length;
  }

  startReaper(intervalMs = 5000) {
    this.stopReaper();
    this._reaperTimer = setInterval(() => {
      this.reapExpiredSessions();
    }, intervalMs);
    if (typeof this._reaperTimer.unref === "function") {
      this._reaperTimer.unref();
    }
    return this._reaperTimer;
  }

  stopReaper() {
    if (this._reaperTimer) {
      clearInterval(this._reaperTimer);
      this._reaperTimer = null;
    }
  }
}

export default SessionManager;

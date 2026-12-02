/**
 * SimGrid — SimDeck v0.2.1 WebRTC + Control WebSocket + Interactive iOS 27 Canvas Renderer
 * Zero-build native browser ES Module.
 */

export const STREAM_PROFILES = {
  tiny: { profile: "tiny", fps: 12, label: "Tiny · 12fps", videoCodec: "auto" },
  low: { profile: "low", fps: 15, label: "Low · 15fps", videoCodec: "auto" },
  economy: { profile: "economy", fps: 24, label: "Economy · 24fps", videoCodec: "auto" },
  balanced: { profile: "balanced", fps: 30, label: "Balanced · 30fps", videoCodec: "auto" },
};

const MOCK_APPS = [
  {
    id: "safari",
    name: "Safari",
    bundleId: "com.apple.mobilesafari",
    url: "https://rork.app",
    bg: ["#38bdf8", "#0284c7"],
    glyph: "compass",
  },
  {
    id: "rork",
    name: "Rork Preview",
    bundleId: "app.rork.preview",
    url: "https://rork.app",
    bg: ["#10b981", "#047857"],
    glyph: "spark",
  },
  {
    id: "vibecode",
    name: "Vibecode",
    bundleId: "dev.vibecode.mobile",
    url: "https://vibecode.dev",
    bg: ["#a78bfa", "#6d28d9"],
    glyph: "code",
  },
  {
    id: "replit",
    name: "Replit",
    bundleId: "com.replit.mobile",
    url: "https://replit.com",
    bg: ["#f59e0b", "#ea580c"],
    glyph: "blocks",
  },
  {
    id: "settings",
    name: "Settings",
    bundleId: "com.apple.Preferences",
    url: null,
    bg: ["#64748b", "#334155"],
    glyph: "gear",
  },
  {
    id: "notes",
    name: "Notes",
    bundleId: "com.apple.mobilenotes",
    url: null,
    bg: ["#fbbf24", "#d97706"],
    glyph: "notes",
  },
];

let cachedIcePromise = null;
let cachedIceKey = null;

export function clearIceServerCache() {
  cachedIcePromise = null;
  cachedIceKey = null;
}

export function buildAuthHeaders(apiKey) {
  const headers = {};
  if (apiKey && apiKey.trim()) {
    const k = apiKey.trim();
    headers["X-API-Key"] = k;
    headers["Authorization"] = `Bearer ${k}`;
  }
  return headers;
}

export function buildSimDeckUrl(path, apiKey) {
  const url = new URL(path, window.location.origin);
  if (apiKey && apiKey.trim()) {
    url.searchParams.set("apiKey", apiKey.trim());
  }
  return url.toString();
}

export function buildSimDeckWsUrl(path, apiKey) {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const url = new URL(`${proto}//${window.location.host}${path}`);
  if (apiKey && apiKey.trim()) {
    url.searchParams.set("apiKey", apiKey.trim());
  }
  return url.toString();
}

function isLocalHost() {
  const h = window.location.hostname;
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "::1" ||
    h.endsWith(".local") ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h)
  );
}

const DEFAULT_REMOTE_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const MAX_CONCURRENT_FRAME_FETCHES = 4;
let activeFrameFetches = 0;
const frameFetchHighQueue = [];
const frameFetchLowQueue = [];

function acquireFrameFetchSlot(highPriority = false) {
  if (activeFrameFetches < MAX_CONCURRENT_FRAME_FETCHES) {
    activeFrameFetches += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    (highPriority ? frameFetchHighQueue : frameFetchLowQueue).push(resolve);
  });
}

function releaseFrameFetchSlot() {
  const next = frameFetchHighQueue.shift() || frameFetchLowQueue.shift();
  if (next) {
    next();
  } else {
    activeFrameFetches = Math.max(0, activeFrameFetches - 1);
  }
}

async function fetchIceServers(apiKey) {
  const key = apiKey || "";
  if (cachedIcePromise && cachedIceKey === key) {
    return cachedIcePromise;
  }
  cachedIceKey = key;
  cachedIcePromise = (async () => {
    try {
      const resp = await fetch(buildSimDeckUrl("/simdeck/api/health", key), {
        headers: buildAuthHeaders(key),
      });
      if (!resp.ok) {
        return isLocalHost() ? [] : DEFAULT_REMOTE_ICE_SERVERS;
      }
      const data = await resp.json();
      const servers = data?.iceServers || data?.webrtc?.iceServers || [];
      if (Array.isArray(servers) && servers.length > 0) {
        return servers;
      }
      return isLocalHost() ? [] : DEFAULT_REMOTE_ICE_SERVERS;
    } catch {
      return isLocalHost() ? [] : DEFAULT_REMOTE_ICE_SERVERS;
    }
  })();
  return cachedIcePromise;
}

function waitForIceGathering(pc, timeoutMs) {
  if (pc.iceGatheringState === "complete") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener("icegatheringstatechange", onState);
      pc.removeEventListener("icecandidate", onCandidate);
      clearTimeout(timer);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const onCandidate = (ev) => {
      if (!ev.candidate) finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener("icegatheringstatechange", onState);
    pc.addEventListener("icecandidate", onCandidate);
  });
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export class SimDeckTileController {
  constructor(options) {
    this.udid = options.udid;
    this.name = options.name || options.udid.slice(0, 8);
    this.containerEl = options.containerEl;
    this.screenEl = options.screenEl || options.containerEl;
    this.videoEl = options.videoEl;
    this.canvasEl = options.canvasEl;
    this.rippleLayerEl = options.rippleLayerEl || null;
    this.captureWheel = Boolean(options.captureWheel);

    this.mode = options.mode || "mock"; // "live" | "mock"
    this.streamConfig = {
      ...(STREAM_PROFILES.low),
      ...(options.streamConfig || {}),
      videoCodec: options.streamConfig?.videoCodec || "auto",
    };

    this.apiKeyProvider = options.apiKeyProvider || (() => "");
    this.onStatusChange = options.onStatusChange || (() => {});
    this.onTelemetry = options.onTelemetry || (() => {});
    this.onEvent = options.onEvent || (() => {});

    this.clientId = `simgrid-${this.udid.slice(0, 8)}-${Math.random().toString(36).slice(2, 7)}`;

    // WebRTC & WS state
    this.pc = null;
    this.controlChannel = null;
    this.telemetryChannel = null;
    this.ws = null;
    this.wsReconnectTimer = null;
    this.rtcReconnectTimer = null;
    this.statsTimer = null;
    this.destroyed = false;

    this.transport = "connecting"; // "webrtc" | "canvas" | "connecting" | "paused"
    this.rtcState = "new";
    this.wsState = "closed";
    this.dcState = "closed";
    this.videoSize = { width: 393, height: 852 };
    this.telemetry = {
      fps: 0,
      targetFps: this.streamConfig.fps,
      bitrateKbps: 0,
      rttMs: 0,
      width: 393,
      height: 852,
    };
    this._lastVideoStats = null;

    // Visibility & Pause tracking
    this.isIntersecting = true;
    this.externallyPaused = false;
    this.isForeground = true;
    this.intersectionObserver = null;

    // Simulator / Mock state
    this.simState = {
      state: "Booted",
      memoryMb: 580,
      processCount: 66,
      session: null,
      mockState: {
        appearance: "dark",
        orientation: "portrait",
        currentApp: null,
        currentUrl: null,
        actionCount: 0,
        lastTouch: null,
        recentEvents: [],
      },
    };
    if (options.simulatorState) {
      this.syncSimulatorState(options.simulatorState, { silent: true });
    }

    // Canvas animation & pointer state
    this.ripples = [];
    this.dragTrail = [];
    this.pointerActive = false;
    this.activePointerId = null;
    this.lastTypedText = "";
    this.wsAckFlashAt = 0;
    this.wsLastRttMs = 0;
    this.lastSendAt = 0;
    this.broadcastFlashAt = 0;
    this.rafId = null;
    this.lastRenderAt = 0;
    this.iconHitboxes = [];

    // Real live SimDeck screenshot-stream state (fallback if WebCodecs H.264 unavailable)
    this.liveFrameTimer = null;
    this.liveFrameInFlight = false;
    this.liveFrameCount = 0;
    this.liveFrameFpsTs = 0;
    this.liveFrameError = null;
    this.liveFrameNudgeTimer = null;
    this.webrtcHasVideo = false;
    this._staggerOffsetMs = Math.floor(Math.random() * 600);

    // Real-time H.264 over WebSocket + WebCodecs VideoDecoder (works over ANY TCP/443 tunnel!)
    this.h264Ws = null;
    this.h264Decoder = null;
    this.h264ReconnectTimer = null;
    this.h264FramesDecoded = 0;
    this.h264FpsTs = 0;
    this.h264WaitingKey = true;
    this.h264Codec = null;
    this.h264AvcC = null;

    this._bindEvents();
    this._setupVisibilityObservers();
  }

  _canUseWebCodecsH264() {
    return (
      typeof window !== "undefined" &&
      typeof window.VideoDecoder === "function" &&
      typeof window.EncodedVideoChunk === "function"
    );
  }

  start() {
    if (this.destroyed) return;
    this.connectControlWS();
    if (this.mode === "mock") {
      this._activateCanvasMode("Mock preview mode");
    } else if (this._canUseWebCodecsH264()) {
      this._activateLiveFramesMode("Starting H.264 live stream");
      this.connectWsH264();
    } else {
      this._activateLiveFramesMode("Connecting live simulator frames");
      this.connectWebRTC();
    }
  }

  destroy() {
    this.destroyed = true;
    this._stopCanvasLoop();
    this._stopLiveFrameStream();
    this._closeWsH264();
    this._teardownVisibilityObservers();
    this._unbindEvents();
    this._closeWebRTC();
    this._closeControlWS();
  }

  setMode(newMode) {
    if (this.mode === newMode) return;
    this.mode = newMode;
    if (this.mode === "mock") {
      this._closeWebRTC();
      this._closeWsH264();
      this._stopLiveFrameStream();
      this._activateCanvasMode("Switched to mock preview");
    } else if (this._canUseWebCodecsH264()) {
      this._stopCanvasLoop();
      this._activateLiveFramesMode("Switching to live H.264 stream");
      this.connectWsH264();
    } else {
      this._stopCanvasLoop();
      this._activateLiveFramesMode("Switching to live simulator");
      this.connectWebRTC();
    }
  }

  setStreamConfig(config, { reconnect = true } = {}) {
    this.streamConfig = {
      ...this.streamConfig,
      ...config,
      videoCodec: config.videoCodec || "auto",
    };
    this.telemetry.targetFps = this.streamConfig.fps;
    if (reconnect && this.mode === "live" && this.transport === "ws-h264") {
      if (this.h264Ws?.readyState === WebSocket.OPEN) {
        try {
          this.h264Ws.send(
            JSON.stringify({
              type: "quality",
              profile: this.streamConfig.profile,
              fps: this.streamConfig.fps,
            })
          );
        } catch {}
      }
      this._emitTelemetry();
    } else if (reconnect && this.mode === "live" && this.transport === "webrtc") {
      this.connectWebRTC();
    } else {
      this._emitTelemetry();
    }
  }

  setExternalPaused(paused) {
    this.externallyPaused = Boolean(paused);
    this._recomputeForeground();
  }

  refreshStream() {
    if (this.destroyed) return;
    this._closeControlWS();
    this.connectControlWS();
    if (this.mode === "live") {
      if (this._canUseWebCodecsH264()) {
        this.connectWsH264();
      } else {
        this._activateLiveFramesMode("Refreshing live stream");
        this._nudgeLiveFrame(true);
        this.connectWebRTC();
      }
    } else {
      this._activateCanvasMode("Stream refreshed");
      this._renderCanvasNow();
    }
  }

  syncSimulatorState(sim, { silent = false } = {}) {
    if (!sim) return;
    const prevUrl = this.simState.mockState?.currentUrl;
    const prevApp = this.simState.mockState?.currentApp;
    const prevAppearance = this.simState.mockState?.appearance;

    const incomingMock = sim.mockState || {};
    const normalizedSession = sim.session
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

    const mergedMock = {
      ...this.simState.mockState,
      ...(sim.appearance !== undefined ? { appearance: sim.appearance } : {}),
      ...(sim.orientation !== undefined ? { orientation: sim.orientation } : {}),
      ...(sim.currentApp !== undefined ? { currentApp: sim.currentApp } : {}),
      ...(sim.currentUrl !== undefined ? { currentUrl: sim.currentUrl } : {}),
      ...(sim.actionCount !== undefined ? { actionCount: sim.actionCount } : {}),
      ...(sim.lastTouch !== undefined ? { lastTouch: sim.lastTouch } : {}),
      ...(sim.recentEvents !== undefined ? { recentEvents: sim.recentEvents } : {}),
      ...incomingMock,
    };

    this.name = sim.name || this.name;
    this.simState = {
      ...this.simState,
      ...sim,
      session: normalizedSession,
      mockState: mergedMock,
    };

    const nextMock = this.simState.mockState;
    if (
      !silent &&
      (nextMock.currentUrl !== prevUrl ||
        nextMock.currentApp !== prevApp ||
        nextMock.appearance !== prevAppearance)
    ) {
      this.broadcastFlashAt = performance.now();
    }
    if (this.transport === "canvas" && this.isForeground) {
      this._renderCanvasNow();
    }
  }

  flashSync(label = "Synced") {
    this.broadcastFlashAt = performance.now();
    this.wsAckFlashAt = performance.now();
    this._log("sync", label);
    if (this.transport === "canvas") {
      this._renderCanvasNow();
    } else if (this.transport === "live-frames") {
      this._nudgeLiveFrame();
    }
  }

  getDiagnostics() {
    return {
      transport: this.transport,
      rtcState: this.rtcState,
      wsState: this.wsState,
      dcState: this.dcState,
      foreground: this.isForeground,
      telemetry: { ...this.telemetry },
      actionCount: this.simState.mockState?.actionCount || 0,
    };
  }

  // ==========================================================================
  // WEBRTC HANDSHAKE (SimDeck v0.2.1)
  // ==========================================================================
  async connectWebRTC() {
    if (this.destroyed) return;
    this._closeWebRTC();
    this.webrtcHasVideo = false;
    if (this.transport !== "live-frames") {
      this._setTransport("connecting");
    }
    this.rtcState = "connecting";
    this._emitStatus();

    const apiKey = this.apiKeyProvider();

    try {
      const iceServers = await fetchIceServers(apiKey);
      if (this.destroyed) return;

      const pc = new RTCPeerConnection({ iceServers });
      this.pc = pc;

      const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
      try {
        if (typeof transceiver.setCodecPreferences === "function" && typeof RTCRtpReceiver?.getCapabilities === "function") {
          const caps = RTCRtpReceiver.getCapabilities("video");
          if (caps?.codecs?.length) {
            const h264 = caps.codecs.filter((c) => c.mimeType?.toLowerCase() === "video/h264");
            const rest = caps.codecs.filter((c) => c.mimeType?.toLowerCase() !== "video/h264");
            if (h264.length > 0) {
              transceiver.setCodecPreferences([...h264, ...rest]);
            }
          }
        }
      } catch {
        // ignore if browser disallows setCodecPreferences
      }

      const controlChannel = pc.createDataChannel("simdeck-control", { ordered: true });
      const telemetryChannel = pc.createDataChannel("simdeck-telemetry", {
        maxRetransmits: 0,
        ordered: false,
      });
      this.controlChannel = controlChannel;
      this.telemetryChannel = telemetryChannel;

      controlChannel.onopen = () => {
        this.dcState = "open";
        this._sendStreamControl(this.isForeground);
        this._emitStatus();
        this._log("dc", "simdeck-control channel open");
      };
      controlChannel.onclose = () => {
        this.dcState = "closed";
        this._emitStatus();
      };
      controlChannel.onerror = () => {
        this.dcState = "error";
        this._emitStatus();
      };

      telemetryChannel.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (typeof msg.fps === "number") this.telemetry.fps = Math.round(msg.fps);
          if (typeof msg.bitrateKbps === "number") this.telemetry.bitrateKbps = Math.round(msg.bitrateKbps);
          if (typeof msg.rttMs === "number") this.telemetry.rttMs = Math.round(msg.rttMs);
          if (msg.width && msg.height) {
            this.telemetry.width = msg.width;
            this.telemetry.height = msg.height;
          }
          this._emitTelemetry();
        } catch {
          // ignore non-JSON telemetry packets
        }
      };

      const promoteWebRtcIfReady = () => {
        if (this.destroyed || this.pc !== pc || !this.videoEl) return;
        if (this.videoEl.videoWidth > 0 && this.videoEl.videoHeight > 0) {
          this.webrtcHasVideo = true;
          this._stopLiveFrameStream();
          this._setTransport("webrtc");
          this._startStatsPolling();
          this._log("webrtc", `Video streaming (${this.videoEl.videoWidth}x${this.videoEl.videoHeight})`);
        }
      };

      pc.ontrack = (event) => {
        if (!this.videoEl) return;
        const stream = event.streams?.[0] || new MediaStream([event.track]);
        this.videoEl.srcObject = stream;
        this.videoEl.muted = true;
        this.videoEl.playsInline = true;

        try {
          if (event.receiver && "jitterBufferTarget" in event.receiver) {
            event.receiver.jitterBufferTarget = 30;
          } else if (event.receiver && "playoutDelayHint" in event.receiver) {
            event.receiver.playoutDelayHint = 0.03;
          }
        } catch {
          // unsupported browser hint
        }

        this.videoEl.onloadeddata = promoteWebRtcIfReady;
        this.videoEl.onplaying = promoteWebRtcIfReady;
        this.videoEl.onresize = promoteWebRtcIfReady;
        this.videoEl.play().then(promoteWebRtcIfReady).catch(() => {});
        this._log("webrtc", "Video track attached");
      };

      pc.onconnectionstatechange = () => {
        if (this.pc !== pc) return;
        this.rtcState = pc.connectionState;
        if (pc.connectionState === "connected") {
          promoteWebRtcIfReady();
          this._log("webrtc", `ICE connected (${this.streamConfig.profile} ${this.streamConfig.fps}fps)`);
        } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          this._log("webrtc", `ICE ${pc.connectionState} — streaming real live frames`);
          this.webrtcHasVideo = false;
          if (this.mode === "live" && !this.destroyed) {
            this._activateLiveFramesMode("Live simulator frames (WebRTC ICE unavailable over tunnel)");
          }
        }
        this._emitStatus();
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const gatherTimeoutMs = isLocalHost() && iceServers.length === 0 ? 350 : 2000;
      await waitForIceGathering(pc, gatherTimeoutMs);
      if (this.destroyed || this.pc !== pc) return;

      const offerUrl = buildSimDeckUrl(
        `/simdeck/api/simulators/${encodeURIComponent(this.udid)}/webrtc/offer`,
        apiKey
      );
      const resp = await fetch(offerUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...buildAuthHeaders(apiKey),
        },
        body: JSON.stringify({
          clientId: this.clientId,
          sdp: pc.localDescription?.sdp || offer.sdp,
          type: "offer",
          streamConfig: {
            fps: this.streamConfig.fps,
            profile: this.streamConfig.profile,
            videoCodec: this.streamConfig.videoCodec || "auto",
          },
        }),
      });

      let payload = null;
      try {
        payload = await resp.json();
      } catch {
        payload = null;
      }

      if (this.destroyed || this.pc !== pc) return;

      if (payload?.mockMode === true) {
        this._closeWebRTC();
        this._stopLiveFrameStream();
        this._activateCanvasMode("Server requested mockMode canvas");
        return;
      }

      if (!resp.ok || !payload?.sdp) {
        const msg = payload?.error?.message || payload?.error || `Offer HTTP ${resp.status}`;
        this._log("webrtc", `Live frames active (${msg})`);
        this._closeWebRTC();
        this._activateLiveFramesMode(`Live frames (${msg})`);
        return;
      }

      if (payload.video?.width && payload.video?.height) {
        this.videoSize = { width: payload.video.width, height: payload.video.height };
        this.telemetry.width = payload.video.width;
        this.telemetry.height = payload.video.height;
      }

      await pc.setRemoteDescription({
        type: payload.type || "answer",
        sdp: payload.sdp,
      });

      this._emitTelemetry();
    } catch (err) {
      if (this.destroyed) return;
      const msg = err?.message || String(err);
      this._log("webrtc", `Live frames active (${msg})`);
      this._closeWebRTC();
      if (this.mode === "mock") {
        this._activateCanvasMode("WebRTC unavailable");
      } else {
        this._activateLiveFramesMode(`Live frames (${msg})`);
      }
    }
  }

  _scheduleRtcReconnect() {
    clearTimeout(this.rtcReconnectTimer);
    this.rtcReconnectTimer = setTimeout(() => {
      if (!this.destroyed && this.mode === "live") {
        this.connectWebRTC();
      }
    }, 3000);
  }

  _closeWebRTC() {
    clearTimeout(this.rtcReconnectTimer);
    clearInterval(this.statsTimer);
    this.statsTimer = null;
    this._lastVideoStats = null;

    if (this.controlChannel) {
      try { this.controlChannel.close(); } catch {}
      this.controlChannel = null;
    }
    if (this.telemetryChannel) {
      try { this.telemetryChannel.close(); } catch {}
      this.telemetryChannel = null;
    }
    if (this.pc) {
      try { this.pc.close(); } catch {}
      this.pc = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    this.dcState = "closed";
    this.rtcState = "closed";
  }

  _startStatsPolling() {
    clearInterval(this.statsTimer);
    this.statsTimer = setInterval(async () => {
      if (!this.pc || !this.isForeground || this.destroyed) return;
      try {
        const stats = await this.pc.getStats();
        let bytesReceived = 0;
        let framesDecoded = 0;
        let ts = 0;
        let width = 0;
        let height = 0;
        let rttMs = this.telemetry.rttMs;

        stats.forEach((report) => {
          if (report.type === "inbound-rtp" && report.kind === "video") {
            bytesReceived = report.bytesReceived || 0;
            framesDecoded = report.framesDecoded || 0;
            ts = report.timestamp || performance.now();
            if (report.frameWidth) width = report.frameWidth;
            if (report.frameHeight) height = report.frameHeight;
            if (typeof report.framesPerSecond === "number") {
              this.telemetry.fps = Math.round(report.framesPerSecond);
            }
          }
          if (report.type === "candidate-pair" && report.state === "succeeded") {
            if (typeof report.currentRoundTripTime === "number") {
              rttMs = Math.round(report.currentRoundTripTime * 1000);
            }
          }
        });

        if (this._lastVideoStats && ts > this._lastVideoStats.ts) {
          const dtSec = (ts - this._lastVideoStats.ts) / 1000;
          if (dtSec > 0) {
            const dBytes = Math.max(0, bytesReceived - this._lastVideoStats.bytesReceived);
            this.telemetry.bitrateKbps = Math.round((dBytes * 8) / (dtSec * 1000));
            if (framesDecoded > this._lastVideoStats.framesDecoded) {
              this.telemetry.fps = Math.round(
                (framesDecoded - this._lastVideoStats.framesDecoded) / dtSec
              );
            }
          }
        }
        this._lastVideoStats = { bytesReceived, framesDecoded, ts };
        if (width && height) {
          this.telemetry.width = width;
          this.telemetry.height = height;
        }
        this.telemetry.rttMs = rttMs;
        this._emitTelemetry();
      } catch {
        // ignore transient stats error
      }
    }, 2000);
  }

  // ==========================================================================
  // CONTROL WEBSOCKET (/simdeck/api/simulators/:udid/control)
  // ==========================================================================
  connectControlWS() {
    if (this.destroyed) return;
    this._closeControlWS();

    const apiKey = this.apiKeyProvider();
    const wsUrl = buildSimDeckWsUrl(
      `/simdeck/api/simulators/${encodeURIComponent(this.udid)}/control`,
      apiKey
    );

    try {
      this.wsState = "connecting";
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.wsState = "open";
        this.wsAckFlashAt = performance.now();
        this._emitStatus();
        this._log("ws", "Control WebSocket connected");
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        const now = performance.now();
        this.wsAckFlashAt = now;
        if (this.lastSendAt > 0) {
          this.wsLastRttMs = Math.max(1, Math.round(now - this.lastSendAt));
          this.telemetry.rttMs = this.wsLastRttMs;
        }
        try {
          const msg = JSON.parse(event.data);
          if (msg.mockState) {
            this.simState.mockState = {
              ...this.simState.mockState,
              ...msg.mockState,
            };
          } else if (msg.simulator) {
            this.syncSimulatorState(msg.simulator);
          }
        } catch {
          // ignore plain text acks
        }
        if (this.transport === "canvas") {
          this._renderCanvasNow();
        }
        this._emitTelemetry();
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.wsState = "closed";
        this._emitStatus();
        if (!this.destroyed) {
          clearTimeout(this.wsReconnectTimer);
          this.wsReconnectTimer = setTimeout(() => this.connectControlWS(), 3500);
        }
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        this.wsState = "error";
        this._emitStatus();
      };
    } catch {
      this.wsState = "error";
      this._emitStatus();
    }
  }

  _closeControlWS() {
    clearTimeout(this.wsReconnectTimer);
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.wsState = "closed";
  }

  // ==========================================================================
  // CONTROL DISPATCH (DataChannel primary + WebSocket fallback/sync)
  // ==========================================================================
  sendControl(message) {
    if (!message || typeof message !== "object") return false;
    const payload = JSON.stringify(message);
    this.lastSendAt = performance.now();
    let sent = false;

    if (this.transport === "webrtc" && this.controlChannel?.readyState === "open") {
      try {
        this.controlChannel.send(payload);
        sent = true;
      } catch {
        // fallback to WS
      }
    }

    if ((!sent || this.transport === "ws-h264") && this.h264Ws?.readyState === WebSocket.OPEN) {
      try {
        this.h264Ws.send(payload);
        sent = true;
      } catch {
        // fallback to control WS
      }
    }

    if ((!sent || this.transport === "canvas" || this.transport === "live-frames") && this.ws?.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(payload);
        sent = true;
      } catch {
        // ignore
      }
    }

    // Apply optimistic mock state update only in mock mode
    if (this.mode === "mock") {
      this._applyOptimisticMockControl(message);
    } else if (this.transport === "live-frames" && (message.type !== "touch" || message.phase === "ended")) {
      this._nudgeLiveFrame();
    }
    if (message.type !== "touch" || message.phase !== "moved") {
      this._log(
        "ctrl",
        message.type === "touch"
          ? `touch(${message.phase}) (${message.x.toFixed(2)}, ${message.y.toFixed(2)})`
          : message.type
      );
    }
    return sent;
  }

  _sendStreamControl(foreground) {
    const msg = JSON.stringify({ type: "streamControl", foreground: Boolean(foreground) });
    if (this.controlChannel?.readyState === "open") {
      try {
        this.controlChannel.send(msg);
      } catch {}
    } else if (this.transport === "webrtc" && this.ws?.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(msg);
      } catch {}
    }
  }

  async sendRestAction(actionPayload) {
    const apiKey = this.apiKeyProvider();
    const url = buildSimDeckUrl(
      `/simdeck/api/simulators/${encodeURIComponent(this.udid)}/action`,
      apiKey
    );

    if (actionPayload.action === "type" && actionPayload.text) {
      this.lastTypedText = actionPayload.text;
    }

    if (this.mode === "mock") {
      this._applyOptimisticRestAction(actionPayload);
    }

    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...buildAuthHeaders(apiKey),
      },
      body: JSON.stringify(actionPayload),
    });

    let data = {};
    try {
      data = await resp.json();
    } catch {}

    if (data?.mockState) {
      this.simState.mockState = { ...this.simState.mockState, ...data.mockState };
    }
    this.wsAckFlashAt = performance.now();
    this._log("action", `${actionPayload.action}${actionPayload.url ? ` ${actionPayload.url}` : ""}`);
    if (this.transport === "canvas") {
      this._renderCanvasNow();
    } else if (this.transport === "live-frames") {
      this._nudgeLiveFrame();
    }
    if (!resp.ok) {
      throw new Error(data?.error?.message || data?.error || `Action HTTP ${resp.status}`);
    }
    return data;
  }

  // ==========================================================================
  // VISIBILITY / INTERSECTION OBSERVER (Off-screen encoder pausing)
  // ==========================================================================
  _setupVisibilityObservers() {
    this._onDocVisibility = () => this._recomputeForeground();
    document.addEventListener("visibilitychange", this._onDocVisibility);

    if (typeof IntersectionObserver !== "undefined" && this.containerEl) {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          this.isIntersecting = entry.isIntersecting;
          this._recomputeForeground();
        },
        { threshold: 0.05 }
      );
      this.intersectionObserver.observe(this.containerEl);
    }
  }

  _teardownVisibilityObservers() {
    document.removeEventListener("visibilitychange", this._onDocVisibility);
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }
  }

  _recomputeForeground() {
    const next = this.isIntersecting && !document.hidden && !this.externallyPaused;
    if (next === this.isForeground) return;
    this.isForeground = next;

    if (this.mode === "live" && this._canUseWebCodecsH264()) {
      if (next) {
        if (!this.h264Ws || this.h264Ws.readyState >= WebSocket.CLOSING) {
          this.connectWsH264();
        }
      } else {
        this._closeWsH264();
      }
    }
    if (this.transport === "webrtc") {
      this._sendStreamControl(next);
    }
    if (this.transport === "live-frames") {
      if (next) {
        this._startLiveFrameStream();
      } else {
        this._stopLiveFrameStream();
      }
    }
    if (this.transport === "canvas") {
      if (next) {
        this._startCanvasLoop();
      } else {
        this._stopCanvasLoop();
      }
    }
    this._emitStatus();
  }

  // ==========================================================================
  // POINTER & WHEEL INPUT (Normalized 0..1)
  // ==========================================================================
  _bindEvents() {
    if (!this.screenEl) return;

    this._onPointerDown = (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      const { x, y } = this._normalizePointer(e);
      this.pointerActive = true;
      this.activePointerId = e.pointerId;
      this.dragTrail = [{ x, y, at: performance.now() }];
      try {
        this.screenEl.setPointerCapture(e.pointerId);
      } catch {}

      this._spawnRipple(x, y);
      this.sendControl({ type: "touch", x, y, phase: "began" });
    };

    this._onPointerMove = (e) => {
      if (!this.pointerActive || e.pointerId !== this.activePointerId) return;
      e.preventDefault();
      const { x, y } = this._normalizePointer(e);
      this.dragTrail.push({ x, y, at: performance.now() });
      if (this.dragTrail.length > 24) this.dragTrail.shift();
      this.sendControl({ type: "touch", x, y, phase: "moved" });
    };

    this._onPointerUp = (e) => {
      if (!this.pointerActive || e.pointerId !== this.activePointerId) return;
      e.preventDefault();
      const { x, y } = this._normalizePointer(e);
      this.pointerActive = false;
      this.activePointerId = null;
      try {
        this.screenEl.releasePointerCapture(e.pointerId);
      } catch {}

      this.sendControl({ type: "touch", x, y, phase: "ended" });

      // Check interactive tap on mock canvas ONLY in mock mode
      if (this.mode === "mock" && this.transport === "canvas" && this.dragTrail.length > 0) {
        const start = this.dragTrail[0];
        const dist = Math.hypot(x - start.x, y - start.y);
        if (dist < 0.045) {
          this._handleMockCanvasTap(x, y);
        } else if (start.y > 0.88 && y < 0.72) {
          // Swipe up from bottom home bar
          this.sendControl({ type: "home" });
        }
      }
      this.dragTrail = [];
    };

    this._onPointerCancel = (e) => {
      if (!this.pointerActive || e.pointerId !== this.activePointerId) return;
      const { x, y } = this._normalizePointer(e);
      this.pointerActive = false;
      this.activePointerId = null;
      this.dragTrail = [];
      this.sendControl({ type: "touch", x, y, phase: "cancelled" });
    };

    this._onWheel = (e) => {
      // Always capture wheel inside Focus Modal; in grid tiles capture when Shift held to preserve page scrolling
      if (!this.captureWheel && !e.shiftKey) return;
      e.preventDefault();
      const { x, y } = this._normalizePointer(e);
      this.sendControl({
        type: "scroll",
        deltaX: Math.round(e.deltaX),
        deltaY: Math.round(e.deltaY),
        x,
        y,
      });
    };

    this.screenEl.addEventListener("pointerdown", this._onPointerDown);
    this.screenEl.addEventListener("pointermove", this._onPointerMove);
    this.screenEl.addEventListener("pointerup", this._onPointerUp);
    this.screenEl.addEventListener("pointercancel", this._onPointerCancel);
    this.screenEl.addEventListener("wheel", this._onWheel, { passive: false });
  }

  _unbindEvents() {
    if (!this.screenEl) return;
    this.screenEl.removeEventListener("pointerdown", this._onPointerDown);
    this.screenEl.removeEventListener("pointermove", this._onPointerMove);
    this.screenEl.removeEventListener("pointerup", this._onPointerUp);
    this.screenEl.removeEventListener("pointercancel", this._onPointerCancel);
    this.screenEl.removeEventListener("wheel", this._onWheel);
  }

  _normalizePointer(e) {
    const rect = this.screenEl.getBoundingClientRect();
    const x = clamp01((e.clientX - rect.left) / (rect.width || 1));
    const y = clamp01((e.clientY - rect.top) / (rect.height || 1));
    return { x, y };
  }

  _spawnRipple(x, y) {
    this.ripples.push({ x, y, start: performance.now() });
    if (this.ripples.length > 10) this.ripples.shift();

    if (
      this.rippleLayerEl &&
      (this.transport === "webrtc" || this.transport === "ws-h264" || this.transport === "live-frames")
    ) {
      const dot = document.createElement("span");
      dot.className = "touch-ripple";
      dot.style.left = `${x * 100}%`;
      dot.style.top = `${y * 100}%`;
      this.rippleLayerEl.appendChild(dot);
      setTimeout(() => dot.remove(), 460);
    }
  }

  // ==========================================================================
  // REAL-TIME H.264 OVER WEBSOCKET + WEBCODECS HARDWARE DECODER (TCP/443!)
  // ==========================================================================
  connectWsH264() {
    if (this.destroyed || this.mode !== "live" || !this._canUseWebCodecsH264()) return;
    if (!this.isForeground) return;
    this._closeWsH264();

    const apiKey = this.apiKeyProvider();
    const profile = this.captureWheel ? "balanced" : this.streamConfig.profile || "low";
    const fps = this.captureWheel ? 30 : this.streamConfig.fps || 15;
    const basePath = `/api/v1/simulators/${encodeURIComponent(this.udid)}/h264?profile=${encodeURIComponent(profile)}&fps=${encodeURIComponent(fps)}`;
    const wsUrl = buildSimDeckWsUrl(basePath, apiKey);

    try {
      const ws = new WebSocket(wsUrl);
      ws.binaryType = "arraybuffer";
      this.h264Ws = ws;
      this.h264WaitingKey = true;
      this.h264FramesDecoded = 0;
      this.h264FpsTs = performance.now();

      ws.onopen = () => {
        if (this.h264Ws !== ws) return;
        this._log("h264", `WS H.264 bridge open (${profile} ${fps}fps)`);
      };

      ws.onmessage = (event) => {
        if (this.h264Ws !== ws || this.destroyed) return;
        if (typeof event.data === "string") {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === "config" && msg.codec && msg.avcC) {
              this._configureH264Decoder(msg);
            } else if (msg.type === "status" && msg.mockMode) {
              this._closeWsH264();
              this._activateCanvasMode("Mock preview mode");
            } else if (msg.type === "status" && msg.state === "error") {
              this._log("h264", `Bridge error: ${msg.detail || "unknown"}`);
            }
          } catch {}
          return;
        }

        if (event.data instanceof ArrayBuffer) {
          this._decodeH264Packet(event.data);
        }
      };

      ws.onclose = () => {
        if (this.h264Ws !== ws) return;
        this.h264Ws = null;
        if (!this.destroyed && this.mode === "live" && this.isForeground) {
          if (this.transport !== "live-frames") {
            this._activateLiveFramesMode("Reconnecting H.264 stream");
          }
          clearTimeout(this.h264ReconnectTimer);
          this.h264ReconnectTimer = setTimeout(() => this.connectWsH264(), 2500);
        }
      };

      ws.onerror = () => {
        if (this.h264Ws !== ws) return;
        this._log("h264", "WS H.264 error");
      };
    } catch (err) {
      this._log("h264", `WS init error: ${err?.message || err}`);
    }
  }

  _configureH264Decoder(cfg) {
    if (!this._canUseWebCodecsH264()) return;
    try {
      if (this.h264Decoder && this.h264Decoder.state !== "closed") {
        try {
          this.h264Decoder.close();
        } catch {}
      }
      const bin = atob(cfg.avcC);
      const avcCBytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        avcCBytes[i] = bin.charCodeAt(i);
      }

      this.h264Codec = cfg.codec;
      this.h264AvcC = avcCBytes;
      this.h264WaitingKey = true;

      const decoder = new VideoDecoder({
        output: (frame) => {
          try {
            if (this.destroyed || !this.canvasEl) return;
            const canvas = this.canvasEl;
            const w = frame.displayWidth || frame.codedWidth || cfg.width || 393;
            const h = frame.displayHeight || frame.codedHeight || cfg.height || 852;
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w;
              canvas.height = h;
            }
            const ctx = canvas.getContext("2d");
            if (ctx) {
              ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
            }
            if (this.transport !== "ws-h264") {
              this._stopLiveFrameStream();
              this._stopCanvasLoop();
              this._setTransport("ws-h264");
              this.rtcState = "connected";
              this._log("h264", `Hardware H.264 active (${cfg.codec} ${w}x${h})`);
            }
            this.telemetry.width = w;
            this.telemetry.height = h;
            this.h264FramesDecoded += 1;
            const now = performance.now();
            const elapsed = (now - this.h264FpsTs) / 1000;
            if (elapsed >= 1.0) {
              this.telemetry.fps = Math.round(this.h264FramesDecoded / elapsed);
              this.h264FramesDecoded = 0;
              this.h264FpsTs = now;
              this._emitTelemetry();
            }
          } finally {
            frame.close();
          }
        },
        error: (err) => {
          this._log("h264", `Decoder error: ${err?.message || err}`);
          this.h264WaitingKey = true;
          if (this.h264Ws?.readyState === WebSocket.OPEN) {
            try {
              this.h264Ws.send(JSON.stringify({ type: "keyframe" }));
            } catch {}
          }
        },
      });

      decoder.configure({
        codec: cfg.codec,
        description: avcCBytes,
        hardwareAcceleration: "prefer-hardware",
        optimizeForLatency: true,
      });
      this.h264Decoder = decoder;
    } catch (err) {
      this._log("h264", `Configure failed: ${err?.message || err}`);
    }
  }

  _decodeH264Packet(buf) {
    if (!this.h264Decoder || this.h264Decoder.state !== "configured") return;
    if (buf.byteLength <= 9) return;
    const view = new DataView(buf);
    const flags = view.getUint8(0);
    const isKeyframe = (flags & 0x01) !== 0;
    const timestampUs = Number(view.getBigUint64(1, false));
    const data = new Uint8Array(buf, 9);

    if (this.h264WaitingKey) {
      if (!isKeyframe) return;
      this.h264WaitingKey = false;
    }

    // Prevent decoder queue lag if main thread pauses
    if (!isKeyframe && this.h264Decoder.decodeQueueSize > 3) {
      this.h264WaitingKey = true;
      if (this.h264Ws?.readyState === WebSocket.OPEN) {
        try {
          this.h264Ws.send(JSON.stringify({ type: "keyframe" }));
        } catch {}
      }
      return;
    }

    try {
      const chunk = new EncodedVideoChunk({
        type: isKeyframe ? "key" : "delta",
        timestamp: timestampUs,
        data,
      });
      this.h264Decoder.decode(chunk);
    } catch (err) {
      this.h264WaitingKey = true;
      this._log("h264", `Chunk error: ${err?.message || err}`);
    }
  }

  _closeWsH264() {
    clearTimeout(this.h264ReconnectTimer);
    this.h264ReconnectTimer = null;
    if (this.h264Ws) {
      try {
        this.h264Ws.onopen = null;
        this.h264Ws.onmessage = null;
        this.h264Ws.onclose = null;
        this.h264Ws.onerror = null;
        this.h264Ws.close();
      } catch {}
      this.h264Ws = null;
    }
    if (this.h264Decoder) {
      try {
        if (this.h264Decoder.state !== "closed") {
          this.h264Decoder.close();
        }
      } catch {}
      this.h264Decoder = null;
    }
    this.h264WaitingKey = true;
  }

  // ==========================================================================
  // REAL LIVE SIMDECK FRAME STREAM (Fallback if WebCodecs H.264 unavailable)
  // ==========================================================================
  _activateLiveFramesMode(reason) {
    this._stopCanvasLoop();
    this._setTransport("live-frames");
    if (reason) this._log("live", reason);
    this._startLiveFrameStream();
  }

  _liveFrameIntervalMs() {
    return this.captureWheel ? 110 : 520;
  }

  _startLiveFrameStream() {
    if (this.destroyed || !this.isForeground || this.transport !== "live-frames") return;
    clearTimeout(this.liveFrameTimer);
    this.liveFrameFpsTs = performance.now();
    this.liveFrameCount = 0;

    const initialDelay = this.captureWheel ? 0 : this._staggerOffsetMs;
    this.liveFrameTimer = setTimeout(() => this._pollLiveFrameLoop(), initialDelay);
  }

  _stopLiveFrameStream() {
    clearTimeout(this.liveFrameTimer);
    clearTimeout(this.liveFrameNudgeTimer);
    this.liveFrameTimer = null;
    this.liveFrameNudgeTimer = null;
  }

  _nudgeLiveFrame(immediate = false) {
    if (this.destroyed || !this.isForeground || this.transport !== "live-frames") return;
    clearTimeout(this.liveFrameNudgeTimer);
    if (immediate) {
      this._fetchAndDrawLiveFrame();
      return;
    }
    this.liveFrameNudgeTimer = setTimeout(() => {
      this._fetchAndDrawLiveFrame();
      setTimeout(() => {
        if (!this.destroyed && this.isForeground && this.transport === "live-frames") {
          this._fetchAndDrawLiveFrame();
        }
      }, 280);
    }, 80);
  }

  async _pollLiveFrameLoop() {
    if (this.destroyed || !this.isForeground || this.transport !== "live-frames") return;
    await this._fetchAndDrawLiveFrame();
    if (this.destroyed || !this.isForeground || this.transport !== "live-frames") return;
    this.liveFrameTimer = setTimeout(() => this._pollLiveFrameLoop(), this._liveFrameIntervalMs());
  }

  async _fetchAndDrawLiveFrame() {
    if (this.liveFrameInFlight || this.destroyed || !this.canvasEl) return;
    this.liveFrameInFlight = true;
    await acquireFrameFetchSlot(Boolean(this.captureWheel));
    const started = performance.now();
    try {
      if (this.destroyed || !this.isForeground || this.transport !== "live-frames" || !this.canvasEl) {
        return;
      }
      const apiKey = this.apiKeyProvider();
      const maxDim = this.captureWheel ? 780 : 340;
      const quality = this.captureWheel ? 78 : 66;
      const url = buildSimDeckUrl(
        `/api/v1/simulators/${encodeURIComponent(this.udid)}/frame.jpg?w=${maxDim}&q=${quality}&t=${Date.now()}`,
        apiKey
      );
      const resp = await fetch(url, {
        cache: "no-store",
        headers: buildAuthHeaders(apiKey),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const blob = await resp.blob();
      if (this.destroyed || this.transport !== "live-frames" || !this.canvasEl) return;

      const bitmap = await createImageBitmap(blob);
      try {
        const canvas = this.canvasEl;
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        }
        this.telemetry.width = bitmap.width;
        this.telemetry.height = bitmap.height;
        this.telemetry.rttMs = Math.max(1, Math.round(performance.now() - started));
        this.liveFrameError = null;
        this.liveFrameCount += 1;
        const elapsedSec = (performance.now() - this.liveFrameFpsTs) / 1000;
        if (elapsedSec >= 1.5) {
          this.telemetry.fps = Math.max(1, Math.round(this.liveFrameCount / elapsedSec));
          this.liveFrameCount = 0;
          this.liveFrameFpsTs = performance.now();
        }
        this._emitTelemetry();
      } finally {
        bitmap.close();
      }
    } catch (err) {
      this.liveFrameError = err?.message || String(err);
      this._drawLiveStatusPlaceholder(this.liveFrameError);
    } finally {
      releaseFrameFetchSlot();
      this.liveFrameInFlight = false;
    }
  }

  _drawLiveStatusPlaceholder(errorText) {
    const canvas = this.canvasEl;
    if (!canvas || this.liveFrameCount > 0) return;
    canvas.width = 393;
    canvas.height = 852;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#0b0f18";
    ctx.fillRect(0, 0, 393, 852);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 18px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(this.name || "Simulator", 196, 390);
    ctx.fillStyle = "#f59e0b";
    ctx.font = "500 13px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(`Live stream: ${errorText || "connecting..."}`, 196, 424);
  }

  // ==========================================================================
  // INTERACTIVE MOCK CANVAS RENDERER (iPhone 17 · iOS 27.0 — mock mode only)
  // ==========================================================================
  _setTransport(next) {
    this.transport = next;
    if (this.screenEl) {
      this.screenEl.classList.toggle("mode-webrtc", next === "webrtc");
      this.screenEl.classList.toggle("mode-canvas", next !== "webrtc");
    }
    this._emitStatus();
  }

  _activateCanvasMode(reason) {
    this._setTransport("canvas");
    this.telemetry.fps = this.streamConfig.fps;
    this.telemetry.width = 393;
    this.telemetry.height = 852;
    this._emitTelemetry();
    if (reason) this._log("canvas", reason);
    this._startCanvasLoop();
  }

  _startCanvasLoop() {
    if (this.rafId || this.destroyed) return;
    const tick = (now) => {
      if (this.destroyed || this.transport !== "canvas" || !this.isForeground) {
        this.rafId = null;
        return;
      }
      // Keep idle animation crisp while respecting CPU budget across 16 tiles
      const activeFx =
        this.ripples.length > 0 ||
        this.pointerActive ||
        now - this.wsAckFlashAt < 900 ||
        now - this.broadcastFlashAt < 1100;
      const interval = activeFx ? 33 : 500;
      if (now - this.lastRenderAt >= interval) {
        this.lastRenderAt = now;
        this._renderMockCanvas(now);
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _stopCanvasLoop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _renderCanvasNow() {
    if (this.destroyed || !this.canvasEl) return;
    this.lastRenderAt = performance.now();
    this._renderMockCanvas(this.lastRenderAt);
  }

  _applyOptimisticMockControl(msg) {
    const ms = this.simState.mockState;
    if (!ms) return;
    ms.actionCount = (ms.actionCount || 0) + 1;

    if (msg.type === "touch") {
      ms.lastTouch = { x: msg.x, y: msg.y, phase: msg.phase, ts: Date.now() };
    } else if (msg.type === "home") {
      ms.currentUrl = null;
      ms.currentApp = null;
    } else if (msg.type === "toggleAppearance") {
      ms.appearance = ms.appearance === "light" ? "dark" : "light";
    } else if (msg.type === "rotateLeft") {
      ms.orientation = ms.orientation === "portrait" ? "landscapeLeft" : "portrait";
    } else if (msg.type === "rotateRight") {
      ms.orientation = ms.orientation === "portrait" ? "landscapeRight" : "portrait";
    }
    if (this.transport === "canvas") {
      this._renderCanvasNow();
    }
  }

  _applyOptimisticRestAction(payload) {
    const ms = this.simState.mockState;
    if (!ms) return;
    ms.actionCount = (ms.actionCount || 0) + 1;

    if (payload.action === "openUrl" && payload.url) {
      ms.currentUrl = payload.url;
      ms.currentApp = "com.apple.mobilesafari";
      this.broadcastFlashAt = performance.now();
    } else if (payload.action === "launch" && payload.bundleId) {
      ms.currentApp = payload.bundleId;
      if (payload.bundleId !== "com.apple.mobilesafari") {
        ms.currentUrl = null;
      }
      this.broadcastFlashAt = performance.now();
    } else if (payload.action === "home") {
      ms.currentUrl = null;
      ms.currentApp = null;
    } else if (payload.action === "toggleAppearance") {
      ms.appearance = ms.appearance === "light" ? "dark" : "light";
    }
  }

  _isHomeScreen(ms) {
    if (!ms) return true;
    if (ms.currentUrl) return false;
    const app = (ms.currentApp || "").toLowerCase();
    return !app || app === "com.apple.springboard" || app === "springboard" || app === "home";
  }

  _handleMockCanvasTap(nx, ny) {
    const ms = this.simState.mockState;
    const isHome = this._isHomeScreen(ms);

    // Tapping bottom home indicator bar always returns Home
    if (ny > 0.92 && !isHome) {
      this.sendControl({ type: "home" });
      this.sendRestAction({ action: "home" }).catch(() => {});
      return;
    }

    if (isHome) {
      for (const box of this.iconHitboxes) {
        if (nx >= box.x0 && nx <= box.x1 && ny >= box.y0 && ny <= box.y1) {
          if (box.app.url) {
            this.sendRestAction({ action: "openUrl", url: box.app.url }).catch(() => {});
          } else {
            this.sendRestAction({ action: "launch", bundleId: box.app.bundleId }).catch(() => {});
          }
          return;
        }
      }
    } else {
      // Inside active app/browser: tapping top-left back area returns home
      if (ny > 0.08 && ny < 0.145 && nx < 0.24) {
        this.sendControl({ type: "home" });
        this.sendRestAction({ action: "home" }).catch(() => {});
      }
    }
  }

  _renderMockCanvas(now) {
    const canvas = this.canvasEl;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(160, Math.round(rect.width || 220));
    const cssH = Math.max(340, Math.round(rect.height || 476));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Coordinate system normalized to logical iPhone 17 width 393 x 852
    const W = 393;
    const H = 852;
    ctx.save();
    ctx.scale(targetW / W, targetH / H);

    const ms = this.simState.mockState || {};
    const isLight = ms.appearance === "light";
    const isHome = this._isHomeScreen(ms);

    // 1. Wallpaper / App Background
    this._drawWallpaper(ctx, W, H, isLight);

    // 2. Main Screen Content
    if (isHome) {
      this._drawHomeScreen(ctx, W, H, isLight, now);
    } else {
      this._drawActiveAppView(ctx, W, H, isLight, ms, now);
    }

    // 3. iOS 27 Status Bar + Dynamic Island
    this._drawStatusBarAndIsland(ctx, W, H, isLight, now);

    // 4. Home Indicator Bar
    ctx.fillStyle = isLight ? "rgba(15, 23, 42, 0.72)" : "rgba(255, 255, 255, 0.85)";
    roundRectPath(ctx, (W - 138) / 2, H - 22, 138, 5.5, 3);
    ctx.fill();

    // 5. Orientation badge if rotated
    if (ms.orientation && ms.orientation !== "portrait") {
      ctx.fillStyle = "rgba(9, 11, 16, 0.78)";
      roundRectPath(ctx, 18, H - 56, 128, 24, 12);
      ctx.fill();
      ctx.fillStyle = "#38bdf8";
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillText(`ROT: ${ms.orientation}`, 28, H - 40);
    }

    // 6. Live WS Ack Micro-Badge
    const ackAge = now - this.wsAckFlashAt;
    const ackLive = this.wsState === "open";
    const ackBright = ackAge < 700;
    ctx.save();
    ctx.fillStyle = ackBright
      ? "rgba(16, 185, 129, 0.28)"
      : isLight
        ? "rgba(15, 23, 42, 0.1)"
        : "rgba(9, 11, 16, 0.56)";
    roundRectPath(ctx, W - 110, H - 52, 92, 20, 10);
    ctx.fill();
    ctx.strokeStyle = ackBright ? "rgba(16, 185, 129, 0.8)" : "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(W - 97, H - 42, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = ackLive ? "#10b981" : "#f59e0b";
    ctx.fill();

    ctx.fillStyle = ackBright ? "#a7f3d0" : isLight ? "#1e293b" : "#cbd5e1";
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    const ackTxt = ackLive
      ? this.wsLastRttMs > 0
        ? `WS ${this.wsLastRttMs}ms`
        : "WS READY"
      : "LOCAL";
    ctx.fillText(ackTxt, W - 88, H - 38.5);
    ctx.restore();

    // 7. Broadcast Sync Shimmer Border
    const syncAge = now - this.broadcastFlashAt;
    if (syncAge < 900) {
      const alpha = Math.max(0, 1 - syncAge / 900);
      ctx.strokeStyle = `rgba(16, 185, 129, ${alpha * 0.9})`;
      ctx.lineWidth = 6;
      roundRectPath(ctx, 4, 4, W - 8, H - 8, 44);
      ctx.stroke();
    }

    // 8. Touch Ripples & Drag Trail
    this._drawTouchEffects(ctx, W, H, now);

    ctx.restore();
  }

  _drawWallpaper(ctx, W, H, isLight) {
    const grad = ctx.createLinearGradient(0, 0, W, H);
    if (isLight) {
      grad.addColorStop(0, "#e0f2fe");
      grad.addColorStop(0.45, "#f1f5f9");
      grad.addColorStop(0.8, "#e0e7ff");
      grad.addColorStop(1, "#ccfbf1");
    } else {
      grad.addColorStop(0, "#0b1224");
      grad.addColorStop(0.45, "#0d1629");
      grad.addColorStop(0.82, "#0a1d24");
      grad.addColorStop(1, "#090c14");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Soft iOS 27 aurora orbs
    const orb1 = ctx.createRadialGradient(W * 0.2, H * 0.24, 10, W * 0.2, H * 0.24, 220);
    orb1.addColorStop(0, isLight ? "rgba(56, 189, 248, 0.36)" : "rgba(56, 189, 248, 0.22)");
    orb1.addColorStop(1, "transparent");
    ctx.fillStyle = orb1;
    ctx.fillRect(0, 0, W, H);

    const orb2 = ctx.createRadialGradient(W * 0.85, H * 0.66, 10, W * 0.85, H * 0.66, 240);
    orb2.addColorStop(0, isLight ? "rgba(16, 185, 129, 0.28)" : "rgba(16, 185, 129, 0.20)");
    orb2.addColorStop(1, "transparent");
    ctx.fillStyle = orb2;
    ctx.fillRect(0, 0, W, H);
  }

  _drawStatusBarAndIsland(ctx, W, H, isLight, now) {
    const fg = isLight ? "#0f172a" : "#f8fafc";

    // Time (top left)
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    ctx.fillStyle = fg;
    ctx.font = "700 16px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`${hh}:${mm}`, 28, 39);

    // Dynamic Island Pill
    const islandW = 122;
    const islandH = 34;
    const islandX = (W - islandW) / 2;
    const islandY = 14;
    ctx.fillStyle = "#000000";
    roundRectPath(ctx, islandX, islandY, islandW, islandH, 17);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.1)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // Camera lens dot inside island
    ctx.beginPath();
    ctx.arc(islandX + islandW - 20, islandY + islandH / 2, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = "#111827";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(islandX + islandW - 21.5, islandY + islandH / 2 - 1.5, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = "#38bdf8";
    ctx.fill();

    // Live activity indicator inside Dynamic Island (leased / synced pulse)
    const isLeased = Boolean(this.simState.session);
    const pulseDotColor = now - this.wsAckFlashAt < 800
      ? "#10b981"
      : isLeased
        ? "#38bdf8"
        : "#10b981";
    ctx.beginPath();
    ctx.arc(islandX + 18, islandY + islandH / 2, 4, 0, Math.PI * 2);
    ctx.fillStyle = pulseDotColor;
    ctx.fill();

    // Right status icons: Signal bars + 5G + Battery
    const barX = W - 104;
    for (let i = 0; i < 4; i++) {
      const bh = 4 + i * 2.5;
      ctx.fillStyle = fg;
      roundRectPath(ctx, barX + i * 4.5, 39 - bh, 3, bh, 1);
      ctx.fill();
    }

    ctx.fillStyle = fg;
    ctx.font = "700 12px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText("5G", W - 82, 38);

    // Battery outline + emerald charge
    const batX = W - 54;
    const batY = 27;
    ctx.strokeStyle = isLight ? "rgba(15,23,42,0.5)" : "rgba(255,255,255,0.5)";
    ctx.lineWidth = 1.5;
    roundRectPath(ctx, batX, batY, 26, 13, 3.5);
    ctx.stroke();
    ctx.fillStyle = "#10b981";
    roundRectPath(ctx, batX + 2.5, batY + 2.5, 19, 8, 1.8);
    ctx.fill();
    ctx.fillStyle = isLight ? "rgba(15,23,42,0.5)" : "rgba(255,255,255,0.5)";
    roundRectPath(ctx, batX + 27.5, batY + 4, 2, 5, 1);
    ctx.fill();
  }

  _drawHomeScreen(ctx, W, H, isLight, now) {
    // 1. SimGrid Apple Silicon Telemetry Widget (top card)
    const wx = 26;
    const wy = 78;
    const ww = W - 52;
    const wh = 152;

    ctx.fillStyle = isLight ? "rgba(255, 255, 255, 0.72)" : "rgba(17, 21, 32, 0.76)";
    roundRectPath(ctx, wx, wy, ww, wh, 26);
    ctx.fill();
    ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.1)" : "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    const session = this.simState.session;
    ctx.fillStyle = session ? "#38bdf8" : "#10b981";
    ctx.font = "700 11.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillText("SIMGRID · iOS 27.0", wx + 18, wy + 28);

    // Status pill inside widget
    const badgeText = session ? `LEASED · ${session.owner.toUpperCase()}` : "READY · IDLE";
    const badgeW = Math.min(148, badgeText.length * 7.2 + 18);
    ctx.fillStyle = session ? "rgba(56, 189, 248, 0.18)" : "rgba(16, 185, 129, 0.18)";
    roundRectPath(ctx, wx + ww - badgeW - 14, wy + 13, badgeW, 22, 11);
    ctx.fill();
    ctx.fillStyle = session ? "#38bdf8" : "#10b981";
    ctx.font = "700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.fillText(badgeText, wx + ww - badgeW / 2 - 14, wy + 27.5);

    ctx.textAlign = "left";
    ctx.fillStyle = isLight ? "#0f172a" : "#f8fafc";
    ctx.font = "700 24px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(this.name, wx + 18, wy + 68);

    ctx.fillStyle = isLight ? "#475569" : "#94a3b8";
    ctx.font = "500 13px ui-monospace, SFMono-Regular, Menlo, monospace";
    const ram = this.simState.memoryMb || 580;
    const procs = this.simState.processCount || 67;
    ctx.fillText(`${ram} MB RAM · ${procs} procs · iPhone 17`, wx + 18, wy + 94);

    // Subtle live sparkline bar inside widget
    const bars = 20;
    const barGap = 4;
    const barTotalW = ww - 36;
    const barW = (barTotalW - (bars - 1) * barGap) / bars;
    for (let i = 0; i < bars; i++) {
      const seed = (this.udid.charCodeAt(i % this.udid.length) + i * 17) % 100;
      const wave = Math.sin(now / 1200 + i * 0.5) * 4;
      const bh = Math.max(6, Math.min(28, 8 + (seed / 100) * 18 + wave));
      ctx.fillStyle = i >= bars - 4
        ? (session ? "#38bdf8" : "#10b981")
        : isLight
          ? "rgba(15, 23, 42, 0.16)"
          : "rgba(255, 255, 255, 0.16)";
      roundRectPath(ctx, wx + 18 + i * (barW + barGap), wy + wh - 16 - bh, barW, bh, 2.5);
      ctx.fill();
    }

    // 2. Interactive 3x2 App Grid
    this.iconHitboxes = [];
    const cols = 3;
    const iconSize = 72;
    const colGap = 42;
    const rowGap = 46;
    const gridW = cols * iconSize + (cols - 1) * colGap;
    const startX = (W - gridW) / 2;
    const startY = 272;

    MOCK_APPS.forEach((app, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = startX + col * (iconSize + colGap);
      const y = startY + row * (iconSize + rowGap);

      this.iconHitboxes.push({
        app,
        x0: x / W,
        y0: y / H,
        x1: (x + iconSize) / W,
        y1: (y + iconSize + 22) / H,
      });

      // Squircle icon
      const ig = ctx.createLinearGradient(x, y, x + iconSize, y + iconSize);
      ig.addColorStop(0, app.bg[0]);
      ig.addColorStop(1, app.bg[1]);
      ctx.fillStyle = ig;
      roundRectPath(ctx, x, y, iconSize, iconSize, 18);
      ctx.fill();

      // Subtle glossy top highlight
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      this._drawAppGlyph(ctx, app.glyph, x + iconSize / 2, y + iconSize / 2);

      // App label
      ctx.fillStyle = isLight ? "#0f172a" : "#f1f5f9";
      ctx.font = "600 12.5px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(app.name, x + iconSize / 2, y + iconSize + 19);
    });

    // 3. Interactive Hint Pill
    ctx.fillStyle = isLight ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.07)";
    roundRectPath(ctx, 56, 560, W - 112, 34, 17);
    ctx.fill();
    ctx.fillStyle = isLight ? "#334155" : "#94a3b8";
    ctx.font = "500 12px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Tap any app or click Fleet Broadcast", W / 2, 581.5);

    // 4. Frosted Glass Dock
    const dockW = W - 44;
    const dockH = 92;
    const dockX = 22;
    const dockY = H - 146;
    ctx.fillStyle = isLight ? "rgba(255, 255, 255, 0.58)" : "rgba(255, 255, 255, 0.11)";
    roundRectPath(ctx, dockX, dockY, dockW, dockH, 30);
    ctx.fill();
    ctx.strokeStyle = isLight ? "rgba(255, 255, 255, 0.8)" : "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1;
    ctx.stroke();

    const dockApps = [MOCK_APPS[0], MOCK_APPS[1], MOCK_APPS[2], MOCK_APPS[3]];
    const dSize = 58;
    const dGap = (dockW - 36 - dockApps.length * dSize) / (dockApps.length - 1);
    dockApps.forEach((app, i) => {
      const dx = dockX + 18 + i * (dSize + dGap);
      const dy = dockY + (dockH - dSize) / 2;
      const ig = ctx.createLinearGradient(dx, dy, dx + dSize, dy + dSize);
      ig.addColorStop(0, app.bg[0]);
      ig.addColorStop(1, app.bg[1]);
      ctx.fillStyle = ig;
      roundRectPath(ctx, dx, dy, dSize, dSize, 15);
      ctx.fill();
      this._drawAppGlyph(ctx, app.glyph, dx + dSize / 2, dy + dSize / 2, 0.8);

      this.iconHitboxes.push({
        app,
        x0: dx / W,
        y0: dy / H,
        x1: (dx + dSize) / W,
        y1: (dy + dSize) / H,
      });
    });
  }

  _drawAppGlyph(ctx, glyph, cx, cy, scale = 1) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.strokeStyle = "#ffffff";
    ctx.fillStyle = "#ffffff";
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    if (glyph === "compass") {
      ctx.beginPath();
      ctx.arc(0, 0, 17, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.lineTo(5, 0);
      ctx.lineTo(0, 11);
      ctx.lineTo(-5, 0);
      ctx.closePath();
      ctx.fill();
    } else if (glyph === "spark") {
      ctx.beginPath();
      ctx.moveTo(2, -16);
      ctx.lineTo(-10, 2);
      ctx.lineTo(0, 2);
      ctx.lineTo(-2, 16);
      ctx.lineTo(10, -2);
      ctx.lineTo(0, -2);
      ctx.closePath();
      ctx.fill();
    } else if (glyph === "code") {
      ctx.beginPath();
      ctx.moveTo(-8, -8);
      ctx.lineTo(-16, 0);
      ctx.lineTo(-8, 8);
      ctx.moveTo(8, -8);
      ctx.lineTo(16, 0);
      ctx.lineTo(8, 8);
      ctx.moveTo(3, -11);
      ctx.lineTo(-3, 11);
      ctx.stroke();
    } else if (glyph === "blocks") {
      roundRectPath(ctx, -14, -14, 12, 12, 3);
      ctx.fill();
      roundRectPath(ctx, 2, -6, 12, 12, 3);
      ctx.fill();
      roundRectPath(ctx, -14, 2, 12, 12, 3);
      ctx.fill();
    } else if (glyph === "gear") {
      ctx.beginPath();
      ctx.arc(0, 0, 7, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 11, Math.sin(a) * 11);
        ctx.lineTo(Math.cos(a) * 16, Math.sin(a) * 16);
        ctx.stroke();
      }
    } else if (glyph === "notes") {
      roundRectPath(ctx, -13, -15, 26, 30, 5);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-7, -5);
      ctx.lineTo(7, -5);
      ctx.moveTo(-7, 2);
      ctx.lineTo(7, 2);
      ctx.moveTo(-7, 9);
      ctx.lineTo(3, 9);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawActiveAppView(ctx, W, H, isLight, ms, now) {
    const urlStr = ms.currentUrl || "";
    const appStr = ms.currentApp || "";
    let host = appStr || "App Preview";
    let accent = "#38bdf8";
    let brandTitle = "iOS App Runtime";
    let subtitle = "Live Interactive Simulator Session";

    if (urlStr) {
      try {
        host = new URL(urlStr).hostname.replace(/^www\./, "");
      } catch {
        host = urlStr;
      }
    }

    if (host.includes("rork") || appStr.includes("rork")) {
      accent = "#10b981";
      brandTitle = "Rork Mobile Preview";
      subtitle = "React Native + Expo Live Hot Reload";
    } else if (host.includes("vibecode") || appStr.includes("vibecode")) {
      accent = "#a78bfa";
      brandTitle = "Vibecode iOS Runtime";
      subtitle = "Instant Agentic App Preview Sandbox";
    } else if (host.includes("replit") || appStr.includes("replit")) {
      accent = "#f59e0b";
      brandTitle = "Replit Mobile Container";
      subtitle = "Cloud Workspace -> Native iOS Preview";
    } else if (appStr.includes("Preferences")) {
      accent = "#94a3b8";
      brandTitle = "Settings · iOS 27.0";
      subtitle = "Developer · SimGrid Managed Device";
    } else if (appStr.includes("mobilenotes")) {
      accent = "#fbbf24";
      brandTitle = "Notes";
      subtitle = "Keyboard & Touch Input Sandbox";
    }

    // Solid App Surface
    ctx.fillStyle = isLight ? "#f8fafc" : "#0b0f19";
    ctx.fillRect(0, 0, W, H);

    // Top Navigation / URL Bar
    ctx.fillStyle = isLight ? "rgba(255,255,255,0.92)" : "rgba(17,21,32,0.95)";
    ctx.fillRect(0, 0, W, 118);
    ctx.fillStyle = isLight ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.08)";
    ctx.fillRect(0, 118, W, 1);

    // Back / Home button
    ctx.fillStyle = accent;
    ctx.font = "600 13px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("‹ Home", 18, 94);

    // URL / App Pill
    ctx.fillStyle = isLight ? "#e2e8f0" : "#161c2b";
    roundRectPath(ctx, 84, 72, W - 104, 34, 17);
    ctx.fill();
    ctx.fillStyle = isLight ? "#0f172a" : "#e2e8f0";
    ctx.font = "600 12.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    const displayHost = host.length > 26 ? `${host.slice(0, 24)}…` : host;
    ctx.fillText(`🔒 ${displayHost}`, 84 + (W - 104) / 2, 93.5);

    // Hero Preview Card
    const cardX = 22;
    const cardY = 142;
    const cardW = W - 44;
    const cardH = 198;

    const cg = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    cg.addColorStop(0, isLight ? "#ffffff" : "#131929");
    cg.addColorStop(1, isLight ? "#f1f5f9" : "#0e1320");
    ctx.fillStyle = cg;
    roundRectPath(ctx, cardX, cardY, cardW, cardH, 24);
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Live badge
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(cardX + 24, cardY + 28, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillText(`LIVE ON ${this.name.toUpperCase()}`, cardX + 36, cardY + 32);

    ctx.fillStyle = isLight ? "#0f172a" : "#ffffff";
    ctx.font = "700 23px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(brandTitle, cardX + 20, cardY + 72);

    ctx.fillStyle = isLight ? "#475569" : "#94a3b8";
    ctx.font = "500 13.5px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.fillText(subtitle, cardX + 20, cardY + 98);

    if (urlStr) {
      ctx.fillStyle = isLight ? "#e2e8f0" : "rgba(255,255,255,0.06)";
      roundRectPath(ctx, cardX + 20, cardY + 118, cardW - 40, 32, 10);
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.font = "600 11.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      const clippedUrl = urlStr.length > 36 ? `${urlStr.slice(0, 34)}…` : urlStr;
      ctx.fillText(clippedUrl, cardX + 32, cardY + 138);
    }

    // Interactive Preview Metric Chips inside App
    const chipY = cardY + 162;
    ctx.fillStyle = isLight ? "#334155" : "#cbd5e1";
    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    const acts = ms.actionCount || 0;
    ctx.fillText(`ACTIONS: ${acts}   ·   MEM: ${this.simState.memoryMb || 580} MB`, cardX + 20, chipY + 14);

    // Interactive Mock UI Cards below Hero
    const listY = 362;
    const rows = [
      {
        title: "Interactive Touch & Scroll",
        desc: ms.lastTouch
          ? `Last touch (${ms.lastTouch.x.toFixed(2)}, ${ms.lastTouch.y.toFixed(2)})`
          : "Tap or drag anywhere on screen",
        tag: "ACTIVE",
      },
      {
        title: "Keyboard Input Buffer",
        desc: this.lastTypedText
          ? `Typed: "${this.lastTypedText.slice(0, 26)}"`
          : "Use Focus Inspector to type text",
        tag: "IME",
      },
      {
        title: "Multi-Tenant Isolation",
        desc: this.simState.session
          ? `Owner: ${this.simState.session.owner} · Session Active`
          : "Unleased · Ready for API acquire",
        tag: this.simState.session ? "LEASED" : "POOL",
      },
    ];

    rows.forEach((row, i) => {
      const ry = listY + i * 94;
      ctx.fillStyle = isLight ? "#ffffff" : "#111623";
      roundRectPath(ctx, 22, ry, W - 44, 78, 18);
      ctx.fill();
      ctx.strokeStyle = isLight ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.08)";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = isLight ? "#0f172a" : "#f1f5f9";
      ctx.font = "600 14.5px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(row.title, 38, ry + 32);

      ctx.fillStyle = isLight ? "#475569" : "#94a3b8";
      ctx.font = "500 12px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(row.desc, 38, ry + 56);

      ctx.fillStyle = isLight ? "rgba(15,23,42,0.07)" : "rgba(255,255,255,0.07)";
      roundRectPath(ctx, W - 96, ry + 20, 62, 24, 12);
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.fillText(row.tag, W - 65, ry + 35.5);
    });

    // Bottom Browser Toolbar
    ctx.fillStyle = isLight ? "rgba(255,255,255,0.9)" : "rgba(17,21,32,0.9)";
    ctx.fillRect(0, H - 78, W, 78);
    ctx.fillStyle = isLight ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.08)";
    ctx.fillRect(0, H - 78, W, 1);

    ctx.fillStyle = isLight ? "#64748b" : "#94a3b8";
    ctx.font = "600 12px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Tap bottom bar to return Home", W / 2, H - 44);
  }

  _drawTouchEffects(ctx, W, H, now) {
    // Drag trail
    if (this.dragTrail.length > 1) {
      ctx.save();
      ctx.beginPath();
      this.dragTrail.forEach((pt, idx) => {
        const px = pt.x * W;
        const py = pt.y * H;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = "rgba(56, 189, 248, 0.75)";
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.restore();
    }

    // Expanding touch ripples
    const keep = [];
    for (const r of this.ripples) {
      const age = now - r.start;
      const dur = 480;
      if (age >= dur) continue;
      keep.push(r);
      const t = age / dur;
      const ease = 1 - Math.pow(1 - t, 3);
      const px = r.x * W;
      const py = r.y * H;
      const radius = 10 + ease * 42;
      const alpha = 1 - t;

      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(56, 189, 248, ${alpha * 0.95})`;
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(px, py, radius * 0.45, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(16, 185, 129, ${alpha * 0.45})`;
      ctx.fill();

      // Coordinate micro-readout
      ctx.fillStyle = `rgba(241, 245, 249, ${alpha * 0.9})`;
      ctx.font = "600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.fillText(`(${r.x.toFixed(2)}, ${r.y.toFixed(2)})`, px, py - radius - 6);
      ctx.restore();
    }
    this.ripples = keep;
  }

  // ==========================================================================
  // CALLBACK HELPERS
  // ==========================================================================
  _emitStatus() {
    this.onStatusChange({
      udid: this.udid,
      transport: this.transport,
      foreground: this.isForeground,
      rtcState: this.rtcState,
      wsState: this.wsState,
      dcState: this.dcState,
    });
  }

  _emitTelemetry() {
    this.onTelemetry({
      udid: this.udid,
      ...this.telemetry,
    });
  }

  _log(kind, message) {
    this.onEvent({
      ts: new Date().toLocaleTimeString([], { hour12: false }),
      kind,
      message,
    });
  }
}

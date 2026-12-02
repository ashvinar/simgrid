import { execFileSync } from "node:child_process";
import { ConcurrencyGate } from "./concurrency-gate.mjs";

export const SIMDECK_URL = process.env.SIMDECK_URL || "http://127.0.0.1:4310";

export const SIMDECK_ACTION_TAGS = Object.freeze([
  "tap",
  "doubleTap",
  "longPress",
  "swipe",
  "drag",
  "pinch",
  "type",
  "key",
  "keyCombo",
  "button",
  "home",
  "lock",
  "volumeUp",
  "volumeDown",
  "appSwitcher",
  "dismissKeyboard",
  "toggleSoftwareKeyboard",
  "rotateLeft",
  "rotateRight",
  "toggleAppearance",
  "openUrl",
  "launch",
  "terminate",
  "install",
  "uninstall",
  "clearKeychain",
  "setLocation",
  "statusBar",
  "pushNotification",
  "screenshot",
  "accessibilityTree",
  "query",
  "assert",
  "waitFor",
  "sleep",
  "batch",
  "clipboard",
  "shake",
  "biometric",
]);

export const SIMDECK_CONTROL_TYPES = Object.freeze([
  "touch",
  "edgeTouch",
  "multiTouch",
  "key",
  "button",
  "crown",
  "scroll",
  "dismissKeyboard",
  "toggleSoftwareKeyboard",
  "home",
  "appSwitcher",
  "rotateLeft",
  "rotateRight",
  "toggleAppearance",
  "streamControl",
  "streamQuality",
]);

const CONTROL_TYPE_SET = new Set(SIMDECK_CONTROL_TYPES);

const VALID_TOUCH_PHASES = new Set([
  "began",
  "moved",
  "ended",
  "cancelled",
  "canceled",
  "down",
  "move",
  "up",
  "tap",
]);

const VALID_EDGES = new Set(["top", "bottom", "left", "right"]);

const VALID_BUTTONS = new Set([
  "home",
  "lock",
  "side",
  "power",
  "volumeUp",
  "volumeDown",
  "siri",
  "applePay",
  "action",
  "camera",
]);

const VALID_STREAM_ACTIONS = new Set([
  "start",
  "stop",
  "pause",
  "resume",
  "requestKeyframe",
  "keyframe",
]);

function isFiniteNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Validates a SimDeck v0.2.1 WebSocket ControlMessage union payload.
 * Returns { valid: true, message } or { valid: false, error }.
 */
export function validateControlMessage(msg) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return { valid: false, error: "ControlMessage must be a JSON object" };
  }

  const { type } = msg;
  if (typeof type !== "string" || !CONTROL_TYPE_SET.has(type)) {
    return {
      valid: false,
      error: `Invalid ControlMessage type "${String(type)}". Expected one of: ${SIMDECK_CONTROL_TYPES.join(", ")}`,
    };
  }

  switch (type) {
    case "touch": {
      if (!isFiniteNum(msg.x) || !isFiniteNum(msg.y)) {
        return { valid: false, error: "touch message requires finite numeric x and y" };
      }
      if (msg.phase !== undefined && (typeof msg.phase !== "string" || !VALID_TOUCH_PHASES.has(msg.phase))) {
        return { valid: false, error: `Invalid touch phase "${String(msg.phase)}"` };
      }
      return { valid: true, message: msg };
    }

    case "edgeTouch": {
      const hasCoords = isFiniteNum(msg.x) && isFiniteNum(msg.y);
      const hasEdge = typeof msg.edge === "string" && VALID_EDGES.has(msg.edge);
      if (!hasCoords && !hasEdge) {
        return { valid: false, error: "edgeTouch requires edge (top|bottom|left|right) or finite x, y" };
      }
      if (msg.edge !== undefined && !hasEdge) {
        return { valid: false, error: `Invalid edgeTouch edge "${String(msg.edge)}"` };
      }
      if (msg.phase !== undefined && (typeof msg.phase !== "string" || !VALID_TOUCH_PHASES.has(msg.phase))) {
        return { valid: false, error: `Invalid edgeTouch phase "${String(msg.phase)}"` };
      }
      return { valid: true, message: msg };
    }

    case "multiTouch": {
      const points = Array.isArray(msg.touches) ? msg.touches : Array.isArray(msg.points) ? msg.points : null;
      if (!points || points.length === 0) {
        return { valid: false, error: "multiTouch requires a non-empty touches/points array" };
      }
      for (let i = 0; i < points.length; i += 1) {
        const pt = points[i];
        if (!pt || typeof pt !== "object" || !isFiniteNum(pt.x) || !isFiniteNum(pt.y)) {
          return { valid: false, error: `multiTouch point[${i}] requires finite numeric x and y` };
        }
      }
      return { valid: true, message: msg };
    }

    case "key": {
      const hasKey =
        (typeof msg.key === "string" && msg.key.length > 0) ||
        (typeof msg.text === "string" && msg.text.length > 0) ||
        isFiniteNum(msg.keyCode) ||
        isFiniteNum(msg.hidCode);
      if (!hasKey) {
        return { valid: false, error: "key message requires key, text, keyCode, or hidCode" };
      }
      return { valid: true, message: msg };
    }

    case "button": {
      if (typeof msg.button !== "string" || !VALID_BUTTONS.has(msg.button)) {
        return {
          valid: false,
          error: `button message requires valid button (${Array.from(VALID_BUTTONS).join(", ")})`,
        };
      }
      return { valid: true, message: msg };
    }

    case "crown": {
      if (!isFiniteNum(msg.delta)) {
        return { valid: false, error: "crown message requires finite numeric delta" };
      }
      return { valid: true, message: msg };
    }

    case "scroll": {
      const hasDelta =
        isFiniteNum(msg.deltaX) ||
        isFiniteNum(msg.deltaY) ||
        isFiniteNum(msg.dx) ||
        isFiniteNum(msg.dy);
      if (!hasDelta) {
        return { valid: false, error: "scroll message requires finite deltaX/deltaY (or dx/dy)" };
      }
      return { valid: true, message: msg };
    }

    case "streamControl": {
      const hasAction = typeof msg.action === "string" && VALID_STREAM_ACTIONS.has(msg.action);
      const hasPaused = typeof msg.paused === "boolean";
      const hasFps = isFiniteNum(msg.fps) && msg.fps > 0;
      if (!hasAction && !hasPaused && !hasFps) {
        return {
          valid: false,
          error: "streamControl requires action (start|stop|pause|resume|requestKeyframe), paused boolean, or positive fps",
        };
      }
      return { valid: true, message: msg };
    }

    case "streamQuality": {
      const hasAnyField =
        (isFiniteNum(msg.fps) && msg.fps > 0) ||
        (isFiniteNum(msg.bitrate) && msg.bitrate > 0) ||
        (isFiniteNum(msg.maxBitrate) && msg.maxBitrate > 0) ||
        (isFiniteNum(msg.scale) && msg.scale > 0 && msg.scale <= 2) ||
        (isFiniteNum(msg.quality) && msg.quality >= 0 && msg.quality <= 100) ||
        typeof msg.preset === "string" ||
        typeof msg.codec === "string" ||
        (isFiniteNum(msg.width) && msg.width > 0) ||
        (isFiniteNum(msg.height) && msg.height > 0);
      if (!hasAnyField) {
        return {
          valid: false,
          error: "streamQuality requires at least one valid quality parameter (fps, bitrate, maxBitrate, scale, quality, preset, codec, width, height)",
        };
      }
      return { valid: true, message: msg };
    }

    case "dismissKeyboard":
    case "toggleSoftwareKeyboard":
    case "home":
    case "appSwitcher":
    case "rotateLeft":
    case "rotateRight":
    case "toggleAppearance":
      return { valid: true, message: msg };

    default:
      return { valid: false, error: `Unsupported ControlMessage type "${type}"` };
  }
}

export class SimDeckError extends Error {
  constructor(message, { statusCode = 502, code = "SIMDECK_ERROR", details = null, url = null } = {}) {
    super(message);
    this.name = "SimDeckError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.url = url;
  }
}

/**
 * Attempts to parse SimDeck URL & token from `simdeck service status`.
 * Gracefully returns { url: null, token: null } if simdeck CLI is absent or fails.
 */
export function discoverSimDeckConfig({ timeoutMs = 1500 } = {}) {
  try {
    const raw = execFileSync("simdeck", ["service", "status"], {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return parseSimDeckStatusOutput(raw);
  } catch {
    return { url: null, token: null };
  }
}

export function parseSimDeckStatusOutput(raw) {
  if (!raw || typeof raw !== "string") {
    return { url: null, token: null };
  }

  const trimmed = raw.trim();
  // Try JSON output first
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const url = parsed.url || parsed.baseUrl || parsed.endpoint || null;
      const token = parsed.token || parsed.simdeckToken || parsed.authToken || null;
      return {
        url: typeof url === "string" ? url.replace(/\/+$/, "") : null,
        token: typeof token === "string" && token.length > 0 ? token : null,
      };
    } catch {
      // Fall through to text parsing
    }
  }

  let url = null;
  let token = null;

  const urlMatch =
    trimmed.match(/(?:SIMDECK_URL|url|endpoint|listening(?:\s+on)?)\s*[:=]\s*(https?:\/\/[^\s"'`]+)/i) ||
    trimmed.match(/(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|[0-9.]+):\d+(?:\/[^\s"'`]*)?)/i);
  if (urlMatch) {
    url = urlMatch[1].replace(/[.,;]+$/, "").replace(/\/+$/, "");
  }

  const tokenMatch = trimmed.match(
    /(?:SIMDECK_TOKEN|X-SimDeck-Token|auth[_\s-]*token|token)\s*[:=]\s*["']?([A-Za-z0-9._~+/=-]{8,})["']?/i
  );
  if (tokenMatch) {
    token = tokenMatch[1].trim();
  }

  return { url, token };
}

/**
 * Converts an HTTP(S) SimDeck base URL into the WS(S) control endpoint for a simulator.
 */
export function buildControlSocketUrl(baseUrl, udid, token = null) {
  const normalized = (baseUrl || SIMDECK_URL).replace(/\/+$/, "");
  const parsed = new URL(normalized);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}/api/simulators/${encodeURIComponent(udid)}/control`;
  if (token) {
    parsed.searchParams.set("simdeckToken", token);
  }
  return parsed.toString();
}

// SimDeck 0.2.1 takes native accessibility snapshots one at a time (~0.4s each on ashvin-mac) and
// gives up on a request 8s after receiving it. Sixteen at once therefore queue inside SimDeck
// (p50 4.1s, p95 6.7s) and, on a busy host, the late ones come back as empty trees. Holding the
// queue here instead costs no throughput (all 16 still take ~7s) but each admitted request answers
// in under a second (p50 0.85s at 2, 0.43s at 1) and stays far away from SimDeck's timeout.
const ACCESSIBILITY_CONCURRENCY = 2;

/**
 * Adapts a SimGrid action payload to SimDeck 0.2.1's schema. SimGrid's API documents swipes as
 * fromX/fromY -> toX/toY (normalized 0..1); SimDeck rejects those with HTTP 400 and requires
 * startX/startY/endX/endY. Fields already in SimDeck's form win.
 */
export function toSimDeckActionPayload(payload) {
  if (!payload || (payload.action ?? payload.type) !== "swipe") return payload;
  const { fromX, fromY, toX, toY, ...rest } = payload;
  return {
    ...rest,
    startX: rest.startX ?? fromX,
    startY: rest.startY ?? fromY,
    endX: rest.endX ?? toX,
    endY: rest.endY ?? toY,
  };
}

export class SimDeckClient {
  constructor(options = {}) {
    const autoDiscover = options.autoDiscover ?? (options.mode === "live");
    let discovered = { url: null, token: null };
    if (autoDiscover && (!options.token && !process.env.SIMDECK_TOKEN)) {
      discovered = discoverSimDeckConfig();
    }

    const resolvedUrl =
      options.baseUrl ||
      options.url ||
      process.env.SIMDECK_URL ||
      discovered.url ||
      SIMDECK_URL;

    this.baseUrl = resolvedUrl.replace(/\/+$/, "");
    this.token =
      options.token !== undefined
        ? options.token || null
        : process.env.SIMDECK_TOKEN || discovered.token || null;
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.accessibilityGate = new ConcurrencyGate(ACCESSIBILITY_CONCURRENCY);
  }

  /**
   * Refreshes token/url from `simdeck service status` if token is not yet configured.
   */
  discoverFromCli() {
    const discovered = discoverSimDeckConfig();
    if (!this.token && discovered.token) {
      this.token = discovered.token;
    }
    if (!process.env.SIMDECK_URL && discovered.url) {
      this.baseUrl = discovered.url.replace(/\/+$/, "");
    }
    return { baseUrl: this.baseUrl, hasToken: Boolean(this.token) };
  }

  authHeaders(extra = {}) {
    const headers = { ...extra };
    if (!headers["Origin"] && !headers["origin"]) {
      headers["Origin"] = this.baseUrl;
    }
    if (this.token) {
      headers["X-SimDeck-Token"] = this.token;
      headers["Authorization"] = `Bearer ${this.token}`;
    }
    return headers;
  }

  resolveUrl(path, queryParams = null) {
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    const url = new URL(`${this.baseUrl}${cleanPath}`);
    if (queryParams && typeof queryParams === "object") {
      for (const [key, value] of Object.entries(queryParams)) {
        if (value !== undefined && value !== null && value !== "") {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url.toString();
  }

  controlSocketUrl(udid) {
    return buildControlSocketUrl(this.baseUrl, udid, this.token);
  }

  async _request(path, { method = "GET", query = null, body = undefined, headers = {}, responseType = "json", timeoutMs = this.timeoutMs } = {}) {
    const url = this.resolveUrl(path, query);
    const reqHeaders = this.authHeaders(headers);

    let reqBody = body;
    if (body !== undefined && body !== null && !(body instanceof Uint8Array) && !Buffer.isBuffer(body) && typeof body !== "string") {
      reqBody = JSON.stringify(body);
      if (!reqHeaders["Content-Type"] && !reqHeaders["content-type"]) {
        reqHeaders["Content-Type"] = "application/json";
      }
    }

    let response;
    try {
      response = await fetch(url, {
        method,
        headers: reqHeaders,
        body: reqBody,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      throw new SimDeckError(
        isTimeout
          ? `SimDeck request timed out after ${timeoutMs}ms (${method} ${path})`
          : `Failed to connect to SimDeck at ${this.baseUrl}: ${err?.message || String(err)}`,
        {
          statusCode: isTimeout ? 504 : 502,
          code: isTimeout ? "SIMDECK_TIMEOUT" : "SIMDECK_UNREACHABLE",
          details: err?.message || String(err),
          url,
        }
      );
    }

    if (!response.ok) {
      let details = null;
      let errMsg = `SimDeck returned HTTP ${response.status} for ${method} ${path}`;
      const ct = response.headers.get("content-type") || "";
      try {
        if (ct.includes("application/json")) {
          details = await response.json();
          errMsg = details?.error?.message || details?.message || errMsg;
        } else {
          const text = await response.text();
          if (text) {
            details = text.slice(0, 1000);
            errMsg = `${errMsg}: ${text.slice(0, 200)}`;
          }
        }
      } catch {
        // Ignore parse failure on error body
      }
      throw new SimDeckError(errMsg, {
        statusCode: response.status,
        code: details?.error?.code || "SIMDECK_HTTP_ERROR",
        details,
        url,
      });
    }

    if (responseType === "buffer") {
      const arrBuf = await response.arrayBuffer();
      return Buffer.from(arrBuf);
    }

    if (responseType === "text") {
      return response.text();
    }

    if (response.status === 204) {
      return { ok: true };
    }

    const ct = response.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      return response.json();
    }
    const text = await response.text();
    if (!text) return { ok: true };
    try {
      return JSON.parse(text);
    } catch {
      return { ok: true, raw: text };
    }
  }

  async getHealth({ timeoutMs = 2500 } = {}) {
    return this._request("/api/health", { method: "GET", timeoutMs });
  }

  async getMetrics({ timeoutMs = 4000 } = {}) {
    return this._request("/api/metrics", { method: "GET", timeoutMs });
  }

  async listSimulators() {
    return this._request("/api/simulators", { method: "GET" });
  }

  async getSimulatorState(udid) {
    return this._request(`/api/simulators/${encodeURIComponent(udid)}/state`, { method: "GET" });
  }

  async bootSimulator(udid) {
    return this._request(`/api/simulators/${encodeURIComponent(udid)}/boot`, {
      method: "POST",
      body: {},
      timeoutMs: 60000,
    });
  }

  async shutdownSimulator(udid) {
    return this._request(`/api/simulators/${encodeURIComponent(udid)}/shutdown`, {
      method: "POST",
      body: {},
      timeoutMs: 30000,
    });
  }

  async postAction(udid, actionPayload) {
    return this._request(`/api/simulators/${encodeURIComponent(udid)}/action`, {
      method: "POST",
      body: toSimDeckActionPayload(actionPayload),
    });
  }

  async getScreenshot(udid, { bezel } = {}) {
    const query = bezel !== undefined ? { bezel: Boolean(bezel) } : null;
    return this._request(`/api/simulators/${encodeURIComponent(udid)}/screenshot.png`, {
      method: "GET",
      query,
      responseType: "buffer",
    });
  }

  async getAccessibilityTree(udid, queryParams = {}) {
    return this.accessibilityGate.run(() =>
      this._request(`/api/simulators/${encodeURIComponent(udid)}/accessibility-tree`, {
        method: "GET",
        query: queryParams,
      })
    );
  }

  async installAppPath(udid, appPath) {
    return this._request(`/api/simulators/${encodeURIComponent(udid)}/install`, {
      method: "POST",
      body: { appPath },
      timeoutMs: 120000,
    });
  }

  async installUpload(udid, buffer, filename = "app.ipa") {
    const payload = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    return this._request(`/api/simulators/${encodeURIComponent(udid)}/install-upload`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-SimDeck-Filename": filename,
      },
      body: payload,
      timeoutMs: 180000,
    });
  }

  async postWebRtcOffer(udid, body) {
    return this._request(`/api/simulators/${encodeURIComponent(udid)}/webrtc/offer`, {
      method: "POST",
      body,
    });
  }

  async setStreamQuality(config) {
    return this._request("/api/stream/quality", {
      method: "POST",
      body: config,
    });
  }
}

export default SimDeckClient;

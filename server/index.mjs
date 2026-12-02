import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import WebSocket, { WebSocketServer } from "ws";
import { SessionError, SessionManager } from "./session-manager.mjs";
import { SIMDECK_URL, SimDeckClient, SimDeckError } from "./simdeck-client.mjs";
import { EMPIRICAL_BENCHMARKS, calculateUnitEconomics } from "./telemetry.mjs";
import { H264StreamBridge } from "./h264-bridge.mjs";

const execFileAsync = promisify(execFile);

const FRAME_CACHE = new Map();
const FRAME_INFLIGHT = new Map();
let activeTranscodes = 0;
const transcodeWaiters = [];

function acquireTranscodeSlot() {
  if (activeTranscodes < 4) {
    activeTranscodes += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => transcodeWaiters.push(resolve));
}

function releaseTranscodeSlot() {
  const next = transcodeWaiters.shift();
  if (next) {
    next();
  } else {
    activeTranscodes = Math.max(0, activeTranscodes - 1);
  }
}

async function transcodePngToJpeg(pngBuffer, maxDim, quality) {
  if (process.platform !== "darwin") {
    return { buffer: pngBuffer, contentType: "image/png" };
  }
  await acquireTranscodeSlot();
  const id = crypto.randomBytes(6).toString("hex");
  const tmpDir = os.tmpdir();
  const inPath = path.join(tmpDir, `simgrid-in-${id}.png`);
  const outPath = path.join(tmpDir, `simgrid-out-${id}.jpg`);
  try {
    await fsp.writeFile(inPath, pngBuffer);
    await execFileAsync(
      "/usr/bin/sips",
      [
        "-Z",
        String(maxDim),
        "-s",
        "format",
        "jpeg",
        "-s",
        "formatOptions",
        String(quality),
        inPath,
        "--out",
        outPath,
      ],
      { timeout: 3500 }
    );
    const jpgBuffer = await fsp.readFile(outPath);
    return { buffer: jpgBuffer, contentType: "image/jpeg" };
  } catch {
    return { buffer: pngBuffer, contentType: "image/png" };
  } finally {
    releaseTranscodeSlot();
    fsp.unlink(inPath).catch(() => {});
    fsp.unlink(outPath).catch(() => {});
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, "..", "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-SimGrid-Key, X-SimDeck-Token, X-SimDeck-Filename"
  );
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  setCorsHeaders(res);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendBuffer(res, statusCode, buffer, contentType = "application/octet-stream", extraHeaders = {}) {
  setCorsHeaders(res);
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "Content-Length": buffer.length,
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(buffer);
}

function sendError(res, err) {
  const statusCode =
    err instanceof SessionError || err instanceof SimDeckError
      ? err.statusCode
      : Number(err?.statusCode) || 500;
  const code = err?.code || (statusCode === 404 ? "NOT_FOUND" : statusCode === 400 ? "BAD_REQUEST" : "INTERNAL_ERROR");
  const message = err?.message || "Unexpected server error";
  const body = {
    ok: false,
    error: {
      code,
      message,
      ...(err?.details ? { details: err.details } : {}),
    },
  };
  sendJson(res, statusCode, body);
}

async function readBodyBuffer(req, maxBytes = 10 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new SessionError(`Request body exceeds limit of ${maxBytes} bytes`, {
        statusCode: 413,
        code: "PAYLOAD_TOO_LARGE",
      });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req, { required = false, maxBytes = 5 * 1024 * 1024 } = {}) {
  const buf = await readBodyBuffer(req, maxBytes);
  if (buf.length === 0) {
    if (required) {
      throw new SessionError("Request body is required", {
        statusCode: 400,
        code: "EMPTY_BODY",
      });
    }
    return {};
  }
  try {
    const parsed = JSON.parse(buf.toString("utf8"));
    if (parsed === null || typeof parsed !== "object") {
      throw new Error("Body must be a JSON object");
    }
    return parsed;
  } catch (err) {
    throw new SessionError(`Invalid JSON body: ${err.message}`, {
      statusCode: 400,
      code: "INVALID_JSON",
    });
  }
}

function extractApiKey(req, urlObj) {
  const headerKey = req.headers["x-simgrid-key"];
  if (typeof headerKey === "string" && headerKey.trim()) {
    return headerKey.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  const queryKey = urlObj.searchParams.get("apiKey");
  if (queryKey && queryKey.trim()) {
    return queryKey.trim();
  }
  return null;
}

function queryToObject(searchParams) {
  const obj = {};
  for (const [k, v] of searchParams.entries()) {
    obj[k] = v;
  }
  return obj;
}

export function createServer(options = {}) {
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const port =
    options.port !== undefined
      ? Number(options.port)
      : process.env.PORT !== undefined
        ? Number(process.env.PORT)
        : 8787;

  const rawMode = (options.mode ?? process.env.SIMGRID_MODE ?? "").toLowerCase().trim();
  const explicitMode = rawMode === "live" || rawMode === "mock" ? rawMode : null;
  const autoDetectMode = !explicitMode;
  let currentMode = explicitMode || "mock";

  const apiKey = options.apiKey !== undefined ? options.apiKey || null : process.env.SIMGRID_API_KEY || null;
  const publicDir = options.publicDir || DEFAULT_PUBLIC_DIR;
  const reaperIntervalMs = options.reaperIntervalMs ?? 5000;

  const simdeckClient =
    options.simdeckClient ||
    new SimDeckClient({
      baseUrl: options.simdeckUrl ?? process.env.SIMDECK_URL ?? SIMDECK_URL,
      token: options.simdeckToken !== undefined ? options.simdeckToken : process.env.SIMDECK_TOKEN,
      mode: explicitMode || "auto",
      autoDiscover: explicitMode !== "mock",
    });

  const sessionManager =
    options.sessionManager ||
    new SessionManager({
      mode: currentMode,
      simdeckClient,
      defaultTtlSeconds: options.defaultTtlSeconds ?? 900,
    });

  const startedAtMs = Date.now();
  const wss = new WebSocketServer({ noServer: true });
  const eventClients = new Set();
  const upstreamSockets = new Set();
  const h264Bridge = new H264StreamBridge(simdeckClient);

  function broadcastWsEvent(type, data) {
    if (eventClients.size === 0) return;
    const frame = JSON.stringify({
      type,
      timestamp: new Date().toISOString(),
      data,
    });
    for (const client of eventClients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(frame);
        } catch {
          // Ignore broken client pipe
        }
      }
    }
  }

  const forwardedEvents = [
    "session:acquired",
    "session:heartbeat",
    "session:released",
    "session:expired",
    "simulator:action",
    "simulator:control",
    "fleet:broadcast",
  ];
  for (const evtName of forwardedEvents) {
    sessionManager.on(evtName, (payload) => broadcastWsEvent(evtName, payload));
  }

  // A leased simulator is usually watched within seconds: start its stream now so the first frame is waiting.
  sessionManager.on("session:acquired", ({ session }) => {
    if (currentMode === "live" && session?.udid) {
      h264Bridge.prewarm(session.udid, { profile: "low", fps: 15 });
    }
  });

  function isAuthorized(req, urlObj) {
    if (!apiKey) return true;
    const provided = extractApiKey(req, urlObj);
    return provided === apiKey;
  }

  async function serveStaticFile(req, res, pathname) {
    let relPath = pathname === "/" ? "/index.html" : pathname;
    try {
      relPath = decodeURIComponent(relPath);
    } catch {
      sendJson(res, 400, { ok: false, error: { code: "BAD_PATH", message: "Invalid URL encoding" } });
      return;
    }

    const normalized = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
    const absPath = path.resolve(publicDir, `.${normalized.startsWith("/") ? normalized : `/${normalized}`}`);

    if (!absPath.startsWith(publicDir)) {
      sendJson(res, 403, { ok: false, error: { code: "FORBIDDEN", message: "Access denied" } });
      return;
    }

    try {
      let targetPath = absPath;
      const stat = await fsp.stat(targetPath);
      if (stat.isDirectory()) {
        targetPath = path.join(targetPath, "index.html");
      }
      const data = await fsp.readFile(targetPath);
      const ext = path.extname(targetPath).toLowerCase();
      const mime = MIME_TYPES[ext] || "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": mime,
        "Content-Length": data.length,
        "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=60",
      });
      if (req.method === "HEAD") {
        res.end();
      } else {
        res.end(data);
      }
    } catch (err) {
      if (err?.code === "ENOENT") {
        sendJson(res, 404, {
          ok: false,
          error: { code: "NOT_FOUND", message: `Static asset not found: ${pathname}` },
        });
        return;
      }
      sendError(res, err);
    }
  }

  async function proxyLiveSimDeckHttp(req, res, urlObj) {
    const strippedPath = urlObj.pathname.replace(/^\/simdeck/, "") || "/";
    const upstreamUrl = `${simdeckClient.baseUrl}${strippedPath}${urlObj.search}`;

    const forwardHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower)) continue;
      if (
        lower === "x-simgrid-key" ||
        lower === "authorization" ||
        lower === "x-simdeck-token" ||
        lower === "origin" ||
        lower === "referer" ||
        lower === "cookie"
      ) {
        continue;
      }
      if (v !== undefined) forwardHeaders[k] = v;
    }
    const headers = simdeckClient.authHeaders(forwardHeaders);

    let body = undefined;
    if (req.method !== "GET" && req.method !== "HEAD") {
      body = await readBodyBuffer(req, 256 * 1024 * 1024);
    }

    let upstreamRes;
    try {
      upstreamRes = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body: body && body.length > 0 ? body : undefined,
        signal: AbortSignal.timeout(120000),
      });
    } catch (err) {
      throw new SimDeckError(`Upstream SimDeck proxy error: ${err?.message || String(err)}`, {
        statusCode: 502,
        code: "SIMDECK_PROXY_ERROR",
        url: upstreamUrl,
      });
    }

    const resBuf = Buffer.from(await upstreamRes.arrayBuffer());
    const resHeaders = {};
    upstreamRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || lower === "content-length" || lower === "content-encoding") {
        return;
      }
      resHeaders[key] = value;
    });

    setCorsHeaders(res);
    res.writeHead(upstreamRes.status, {
      ...resHeaders,
      "Content-Length": resBuf.length,
    });
    res.end(resBuf);
  }

  async function handleMockSimDeckRoute(req, res, urlObj) {
    const subPath = urlObj.pathname.replace(/^\/simdeck/, "") || "/";
    const method = req.method;

    if (method === "GET" && subPath === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        status: "ok",
        mode: "mock",
        version: "0.2.1-mock",
        simulators: sessionManager.simulators.size,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (method === "GET" && subPath === "/api/metrics") {
      const snapshot = await sessionManager.getPoolSnapshot();
      sendJson(res, 200, {
        ok: true,
        mode: "mock",
        simulatorsTotal: snapshot.summary.total,
        simulatorsBooted: snapshot.summary.booted,
        activeSessions: snapshot.summary.activeSessions,
        avgMemoryMb: EMPIRICAL_BENCHMARKS.fleet16.avgRamMb,
        totalRamGb: snapshot.host.simFootprintGb ?? EMPIRICAL_BENCHMARKS.fleet16.totalRamGb,
        cpuIdlePercent: snapshot.host.cpuIdlePercent,
        ramFreePercent: snapshot.host.ramFreePercent,
        timestamp: snapshot.timestamp,
      });
      return;
    }

    if (method === "GET" && subPath === "/api/simulators") {
      const snapshot = await sessionManager.getPoolSnapshot();
      sendJson(res, 200, {
        mode: "mock",
        simulators: snapshot.simulators,
      });
      return;
    }

    if (method === "POST" && subPath === "/api/stream/quality") {
      const body = await readJsonBody(req);
      sendJson(res, 200, { ok: true, mode: "mock", config: body });
      return;
    }

    const simMatch = subPath.match(/^\/api\/simulators\/([^/]+)\/(.+)$/);
    if (!simMatch) {
      sendJson(res, 404, {
        ok: false,
        error: { code: "NOT_FOUND", message: `Unknown mock SimDeck route: ${method} ${subPath}` },
      });
      return;
    }

    const udid = decodeURIComponent(simMatch[1]);
    const tail = simMatch[2];

    if (method === "POST" && tail === "webrtc/offer") {
      sendJson(res, 501, {
        mockMode: true,
        error: {
          code: "MOCK_MODE_NO_WEBRTC",
          message: "Mock mode active — use canvas renderer",
        },
      });
      return;
    }

    if (method === "GET" && tail === "state") {
      const sim = sessionManager.findSimulator(udid);
      if (!sim) {
        throw new SessionError(`Simulator "${udid}" not found`, { statusCode: 404, code: "SIMULATOR_NOT_FOUND" });
      }
      sendJson(res, 200, sessionManager._serializeSimulator(sim));
      return;
    }

    if (method === "POST" && (tail === "boot" || tail === "shutdown")) {
      const sim = sessionManager.findSimulator(udid);
      if (!sim) {
        throw new SessionError(`Simulator "${udid}" not found`, { statusCode: 404, code: "SIMULATOR_NOT_FOUND" });
      }
      sim.state = tail === "boot" ? "Booted" : "Shutdown";
      sendJson(res, 200, { ok: true, mode: "mock", udid: sim.udid, state: sim.state });
      return;
    }

    if (method === "POST" && tail === "action") {
      const body = await readJsonBody(req, { required: true });
      const result = await sessionManager.executeAction(udid, body, { isSession: false });
      sendJson(res, 200, result);
      return;
    }

    if (method === "GET" && tail === "screenshot.png") {
      const png = sessionManager.getMockScreenshotPng(udid);
      sendBuffer(res, 200, png, "image/png");
      return;
    }

    if (method === "GET" && tail === "accessibility-tree") {
      const tree = sessionManager.getMockAccessibilityTree(udid);
      sendJson(res, 200, tree);
      return;
    }

    if (method === "POST" && tail === "install") {
      const body = await readJsonBody(req, { required: true });
      const result = await sessionManager.executeAction(udid, {
        action: "install",
        appPath: body.appPath || body.path,
        bundleId: body.bundleId,
      });
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && tail === "install-upload") {
      const buf = await readBodyBuffer(req, 256 * 1024 * 1024);
      const filename = String(req.headers["x-simdeck-filename"] || "app.ipa");
      const result = await sessionManager.executeAction(udid, {
        action: "install",
        filename,
      });
      sendJson(res, 200, {
        ok: true,
        mode: "mock",
        udid: result.udid,
        filename,
        bytes: buf.length,
        installed: true,
        result: result.result,
      });
      return;
    }

    sendJson(res, 404, {
      ok: false,
      error: { code: "NOT_FOUND", message: `Unknown mock SimDeck simulator route: ${method} ${subPath}` },
    });
  }

  async function handleApiRoute(req, res, urlObj) {
    const pathname = urlObj.pathname;
    const method = req.method;

    // Public health check (no API key required)
    if (method === "GET" && pathname === "/api/v1/health") {
      const simulators = Array.from(sessionManager.simulators.values());
      const booted = simulators.filter((s) => String(s.state).toLowerCase() === "booted").length;
      const leased = sessionManager.sessionIdByUdid.size;
      sendJson(res, 200, {
        ok: true,
        service: "simgrid",
        version: "0.1.0",
        mode: currentMode,
        uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
        simdeck: {
          url: simdeckClient.baseUrl,
          reachable: sessionManager.simdeckStatus.reachable,
          version: sessionManager.simdeckStatus.version,
        },
        pool: {
          total: simulators.length,
          booted,
          leased,
          idle: Math.max(0, booted - leased),
          activeSessions: sessionManager.sessionsById.size,
        },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // Protect all remaining /api/v1/* endpoints when SIMGRID_API_KEY is configured
    if (!isAuthorized(req, urlObj)) {
      sendJson(res, 401, {
        ok: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Missing or invalid SimGrid API key (provide X-SimGrid-Key, Authorization: Bearer, or ?apiKey=)",
        },
      });
      return;
    }

    if (method === "GET" && pathname === "/api/v1/pool") {
      const snapshot = await sessionManager.getPoolSnapshot();
      sendJson(res, 200, { ...snapshot, streams: h264Bridge.getStats() });
      return;
    }

    if (method === "GET" && pathname === "/api/v1/benchmarks") {
      const concurrentSims = urlObj.searchParams.get("concurrentSims");
      const simsPerNode = urlObj.searchParams.get("simsPerNode");
      const hostHourlyUsd = urlObj.searchParams.get("hostHourlyUsd");
      const monthlySimMinutes = urlObj.searchParams.get("monthlySimMinutes");
      const customCalculation =
        concurrentSims || monthlySimMinutes
          ? calculateUnitEconomics({
              concurrentSims: concurrentSims ? Number(concurrentSims) : 16,
              simsPerNode: simsPerNode ? Number(simsPerNode) : 16,
              hostHourlyUsd: hostHourlyUsd ? Number(hostHourlyUsd) : 1.0,
              monthlySimMinutes: monthlySimMinutes ? Number(monthlySimMinutes) : null,
            })
          : null;

      sendJson(res, 200, {
        ...EMPIRICAL_BENCHMARKS,
        ...(customCalculation ? { calculation: customCalculation } : {}),
      });
      return;
    }

    if (method === "GET" && pathname === "/api/v1/sessions") {
      const includeHistory =
        urlObj.searchParams.get("includeHistory") === "true" ||
        urlObj.searchParams.get("includeHistory") === "1";
      sendJson(res, 200, sessionManager.listSessions({ includeHistory }));
      return;
    }

    if (method === "POST" && pathname === "/api/v1/sessions") {
      const body = await readJsonBody(req);
      const acquired = await sessionManager.acquireSession(body);
      sendJson(res, 201, { ok: true, ...acquired });
      return;
    }

    if (method === "POST" && pathname === "/api/v1/fleet/broadcast") {
      const body = await readJsonBody(req, { required: true });
      const result = await sessionManager.broadcastAction(body);
      sendJson(res, 200, result);
      return;
    }

    // Fast downscaled JPEG live frame endpoint: GET /api/v1/simulators/:udid/frame.jpg?w=360&q=66
    const simFrameMatch = pathname.match(/^\/api\/v1\/simulators\/([^/]+)\/frame\.jpg$/);
    if (method === "GET" && simFrameMatch) {
      const udid = decodeURIComponent(simFrameMatch[1]);
      const rawW = Number(urlObj.searchParams.get("w") || 360);
      const rawQ = Number(urlObj.searchParams.get("q") || 68);
      const maxDim = Number.isFinite(rawW) ? Math.min(1200, Math.max(160, Math.round(rawW))) : 360;
      const quality = Number.isFinite(rawQ) ? Math.min(92, Math.max(35, Math.round(rawQ))) : 68;
      const cacheKey = `${udid}:${maxDim}:${quality}`;
      const now = Date.now();
      const cached = FRAME_CACHE.get(cacheKey);
      if (cached && now - cached.ts < 180) {
        sendBuffer(res, 200, cached.buffer, cached.contentType);
        return;
      }

      let pending = FRAME_INFLIGHT.get(cacheKey);
      if (!pending) {
        pending = (async () => {
          const png =
            currentMode === "live"
              ? await simdeckClient.getScreenshot(udid, { bezel: false })
              : sessionManager.getMockScreenshotPng(udid);
          const result = await transcodePngToJpeg(png, maxDim, quality);
          FRAME_CACHE.set(cacheKey, { ...result, ts: Date.now() });
          if (FRAME_CACHE.size > 96) {
            const oldestKey = FRAME_CACHE.keys().next().value;
            FRAME_CACHE.delete(oldestKey);
          }
          return result;
        })().finally(() => {
          FRAME_INFLIGHT.delete(cacheKey);
        });
        FRAME_INFLIGHT.set(cacheKey, pending);
      }

      const frame = await pending;
      sendBuffer(res, 200, frame.buffer, frame.contentType);
      return;
    }

    // Session-scoped routes: /api/v1/sessions/:id[/subroute]
    const sessionMatch = pathname.match(/^\/api\/v1\/sessions\/([^/]+)(?:\/(.+))?$/);
    if (sessionMatch) {
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const sub = sessionMatch[2] || "";

      if (method === "GET" && sub === "") {
        const session = sessionManager.getSession(sessionId);
        if (!session) {
          throw new SessionError(`Session "${sessionId}" not found`, {
            statusCode: 404,
            code: "SESSION_NOT_FOUND",
          });
        }
        sendJson(res, 200, { ok: true, session });
        return;
      }

      if (method === "DELETE" && sub === "") {
        const resetParam = urlObj.searchParams.get("reset");
        const reset = resetParam !== "false" && resetParam !== "0";
        const result = await sessionManager.releaseSession(sessionId, { reset });
        sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && sub === "heartbeat") {
        const body = await readJsonBody(req);
        const session = sessionManager.heartbeatSession(sessionId, body.ttlSeconds);
        sendJson(res, 200, { ok: true, session });
        return;
      }

      if (method === "POST" && sub === "action") {
        const body = await readJsonBody(req, { required: true });
        const result = await sessionManager.executeAction(sessionId, body, { isSession: true });
        sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && sub === "install") {
        const session = sessionManager.getSession(sessionId);
        if (!session) {
          throw new SessionError(`Session "${sessionId}" not found`, {
            statusCode: 404,
            code: "SESSION_NOT_FOUND",
          });
        }

        const ct = String(req.headers["content-type"] || "").toLowerCase();
        if (ct.includes("application/json")) {
          const body = await readJsonBody(req, { required: true });
          const appPath = body.appPath || body.path;
          if (!appPath || typeof appPath !== "string") {
            throw new SessionError('JSON install requires "appPath" string', {
              statusCode: 400,
              code: "MISSING_APP_PATH",
            });
          }
          if (currentMode === "live") {
            const result = await simdeckClient.installAppPath(session.udid, appPath);
            sendJson(res, 200, { ok: true, mode: "live", sessionId, udid: session.udid, result });
            return;
          }
          const result = await sessionManager.executeAction(session.udid, {
            action: "install",
            appPath,
          });
          sendJson(res, 200, { ok: true, mode: "mock", sessionId, udid: session.udid, result: result.result });
          return;
        }

        const buffer = await readBodyBuffer(req, 256 * 1024 * 1024);
        const filename = String(req.headers["x-simdeck-filename"] || "app.ipa");
        if (currentMode === "live") {
          const result = await simdeckClient.installUpload(session.udid, buffer, filename);
          sendJson(res, 200, {
            ok: true,
            mode: "live",
            sessionId,
            udid: session.udid,
            filename,
            bytes: buffer.length,
            result,
          });
          return;
        }

        const result = await sessionManager.executeAction(session.udid, {
          action: "install",
          filename,
        });
        sendJson(res, 200, {
          ok: true,
          mode: "mock",
          sessionId,
          udid: session.udid,
          filename,
          bytes: buffer.length,
          installed: true,
          result: result.result,
        });
        return;
      }

      if (method === "GET" && sub === "screenshot.png") {
        const session = sessionManager.getSession(sessionId);
        if (!session) {
          throw new SessionError(`Session "${sessionId}" not found`, {
            statusCode: 404,
            code: "SESSION_NOT_FOUND",
          });
        }
        const bezelParam = urlObj.searchParams.get("bezel");
        const bezel = bezelParam === "true" ? true : bezelParam === "false" ? false : undefined;
        const png =
          currentMode === "live"
            ? await simdeckClient.getScreenshot(session.udid, { bezel })
            : sessionManager.getMockScreenshotPng(session.udid);
        sendBuffer(res, 200, png, "image/png");
        return;
      }

      if (method === "GET" && sub === "accessibility-tree") {
        const session = sessionManager.getSession(sessionId);
        if (!session) {
          throw new SessionError(`Session "${sessionId}" not found`, {
            statusCode: 404,
            code: "SESSION_NOT_FOUND",
          });
        }
        const tree =
          currentMode === "live"
            ? await simdeckClient.getAccessibilityTree(session.udid, queryToObject(urlObj.searchParams))
            : sessionManager.getMockAccessibilityTree(session.udid);
        sendJson(res, 200, tree);
        return;
      }
    }

    sendJson(res, 404, {
      ok: false,
      error: { code: "NOT_FOUND", message: `Unknown API route: ${method} ${pathname}` },
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const pathname = urlObj.pathname;

      if (req.method === "OPTIONS") {
        setCorsHeaders(res);
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname.startsWith("/api/v1/")) {
        await handleApiRoute(req, res, urlObj);
        return;
      }

      if (pathname === "/simdeck" || pathname.startsWith("/simdeck/")) {
        if (!isAuthorized(req, urlObj)) {
          sendJson(res, 401, {
            ok: false,
            error: {
              code: "UNAUTHORIZED",
              message: "Missing or invalid SimGrid API key",
            },
          });
          return;
        }
        if (currentMode === "live") {
          await proxyLiveSimDeckHttp(req, res, urlObj);
        } else {
          await handleMockSimDeckRoute(req, res, urlObj);
        }
        return;
      }

      if (req.method === "GET" || req.method === "HEAD") {
        await serveStaticFile(req, res, pathname);
        return;
      }

      sendJson(res, 404, {
        ok: false,
        error: { code: "NOT_FOUND", message: `Route not found: ${req.method} ${pathname}` },
      });
    } catch (err) {
      if (!res.headersSent) {
        sendError(res, err);
      } else {
        res.end();
      }
    }
  });

  // WebSocket upgrade handling
  server.on("upgrade", (req, socket, head) => {
    let urlObj;
    try {
      urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }

    if (!isAuthorized(req, urlObj)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    // Live dashboard event stream: WS /api/v1/events
    if (urlObj.pathname === "/api/v1/events") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        eventClients.add(ws);
        ws.send(
          JSON.stringify({
            type: "connected",
            mode: currentMode,
            timestamp: new Date().toISOString(),
          })
        );
        ws.on("close", () => eventClients.delete(ws));
        ws.on("error", () => eventClients.delete(ws));
      });
      return;
    }

    // Real-time H.264 video stream over WebSocket (loopback SimDeck WebRTC -> WS AVCC H.264)
    const h264Match = urlObj.pathname.match(/^\/api\/v1\/simulators\/([^/]+)\/h264$/);
    if (h264Match) {
      const udid = decodeURIComponent(h264Match[1]);
      const profile = urlObj.searchParams.get("profile") || "low";
      const fps = Number(urlObj.searchParams.get("fps") || 20);
      const videoCodec = urlObj.searchParams.get("codec");
      wss.handleUpgrade(req, socket, head, (clientWs) => {
        if (currentMode === "live") {
          h264Bridge.attachViewer(udid, clientWs, { profile, fps, videoCodec });
        } else {
          clientWs.send(JSON.stringify({ type: "status", state: "mock", mockMode: true, udid }));
          clientWs.close(1000, "Mock mode");
        }
      });
      return;
    }

    // SimDeck simulator control channel: WS /simdeck/api/simulators/:udid/control
    const controlMatch = urlObj.pathname.match(/^\/simdeck\/api\/simulators\/([^/]+)\/control$/);
    if (!controlMatch) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    const udid = decodeURIComponent(controlMatch[1]);

    wss.handleUpgrade(req, socket, head, (clientWs) => {
      if (currentMode === "live") {
        const upstreamUrl = simdeckClient.controlSocketUrl(udid);
        const upstreamWs = new WebSocket(upstreamUrl, {
          origin: simdeckClient.baseUrl,
          headers: simdeckClient.authHeaders(),
        });
        upstreamSockets.add(upstreamWs);

        const pendingFrames = [];

        const teardown = (code = 1000, reason = "") => {
          upstreamSockets.delete(upstreamWs);
          if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
            try {
              clientWs.close(code >= 1000 && code <= 4999 ? code : 1000, reason);
            } catch {
              clientWs.terminate();
            }
          }
          if (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING) {
            try {
              upstreamWs.close();
            } catch {
              upstreamWs.terminate();
            }
          }
        };

        upstreamWs.on("open", () => {
          while (pendingFrames.length > 0 && upstreamWs.readyState === WebSocket.OPEN) {
            const item = pendingFrames.shift();
            upstreamWs.send(item.data, { binary: item.isBinary });
          }
        });

        upstreamWs.on("message", (data, isBinary) => {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(data, { binary: isBinary });
          }
        });

        clientWs.on("message", (data, isBinary) => {
          if (upstreamWs.readyState === WebSocket.OPEN) {
            upstreamWs.send(data, { binary: isBinary });
          } else if (upstreamWs.readyState === WebSocket.CONNECTING) {
            pendingFrames.push({ data, isBinary });
          }
        });

        upstreamWs.on("close", (code, reasonBuf) => teardown(code, reasonBuf?.toString?.() || ""));
        clientWs.on("close", (code, reasonBuf) => teardown(code, reasonBuf?.toString?.() || ""));
        upstreamWs.on("error", () => teardown(1011, "Upstream SimDeck WebSocket error"));
        clientWs.on("error", () => teardown(1011, "Client WebSocket error"));
        return;
      }

      // Mock mode control channel
      clientWs.on("message", (raw) => {
        let parsed;
        try {
          parsed = JSON.parse(raw.toString("utf8"));
        } catch (err) {
          clientWs.send(
            JSON.stringify({
              type: "ack",
              ok: false,
              udid,
              error: `Invalid JSON control message: ${err.message}`,
            })
          );
          return;
        }

        const outcome = sessionManager.handleControlMessage(udid, parsed);
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(
            JSON.stringify({
              type: "ack",
              ...outcome,
            })
          );
        }
      });
    });
  });

  async function detectModeIfNeeded() {
    if (!autoDetectMode) {
      if (currentMode === "live") {
        simdeckClient.discoverFromCli();
        try {
          await sessionManager.syncFleet();
        } catch {
          // Live mode explicitly requested; keep going and surface simdeckStatus
        }
      }
      return;
    }

    simdeckClient.discoverFromCli();
    try {
      const health = await simdeckClient.getHealth({ timeoutMs: 800 });
      if (health) {
        currentMode = "live";
        sessionManager.setMode("live");
        try {
          await sessionManager.syncFleet();
        } catch {
          // Ignore transient list error during startup
        }
        return;
      }
    } catch {
      // SimDeck not reachable -> stay in mock mode
    }

    currentMode = "mock";
    sessionManager.setMode("mock");
  }

  async function start() {
    await detectModeIfNeeded();
    sessionManager.startReaper(reaperIntervalMs);

    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });

    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host;

    return {
      host,
      port: actualPort,
      mode: currentMode,
      url: `http://${displayHost}:${actualPort}`,
    };
  }

  async function close() {
    sessionManager.stopReaper();
    h264Bridge.closeAll();

    for (const ws of eventClients) {
      try {
        ws.terminate();
      } catch {}
    }
    eventClients.clear();

    for (const ws of upstreamSockets) {
      try {
        ws.terminate();
      } catch {}
    }
    upstreamSockets.clear();

    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {}
    }

    await new Promise((resolve) => wss.close(() => resolve()));

    if (server.listening) {
      await new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === "function") {
          server.closeAllConnections();
        }
      });
    }
  }

  return {
    server,
    wss,
    sessionManager,
    simdeckClient,
    get mode() {
      return currentMode;
    },
    start,
    close,
  };
}

// Auto-start when invoked directly via `node server/index.mjs`
const isDirectRun =
  process.argv[1] &&
  import.meta.url === pathToFileURL(fs.realpathSync(path.resolve(process.argv[1]))).href;

if (isDirectRun) {
  const app = createServer();
  app
    .start()
    .then(({ url, mode }) => {
      console.log(`[simgrid] listening on ${url} (mode=${mode}, simdeck=${app.simdeckClient.baseUrl})`);
    })
    .catch((err) => {
      console.error("[simgrid] failed to start:", err);
      process.exit(1);
    });

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

export default createServer;

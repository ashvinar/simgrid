import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import WebSocket from "ws";
import { createServer } from "../server/index.mjs";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Spins up an ephemeral SimGrid server on port 0 in mock mode and returns a
 * uniform { baseUrl, port, handle, sessionManager, close } wrapper.
 */
async function startTestServer(options = {}) {
  const handle = await createServer({
    port: 0,
    host: "127.0.0.1",
    mode: "mock",
    ...options,
  });

  // Start if the factory returns an unstarted handle
  if (typeof handle?.start === "function") {
    const serverRef = handle.server || handle.httpServer;
    if (!serverRef || !serverRef.listening) {
      await handle.start();
    }
  } else if (typeof handle?.listen === "function" && !handle.listening) {
    await new Promise((resolve, reject) => {
      handle.once("error", reject);
      handle.listen(0, "127.0.0.1", resolve);
    });
  } else if (handle?.server && typeof handle.server.listen === "function" && !handle.server.listening) {
    await new Promise((resolve, reject) => {
      handle.server.once("error", reject);
      handle.server.listen(0, "127.0.0.1", resolve);
    });
  }

  const httpServer = handle?.server || handle?.httpServer || (typeof handle?.address === "function" ? handle : null);
  const addr = httpServer && typeof httpServer.address === "function" ? httpServer.address() : null;
  const port =
    (addr && typeof addr === "object" && addr.port) ||
    handle?.port ||
    (handle?.url ? Number(new URL(handle.url).port) : null);

  assert.ok(port && port > 0, "Failed to resolve ephemeral server port");

  const baseUrl = `http://127.0.0.1:${port}`;
  const sessionManager = handle?.sessionManager || handle?.sessions || null;

  async function close() {
    if (typeof handle?.close === "function") {
      await handle.close();
      return;
    }
    if (typeof handle?.stop === "function") {
      await handle.stop();
      return;
    }
    if (sessionManager && typeof sessionManager.stopReaper === "function") {
      sessionManager.stopReaper();
    }
    if (httpServer && typeof httpServer.close === "function") {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  }

  return { baseUrl, port, handle, sessionManager, close };
}

async function httpJson(baseUrl, path, { method = "GET", headers = {}, body = undefined } = {}) {
  const reqHeaders = { ...headers };
  let reqBody = body;
  if (body !== undefined && typeof body !== "string" && !Buffer.isBuffer(body)) {
    reqBody = JSON.stringify(body);
    reqHeaders["Content-Type"] = "application/json";
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: reqBody,
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

function unwrapSession(payload) {
  return payload?.session || payload || {};
}

function sendWsMessages(wsUrl, messages, { headers = {}, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers, handshakeTimeout: 3000 });
    const received = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`WS timeout after ${timeoutMs}ms (received ${received.length}/${messages.length})`));
      }
    }, timeoutMs);

    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(received);
    };

    ws.on("error", (err) => done(err));

    ws.on("open", () => {
      for (const msg of messages) {
        ws.send(JSON.stringify(msg));
      }
    });

    ws.on("message", (data) => {
      const parsed = JSON.parse(data.toString("utf8"));
      if (parsed.type === "hello" || parsed.type === "connected" || parsed.type === "welcome") {
        return;
      }
      received.push(parsed);
      if (received.length >= messages.length) {
        done(null);
      }
    });

    ws.on("close", (code) => {
      if (!settled && received.length < messages.length) {
        done(new Error(`WS closed early (code ${code}) after ${received.length}/${messages.length} acks`));
      }
    });
  });
}

describe("SimGrid Core API, Fleet Pool, Control WS & Static Assets (mock mode)", () => {
  let srv;

  before(async () => {
    srv = await startTestServer({ mode: "mock" });
  });

  after(async () => {
    if (srv) await srv.close();
  });

  it("1. GET /api/v1/health & GET /api/v1/pool return 16 booted simgrid-01..16 sims & $0.0625/sim-hr economics", async () => {
    const health = await httpJson(srv.baseUrl, "/api/v1/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.mode, "mock");

    const pool = await httpJson(srv.baseUrl, "/api/v1/pool");
    assert.equal(pool.status, 200);
    assert.ok(Array.isArray(pool.json.simulators), "pool.simulators must be an array");
    assert.equal(pool.json.simulators.length, 16);

    const names = pool.json.simulators.map((s) => s.name).sort();
    const expectedNames = Array.from({ length: 16 }, (_, i) => `simgrid-${String(i + 1).padStart(2, "0")}`);
    assert.deepEqual(names, expectedNames);

    for (const sim of pool.json.simulators) {
      assert.equal(String(sim.state).toLowerCase(), "booted");
    }

    assert.equal(pool.json.summary.total, 16);
    assert.equal(pool.json.summary.booted, 16);
    assert.equal(pool.json.summary.idle, 16);
    assert.equal(pool.json.economics.costPerSimHourUsd, 0.0625);
  });

  it("2. GET /api/v1/benchmarks returns Stock vs Slimmed & Limrun/Appetize empirical data", async () => {
    const res = await httpJson(srv.baseUrl, "/api/v1/benchmarks");
    assert.equal(res.status, 200);

    const data = res.json?.benchmarks || res.json;
    assert.ok(data.stock, "benchmarks.stock must exist");
    assert.ok(data.slimmed, "benchmarks.slimmed must exist");
    assert.ok(data.fleet16, "benchmarks.fleet16 must exist");
    assert.ok(data.competitors, "benchmarks.competitors must exist");

    assert.equal(data.stock.processes, 286);
    assert.equal(data.slimmed.processes, 66);
    assert.ok(data.slimmed.memoryMb < data.stock.memoryMb);
    assert.equal(data.fleet16.costPerSimHourUsd, 0.0625);
    assert.ok(data.competitors.appetize, "Appetize competitor data missing");
    assert.ok(data.competitors.limrun, "Limrun competitor data missing");
    assert.ok(data.competitors.appetize.costPerSimHourUsd > data.fleet16.costPerSimHourUsd);
    assert.ok(data.competitors.limrun.costPerSimHourUsd > data.fleet16.costPerSimHourUsd);
  });

  it("3. Full Session lifecycle: acquire -> get -> heartbeat -> actions -> screenshot PNG -> a11y tree -> release", async () => {
    // Acquire
    const acq = await httpJson(srv.baseUrl, "/api/v1/sessions", {
      method: "POST",
      body: { owner: "rork-integration", ttlSeconds: 300 },
    });
    assert.ok(acq.status === 200 || acq.status === 201, `Expected 200/201, got ${acq.status}`);
    const session = unwrapSession(acq.json);
    assert.ok(session.id, "Session id must be present");
    assert.ok(session.udid, "Session udid must be present");
    assert.equal(session.owner, "rork-integration");

    // Get session
    const fetched = await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(session.id)}`);
    assert.equal(fetched.status, 200);
    const fetchedSession = unwrapSession(fetched.json);
    assert.equal(fetchedSession.id, session.id);
    assert.equal(fetchedSession.udid, session.udid);

    // Heartbeat
    const hb = await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(session.id)}/heartbeat`, {
      method: "POST",
      body: { ttlSeconds: 600 },
    });
    assert.equal(hb.status, 200);

    // Actions: openUrl, tap, toggleAppearance, home
    const openUrlRes = await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(session.id)}/action`, {
      method: "POST",
      body: { action: "openUrl", url: "https://rork.app/preview" },
    });
    assert.equal(openUrlRes.status, 200);
    assert.equal(openUrlRes.json.ok, true);

    const tapRes = await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(session.id)}/action`, {
      method: "POST",
      body: { action: "tap", x: 196, y: 426 },
    });
    assert.equal(tapRes.status, 200);
    assert.equal(tapRes.json.ok, true);

    const appearanceRes = await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(session.id)}/action`, {
      method: "POST",
      body: { action: "toggleAppearance" },
    });
    assert.equal(appearanceRes.status, 200);
    assert.equal(appearanceRes.json.ok, true);

    const homeRes = await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(session.id)}/action`, {
      method: "POST",
      body: { action: "home" },
    });
    assert.equal(homeRes.status, 200);
    assert.equal(homeRes.json.ok, true);

    // Screenshot PNG signature verification (89 50 4E 47 0D 0A 1A 0A)
    const shotRes = await fetch(`${srv.baseUrl}/api/v1/sessions/${encodeURIComponent(session.id)}/screenshot.png`);
    assert.equal(shotRes.status, 200);
    assert.match(shotRes.headers.get("content-type") || "", /image\/png/i);
    const pngBuf = Buffer.from(await shotRes.arrayBuffer());
    assert.ok(pngBuf.length > 64, "PNG payload should be non-trivial");
    assert.equal(pngBuf.subarray(0, 8).equals(PNG_MAGIC), true, "Invalid PNG magic header");

    // Accessibility tree
    const a11y = await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(session.id)}/accessibility-tree`);
    assert.equal(a11y.status, 200);
    assert.equal(typeof a11y.json, "object");
    assert.ok(a11y.json !== null);

    // Release with reset=true
    const del = await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(session.id)}?reset=true`, {
      method: "DELETE",
    });
    assert.ok(del.status === 200 || del.status === 204);

    // Verify gone and pool back to 16 idle
    const afterDel = await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(session.id)}`);
    assert.equal(afterDel.status, 404);

    const poolAfter = await httpJson(srv.baseUrl, "/api/v1/pool");
    assert.equal(poolAfter.json.summary.leased, 0);
    assert.equal(poolAfter.json.summary.idle, 16);
  });

  it("4. Pool exhaustion & specific UDID conflict return 409 and recover cleanly after release", async () => {
    const pool = await httpJson(srv.baseUrl, "/api/v1/pool");
    const firstUdid = pool.json.simulators[0].udid;
    const leasedIds = [];

    try {
      // Acquire specific UDID
      const first = await httpJson(srv.baseUrl, "/api/v1/sessions", {
        method: "POST",
        body: { owner: "tenant-1", udid: firstUdid },
      });
      assert.ok(first.status === 200 || first.status === 201);
      const firstSession = unwrapSession(first.json);
      assert.equal(firstSession.udid, firstUdid);
      leasedIds.push(firstSession.id);

      // Re-acquiring the exact same UDID must fail with 409 Conflict
      const conflict = await httpJson(srv.baseUrl, "/api/v1/sessions", {
        method: "POST",
        body: { owner: "tenant-conflict", udid: firstUdid },
      });
      assert.equal(conflict.status, 409);

      // Acquire remaining 15 simulators (total 16)
      for (let i = 2; i <= 16; i += 1) {
        const res = await httpJson(srv.baseUrl, "/api/v1/sessions", {
          method: "POST",
          body: { owner: `tenant-${i}` },
        });
        assert.ok(res.status === 200 || res.status === 201, `Acquire #${i} failed with ${res.status}`);
        leasedIds.push(unwrapSession(res.json).id);
      }

      // 17th acquire must fail with 409 Pool Exhausted
      const exhausted = await httpJson(srv.baseUrl, "/api/v1/sessions", {
        method: "POST",
        body: { owner: "tenant-17" },
      });
      assert.equal(exhausted.status, 409);

      // Release 1 session -> pool must immediately recover
      const releasedId = leasedIds.pop();
      const rel = await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(releasedId)}?reset=true`, {
        method: "DELETE",
      });
      assert.ok(rel.status === 200 || rel.status === 204);

      const recovered = await httpJson(srv.baseUrl, "/api/v1/sessions", {
        method: "POST",
        body: { owner: "tenant-recovered" },
      });
      assert.ok(recovered.status === 200 || recovered.status === 201);
      leasedIds.push(unwrapSession(recovered.json).id);
    } finally {
      for (const id of leasedIds) {
        await httpJson(srv.baseUrl, `/api/v1/sessions/${encodeURIComponent(id)}?reset=true`, {
          method: "DELETE",
        });
      }
    }
  });

  it("5. Session TTL auto-reaper frees expired sessions back to the pool", async () => {
    const reaperSrv = await startTestServer({
      mode: "mock",
      minTtlSeconds: 0.05,
      reaperIntervalMs: 50,
    });

    try {
      const acq = await httpJson(reaperSrv.baseUrl, "/api/v1/sessions", {
        method: "POST",
        body: { owner: "ttl-expiry-test", ttlSeconds: 0.05 },
      });
      assert.ok(acq.status === 200 || acq.status === 201);
      const session = unwrapSession(acq.json);
      assert.ok(session.id);

      // If server clamped TTL to default minTtlSeconds (30s), fast-forward expiry on sessionManager
      if (reaperSrv.sessionManager?.sessionsById?.has(session.id)) {
        const internal = reaperSrv.sessionManager.sessionsById.get(session.id);
        internal.expiresAtMs = Date.now() - 10;
        reaperSrv.sessionManager.reapExpiredSessions();
      } else {
        // Otherwise wait for the short-TTL reaper tick
        await new Promise((r) => setTimeout(r, 250));
      }

      // Allow async releaseSession cleanup microtask to settle
      await new Promise((r) => setTimeout(r, 30));

      const check = await httpJson(reaperSrv.baseUrl, `/api/v1/sessions/${encodeURIComponent(session.id)}`);
      assert.equal(check.status, 404, "Expired session should be reaped and return 404");

      const pool = await httpJson(reaperSrv.baseUrl, "/api/v1/pool");
      assert.equal(pool.json.summary.leased, 0);
      assert.equal(pool.json.summary.idle, 16);
    } finally {
      await reaperSrv.close();
    }
  });

  it("6. POST /api/v1/fleet/broadcast fans out across all 16 simulators and updates state", async () => {
    const openBroadcast = await httpJson(srv.baseUrl, "/api/v1/fleet/broadcast", {
      method: "POST",
      body: { action: "openUrl", url: "https://simgrid.dev/demo" },
    });
    assert.equal(openBroadcast.status, 200);
    assert.equal(openBroadcast.json.ok, true);
    assert.equal(openBroadcast.json.count, 16);
    assert.equal(openBroadcast.json.succeeded, 16);

    const poolAfterOpen = await httpJson(srv.baseUrl, "/api/v1/pool");
    for (const sim of poolAfterOpen.json.simulators) {
      assert.equal(sim.currentUrl, "https://simgrid.dev/demo");
      assert.ok(sim.actionCount >= 1);
    }

    const homeBroadcast = await httpJson(srv.baseUrl, "/api/v1/fleet/broadcast", {
      method: "POST",
      body: { action: "home" },
    });
    assert.equal(homeBroadcast.status, 200);
    assert.equal(homeBroadcast.json.succeeded, 16);

    const poolAfterHome = await httpJson(srv.baseUrl, "/api/v1/pool");
    for (const sim of poolAfterHome.json.simulators) {
      assert.equal(sim.currentApp, "com.apple.springboard");
    }
  });

  it("7. WebSocket /simdeck/api/simulators/:udid/control receives touch & home ControlMessage and returns ack JSON", async () => {
    const pool = await httpJson(srv.baseUrl, "/api/v1/pool");
    const udid = pool.json.simulators[0].udid;
    const wsUrl = `ws://127.0.0.1:${srv.port}/simdeck/api/simulators/${encodeURIComponent(udid)}/control`;

    const acks = await sendWsMessages(wsUrl, [
      { type: "touch", x: 0.5, y: 0.5, phase: "began" },
      { type: "touch", x: 0.55, y: 0.45, phase: "moved" },
      { type: "touch", x: 0.6, y: 0.4, phase: "ended" },
      { type: "home" },
    ]);

    assert.equal(acks.length, 4);
    for (const ack of acks) {
      assert.equal(typeof ack, "object");
      assert.equal(ack.ok, true, `Expected ack.ok === true, got ${JSON.stringify(ack)}`);
    }
  });

  it("9. Static frontend files (/, /app.js, /webrtc-tile.js, /economics.js, /styles.css) serve 200 with right Content-Type", async () => {
    const assets = [
      { path: "/", contentType: /text\/html/i },
      { path: "/app.js", contentType: /javascript/i },
      { path: "/webrtc-tile.js", contentType: /javascript/i },
      { path: "/economics.js", contentType: /javascript/i },
      { path: "/styles.css", contentType: /text\/css/i },
    ];

    for (const asset of assets) {
      const res = await fetch(`${srv.baseUrl}${asset.path}`);
      assert.equal(res.status, 200, `Expected 200 for ${asset.path}, got ${res.status}`);
      const ct = res.headers.get("content-type") || "";
      assert.match(ct, asset.contentType, `Unexpected Content-Type for ${asset.path}: "${ct}"`);
      const body = await res.text();
      assert.ok(body.length > 0, `Empty body for ${asset.path}`);
    }
  });
});

describe("SimGrid Optional SIMGRID_API_KEY Auth Enforcement", () => {
  let authSrv;

  before(async () => {
    authSrv = await startTestServer({ mode: "mock", apiKey: "test-secret" });
  });

  after(async () => {
    if (authSrv) await authSrv.close();
  });

  it("8. Enforces 401 without key on /api/v1/pool & /api/v1/sessions, 200 with X-SimGrid-Key, while /api/v1/health stays 200", async () => {
    // Public health remains accessible without key
    const health = await httpJson(authSrv.baseUrl, "/api/v1/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    // Missing key -> 401
    const poolNoKey = await httpJson(authSrv.baseUrl, "/api/v1/pool");
    assert.equal(poolNoKey.status, 401);

    const sessionNoKey = await httpJson(authSrv.baseUrl, "/api/v1/sessions", {
      method: "POST",
      body: { owner: "unauthorized" },
    });
    assert.equal(sessionNoKey.status, 401);

    // Wrong key -> 401
    const poolWrongKey = await httpJson(authSrv.baseUrl, "/api/v1/pool", {
      headers: { "X-SimGrid-Key": "wrong-key" },
    });
    assert.equal(poolWrongKey.status, 401);

    // Correct key -> 200
    const poolOk = await httpJson(authSrv.baseUrl, "/api/v1/pool", {
      headers: { "X-SimGrid-Key": "test-secret" },
    });
    assert.equal(poolOk.status, 200);
    assert.equal(poolOk.json.simulators.length, 16);

    const sessionOk = await httpJson(authSrv.baseUrl, "/api/v1/sessions", {
      method: "POST",
      headers: { "X-SimGrid-Key": "test-secret" },
      body: { owner: "authorized-tenant" },
    });
    assert.ok(sessionOk.status === 200 || sessionOk.status === 201);
    const sid = unwrapSession(sessionOk.json).id;

    // Clean up with valid key
    const delOk = await httpJson(authSrv.baseUrl, `/api/v1/sessions/${encodeURIComponent(sid)}?reset=true`, {
      method: "DELETE",
      headers: { "X-SimGrid-Key": "test-secret" },
    });
    assert.ok(delOk.status === 200 || delOk.status === 204);
  });
});

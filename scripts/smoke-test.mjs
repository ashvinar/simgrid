#!/usr/bin/env node
/**
 * SimGrid End-to-End Smoke Test
 *
 * Targets SIMGRID_URL (default: http://127.0.0.1:8787) with optional SIMGRID_API_KEY.
 * Verifies health, pool telemetry/economics, session acquisition, structured actions,
 * PNG screenshot capture, accessibility tree, real WebSocket touch control sequence,
 * fleet broadcast, and clean session release.
 */

import WebSocket from "ws";

// Parse optional CLI overrides (--url, --api-key)
const argv = process.argv.slice(2);
let cliUrl = null;
let cliApiKey = null;
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--url" && argv[i + 1]) {
    cliUrl = argv[++i];
  } else if (argv[i].startsWith("--url=")) {
    cliUrl = argv[i].slice("--url=".length);
  } else if (argv[i] === "--api-key" && argv[i + 1]) {
    cliApiKey = argv[++i];
  } else if (argv[i].startsWith("--api-key=")) {
    cliApiKey = argv[i].slice("--api-key=".length);
  } else if (argv[i] === "-h" || argv[i] === "--help") {
    console.log("Usage: smoke-test.mjs [--url http://127.0.0.1:8787] [--api-key <key>]");
    console.log("Env:   SIMGRID_URL, SIMGRID_API_KEY");
    process.exit(0);
  }
}

const BASE_URL = (cliUrl || process.env.SIMGRID_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const API_KEY = cliApiKey ?? process.env.SIMGRID_API_KEY ?? "";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const results = [];
let activeSessionId = null;
let releasedInTest = false;

function authHeaders(extra = {}) {
  const headers = { ...extra };
  if (API_KEY) {
    headers["X-SimGrid-Key"] = API_KEY;
  }
  return headers;
}

async function apiRequest(path, { method = "GET", body = undefined, binary = false, timeoutMs = 15000 } = {}) {
  const headers = authHeaders();
  let reqBody = body;
  if (body !== undefined && typeof body !== "string" && !Buffer.isBuffer(body)) {
    reqBody = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: reqBody,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (binary) {
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, ok: res.ok, headers: res.headers, buffer: buf };
  }

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, headers: res.headers, text, json };
}

async function runStep(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    const ms = Date.now() - t0;
    results.push({ name, passed: true, ms, detail: detail || "ok" });
    console.log(`  [PASS] ${name} (${ms}ms)${detail ? ` — ${detail}` : ""}`);
    return true;
  } catch (err) {
    const ms = Date.now() - t0;
    const msg = err?.message || String(err);
    results.push({ name, passed: false, ms, detail: msg });
    console.error(`  [FAIL] ${name} (${ms}ms) — ${msg}`);
    return false;
  }
}

function assert(cond, message) {
  if (!cond) {
    throw new Error(message);
  }
}

function buildControlWsUrl(udid) {
  const parsed = new URL(BASE_URL);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = `/simdeck/api/simulators/${encodeURIComponent(udid)}/control`;
  if (API_KEY) {
    parsed.searchParams.set("apiKey", API_KEY);
  }
  return parsed.toString();
}

/**
 * Sends control frames and resolves with { acks, protocol }.
 * The mock backend acks every frame ("acked"). A live SimDeck 0.2.1 control socket sends a single
 * {"type":"ready"} and then applies frames silently, so there the check is: handshake seen, every
 * frame written, and the socket still open and error-free shortly afterwards ("ready").
 */
function sendControlSequence(udid, messages, timeoutMs = 8000) {
  const LIVE_SETTLE_MS = 1500;
  return new Promise((resolve, reject) => {
    const wsUrl = buildControlWsUrl(udid);
    const ws = new WebSocket(wsUrl, {
      headers: authHeaders(),
      handshakeTimeout: 5000,
    });

    const acks = [];
    let settled = false;
    let settleTimer = null;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${messages.length} WS acks (got ${acks.length})`));
      }
    }, timeoutMs);

    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(settleTimer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve({ acks, protocol: acks.length >= messages.length ? "acked" : "ready" });
    };

    ws.on("error", (err) => finish(new Error(`WebSocket error: ${err.message}`)));

    ws.on("open", () => {
      for (const msg of messages) {
        ws.send(JSON.stringify(msg));
      }
    });

    ws.on("message", (raw) => {
      let parsed;
      try {
        parsed = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }
      // Ignore unsolicited hello/status frames if present; collect ack/error frames
      if (parsed.type === "hello" || parsed.type === "connected" || parsed.type === "welcome") {
        return;
      }
      if (parsed.type === "ready") {
        // Live SimDeck handshake: frames were already written on open; give errors time to surface.
        settleTimer = setTimeout(() => finish(null), LIVE_SETTLE_MS);
        return;
      }
      if (parsed.ok === false || parsed.error) {
        finish(new Error(`Control WS returned error: ${JSON.stringify(parsed)}`));
        return;
      }
      acks.push(parsed);
      if (acks.length >= messages.length) {
        finish(null);
      }
    });

    ws.on("close", (code) => {
      if (!settled && acks.length < messages.length) {
        finish(new Error(`WebSocket closed early (code ${code}) after ${acks.length}/${messages.length} acks`));
      }
    });
  });
}

function extractSessionInfo(payload) {
  const s = payload?.session || payload || {};
  return {
    id: s.id || s.sessionId || null,
    udid: s.udid || s.simulatorUdid || s.simulator?.udid || null,
    name: s.name || s.simulatorName || s.simulator?.name || null,
  };
}

async function main() {
  const startAll = Date.now();
  console.log(`\n=== SimGrid End-to-End Smoke Test ===`);
  console.log(`Target : ${BASE_URL}`);
  console.log(`Auth   : ${API_KEY ? "X-SimGrid-Key configured" : "none"}\n`);

  let sessionUdid = null;

  try {
    // 1. Health check
    await runStep("GET /api/v1/health", async () => {
      const res = await apiRequest("/api/v1/health");
      assert(res.status === 200, `Expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
      assert(res.json && (res.json.ok === true || res.json.status === "ok" || res.json.healthy === true), "Health response not ok");
      const mode = res.json.mode || "unknown";
      return `mode=${mode}`;
    });

    // 2. Pool status + economics
    await runStep("GET /api/v1/pool", async () => {
      const res = await apiRequest("/api/v1/pool");
      assert(res.status === 200, `Expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
      const pool = res.json || {};
      const sims = Array.isArray(pool.simulators) ? pool.simulators : Array.isArray(pool.devices) ? pool.devices : [];
      assert(sims.length > 0, "Expected at least 1 simulator in pool");
      const booted =
        pool.summary?.booted ??
        pool.counts?.booted ??
        pool.booted ??
        sims.filter((d) => String(d.state).toLowerCase() === "booted").length;
      const simMemSumGb = sims.reduce((acc, d) => acc + (Number(d.memoryMb) || 0), 0) / 1024;
      // Live telemetry has no per-simulator footprint; whole-host usage must not be labelled simRAM.
      const simRamGb =
        pool.host?.simFootprintGb ??
        pool.telemetry?.fleetRamGb ??
        pool.telemetry?.totalSimRamGb ??
        (simMemSumGb > 0 ? Number(simMemSumGb.toFixed(2)) : null);
      const ramLabel = simRamGb != null ? "simRAM" : "hostRAMused";
      const ramGb = simRamGb ?? pool.host?.ramUsedGb ?? "n/a";
      const hostRamGb = pool.host?.hostRamGb ?? 64;
      const costHr =
        pool.economics?.costPerSimHourUsd ??
        pool.economics?.simgridCapacityPerSimHourUsd ??
        pool.economics?.costPerSimHour ??
        pool.unitEconomics?.costPerSimHourUsd ??
        0.0625;
      return `booted=${booted}/${sims.length}, ${ramLabel}=${ramGb}GB/${hostRamGb}GB, cost=$${Number(costHr).toFixed(4)}/sim-hr`;
    });

    // 3. Acquire session
    const acquired = await runStep("POST /api/v1/sessions (owner=rork-smoke)", async () => {
      const res = await apiRequest("/api/v1/sessions", {
        method: "POST",
        body: { owner: "rork-smoke" },
      });
      assert(res.status === 200 || res.status === 201, `Expected 200/201, got ${res.status}: ${res.text.slice(0, 200)}`);
      const info = extractSessionInfo(res.json);
      assert(info.id, `Missing session id in response: ${res.text.slice(0, 200)}`);
      assert(info.udid, `Missing simulator udid in response: ${res.text.slice(0, 200)}`);
      activeSessionId = info.id;
      sessionUdid = info.udid;
      return `session=${info.id}, sim=${info.name || info.udid}`;
    });

    if (acquired && activeSessionId) {
      // 4. Execute actions: openUrl, tap, toggleAppearance, home
      const actions = [
        { label: "openUrl", payload: { action: "openUrl", url: "https://rork.app" } },
        { label: "tap", payload: { action: "tap", x: 196, y: 426 } },
        { label: "toggleAppearance", payload: { action: "toggleAppearance" } },
        { label: "home", payload: { action: "home" } },
      ];

      for (const act of actions) {
        await runStep(`POST /api/v1/sessions/:id/action (${act.label})`, async () => {
          const res = await apiRequest(`/api/v1/sessions/${encodeURIComponent(activeSessionId)}/action`, {
            method: "POST",
            body: act.payload,
          });
          assert(res.status === 200, `Expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
          return `action=${act.label}`;
        });
      }

      // 5. Screenshot PNG header verification
      await runStep("GET /api/v1/sessions/:id/screenshot.png", async () => {
        const res = await apiRequest(`/api/v1/sessions/${encodeURIComponent(activeSessionId)}/screenshot.png`, {
          binary: true,
        });
        assert(res.status === 200, `Expected 200, got ${res.status}`);
        assert(res.buffer.length >= 8, `PNG too small (${res.buffer.length} bytes)`);
        assert(
          res.buffer.subarray(0, 8).equals(PNG_SIGNATURE),
          `Invalid PNG header: ${res.buffer.subarray(0, 8).toString("hex")}`
        );
        return `valid PNG (${res.buffer.length} bytes)`;
      });

      // 6. Accessibility tree
      await runStep("GET /api/v1/sessions/:id/accessibility-tree", async () => {
        const res = await apiRequest(`/api/v1/sessions/${encodeURIComponent(activeSessionId)}/accessibility-tree`);
        assert(res.status === 200, `Expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
        assert(res.json && typeof res.json === "object", "Expected JSON accessibility tree");
        return `keys=${Object.keys(res.json).slice(0, 4).join(",")}`;
      });
    }

    // 7. WebSocket touch sequence (began -> moved -> ended)
    if (sessionUdid) {
      await runStep("WS /simdeck/api/simulators/:udid/control (touch began->moved->ended)", async () => {
        const { acks, protocol } = await sendControlSequence(sessionUdid, [
          { type: "touch", x: 0.5, y: 0.5, phase: "began" },
          { type: "touch", x: 0.55, y: 0.45, phase: "moved" },
          { type: "touch", x: 0.6, y: 0.4, phase: "ended" },
        ]);
        if (protocol === "ready") {
          return "SimDeck ready handshake, 3 touch frames accepted (live SimDeck sends no per-frame acks)";
        }
        assert(acks.length === 3, `Expected 3 acks, got ${acks.length}`);
        return `received ${acks.length}/3 touch acks`;
      });
    }

    // 8. Fleet broadcast
    await runStep("POST /api/v1/fleet/broadcast ({ action: home })", async () => {
      const res = await apiRequest("/api/v1/fleet/broadcast", {
        method: "POST",
        body: { action: "home" },
      });
      assert(res.status === 200, `Expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
      const count = res.json?.count ?? res.json?.succeeded ?? res.json?.results?.length ?? "all";
      return `broadcasted=${count}`;
    });

    // 9. Release session
    if (activeSessionId) {
      await runStep("DELETE /api/v1/sessions/:id?reset=true", async () => {
        const res = await apiRequest(`/api/v1/sessions/${encodeURIComponent(activeSessionId)}?reset=true`, {
          method: "DELETE",
        });
        assert(res.status === 200 || res.status === 204, `Expected 200/204, got ${res.status}: ${res.text.slice(0, 200)}`);
        releasedInTest = true;
        return `released=${activeSessionId}`;
      });
    }
  } finally {
    // Safety net: never leave a leaked simulator lease if an intermediate step failed
    if (activeSessionId && !releasedInTest) {
      try {
        await apiRequest(`/api/v1/sessions/${encodeURIComponent(activeSessionId)}?reset=true`, {
          method: "DELETE",
          timeoutMs: 5000,
        });
      } catch {
        // best-effort cleanup
      }
    }
  }

  const totalMs = Date.now() - startAll;
  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;

  console.log(`\n--------------------------------------------------`);
  console.log(`Summary: ${passedCount}/${results.length} passed, ${failedCount} failed (${totalMs}ms)`);
  console.log(`--------------------------------------------------\n`);

  process.exit(failedCount === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`\nFatal smoke-test error: ${err?.stack || err}`);
  process.exit(1);
});

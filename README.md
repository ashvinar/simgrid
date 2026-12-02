# SimGrid — High-Density iOS Simulator WebRTC Grid & Multi-Tenant Session Plane

> **16+ live iPhone 17 (iOS 27.0) simulators on a single Apple Silicon Mac (`m5-pro-64g`) at `$0.0625/sim-hr`** — **57.6x cheaper than Appetize.io** and **76.8x cheaper than Limrun**.

Built on **`simslim 0.15.0`** (4.5x RAM & process reduction) + **`SimDeck 0.2.1`** (hardware-accelerated WebRTC streaming, millisecond WebSocket touch/key control, and structured automation actions) + **APFS copy-on-write cloning**.

---

## Architecture

```text
  ┌─────────────────────────────────────────────────────────────────────────┐
  │  Clients: Dashboard UI (16x WebRTC Grid) · Rork · Vibecode · Replit ·  │
  │           Autonomous AI Agents (HTTP REST + WebRTC + Control WebSocket) │
  └───────────────────────────────────┬─────────────────────────────────────┘
                                      │ HTTPS / WSS (Direct or cloudflared)
                                      ▼
  ┌─────────────────────────────────────────────────────────────────────────┐
  │  SimGrid Control Plane  (Node.js 22 · :8787 · optional X-SimGrid-Key)   │
  │  ┌──────────────────────┐ ┌─────────────────────┐ ┌──────────────────┐  │
  │  │ Multi-Tenant Session │ │ Live Host & Fleet   │ │ SimDeck HTTP/WS  │  │
  │  │ Lease Pool + Reaper  │ │ Telemetry & Unit    │ │ Reverse Proxy    │  │
  │  │ (/api/v1/sessions)   │ │ Economics Engine    │ │ (/simdeck/api/*) │  │
  │  └──────────┬───────────┘ └──────────┬──────────┘ └────────┬─────────┘  │
  └─────────────┼────────────────────────┼─────────────────────┼────────────┘
                │                        │                     │
                └────────────────────────┼─────────────────────┘
                                         │ X-SimDeck-Token / Bearer (localhost)
                                         ▼
  ┌─────────────────────────────────────────────────────────────────────────┐
  │  SimDeck Daemon v0.2.1  (http://127.0.0.1:4310)                         │
  │  • WebRTC SDP/ICE Signaling   (/api/simulators/:udid/webrtc/offer)      │
  │  • Low-Latency Control WS     (/api/simulators/:udid/control)           │
  │  • Structured Automation API  (/api/simulators/:udid/action)            │
  │  • PNG Capture & A11y Tree    (/screenshot.png · /accessibility-tree)   │
  └───────────────────────────────────┬─────────────────────────────────────┘
                                      │ CoreSimulator + HID + Metal/VideoToolbox
                                      ▼
  ┌─────────────────────────────────────────────────────────────────────────┐
  │  ashvin-mac (Apple M5 Pro · 64 GB Unified RAM · $1.00/hr)               │
  │  APFS Clones: simgrid-01 .. simgrid-16 (iPhone 17 · iOS 27.0)           │
  │  Slimmed via simslim 0.15.0 -> 9.11 GB total RAM · 54.89 GB headroom    │
  └─────────────────────────────────────────────────────────────────────────┘
```

---

## Verified Empirical Benchmarks (`ashvin-mac` — `m5-pro-64g`)

Measured on **Apple M5 Pro · 64 GB RAM · iOS 27.0 · iPhone 17 · `simslim 0.15.0` · `simdeck 0.2.1`**.
The tables below describe an **idle, freshly booted fleet**. For the fleet under load (all 16 driven by
`choreo-16.mjs` with 16 live H.264 streams: delivered fps, stalls, encoder health, per-simulator memory,
host CPU), see [`BENCHMARK_LIVE.md`](BENCHMARK_LIVE.md) and the raw JSON in [`benchmarks/`](benchmarks/).

### Single-Simulator Footprint: Stock vs. Slimmed

| Metric | Stock iPhone 17 (iOS 27.0) | Slimmed (`simslim 0.15.0`) | Improvement |
| --- | ---: | ---: | ---: |
| **Active Processes / Sim** | `286` procs | **`66` procs** | **4.33x fewer** |
| **Physical RAM (`phys_footprint`)** | `2,560 MB` (`2.50 GB`) | **`565 MB` (`0.552 GB`)** | **4.5x smaller** |

### 16-Simulator Live Fleet (`simgrid-01..simgrid-16`)

| Metric | Verified Measurement (`ashvin-mac`) |
| --- | ---: |
| **Concurrent Booted Simulators** | `16` (`simgrid-01` .. `simgrid-16`) |
| **Parallel Cold-Boot Wall Time** | `68.93 s` (all 16 concurrently) |
| **Total Fleet RAM** | `9.11 GB` (`583 MB` avg/sim · `67` avg procs/sim) |
| **Host RAM Free / Headroom** | `69.0%` free (`54.89 GB` headroom · `12 MB` swap) |
| **Host CPU Idle** | `61.3%` idle |
| **Dedicated Host Rate** | `$1.00 / hr` (`$730 / mo` @ 730 hrs) |
| **Effective Unit Cost (16 sims)** | **`$0.0625 / sim-hr`** (`$0.001042 / sim-min`) |

### Unit Economics vs. Cloud Incumbents

| Platform / Density | Cost / Sim-Hr | Cost / Sim-Min | Relative Cost vs. SimGrid-16 |
| --- | ---: | ---: | ---: |
| **SimGrid (24 sims / `m5-pro-64g`)** | `$0.0417` | `$0.000694` | `0.67x` |
| **SimGrid (16 sims / `m5-pro-64g`)** | **`$0.0625`** | **`$0.001042`** | **`1.0x` (baseline)** |
| **Appetize.io** | `$3.6000` | `$0.060000` | **57.6x more expensive** |
| **Limrun** | `$4.8000` | `$0.080000` | **76.8x more expensive** |

---

## 1-Command Deploy on `ashvin-mac`

### Launch Live Server + Public Cloudflare Quick Tunnel

```bash
./scripts/start-ashvin-mac.sh --tunnel
```

### Common Operational Flags

```bash
# Preflight hardware, binaries, ulimit, and fleet check (no daemons started)
./scripts/start-ashvin-mac.sh --check-only

# Parallel-boot any shutdown simgrid-01..16 sims, tune SimDeck quality/codec, protect with API key
./scripts/start-ashvin-mac.sh \
  --boot-fleet \
  --port 8787 \
  --quality low \
  --codec auto \
  --api-key "replace-with-strong-secret" \
  --tunnel
```

What `start-ashvin-mac.sh` automates:
1. Raises `ulimit -n 65536` for 16+ simultaneous WebRTC streams and WebSocket proxies.
2. Verifies `node`, `simdeck`, `jq`, `xcrun simctl`, and (when `--tunnel`) `cloudflared`.
3. Optionally parallel-boots any shutdown `simgrid-01..16` simulators (`--boot-fleet`).
4. Verifies or starts the `simdeck` daemon (`simdeck service start --video-codec auto --stream-quality low`) and extracts `SIMDECK_URL` & `SIMDECK_TOKEN`.
5. Installs production deps if `node_modules` is absent, boots `SIMGRID_MODE=live node server/index.mjs`, waits for `GET /api/v1/health`, starts `cloudflared` (printing the live `https://*.trycloudflare.com` URL), and traps `SIGINT`/`SIGTERM` for clean shutdown.

### Provision a Fresh Apple Silicon Mac (Golden Image + APFS Clones)

```bash
./scripts/fleet-provision.sh \
  --count 16 \
  --prefix simgrid \
  --device "iPhone 17" \
  --runtime "iOS-27-0" \
  --benchmark
```

Creates a golden simulator, benchmarks stock vs. `simslim on`, shuts down cleanly, APFS-clones `simgrid-01..16`, parallel-boots all 16 with exact wall-clock timing, and prints the live RAM / process / `$/sim-hr` report.

---

## Local Mock Preview & Verification Commands

Run SimGrid on Linux or macOS without physical simulators using the built-in 16-simulator mock backend:

```bash
# 1. Start local mock server (http://127.0.0.1:8787)
npm run start:mock

# 2. Run automated integration test suite (node:test + node:assert/strict + ws)
npm test

# 3. Run standalone end-to-end smoke test against local or tunneled SimGrid
SIMGRID_URL=http://127.0.0.1:8787 npm run smoke

# 4. Live only: attach one headless viewer per simulator to the H.264 bridge and measure what a
#    browser tile receives (fps, first frame, stalls) plus SimDeck encoder, host and per-sim stats
npm run bench -- --duration 60 --profile low --fps 15 --out benchmarks/raw/my-run.json

# Run by the launcher on every start: turn off the simulator log subsystem that floods a driven
# fleet (cut logging CPU from 3.9 to 2.3 cores on ashvin-mac). `--reset` restores the default.
./scripts/quiet-sim-logs.sh

# 5. Live only: drive all 16 and record per-action p50/p95 latency
npm run demo -- --rounds 3 --json benchmarks/raw/my-choreo.json

# Against a live tunneled ashvin-mac protected with SIMGRID_API_KEY:
SIMGRID_URL=https://<id>.trycloudflare.com SIMGRID_API_KEY=<key> npm run smoke
```

---

## Multi-Tenant Session API Reference

Designed for **Rork**, **Vibecode**, **Replit Mobile**, and **Autonomous AI Agents** that need sub-second simulator leases with automatic TTL reaping and clean reset on release.

### Authentication

When `SIMGRID_API_KEY` is configured on the server:
- `GET /api/v1/health` remains **public (`200`)** for load balancers and uptime monitors.
- All other `/api/v1/*` and `/simdeck/*` routes require header `X-SimGrid-Key: <key>` (or `Authorization: Bearer <key>`), returning `401 Unauthorized` if missing/invalid.

### Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/health` | Liveness, mode (`live`/`mock`), SimDeck reachability, booted count |
| `GET` | `/api/v1/pool` | Fleet inventory (`simgrid-01..16`), lease states, host telemetry, unit economics |
| `GET` | `/api/v1/benchmarks` | Empirical Stock vs. Slimmed, 16-sim fleet metrics, Appetize/Limrun comparisons & presets |
| `POST` | `/api/v1/sessions` | Acquire a free simulator (or request specific `udid`); returns `409` on conflict/exhaustion |
| `GET` | `/api/v1/sessions` | List active tenant leases |
| `GET` | `/api/v1/sessions/:id` | Inspect a specific session lease & connection URLs |
| `POST` | `/api/v1/sessions/:id/heartbeat` | Extend session TTL |
| `POST` | `/api/v1/sessions/:id/action` | Execute a SimDeck v0.2.1 automation action on the leased simulator |
| `GET` | `/api/v1/sessions/:id/screenshot.png` | Capture live PNG screenshot (`image/png`, optional `?bezel=true`) |
| `GET` | `/api/v1/sessions/:id/accessibility-tree` | Fetch live iOS accessibility hierarchy JSON (for agent grounding) |
| `POST` | `/api/v1/sessions/:id/install` | Install `.app` / `.ipa` from local path or binary upload |
| `DELETE` | `/api/v1/sessions/:id?reset=true` | Release lease back to pool (with optional `reset=true` to return home/clean state) |
| `POST` | `/api/v1/fleet/broadcast` | Fan out an action (e.g. `{ "action": "home" }` or `{ "action": "openUrl", "url": "..." }`) across all booted simulators |

### Example Tenant Lifecycle (`curl`)

```bash
BASE="http://127.0.0.1:8787"
KEY_HDR=(-H "X-SimGrid-Key: $SIMGRID_API_KEY") # omit if auth disabled

# 1. Acquire a session (optional: "udid", "ttlSeconds", "metadata")
SESSION=$(curl -fsS -X POST "${KEY_HDR[@]}" -H "Content-Type: application/json" \
  -d '{"owner":"rork-agent","ttlSeconds":300}' \
  "$BASE/api/v1/sessions")
SID=$(echo "$SESSION" | jq -r '.id // .session.id')

# 2. Drive the simulator (openUrl, tap, toggleAppearance, home)
curl -fsS -X POST "${KEY_HDR[@]}" -H "Content-Type: application/json" \
  -d '{"action":"openUrl","url":"https://rork.app"}' \
  "$BASE/api/v1/sessions/$SID/action"

curl -fsS -X POST "${KEY_HDR[@]}" -H "Content-Type: application/json" \
  -d '{"action":"tap","x":196,"y":426}' \
  "$BASE/api/v1/sessions/$SID/action"

# 3. Capture PNG & Accessibility Tree for vision/DOM grounding
curl -fsS "${KEY_HDR[@]}" "$BASE/api/v1/sessions/$SID/screenshot.png" -o frame.png
curl -fsS "${KEY_HDR[@]}" "$BASE/api/v1/sessions/$SID/accessibility-tree" | jq .

# 4. Keep lease alive, then release cleanly
curl -fsS -X POST "${KEY_HDR[@]}" "$BASE/api/v1/sessions/$SID/heartbeat"
curl -fsS -X DELETE "${KEY_HDR[@]}" "$BASE/api/v1/sessions/$SID?reset=true"
```

---

## SimDeck v0.2.1 Protocol Reference (Proxied under `/simdeck/*`)

SimGrid transparently proxies SimDeck v0.2.1 HTTP and WebSocket routes while injecting `X-SimDeck-Token` / `Authorization: Bearer` server-side so browsers and remote tenants never touch raw daemon credentials.

### 1. WebRTC Video Streaming

| Method | Proxied Path | Payload / Behavior |
| --- | --- | --- |
| `POST` | `/simdeck/api/simulators/:udid/webrtc/offer` | Exchange SDP offer (`{ sdp, type: "offer" }`) -> returns SDP answer (`{ sdp, type: "answer", iceServers? }`) |
| `POST` | `/simdeck/api/stream/quality` | Global stream tuning (`{ preset: "low"|"medium"|"high", codec, fps, maxBitrate }`) |

### 2. Real-Time Control WebSocket (`/simdeck/api/simulators/:udid/control`)

Connect via `ws://<host>/simdeck/api/simulators/:udid/control` (or `wss://` over tunnel). Send JSON frames matching the SimDeck v0.2.1 `ControlMessage` discriminated union (`type` field):

| `type` | Required / Key Fields | Example JSON |
| --- | --- | --- |
| `touch` | `x`, `y`, `phase` (`began`\|`moved`\|`ended`\|`cancelled`) | `{"type":"touch","x":0.5,"y":0.5,"phase":"began"}` |
| `edgeTouch` | `edge` (`top`\|`bottom`\|`left`\|`right`) or `x`,`y`, `phase` | `{"type":"edgeTouch","edge":"bottom","phase":"began"}` |
| `multiTouch` | `touches`: `[{ id, x, y, phase }]` | `{"type":"multiTouch","touches":[{"id":1,"x":0.4,"y":0.5},{"id":2,"x":0.6,"y":0.5}]}` |
| `key` | `key` \| `text` \| `keyCode` \| `hidCode` | `{"type":"key","text":"hello"}` |
| `button` | `button` (`home`\|`lock`\|`side`\|`volumeUp`\|`volumeDown`\|`siri`\|`action`) | `{"type":"button","button":"lock"}` |
| `scroll` | `deltaX` / `deltaY` (or `dx` / `dy`) | `{"type":"scroll","deltaX":0,"deltaY":-120}` |
| `crown` | `delta` | `{"type":"crown","delta":0.25}` |
| `streamControl` | `action` (`start`\|`stop`\|`pause`\|`resume`\|`requestKeyframe`) or `paused`/`fps` | `{"type":"streamControl","action":"requestKeyframe"}` |
| `streamQuality` | `preset`, `fps`, `bitrate`, `maxBitrate`, `scale`, `quality`, `codec` | `{"type":"streamQuality","preset":"low","fps":30}` |
| Hardware / UI | `home`, `appSwitcher`, `rotateLeft`, `rotateRight`, `toggleAppearance`, `dismissKeyboard`, `toggleSoftwareKeyboard` | `{"type":"home"}` |

Every valid control frame returns a JSON ack (`{ ok: true, type, udid, ... }`).

### 3. Structured Automation Actions (`/api/v1/sessions/:id/action` & `/simdeck/api/simulators/:udid/action`)

Supported SimDeck v0.2.1 action tags (39 total):
- **Gestures & Input:** `tap`, `doubleTap`, `longPress`, `swipe`, `drag`, `pinch`, `type`, `key`, `keyCombo`, `clipboard`, `shake`
- **System & Hardware:** `home`, `lock`, `button`, `volumeUp`, `volumeDown`, `appSwitcher`, `dismissKeyboard`, `toggleSoftwareKeyboard`, `rotateLeft`, `rotateRight`, `toggleAppearance`, `biometric`
- **App Lifecycle & Environment:** `openUrl`, `launch`, `terminate`, `install`, `uninstall`, `clearKeychain`, `setLocation`, `statusBar`, `pushNotification`
- **Inspection & Flows:** `screenshot`, `accessibilityTree`, `query`, `assert`, `waitFor`, `sleep`, `batch`

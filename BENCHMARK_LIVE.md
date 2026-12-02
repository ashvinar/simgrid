# SimGrid live benchmark — `ashvin-mac`, 2026-12-01/02

All numbers below were measured on the running stack; nothing is modelled. Raw JSON for every run is
in [`benchmarks/raw/`](benchmarks/raw/) (index: [`benchmarks/README.md`](benchmarks/README.md)).

| | |
|---|---|
| Host | Mount Thor bare-metal Apple M5 Pro (18 cores: 6 + 12), 64 GB, macOS 27.0 |
| Fleet | 16 × iPhone 17 simulators `SimGrid-01..16`, iOS 27.0, `simslim 0.15.0` |
| Stack | `simdeck 0.2.1` daemon on :4310 → SimGrid server on :8787 → loopback WebRTC→WS H.264 bridge (`werift`) |
| Load | `scripts/choreo-16.mjs --loop`: all 16 leased across 4 tenants and driven in parallel |
| Viewers | `scripts/bench-live.mjs`: one headless viewer per simulator on `WS /api/v1/simulators/:udid/h264` |

## 1. Answer first

**As found, the bridge was not delivering smooth video.** With all 16 simulators driven by choreo and
16 viewers attached: 15 of 16 streams produced video, at 11.4–13.4 fps against a 15 fps target, with
2–3 freezes of 1.6–3.2 s per stream every 30 s and a host load average of 82 on 18 cores. SimDeck's
`active_streams` was 0 only because nothing was watching; the bridge connects on demand.

**After the fixes in this change**, same load: 16 of 16 streams, 13.0–13.8 fps, first frame in 3.2 s
(p50) instead of 5.3 s, no offer failures. **The pipeline itself reaches the target**: with the fleet
idle it holds a flat 15.0 fps on all 16 streams with zero stalls and a 74 ms p95 frame gap.

**What is still not smooth:** every time choreo fires an action at all 16 simulators in the same
instant (home, launch/openUrl, swipe), each stream freezes once. Those freezes are the only stalls
left; none occur between bursts. They are the host hitting 0 % idle CPU for 1–1.5 s, not the bridge
or the encoder (section 6). A second round of work (section 8) cut the time streams spend frozen
from 21 % to 12–15 % by removing a simulator log flood, and made the first frame instant for a
simulator that has just been leased.

**No SimDeck encoder is `strained`/`overloaded` on `auto` or `software`. On `hardware` 13 of 16 are.**
Keep `--video-codec auto`. `--stream-quality tiny` produces the same 330×720 stream as `low` and is
not smoother (section 5).

| 16 streams, `auto`, `low`@15, choreo running | As found | Fixed | Fixed + tuned |
|---|---:|---:|---:|
| Streams with video | 15 / 16 | 16 / 16 | 16 / 16 |
| Delivered fps (min / p50 / max) | 11.4 / 12.0 / 13.4 | 12.7 / 13.7 / 13.9 | 13.0 / 13.7 / 13.8 |
| First frame p50 / p95 | 5.3 s / 8.1 s | 4.3 s / 5.0 s | 3.2 s / 3.9 s |
| Frame gap p95 (ideal 67 ms) | 170 ms | 139 ms | 105 ms |
| Offers failed at SimDeck (HTTP 500) | 5 of 16 | 0 | 0 |
| Encoder overload state | 16 nominal | 16 nominal | 16 nominal |
| Host load average (1 min) | 82 | 63 | 35 |
| `swipe` actions succeeding | 0 % | 100 % | 100 % |
| Accessibility trees returned non-empty | not recorded | 63–86 % | 100 % |
| Run | `00` (30 s) | `30` (90 s) | `40` (90 s) |

Host load and CPU-idle figures are single samples taken mid-run and move a lot with the choreo stage
they land in (idle ranged 11–64 % and load 35–68 across the fixed-build runs); treat them as indicative. Stall counts are not in this
table because they scale with how many action bursts fall inside the window; see section 6.

## 2. The telemetry that was asked for

Captured while choreo was driving all 16 and 16 H.264 streams were live (tuned build). Verbatim
command output: [`41-tuned-telemetry-commands.txt`](benchmarks/raw/41-tuned-telemetry-commands.txt);
the as-fixed equivalent is `31-fixed-telemetry-commands.txt`.

**`/api/v1/pool`** — `mode: live`, 16 total / 16 booted / 16 leased / 0 idle, 16 active sessions,
50.87 sim-minutes served, `$0.0625`/sim-hr (`$1.00`/hr host ÷ 16). Host: 58.1 % CPU used (30.0 user,
28.1 sys, 41.9 idle), 47.6 GB RAM used, 34.8 MB swap, load 32.1 / 26.1 / 29.6, simulator footprint
21.87 GB.

**SimDeck `/api/metrics`** — `active_streams: 16`; all 16 encoders `overloadState: nominal`,
`overloaded: false`; 15 × `org.videolan.x264` (software) and 1 × VideoToolbox (the single hardware
slot `auto` hands out), `localStreamTargetFps: 15`.

**Host** (`top -l 2`, `vm_stat`, `sysctl vm.swapusage`, second `top` sample):

| | As found (`00`) | Tuned, under choreo (`40`) | Tuned, fleet idle + 16 streams (`10`) |
|---|---:|---:|---:|
| Load average 1 min | 82.4 | 35.4 | 8.7 |
| CPU user / sys / idle | 34 / 33 / 33 % | 20 / 17 / 64 % | 7 / 9 / 83 % |
| Processes / threads | 2140 / 8011 | 1882 / 8426 | 1938 / 6962 |
| PhysMem used (wired, compressor) | 61 G (8.4 G, 29 G) | 62 G (7.1 G, 29 G) | 59 G (5.8 G, 28 G) |
| Swap used | 3.3 MB | 34.8 MB | 34.8 MB |
| Simulator processes (16 sims) | 1710 | 1543 | 1618 |
| Simulator phys_footprint (16 sims) | 21.2 GB | 21.7 GB | 21.1 GB |

24 GB of the 29 GB in the memory compressor is not SimGrid: an idle MLX model server
(`thormoe/chat_app.py --model 30b`, PID 72824) holds a 24 GB footprint. The 16 simulators account for
about 21–22 GB.

**Per simulator** (tuned build, choreo running, run `40`):

| Simulator | Processes | phys_footprint (MB) | RSS (MB) | CPU % | Stream fps | Gap p95 (ms) |
|---|---:|---:|---:|---:|---:|---:|
| SimGrid-01 | 92 | 1093 | 9803 | 36.5 | 13.7 | 106.0 |
| SimGrid-02 | 95 | 1233 | 10571 | 33.7 | 13.7 | 104.7 |
| SimGrid-03 | 95 | 1384 | 11053 | 37.8 | 13.7 | 103.8 |
| SimGrid-04 | 97 | 1497 | 11803 | 32.8 | 13.0 | 100.8 |
| SimGrid-05 | 95 | 1281 | 11043 | 35.9 | 13.8 | 95.1 |
| SimGrid-06 | 93 | 1237 | 10557 | 34.3 | 13.7 | 97.9 |
| SimGrid-07 | 95 | 1488 | 11237 | 48.5 | 13.8 | 102.4 |
| SimGrid-08 | 99 | 1585 | 12006 | 26.9 | 13.7 | 103.4 |
| SimGrid-09 | 96 | 1672 | 11668 | 34.7 | 13.7 | 105.8 |
| SimGrid-10 | 96 | 1516 | 11395 | 49.0 | 13.8 | 105.8 |
| SimGrid-11 | 96 | 1738 | 11423 | 50.0 | 13.8 | 102.2 |
| SimGrid-12 | 98 | 1354 | 11521 | 29.5 | 13.7 | 108.3 |
| SimGrid-13 | 99 | 1325 | 11406 | 30.1 | 13.6 | 104.8 |
| SimGrid-14 | 101 | 1340 | 11476 | 11.7 | 13.7 | 104.9 |
| SimGrid-15 | 98 | 1239 | 10869 | 21.3 | 13.7 | 109.3 |
| SimGrid-16 | 98 | 1284 | 11305 | 12.4 | 13.7 | 104.0 |
| **Fleet** | **1543** | **22 262** (21.7 GB) | **179 139** | **525** | | |

Average per simulator under this workload: **96 processes, 1.39 GB phys_footprint.** As found it was
107 processes and 1.36 GB (1.89 GB on the simulator running Maps). `phys_footprint` is top's MEM
column, the figure Activity Monitor shows. RSS is listed because it was asked for, but summed RSS
(175 GB on a 64 GB machine) counts the shared dyld cache once per process and is not a usable total.
The README's 583 MB / 67 processes per simulator are idle, freshly booted figures; under a Safari and
native-app workload each simulator is 2.4× that.

**`choreo-16.mjs` action latencies** (per-request, across all 16 simulators and all rounds):

| Stage | As found | Fixed, 11 rounds (`26`) p50 / p95 | Tuned, 4 rounds (`42`) p50 / p95 |
|---|---|---:|---:|
| `home` ×16 | not recoverable¹ | 1616 / 3963 ms | 1497 / 3724 ms |
| `toggleAppearance` (staggered wave) | not recoverable¹ | 740 / 1700 ms | 334 / 1048 ms |
| `launch` / `openUrl` ×16 | not recoverable¹ | 3194 / 4166 ms | 2305 / 3319 ms |
| `swipe` ×16 | **failed 16/16 every round** | 4715 / 6247 ms | 3662 / 4860 ms |
| accessibility tree ×16 | not recoverable¹ | 8273 / 12 246 ms, 37 % empty | 14 430 / 18 934 ms, 0 % empty |

¹ The loop that was running wrote only to an interactive terminal. `choreo-16.mjs` now takes
`--json <file>` and that is where the other columns come from.

These are slow for what they are: a single `home` press costs 0.7–1.1 s inside SimDeck even with
nothing else running (measured one at a time on an idle fleet). That time is SimDeck's, not SimGrid's.

## 3. What was wrong, and what changed

| # | Finding | Evidence | Change |
|---|---|---|---|
| 1 | **Maps log storm.** The `claude-agent` cohort launched `com.apple.Maps`. On the slimmed runtime Maps spins reconnecting to the navigation service, logging ~17 000 lines/s. | Maps 55–160 % CPU, that simulator's `diagnosticd` 120 % (1 GB RSS), host `diagnosticd` 114 %; `log stream` showed 50 504 lines in 3 s, 15 after terminating Maps. | `choreo-16.mjs` launches Calendar instead. With only that changed, load fell from 82 to 9 and CPU idle rose from 33 % to 60 %. Later runs sit at load 35–68 because swipes (item 5), which used to fail instantly, now do real scrolling work on all 16. |
| 2 | **Concurrent offers time out.** SimDeck holds `POST /webrtc/offer` until the encoder emits a keyframe and fails it with HTTP 500 after 5 s. Sixteen at once: 5–6 fail. | Direct probe: 6/16 `Timed out waiting for a device H.264 keyframe.` | Bridge admits 4 offers at a time. Of 1/2/4/8, 4 was the only limit with no timed-out offer in both rounds. |
| 3 | **Retry was accidental, and one tile could freeze for good.** A failed offer was retried only because closing the peer happened to fire a "closed" event. A reconnected peer sometimes received keyframes on request and nothing else. | Baseline: SimGrid-07 got 1 frame in 30 s. Hardware run: one stream at 0.5 fps. | Explicit reconnect with backoff (0.5 s → 5 s), a fresh client id per attempt, and a watchdog that rebuilds the peer after 10 s without a delta frame. |
| 4 | **Late joiners decoded against the wrong reference.** A new viewer got the cached keyframe and then live delta frames that depend on frames it never received. | Code reading; `h264-bridge.mjs`. | The cached keyframe is still sent for an instant picture, but deltas wait for the next real keyframe. |
| 5 | **`swipe` never worked live.** SimGrid forwards `fromX/fromY/toX/toY`; SimDeck 0.2.1 requires `startX/startY/endX/endY`. | SimDeck: `400 Invalid action payload: missing field startX`. Choreo: 0/16. | `toSimDeckActionPayload()` in `simdeck-client.mjs`. Verified by screenshot diff; choreo now 16/16. |
| 6 | **Pool CPU was a hard-coded fallback.** `top -l 1 -n 0` exceeded its 2.5 s timeout with ~2100 processes, so `/api/v1/pool` reported `18 / 12 / 70` regardless of load. | Baseline pool said 70 % idle while `top` said 33 %. | CPU comes from `os.cpus()` tick deltas; no subprocess, and `null` rather than a guess if unavailable. |
| 7 | **Per-simulator memory was a canned constant in live mode** (583 MB, 67 processes each, "simRAM 9.11 GB"). | Measured 1.1–1.9 GB and 92–109 processes. | The server measures each simulator's process tree (`ps` + `top`, cached 30 s) and reports `memoryMb`, `processCount`, `host.simFootprintGb`. Launcher and smoke output no longer label whole-host RAM as simulator RAM. |
| 8 | **Accessibility snapshots time out under parallel load.** SimDeck takes them one at a time (~0.4 s each) and gives up 8 s after receiving a request. | 16 at once: p50 4.1 s, p95 6.7 s idle; under choreo 37 % came back with empty `roots`. Daemon lifetime: 1275 of 3097 timed out. | SimGrid queues them 2 at a time. Same ~7 s for all 16, but none reach SimDeck's timeout: 64/64 non-empty. Choreo now counts an empty tree as a failure. |
| 9 | **Fleet broadcast froze every stream.** | `home` on all 16 at once: every stream stalled 1.4–2.5 s. Four at a time: no stall, per-action p50 959 ms vs 1370 ms. | `POST /api/v1/fleet/broadcast` fans out 4 at a time (fleet wall time 4.1 s instead of 2.7 s). |
| 10 | **Every viewer paid encoder start-up again.** The loopback peer was torn down 4 s after the last viewer left. | Cold first frame 3.1 s p50 / 9.7 s p95. | Peer is kept for 30 s. A viewer returning inside that window gets a picture in **3 ms** (run `12`). |
| 11 | **Live smoke test could not pass.** It waited for a per-frame ack on the control WebSocket; live SimDeck sends one `{"type":"ready"}` and applies frames silently. | Direct WS trace. A drag through the proxy did change the screen. | Smoke accepts the live protocol. Live smoke: 12/12. |
| 12 | **Launcher reported settings the daemon did not have.** An already-running daemon keeps its own flags (`full`, not the requested `low`). | `simdeck service status`. | Launcher warns on mismatch and passes the codec to the bridge (`SIMGRID_VIDEO_CODEC`), which requests it per stream. |
| 13 | `totalSimMinutesServed` stayed 0 while 16 sessions had been leased for minutes. | Baseline pool output. | Minutes used by live leases are counted. |

Also added: `scripts/bench-live.mjs` (`npm run bench`), `choreo-16.mjs --rounds N --json <file>`, bridge
stream stats under `streams` in `/api/v1/pool`, a `codec=auto|hardware|software` query parameter on the
H.264 WebSocket, and tests for the bridge, the action adapter and process accounting.

## 4. Verification

| Check | Result |
|---|---|
| `npm test` (local, Node 22) | 19 tests, 19 pass |
| `npm test` on `ashvin-mac` (Node 26.14), final build | 19 tests, 19 pass |
| `npm run smoke` against the live stack, fleet idle | 12 / 12 on the fixed, tuned and final builds |
| `npm run smoke` against a mock server | 12 / 12 |
| Running stack | server and choreo restarted on the final code; 16/16 leased and streaming at the end of the run |

## 5. Codec and quality comparison

Six 60-second runs with choreo driving all 16, after the Maps fix (`20`–`25`). The same matrix run
before the Maps fix (`01`–`06`) agrees in direction but every configuration was host-starved.

| Run | Codec | Profile | Encoders | Overload states | fps min / p50 / max | Gap p95 | Avg encode | Encoder load | SimDeck CPU |
|---|---|---|---|---|---:|---:|---:|---:|---:|
| `20` | auto | low@15 | 15 × x264 + 1 × VideoToolbox | 16 nominal | 12.7 / 13.3 / 13.6 | 105 ms | 13.7 ms | 18 % | 34 % |
| `21` | software | low@15 | 16 × x264 | 16 nominal | 12.6 / 13.4 / 13.6 | 158 ms | 2.4 ms | 3.5 % | 67 % |
| `22` | hardware | low@15 | 16 × VideoToolbox | **7 overloaded, 6 strained**, 3 nominal | 11.5 / 11.9 / 12.4 | 216 ms | 266 ms | 100 % | 88 % |
| `23` | auto | tiny@12 | 15 × x264 + 1 × VideoToolbox | 16 nominal | 10.3 / 12.5 / 12.8 | 198 ms | 5.5 ms | 7 % | 67 % |
| `24` | software | tiny@12 | 16 × x264 | 16 nominal | 11.7 / 11.8 / 12.2 | 211 ms | 11.3 ms | 17 % | 100 % |
| `25` | hardware | tiny@12 | 16 × VideoToolbox | **10 overloaded, 3 strained**, 3 nominal | 8.9 / 11.0 / 11.3 | 248 ms | 341 ms | 128 % | 93 % |

- **`hardware` is the wrong choice at this density.** Sixteen simultaneous VideoToolbox sessions
  contend for the hardware encoder: average encode latency is two orders of magnitude worse than x264
  (266–341 ms vs 2–14 ms) and SimDeck flags most encoders strained or overloaded. x264 at 330×720 is
  cheap enough that software wins.
- **`auto` ≈ `software`.** `auto` gives one stream the hardware slot and puts the other 15 on x264.
  Stay on `auto`, which is what the launcher and bridge default to.
- **`tiny` buys nothing over `low`.** Both arrive at 330×720, and SimDeck streams at about 15 fps
  either way (the per-stream `fps` in the offer is not what limits it). `tiny` was not smoother in any
  run. If a smaller picture is wanted it has to come from a different SimDeck setting than the
  per-stream profile name.

## 6. Why the remaining stalls happen

Stalls (a gap over 500 ms between frames) line up exactly with choreo's fleet-wide action bursts, and
with nothing else. In the tuned headline run all 202 stalls fall while a `home`, `launch`/`openUrl` or
`swipe` burst is in flight, about one per stream per burst; the two long accessibility sweeps produce
none.

Three controlled experiments on a quiet fleet separate the causes:

| Experiment | Result |
|---|---|
| 16 streams, no actions (`10`) | 15.0 / 15.0 / 15.0 fps, 0 stalls, worst gap 194 ms |
| `home` ×16 while already on the home screen (raw file not retained) | no stall at concurrency 16, 4 or 1 (worst gap 387 ms) |
| `openUrl` → `swipe` → `home` on all 16, concurrency 16 then 4 (`11`) | `openUrl`: every stream stalls at both 16 and 4. `home` from an app: stalls at 16, none at 4. `swipe`: none at either. |

So SimDeck handling 16 actions is not the problem, and neither is the encoder or the bridge. The
freezes happen when 16 simulators all start heavy rendering in the same instant (launching Safari,
animating back to the home screen). Limiting concurrency helps for cheap transitions and does not for
expensive ones. Fleet broadcast is throttled for that reason (item 9); per-tenant actions are not,
because queueing one tenant's action behind another's is a product decision rather than a bug fix.
Sixteen independent tenants do not normally act in the same 100 ms, so choreo is close to the worst
case here.

## 7. Not fixed

- **`audiomxd` + `configd` burn about 1.1 cores permanently.** 72 % and 40 % of a core since boot four
  days ago (75 and 42 CPU-hours), with the fleet idle. `audiomxd` loops in
  `-[BTAudioRoutingRequest _ensureXPCStarted]` → `SCDynamicStoreCopyConsoleUser`, retrying a Bluetooth
  audio-accessory XPC service that is not running on this host; each iteration makes `configd`
  serialize its store. `sudo killall audiomxd` was tried once: it restarted straight back into the
  loop (57 % + 40 %). This is a host image issue for Mount Thor.
- **Logging still costs about 2.3 cores under load** after the fix in section 8, mostly a `backboardd`
  fault that cannot be silenced from inside the simulator. It is near zero when the fleet is idle.
- **The 24 GB MLX process** shares the host and its memory compressor (section 2). It was left running.
- **SimDeck limits that SimGrid can only work around:** the 5 s keyframe wait on offers (cold first
  frame is still 2–8 s), serial accessibility snapshots (a 16-way sweep takes 7 s idle and up to 19 s
  under load), 0.7–1.1 s per action, and one hardware encoder slot under `auto`.
- **Dashboard placeholders.** `public/app.js` still falls back to canned text when a field is missing
  (for example the encoder KPI defaults to "VideoToolbox" while 15 of 16 encoders are x264). Only the
  CPU tile was corrected here.
- **The README's fleet table is an idle measurement** and now says so; it was not re-measured.

## 8. Second round: where the CPU goes in a burst

Sampling SimDeck and the host every 500 ms across choreo's bursts shows what a freeze is: host CPU
idle drops to **0 %** for 1–1.5 s, SimDeck's own `/api/metrics` takes 300–1160 ms to answer instead
of ~2 ms, capture/encode/send collapse to 2–7 fps, and the backlog is flushed in one clump
afterwards. All 18 cores are pinned; the streaming path is starved along with everything else.

**Raising priority does not help.** `renice -20` on the SimDeck binary and the SimGrid server left
the frozen share unchanged (21.3 % → 22.3 %); priorities were restored. The frame source inside each
simulator is what starves, so the spike itself has to shrink.

**A third of the fleet's CPU under load was logging.** Simulators run with live log streaming on
(`STREAM_LIVE`, which `log config` refuses to change inside a simulator), so each log line is paid
for in the emitting process, the simulator's `diagnosticd` and the host's `diagnosticd`. Measured
from process CPU-time deltas over 60 s of choreo:

| | Before | After |
|---|---:|---:|
| `dtuhidd` + `diagnosticd` + `logd`, all simulators + host | 3.93 cores | 2.25 cores |
| Host `diagnosticd` alone | 0.73 cores | 0.35 cores |

90 % of the log volume was one subsystem: `dtuhidd` (the HID daemon SimDeck injects input through)
logging ~2,600 lines/s per simulator under `com.apple.dt.coredevice`. Per-subsystem configuration
*is* allowed in a simulator, so `scripts/quiet-sim-logs.sh` turns that subsystem off on every fleet
simulator and the launcher runs it at start (`--reset` undoes it). What is left is mostly `backboardd`
logging an `IOSurfaceQueryTransactionList` fault several hundred times a second per simulator; it has
no subsystem and per-process configuration is refused, so it stays.

Effect on the streams, same build otherwise, 100 s windows with 12 bursts each:

| Run | Time frozen | Stalls | fps p50 | Gap p95 |
|---|---:|---:|---:|---:|
| `45` before | 21.3 % | 305 | 12.3 | 128 ms |
| `46` after | 11.9 % | 192 | 13.2 | 116 ms |
| `55` final build | 12.3 % | 194 | 13.5 | 93 ms |
| `56` final build | 15.3 % | 198 | 13.0 | 97 ms |
| `52` final build, 90 s | 13.4 % | 181 | 12.5 | 161 ms |

"Time frozen" is the share of the window each stream spent in gaps longer than 500 ms, averaged over
the 16 streams. Run-to-run spread is about ±15 %, so read this as roughly 21 % → 12–15 %, not as a
precise figure. Choreo also got faster, which puts more bursts in a window:

| Stage, p50 / p95 | Tuned (`42`) | Final (`54`, 5 rounds) |
|---|---:|---:|
| `home` ×16 | 1497 / 3724 ms | 1861 / 2880 ms |
| `toggleAppearance` | 334 / 1048 ms | 332 / 401 ms |
| `launch` / `openUrl` ×16 | 2305 / 3319 ms | 1355 / 1541 ms |
| `swipe` ×16 | 3662 / 4860 ms | 3096 / 3567 ms |
| accessibility tree ×16, 0 % empty | 14 430 / 18 934 ms | 10 326 / 13 412 ms |

**Pre-warm on lease.** `POST /api/v1/sessions` now starts that simulator's loopback stream
immediately and keeps it for 30 s. Leasing all 16 and attaching viewers 8 s later gave a first frame
in **3 ms** on every stream (run `51`), against 2–8 s cold.

Averaged over a minute of choreo the host uses about 6 of its 18 cores; it is only the synchronized
instants that saturate. The remaining consumers, in cores: `diagnosticd` 1.1, `backboardd` 1.0,
`dtuhidd` 0.8, `audiomxd` 0.6, `SpringBoard` 0.4, `configd` 0.4.

Final-build checks: `npm test` 19 / 19 locally and on the Mac, live smoke 12 / 12, idle fleet still
15 fps at a 71 ms p95 gap (run `50`).

## 9. Reproduce

```bash
# server + choreo (ashvin-mac)
./scripts/start-ashvin-mac.sh
npm run demo:loop -- --json /tmp/choreo-latency.json

# 16 headless viewers for 90 s, with SimDeck, host and per-simulator snapshots
npm run bench -- --duration 90 --profile low --fps 15 --codec auto --out benchmarks/raw/my-run.json

# compare encoders without restarting anything
npm run bench -- --duration 60 --codec hardware --out benchmarks/raw/my-hardware.json
```

Each run's JSON holds `aggregate` (fps, first frame, gaps, stalls), `streams[]` (per simulator,
including the second at which every stall ended), `fleetActionBursts[]` (what choreo was doing),
`simdeck.window` (per-encoder fps, latency and overload state over the measurement window) and
`host.before` / `host.during` (CPU, memory, top consumers, per-simulator footprint).

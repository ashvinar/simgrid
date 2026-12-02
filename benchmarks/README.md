# Raw benchmark data

Produced on `ashvin-mac` (M5 Pro, 64 GB, 16 × `SimGrid-NN`, iOS 27.0) on 2026-12-01/02. Analysis:
[`../BENCHMARK_LIVE.md`](../BENCHMARK_LIVE.md). Unless noted, a file is one `scripts/bench-live.mjs`
run: 16 headless H.264 viewers, with `choreo-16.mjs --loop` driving all 16 simulators.

| File | What it is |
|---|---|
| `00-baseline-asfound.json` | The stack exactly as found (old bridge, Maps in the workload, swipes failing). 30 s. Its per-simulator `rssMb` duplicates `physFootprintMb` (earlier build of the script). |
| `01`–`06` | Codec × profile matrix on the fixed bridge, **before** the Maps fix (host starved). 60 s each. |
| `10-idle-fleet-auto-low15-30s.json` | Final build, no choreo: the stream ceiling. |
| `11-burst-openurl-swipe-home-conc16-vs-4.json` | No choreo; `openUrl`, `swipe`, `home` fired at all 16 at concurrency 16, then 4. |
| `12-warm-reattach-auto-low15-15s.json` | Viewers re-attaching 6 s after the previous viewers left. |
| `20`–`25` | Codec × profile matrix on the fixed build with the fixed workload. 60 s each. |
| `26-fixed-choreo-latency-11rounds.json` | `choreo-16.mjs --json` latencies, fixed build, 11 rounds. |
| `30-fixed-headline-auto-low15-90s.json` | Headline run, fixed build. |
| `31-fixed-telemetry-commands.txt`, `31-fixed-simdeck-metrics-full.json` | Output of the pool / SimDeck metrics / `top` / `vm_stat` / swap commands during run `30`. |
| `32-fixed-choreo-latency-4rounds.json` | Choreo latencies during run `30`. |
| `40-tuned-headline-auto-low15-90s.json` | Headline run, final build (accessibility queue, broadcast fan-out, warm peers). |
| `41-tuned-telemetry-commands.txt`, `41-tuned-simdeck-metrics-full.json` | Same commands during run `40`. |
| `42-tuned-choreo-latency.json` | Choreo latencies during run `40`, 4 rounds. |
| `45-before-quiet-logs-auto-low15-100s.json` | Tuned build, default log configuration. First run with `frozenPercent`. |
| `46-quiet-logs-auto-low15-100s.json` | Same build after turning off `com.apple.dt.coredevice` logging in all 16 simulators. |
| `50-final-idle-fleet-auto-low15-30s.json` | Final build, no choreo. |
| `51-final-prewarmed-on-lease-20s.json` | Final build: all 16 leased, viewers attached 8 s later (streams pre-warmed). |
| `52-final-headline-auto-low15-90s.json` | Headline run, final build (quiet logs, pre-warm on lease). |
| `53-final-telemetry-commands.txt`, `53-final-simdeck-metrics-full.json` | The telemetry commands during run `52`. |
| `54-final-choreo-latency.json` | Choreo latencies during run `52`, 5 rounds. |
| `55`, `56` | Two more 100 s runs of the final build, to show run-to-run spread. |

Runs `01`–`06` and `20`–`25` pass the codec per stream (`?codec=`); the daemon itself stayed on
`--video-codec auto`.

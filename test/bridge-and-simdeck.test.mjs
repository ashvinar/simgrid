import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
import { SimDeckClient, toSimDeckActionPayload } from "../server/simdeck-client.mjs";
import { mapPidsToSimulators, parsePsRows, topSizeToMb } from "../server/telemetry.mjs";
import { ConcurrencyGate } from "../server/concurrency-gate.mjs";
import {
  H264RtpDepacketizer,
  H264StreamBridge,
  normalizeVideoCodec,
} from "../server/h264-bridge.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function rtp(timestamp, payload, marker = false) {
  return { header: { timestamp, marker, ssrc: 1 }, payload: Buffer.from(payload) };
}

const SPS = [0x67, 0x42, 0xc0, 0x16, 0xaa];
const PPS = [0x68, 0xce, 0x3c, 0x80];
const IDR = [0x65, 0x88, 0x84, 0x00];
const DELTA = [0x41, 0x9a, 0x00, 0x01];

/** Minimal stand-in for a `ws` socket: records what the bridge sends to a viewer. */
class FakeViewerSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  json = [];
  binary = [];

  send(data, opts) {
    if (opts?.binary) this.binary.push(data);
    else this.json.push(JSON.parse(data));
  }

  close() {
    this.readyState = 3;
    this.emit("close");
  }
}

describe("H.264 bridge building blocks", () => {
  it("ConcurrencyGate never runs more than its limit and still runs every task", async () => {
    const gate = new ConcurrencyGate(3);
    let inFlight = 0;
    let peak = 0;
    const finished = [];

    await Promise.all(
      Array.from({ length: 16 }, (_, i) =>
        gate.run(async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await sleep(5);
          inFlight -= 1;
          finished.push(i);
        })
      )
    );

    assert.equal(peak, 3);
    assert.equal(finished.length, 16);
    assert.equal(gate.active, 0);
  });

  it("ConcurrencyGate releases its slot when a task throws", async () => {
    const gate = new ConcurrencyGate(1);
    await assert.rejects(gate.run(() => Promise.reject(new Error("boom"))), /boom/);
    assert.equal(await gate.run(async () => "next"), "next");
  });

  it("normalizeVideoCodec accepts SimDeck's three modes and falls back otherwise", () => {
    assert.equal(normalizeVideoCodec("Hardware"), "hardware");
    assert.equal(normalizeVideoCodec("software"), "software");
    assert.equal(normalizeVideoCodec("vp9"), "auto");
    assert.equal(normalizeVideoCodec(null, "software"), "software");
  });

  it("depacketizer keeps codec config and increasing timestamps across reset()", () => {
    const units = [];
    const depacketizer = new H264RtpDepacketizer((au) => units.push(au));

    depacketizer.pushRtpPacket(rtp(1000, SPS));
    depacketizer.pushRtpPacket(rtp(1000, PPS));
    depacketizer.pushRtpPacket(rtp(1000, IDR, true));
    depacketizer.pushRtpPacket(rtp(7000, DELTA, true));
    assert.deepEqual(units.map((u) => u.isKeyframe), [true, false]);
    assert.equal(units[0].codec, "avc1.42c016");
    assert.equal(units[1].timestampUs, Math.round((6000 * 1_000_000) / 90000));

    // A reconnect starts a new RTP stream with unrelated timestamps and the same SPS/PPS.
    depacketizer.reset();
    depacketizer.pushRtpPacket(rtp(50, SPS));
    depacketizer.pushRtpPacket(rtp(50, PPS));
    depacketizer.pushRtpPacket(rtp(50, IDR, true));

    assert.equal(units.length, 3);
    assert.ok(units[2].timestampUs > units[1].timestampUs, "timestamps must not go backwards");
    assert.equal(units[2].configVersion, units[0].configVersion, "unchanged SPS/PPS must not reconfigure viewers");
  });
});

describe("SimDeck action payload adapter", () => {
  it("renames SimGrid swipe endpoints to the fields SimDeck requires and leaves other actions alone", () => {
    assert.deepEqual(
      toSimDeckActionPayload({ action: "swipe", fromX: 0.5, fromY: 0.74, toX: 0.5, toY: 0.26, durationMs: 320 }),
      { action: "swipe", durationMs: 320, startX: 0.5, startY: 0.74, endX: 0.5, endY: 0.26 }
    );
    assert.deepEqual(
      toSimDeckActionPayload({ action: "swipe", startX: 0.1, startY: 0.2, endX: 0.3, endY: 0.4, fromX: 0.9 }),
      { action: "swipe", startX: 0.1, startY: 0.2, endX: 0.3, endY: 0.4 }
    );
    const tap = { action: "tap", x: 196, y: 426 };
    assert.equal(toSimDeckActionPayload(tap), tap);
  });
});

describe("SimDeck accessibility snapshots", () => {
  it("are requested at most two at a time", async () => {
    const client = new SimDeckClient({ baseUrl: "http://simdeck.invalid", token: null, autoDiscover: false });
    let inFlight = 0;
    let peak = 0;
    client._request = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await sleep(5);
      inFlight -= 1;
      return { roots: [{}] };
    };
    const trees = await Promise.all(Array.from({ length: 16 }, (_, i) => client.getAccessibilityTree(`UDID-${i}`)));
    assert.equal(trees.length, 16);
    assert.equal(peak, 2);
  });
});

describe("Per-simulator process accounting", () => {
  it("attributes a simulator's whole process tree to its UDID and ignores host processes", () => {
    const udid = "2E1AEA96-FCD7-450B-91CB-88B0DFFBC3AF";
    const rows = parsePsRows(
      [
        `  10     1  2048 /usr/libexec/launchd_sim /Users/x/Library/Developer/CoreSimulator/Devices/${udid}/data/var/run/launchd_bootstrap.plist`,
        "  11    10  1024 /RuntimeRoot/System/Library/CoreServices/SpringBoard.app/SpringBoard",
        "  12    11   512 /RuntimeRoot/usr/libexec/some-xpc-helper --flag",
        "  13     1  4096 /usr/libexec/diagnosticd",
      ].join("\n")
    );
    assert.equal(rows.length, 4);
    assert.equal(rows[0].rssMb, 2);
    assert.deepEqual([...mapPidsToSimulators(rows)], [[10, udid], [11, udid], [12, udid]]);
  });

  it("topSizeToMb reads top's size suffixes", () => {
    assert.equal(topSizeToMb("405M+"), 405);
    assert.equal(topSizeToMb("2048K"), 2);
    assert.equal(topSizeToMb("1.5G-"), 1536);
    assert.equal(topSizeToMb("n/a"), 0);
  });
});

describe("H.264 bridge pre-warming", () => {
  it("starts a simulator's stream before any viewer attaches and reuses it for the first viewer", async () => {
    let offers = 0;
    const simdeckClient = {
      async postWebRtcOffer() {
        offers += 1;
        await sleep(20);
        throw new Error("no SimDeck in tests");
      },
    };
    const bridge = new H264StreamBridge(simdeckClient);
    try {
      bridge.prewarm("UDID-WARM", { profile: "low", fps: 15 });
      bridge.prewarm("UDID-WARM", { profile: "low", fps: 15 });
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && offers === 0) await sleep(25);
      assert.equal(offers, 1, "one offer for the pre-warmed simulator, however often it is leased");
      assert.equal(bridge.getStats().activeStreams, 1);
      assert.equal(bridge.getStats().streams[0].viewers, 0);

      const ws = new FakeViewerSocket();
      bridge.attachViewer("UDID-WARM", ws, { profile: "low", fps: 15 });
      assert.equal(bridge.getStats().activeStreams, 1, "the viewer joins the pre-warmed stream");
      assert.equal(bridge.getStats().streams[0].viewers, 1);
    } finally {
      bridge.closeAll();
    }
  });
});

describe("H.264 bridge against a failing SimDeck", () => {
  it("admits offers a few at a time and retries a failed offer with a new client id", async () => {
    let inFlight = 0;
    let peak = 0;
    const clientIdsByUdid = new Map();
    const simdeckClient = {
      async postWebRtcOffer(udid, body) {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        const ids = clientIdsByUdid.get(udid) || [];
        ids.push(body.clientId);
        clientIdsByUdid.set(udid, ids);
        assert.equal(body.streamConfig.videoCodec, "software");
        await sleep(30);
        inFlight -= 1;
        throw new Error("Timed out waiting for a device H.264 keyframe.");
      },
    };

    const bridge = new H264StreamBridge(simdeckClient);
    const sockets = Array.from({ length: 8 }, (_, i) => {
      const ws = new FakeViewerSocket();
      bridge.attachViewer(`UDID-${i}`, ws, { profile: "low", fps: 15, videoCodec: "software" });
      return ws;
    });

    try {
      // First attempt (~0.4s ICE wait + 30ms) fails, the retry follows after a 500ms backoff.
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && [...clientIdsByUdid.values()].filter((ids) => ids.length >= 2).length < 8) {
        await sleep(50);
      }

      assert.equal(clientIdsByUdid.size, 8);
      for (const ids of clientIdsByUdid.values()) {
        assert.ok(ids.length >= 2, "every failed offer is retried");
        assert.notEqual(ids[0], ids[1], "a retry must not reuse the failed peer's client id");
      }
      assert.ok(peak <= 4, `at most 4 offers may be in flight, saw ${peak}`);

      const states = sockets[0].json.filter((m) => m.type === "status").map((m) => m.state);
      assert.deepEqual(states.slice(0, 3), ["connecting", "connecting", "error"]);
      assert.match(sockets[0].json.find((m) => m.state === "error").detail, /keyframe/);
      assert.ok(bridge.getStats().streams.every((s) => s.reconnects >= 1 && s.videoCodec === "software"));
    } finally {
      bridge.closeAll();
    }
    assert.equal(bridge.getStats().activeStreams, 0);
  });
});

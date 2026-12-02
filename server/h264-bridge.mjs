import crypto from "node:crypto";
import { RTCPeerConnection, useH264 } from "werift";
import WebSocket from "ws";
import { ConcurrencyGate } from "./concurrency-gate.mjs";

const ANNEX_B_START_CODE = Buffer.from([0x00, 0x00, 0x00, 0x01]);
const WS_BACKPRESSURE_LIMIT_BYTES = 256 * 1024;
// Keep the loopback peer alive for a while after the last viewer leaves: a reloaded dashboard or a
// tile scrolled back into view then gets the cached keyframe at once and live video at the next
// keyframe, instead of paying SimDeck's 2-8s encoder start again.
const IDLE_TEARDOWN_GRACE_MS = 30000;
const KEYFRAME_PLI_INTERVAL_MS = 3000;
const WATCHDOG_INTERVAL_MS = 1000;
// No delta frame for this long while viewers are attached means the loopback peer is dead: rebuild it.
const STALL_RECONNECT_MS = 10000;
const RECONNECT_BASE_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 5000;
// SimDeck holds POST /webrtc/offer open until the simulator's encoder emits its first keyframe and
// fails it with HTTP 500 after 5s. Starting all 16 encoders at once blew that budget for 5-6 of 16
// streams on ashvin-mac, so offers are admitted a few at a time. Measured there under load: 4 was
// the only limit of 1/2/4/8 with no timed-out offers (1-2 queue too long, 8 times out again).
const MAX_CONCURRENT_OFFERS = 4;

const VIDEO_CODECS = new Set(["auto", "hardware", "software"]);

/** SimDeck encoder selection for bridge streams; anything unrecognised falls back to "auto". */
export function normalizeVideoCodec(value, fallback = "auto") {
  const codec = String(value ?? "").toLowerCase().trim();
  return VIDEO_CODECS.has(codec) ? codec : fallback;
}

export const DEFAULT_VIDEO_CODEC = normalizeVideoCodec(process.env.SIMGRID_VIDEO_CODEC);

/**
 * Builds an ISO/IEC 14496-15 AVCDecoderConfigurationRecord (avcC) from raw SPS & PPS NALUs
 * (without Annex-B start codes). Supported universally by WebCodecs VideoDecoder in Chrome,
 * Safari, Edge, and Firefox.
 */
export function buildAvcC(sps, pps) {
  if (!sps || sps.length < 4 || !pps || pps.length < 1) {
    return null;
  }
  const spsLen = sps.length;
  const ppsLen = pps.length;
  const out = Buffer.alloc(11 + spsLen + ppsLen);
  let o = 0;
  out[o++] = 0x01; // configurationVersion
  out[o++] = sps[1]; // AVCProfileIndication
  out[o++] = sps[2]; // profile_compatibility
  out[o++] = sps[3]; // AVCLevelIndication
  out[o++] = 0xff; // 6 bits reserved (111111) + 2 bits lengthSizeMinusOne (3 => 4-byte lengths)
  out[o++] = 0xe1; // 3 bits reserved (111) + 5 bits numOfSequenceParameterSets (1)
  out.writeUInt16BE(spsLen, o);
  o += 2;
  sps.copy(out, o);
  o += spsLen;
  out[o++] = 0x01; // numOfPictureParameterSets (1)
  out.writeUInt16BE(ppsLen, o);
  o += 2;
  pps.copy(out, o);
  return out;
}

/**
 * Returns WebCodecs codec string (e.g. "avc1.42e01f") from a raw SPS NALU.
 */
export function codecStringFromSps(sps) {
  if (!sps || sps.length < 4) return "avc1.42e01f";
  const hex = (b) => b.toString(16).padStart(2, "0");
  return `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`;
}

/**
 * Encodes an array of raw NAL units (without start codes) into AVCC format
 * (each NALU prefixed by a 4-byte big-endian length).
 */
export function nalusToAvcc(nalus) {
  let total = 0;
  for (const nalu of nalus) {
    total += 4 + nalu.length;
  }
  const out = Buffer.allocUnsafe(total);
  let offset = 0;
  for (const nalu of nalus) {
    out.writeUInt32BE(nalu.length, offset);
    offset += 4;
    nalu.copy(out, offset);
    offset += nalu.length;
  }
  return out;
}

/**
 * Encodes a binary H.264 frame message for the WebSocket wire protocol:
 *   byte 0:    flags (bit 0 = isKeyframe, bit 1 = isAvcc)
 *   bytes 1-8: uint64BE presentation timestamp in microseconds
 *   bytes 9+:  AVCC-encoded Access Unit bytes
 */
export function encodeWsH264Frame({ isKeyframe, timestampUs, avccPayload }) {
  const buf = Buffer.allocUnsafe(9 + avccPayload.length);
  buf[0] = (isKeyframe ? 0x01 : 0x00) | 0x02;
  buf.writeBigUInt64BE(BigInt(Math.max(0, Math.round(timestampUs))), 1);
  avccPayload.copy(buf, 9);
  return buf;
}

/**
 * RFC 6184 H.264 RTP depacketizer + Access Unit assembler.
 * Supports Single NAL (1..23), STAP-A (24), and FU-A (28).
 */
export class H264RtpDepacketizer {
  constructor(onAccessUnit) {
    this.onAccessUnit = onAccessUnit;
    this.currentTimestamp = null;
    this.auNalus = [];
    this.fuParts = null;
    this.fuHeaderByte = 0;
    this.sps = null;
    this.pps = null;
    this.avcC = null;
    this.codec = null;
    this.configVersion = 0;
    this.firstRtpTs = null;
    this.startTimeUs = null;
    this.timestampOffsetUs = 0;
    this.lastTimestampUs = 0;
  }

  /**
   * Drops partial state from a previous RTP stream. Codec config and its version survive so viewers
   * are only reconfigured when SPS/PPS really change, and timestamps keep increasing across peers.
   */
  reset() {
    this.currentTimestamp = null;
    this.auNalus = [];
    this._resetFu();
    this.firstRtpTs = null;
    this.startTimeUs = null;
    this.timestampOffsetUs = this.lastTimestampUs ? this.lastTimestampUs + 33_333 : 0;
  }

  pushRtpPacket(rtpPacket) {
    const payload = rtpPacket?.payload;
    if (!payload || payload.length < 1) return;

    const rtpTs = rtpPacket.header?.timestamp ?? 0;
    const marker = Boolean(rtpPacket.header?.marker);

    // If timestamp changed, flush previous access unit first
    if (this.currentTimestamp !== null && rtpTs !== this.currentTimestamp && this.auNalus.length > 0) {
      this._flushAccessUnit(this.currentTimestamp);
    }
    this.currentTimestamp = rtpTs;

    const firstByte = payload[0];
    const nalType = firstByte & 0x1f;

    if (nalType >= 1 && nalType <= 23) {
      // Single NAL Unit Packet
      this._resetFu();
      this._pushNalu(Buffer.from(payload));
    } else if (nalType === 24) {
      // STAP-A (Single-Time Aggregation Packet)
      this._resetFu();
      let offset = 1;
      while (offset + 2 <= payload.length) {
        const size = payload.readUInt16BE(offset);
        offset += 2;
        if (size <= 0 || offset + size > payload.length) break;
        this._pushNalu(Buffer.from(payload.subarray(offset, offset + size)));
        offset += size;
      }
    } else if (nalType === 28 && payload.length >= 2) {
      // FU-A (Fragmentation Unit)
      const fuIndicator = payload[0];
      const fuHeader = payload[1];
      const startBit = (fuHeader & 0x80) !== 0;
      const endBit = (fuHeader & 0x40) !== 0;
      const origNalType = fuHeader & 0x1f;
      const reconstructedHeader = (fuIndicator & 0xe0) | origNalType;

      if (startBit) {
        this.fuHeaderByte = reconstructedHeader;
        this.fuParts = [Buffer.from([reconstructedHeader]), Buffer.from(payload.subarray(2))];
      } else if (this.fuParts) {
        this.fuParts.push(Buffer.from(payload.subarray(2)));
      }

      if (endBit && this.fuParts) {
        const fullNalu = Buffer.concat(this.fuParts);
        this._resetFu();
        this._pushNalu(fullNalu);
      }
    }

    if (marker && this.auNalus.length > 0) {
      this._flushAccessUnit(rtpTs);
    }
  }

  _resetFu() {
    this.fuParts = null;
    this.fuHeaderByte = 0;
  }

  _pushNalu(nalu) {
    if (!nalu || nalu.length === 0) return;
    const type = nalu[0] & 0x1f;
    if (type === 7) {
      const changed = !this.sps || !this.sps.equals(nalu);
      this.sps = nalu;
      if (changed) this._rebuildConfig();
      return;
    }
    if (type === 8) {
      const changed = !this.pps || !this.pps.equals(nalu);
      this.pps = nalu;
      if (changed) this._rebuildConfig();
      return;
    }
    // Skip AUD (9) and filler (12); keep VCL slices (1..5) and SEI (6)
    if (type === 9 || type === 12) return;
    this.auNalus.push(nalu);
  }

  _rebuildConfig() {
    if (!this.sps || !this.pps) return;
    const avcC = buildAvcC(this.sps, this.pps);
    if (!avcC) return;
    this.avcC = avcC;
    this.codec = codecStringFromSps(this.sps);
    this.configVersion += 1;
  }

  _flushAccessUnit(rtpTs) {
    const nalus = this.auNalus;
    this.auNalus = [];
    if (nalus.length === 0) return;

    let isKeyframe = false;
    let hasVcl = false;
    for (const n of nalus) {
      const t = n[0] & 0x1f;
      if (t === 5) {
        isKeyframe = true;
        hasVcl = true;
      } else if (t >= 1 && t <= 4) {
        hasVcl = true;
      }
    }
    if (!hasVcl) return;

    // Monotonic presentation timestamp in microseconds (90kHz RTP clock -> us)
    const nowUs = Math.round(performance.now() * 1000);
    if (this.firstRtpTs === null) {
      this.firstRtpTs = rtpTs;
      this.startTimeUs = nowUs;
    }
    const deltaTicks = (rtpTs - this.firstRtpTs) >>> 0;
    const timestampUs =
      this.timestampOffsetUs +
      (deltaTicks < 90000 * 3600
        ? Math.round((deltaTicks * 1_000_000) / 90000)
        : Math.max(0, nowUs - this.startTimeUs));
    this.lastTimestampUs = timestampUs;

    // For keyframes, include SPS/PPS inside AVCC stream too for extra decoder resilience
    const orderedNalus =
      isKeyframe && this.sps && this.pps ? [this.sps, this.pps, ...nalus] : nalus;

    const avccPayload = nalusToAvcc(orderedNalus);
    this.onAccessUnit({
      isKeyframe,
      timestampUs,
      avccPayload,
      codec: this.codec,
      avcC: this.avcC,
      configVersion: this.configVersion,
    });
  }
}

/**
 * Manages one shared loopback WebRTC connection to SimDeck per simulator UDID
 * and fans out AVCC H.264 frames over binary WebSockets to 1..N remote browser viewers.
 */
class SharedUdidStream {
  constructor({ udid, simdeckClient, offerGate, profile = "low", fps = 20, videoCodec = DEFAULT_VIDEO_CODEC, onEmpty }) {
    this.udid = udid;
    this.simdeckClient = simdeckClient;
    this.offerGate = offerGate;
    this.profile = profile;
    this.fps = fps;
    this.videoCodec = videoCodec;
    this.onEmpty = onEmpty;

    this.viewers = new Map(); // ws -> { sentConfigVersion, waitingForKeyframe }
    this.pc = null;
    this.transceiver = null;
    this.controlChannel = null;
    this.videoSsrc = null;
    this.videoWidth = 0;
    this.videoHeight = 0;
    this.state = "idle";
    this.lastError = null;
    this.lastKeyframePacket = null;
    this.lastConfigMsg = null;
    this.teardownTimer = null;
    this.watchdogTimer = null;
    this.retryTimer = null;
    this.connecting = false;
    this.closed = false;
    this.clientId = null;
    this.failedAttempts = 0;
    this.reconnects = 0;
    this.framesForwarded = 0;
    this.lastProgressAt = 0;
    this.lastKeyframeRequestAt = 0;

    this.depacketizer = new H264RtpDepacketizer((au) => this._handleAccessUnit(au));
  }

  addViewer(ws, opts = {}) {
    clearTimeout(this.teardownTimer);
    this.teardownTimer = null;

    // Upgrade quality if a high-priority viewer (Focus Inspector) joins
    if (opts.profile && opts.fps && opts.fps > this.fps) {
      this.profile = opts.profile;
      this.fps = opts.fps;
      this._sendQualityUpdate();
    }

    const viewerState = {
      sentConfigVersion: 0,
      waitingForKeyframe: true,
    };
    this.viewers.set(ws, viewerState);

    this._sendJson(ws, {
      type: "status",
      state: this.state === "streaming" ? "streaming" : "connecting",
      udid: this.udid,
      profile: this.profile,
      fps: this.fps,
    });

    // If we already have codec config + cached keyframe, send them immediately!
    if (this.lastConfigMsg) {
      this._sendJson(ws, this.lastConfigMsg);
      viewerState.sentConfigVersion = this.depacketizer.configVersion;
      // The cached keyframe gives the viewer an instant picture, but it has not seen the deltas
      // since then, so it keeps waiting for the next real keyframe before decoding the live stream.
      if (this.lastKeyframePacket && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(this.lastKeyframePacket, { binary: true });
        } catch {}
      }
    }

    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      try {
        const msg = JSON.parse(data.toString("utf8"));
        if (msg.type === "keyframe") {
          this.requestKeyframe();
        } else if (msg.type === "quality" && msg.profile && msg.fps) {
          this.profile = msg.profile;
          this.fps = Number(msg.fps) || this.fps;
          this._sendQualityUpdate();
        } else if (msg.type) {
          this._forwardControl(msg);
        }
      } catch {
        // ignore malformed viewer control
      }
    });

    const cleanupViewer = () => {
      this.viewers.delete(ws);
      this._armIdleTeardown();
    };

    ws.on("close", cleanupViewer);
    ws.on("error", cleanupViewer);

    if (!this.pc && !this.connecting && !this.retryTimer) {
      void this._connectLoopbackWebRTC();
    } else if (this.state === "streaming") {
      this.requestKeyframe();
    }
  }

  /** Closes the stream if nobody is watching once the grace period runs out. */
  _armIdleTeardown() {
    if (this.viewers.size > 0 || this.closed) return;
    clearTimeout(this.teardownTimer);
    this.teardownTimer = setTimeout(() => {
      if (this.viewers.size === 0) {
        this.close();
      }
    }, IDLE_TEARDOWN_GRACE_MS);
    this.teardownTimer.unref?.();
  }

  /**
   * Connects the loopback peer before any viewer exists (called when a session is leased), so the
   * first viewer finds a keyframe waiting instead of paying SimDeck's 2-8s encoder start.
   */
  prewarm() {
    if (this.closed || this.viewers.size > 0) return;
    this._armIdleTeardown();
    if (!this.pc && !this.connecting && !this.retryTimer) {
      void this._connectLoopbackWebRTC();
    }
  }

  async _connectLoopbackWebRTC() {
    if (this.connecting || this.closed) return;
    this.connecting = true;
    this.state = "connecting";
    this._broadcastJson({ type: "status", state: "connecting", udid: this.udid });
    // A new id per attempt: SimDeck must never tie this peer to a half-torn-down earlier one.
    this.clientId = `simgrid-bridge-${crypto.randomBytes(6).toString("hex")}`;
    this.depacketizer.reset();
    this._startWatchdog();

    try {
      const pc = new RTCPeerConnection({
        codecs: { video: [useH264()] },
        iceServers: [],
      });
      this.pc = pc;

      const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
      this.transceiver = transceiver;

      const controlChannel = pc.createDataChannel("simdeck-control", { ordered: true });
      this.controlChannel = controlChannel;
      pc.createDataChannel("simdeck-telemetry", { ordered: false, maxRetransmits: 0 });

      controlChannel.stateChanged.subscribe((dcState) => {
        if (dcState === "open") {
          this._sendStreamControl(true, true);
        }
      });

      const attachTrack = (track) => {
        if (!track || track.kind !== "video") return;
        track.onReceiveRtp.subscribe((rtp) => {
          if (this.closed || this.pc !== pc) return;
          if (!this.videoSsrc && rtp?.header?.ssrc) {
            this.videoSsrc = rtp.header.ssrc;
          }
          this.depacketizer.pushRtpPacket(rtp);
        });
      };

      if (transceiver.receiver?.track) {
        attachTrack(transceiver.receiver.track);
      }
      pc.ontrack = (evt) => {
        if (evt?.track) attachTrack(evt.track);
      };

      pc.connectionStateChange.subscribe((connState) => {
        if (this.pc !== pc || this.closed) return;
        if (connState === "connected") {
          this.state = "streaming";
          this._broadcastJson({ type: "status", state: "streaming", udid: this.udid });
          this.requestKeyframe();
        } else if (connState === "failed" || connState === "disconnected" || connState === "closed") {
          this._scheduleReconnect(`Loopback WebRTC ${connState}`);
        }
      });

      await this.offerGate.run(async () => {
        if (this.closed || this.pc !== pc) return;
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        // Wait briefly for loopback host ICE candidate
        await this._waitForHostCandidate(pc, 400);
        if (this.closed || this.pc !== pc) return;

        const localSdp = pc.localDescription?.sdp || offer.sdp;
        const answer = await this.simdeckClient.postWebRtcOffer(this.udid, {
          clientId: this.clientId,
          type: "offer",
          sdp: localSdp,
          streamConfig: this._streamConfig(),
        });

        if (this.closed || this.pc !== pc) return;
        if (!answer?.sdp) {
          throw new Error(answer?.error?.message || answer?.error || "SimDeck returned no SDP answer");
        }

        if (answer.video?.width && answer.video?.height) {
          this.videoWidth = answer.video.width;
          this.videoHeight = answer.video.height;
        }

        await pc.setRemoteDescription({
          type: answer.type || "answer",
          sdp: answer.sdp,
        });
      });

      // The stall clock starts once the offer is answered, not while it queued behind other streams.
      this.lastProgressAt = performance.now();
      // Request initial keyframe shortly after SDP completes
      setTimeout(() => this.requestKeyframe(), 150);
    } catch (err) {
      this.connecting = false;
      this._scheduleReconnect(err?.message || String(err));
    } finally {
      this.connecting = false;
    }
  }

  _streamConfig() {
    return { profile: this.profile, fps: this.fps, videoCodec: this.videoCodec };
  }

  /**
   * Tears the loopback peer down and rebuilds it with exponential backoff for as long as viewers
   * are attached. Covers failed offers, ICE/DTLS failures and streams that silently stop.
   */
  _scheduleReconnect(reason) {
    if (this.closed || this.retryTimer) return;
    this.lastError = reason;
    this.state = "error";
    this._broadcastJson({ type: "status", state: "error", detail: reason, udid: this.udid });
    this._resetPeer();
    if (this.viewers.size === 0) return;

    this.failedAttempts += 1;
    this.reconnects += 1;
    const delayMs = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** (this.failedAttempts - 1));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.closed && this.viewers.size > 0) {
        void this._connectLoopbackWebRTC();
      }
    }, delayMs);
    this.retryTimer.unref?.();
  }

  _waitForHostCandidate(pc, timeoutMs) {
    if (pc.iceGatheringState === "complete" || /a=candidate:.*host/i.test(pc.localDescription?.sdp || "")) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      pc.onicecandidate = () => {
        if (/a=candidate:.*host/i.test(pc.localDescription?.sdp || "")) {
          finish();
        }
      };
      pc.iceGatheringStateChange.subscribe((st) => {
        if (st === "complete") finish();
      });
    });
  }

  _startWatchdog() {
    if (this.watchdogTimer) return;
    this.watchdogTimer = setInterval(() => this._checkStreamHealth(), WATCHDOG_INTERVAL_MS);
    this.watchdogTimer.unref?.();
  }

  _checkStreamHealth() {
    if (this.closed || this.viewers.size === 0 || this.connecting || this.retryTimer) return;
    if (!this.pc) {
      // Viewers are attached but nothing is connecting or scheduled to: start over.
      void this._connectLoopbackWebRTC();
      return;
    }
    const now = performance.now();
    const silentMs = now - this.lastProgressAt;
    if (silentMs > STALL_RECONNECT_MS) {
      this._scheduleReconnect(`No live video from SimDeck for ${Math.round(silentMs / 1000)}s`);
      return;
    }
    // Ask for a keyframe when the stream went quiet or a viewer cannot decode until the next one.
    let needsKeyframe = silentMs > KEYFRAME_PLI_INTERVAL_MS;
    for (const viewer of this.viewers.values()) {
      if (viewer.waitingForKeyframe) {
        needsKeyframe = true;
        break;
      }
    }
    if (needsKeyframe && now - this.lastKeyframeRequestAt >= KEYFRAME_PLI_INTERVAL_MS) {
      this.requestKeyframe();
    }
  }

  requestKeyframe() {
    this.lastKeyframeRequestAt = performance.now();
    this._sendStreamControl(true, true);
    if (this.transceiver?.receiver && this.videoSsrc) {
      try {
        void this.transceiver.receiver.sendRtcpPLI(this.videoSsrc);
      } catch {}
    }
  }

  _sendStreamControl(foreground, forceKeyframe = false) {
    if (!this.controlChannel || this.controlChannel.readyState !== "open") return;
    try {
      this.controlChannel.send(
        JSON.stringify({
          type: "streamControl",
          clientId: this.clientId,
          foreground: Boolean(foreground),
          forceKeyframe: Boolean(forceKeyframe),
        })
      );
    } catch {}
  }

  _sendQualityUpdate() {
    if (!this.controlChannel || this.controlChannel.readyState !== "open") return;
    try {
      this.controlChannel.send(
        JSON.stringify({
          type: "streamQuality",
          config: this._streamConfig(),
        })
      );
    } catch {}
  }

  _forwardControl(msg) {
    if (!this.controlChannel || this.controlChannel.readyState !== "open") return;
    try {
      this.controlChannel.send(JSON.stringify(msg));
    } catch {}
  }

  _handleAccessUnit(au) {
    // Only delta frames prove the stream is flowing. SimDeck occasionally leaves a peer in a state
    // where it answers keyframe requests but sends nothing in between; that must still time out.
    if (!au.isKeyframe) {
      this.lastProgressAt = performance.now();
      this.failedAttempts = 0;
    }
    if (this.closed || !au.avcC || !au.codec) return;
    // A warm peer with nobody watching only needs to keep the latest keyframe and codec config.
    if (this.viewers.size === 0 && !au.isKeyframe) return;
    if (this.viewers.size > 0) this.framesForwarded += 1;

    const configMsg = {
      type: "config",
      udid: this.udid,
      codec: au.codec,
      avcC: au.avcC.toString("base64"),
      width: this.videoWidth || 393,
      height: this.videoHeight || 852,
    };
    this.lastConfigMsg = configMsg;

    const packet = encodeWsH264Frame({
      isKeyframe: au.isKeyframe,
      timestampUs: au.timestampUs,
      avccPayload: au.avccPayload,
    });

    if (au.isKeyframe) {
      this.lastKeyframePacket = packet;
    }

    for (const [ws, viewer] of this.viewers.entries()) {
      if (ws.readyState !== WebSocket.OPEN) continue;

      if (viewer.sentConfigVersion !== au.configVersion) {
        this._sendJson(ws, configMsg);
        viewer.sentConfigVersion = au.configVersion;
        viewer.waitingForKeyframe = true;
      }

      if (viewer.waitingForKeyframe) {
        if (!au.isKeyframe) continue;
        viewer.waitingForKeyframe = false;
      }

      // Drop delta frames on congested tunnels so latency never snowballs
      if (!au.isKeyframe && ws.bufferedAmount > WS_BACKPRESSURE_LIMIT_BYTES) {
        viewer.waitingForKeyframe = true;
        continue;
      }

      try {
        ws.send(packet, { binary: true });
      } catch {}
    }
  }

  _sendJson(ws, obj) {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(obj));
    } catch {}
  }

  _broadcastJson(obj) {
    const encoded = JSON.stringify(obj);
    for (const ws of this.viewers.keys()) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(encoded);
        } catch {}
      }
    }
  }

  _resetPeer() {
    if (this.controlChannel) {
      try {
        this.controlChannel.close();
      } catch {}
      this.controlChannel = null;
    }
    // Detach before closing so the peer's own "closed" state change is not treated as a failure.
    const pc = this.pc;
    this.pc = null;
    if (pc) {
      void Promise.resolve()
        .then(() => pc.close())
        .catch(() => {});
    }
    this.transceiver = null;
    this.videoSsrc = null;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.teardownTimer);
    clearTimeout(this.retryTimer);
    clearInterval(this.watchdogTimer);
    this.retryTimer = null;
    this.watchdogTimer = null;
    this._resetPeer();
    for (const ws of this.viewers.keys()) {
      try {
        ws.close(1000, "Stream closed");
      } catch {}
    }
    this.viewers.clear();
    this.onEmpty?.(this.udid);
  }
}

export class H264StreamBridge {
  constructor(simdeckClient) {
    this.simdeckClient = simdeckClient;
    this.streams = new Map();
    this.offerGate = new ConcurrencyGate(MAX_CONCURRENT_OFFERS);
  }

  attachViewer(udid, ws, opts = {}) {
    this._streamFor(udid, opts).addViewer(ws, opts);
  }

  /** Starts a simulator's stream ahead of its first viewer; it is dropped again if none arrives. */
  prewarm(udid, opts = {}) {
    this._streamFor(udid, opts).prewarm();
  }

  _streamFor(udid, opts) {
    let stream = this.streams.get(udid);
    if (!stream || stream.closed) {
      stream = new SharedUdidStream({
        udid,
        simdeckClient: this.simdeckClient,
        offerGate: this.offerGate,
        profile: opts.profile || "low",
        fps: Number(opts.fps) || 20,
        videoCodec: normalizeVideoCodec(opts.videoCodec, DEFAULT_VIDEO_CODEC),
        onEmpty: (id) => {
          if (this.streams.get(id) === stream) {
            this.streams.delete(id);
          }
        },
      });
      this.streams.set(udid, stream);
    }
    return stream;
  }

  getStats() {
    const active = [];
    for (const [udid, stream] of this.streams.entries()) {
      active.push({
        udid,
        state: stream.state,
        viewers: stream.viewers.size,
        codec: stream.depacketizer.codec,
        profile: stream.profile,
        fps: stream.fps,
        videoCodec: stream.videoCodec,
        framesForwarded: stream.framesForwarded,
        reconnects: stream.reconnects,
        controlChannel: stream.controlChannel?.readyState ?? null,
        lastError: stream.lastError,
      });
    }
    return { activeStreams: active.length, streams: active };
  }

  closeAll() {
    for (const stream of this.streams.values()) {
      stream.close();
    }
    this.streams.clear();
  }
}

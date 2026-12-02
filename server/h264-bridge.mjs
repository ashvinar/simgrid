import crypto from "node:crypto";
import { RTCPeerConnection, useH264 } from "werift";
import WebSocket from "ws";

const ANNEX_B_START_CODE = Buffer.from([0x00, 0x00, 0x00, 0x01]);
const WS_BACKPRESSURE_LIMIT_BYTES = 256 * 1024;
const IDLE_TEARDOWN_GRACE_MS = 4000;
const KEYFRAME_PLI_INTERVAL_MS = 3000;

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
      deltaTicks < 90000 * 3600
        ? Math.round((deltaTicks * 1_000_000) / 90000)
        : Math.max(0, nowUs - this.startTimeUs);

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
  constructor({ udid, simdeckClient, profile = "low", fps = 20, onEmpty }) {
    this.udid = udid;
    this.simdeckClient = simdeckClient;
    this.profile = profile;
    this.fps = fps;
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
    this.pliTimer = null;
    this.connecting = false;
    this.closed = false;
    this.clientId = `simgrid-bridge-${crypto.randomBytes(6).toString("hex")}`;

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
      if (this.lastKeyframePacket && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(this.lastKeyframePacket, { binary: true });
          viewerState.waitingForKeyframe = false;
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
      if (this.viewers.size === 0 && !this.closed) {
        clearTimeout(this.teardownTimer);
        this.teardownTimer = setTimeout(() => {
          if (this.viewers.size === 0) {
            this.close();
          }
        }, IDLE_TEARDOWN_GRACE_MS);
        this.teardownTimer.unref?.();
      }
    };

    ws.on("close", cleanupViewer);
    ws.on("error", cleanupViewer);

    if (!this.pc && !this.connecting) {
      void this._connectLoopbackWebRTC();
    } else if (this.state === "streaming") {
      this.requestKeyframe();
    }
  }

  async _connectLoopbackWebRTC() {
    if (this.connecting || this.closed) return;
    this.connecting = true;
    this.state = "connecting";
    this._broadcastJson({ type: "status", state: "connecting", udid: this.udid });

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
          this._startPliWatchdog();
        } else if (connState === "failed" || connState === "disconnected" || connState === "closed") {
          if (!this.closed && this.viewers.size > 0) {
            this.lastError = `Loopback WebRTC ${connState}`;
            this._broadcastJson({
              type: "status",
              state: "error",
              detail: this.lastError,
              udid: this.udid,
            });
            this._resetPeer();
            setTimeout(() => {
              if (!this.closed && this.viewers.size > 0) {
                void this._connectLoopbackWebRTC();
              }
            }, 1500);
          }
        }
      });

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
        streamConfig: {
          profile: this.profile,
          fps: this.fps,
          videoCodec: "auto",
        },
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

      // Request initial keyframe shortly after SDP completes
      setTimeout(() => this.requestKeyframe(), 150);
    } catch (err) {
      this.lastError = err?.message || String(err);
      this.state = "error";
      this._broadcastJson({
        type: "status",
        state: "error",
        detail: this.lastError,
        udid: this.udid,
      });
      this._resetPeer();
    } finally {
      this.connecting = false;
    }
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

  _startPliWatchdog() {
    clearInterval(this.pliTimer);
    this.pliTimer = setInterval(() => {
      if (this.closed || this.viewers.size === 0) {
        clearInterval(this.pliTimer);
        return;
      }
      // If any viewer is still waiting for its first keyframe, ask SimDeck for one
      for (const st of this.viewers.values()) {
        if (st.waitingForKeyframe) {
          this.requestKeyframe();
          break;
        }
      }
    }, KEYFRAME_PLI_INTERVAL_MS);
    this.pliTimer.unref?.();
  }

  requestKeyframe() {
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
          config: {
            profile: this.profile,
            fps: this.fps,
            videoCodec: "auto",
          },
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
    if (this.closed || this.viewers.size === 0) return;
    if (!au.avcC || !au.codec) return;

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
    clearInterval(this.pliTimer);
    this.pliTimer = null;
    if (this.controlChannel) {
      try {
        this.controlChannel.close();
      } catch {}
      this.controlChannel = null;
    }
    if (this.pc) {
      try {
        void this.pc.close();
      } catch {}
      this.pc = null;
    }
    this.transceiver = null;
    this.videoSsrc = null;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.teardownTimer);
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
  }

  attachViewer(udid, ws, opts = {}) {
    let stream = this.streams.get(udid);
    if (!stream || stream.closed) {
      stream = new SharedUdidStream({
        udid,
        simdeckClient: this.simdeckClient,
        profile: opts.profile || "low",
        fps: Number(opts.fps) || 20,
        onEmpty: (id) => {
          if (this.streams.get(id) === stream) {
            this.streams.delete(id);
          }
        },
      });
      this.streams.set(udid, stream);
    }
    stream.addViewer(ws, opts);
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

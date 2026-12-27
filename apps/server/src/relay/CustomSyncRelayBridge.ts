// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- The raw Node ws/http relay driver runs event-emitter callbacks and socket timers outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type { CustomSyncRelayState } from "@t3tools/contracts/customSyncRelay";
import * as DateTime from "effect/DateTime";
import WebSocket, { type RawData } from "ws";

const MAX_CLIENT_WS_PAYLOAD = 64 * 1024 * 1024;
const MAX_BRIDGE_PAYLOAD = MAX_CLIENT_WS_PAYLOAD + 4096;
const BRIDGE_COMPRESS_THRESHOLD_BYTES = 1024;
const BRIDGE_PER_MESSAGE_DEFLATE = {
  zlibDeflateOptions: { level: 3 },
  threshold: BRIDGE_COMPRESS_THRESHOLD_BYTES,
  concurrencyLimit: 10,
} as const;

const BRIDGE_HIGH_WATER = 2 * 1024 * 1024;
const BRIDGE_HARD_LIMIT = 16 * 1024 * 1024;
const STREAM_HIGH_WATER = 512 * 1024;
const STREAM_HARD_LIMIT = 8 * 1024 * 1024;

const MAX_CONCURRENT_HTTP = 128;
const MAX_ACTIVE_WS = 64;

const HEARTBEAT_MS = 25_000;
const BRIDGE_HANDSHAKE_TIMEOUT_MS = 15_000;
const LOCAL_WS_HANDSHAKE_TIMEOUT_MS = 10_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 10_000;
const STABILITY_WINDOW_MS = 15_000;
const CLOSE_CODE_REPLACED = 4001;
const UNEXPECTED_RESPONSE_TIMEOUT_MS = 3_000;
const MAX_WS_ERROR_BODY_BYTES = 8 * 1024;

const GENERIC_OFFLINE_MSG = "Local T3 server is offline or unavailable.";
const GENERIC_OFFLINE_MSG_B64 = Buffer.from(GENERIC_OFFLINE_MSG, "utf8").toString("base64");
const REPLACED_ERROR_MSG = "Disconnected because another bridge connected to this relay.";

const FRAME_HTTP_REQ_CHUNK = 1;
const FRAME_HTTP_RES_CHUNK = 2;
const FRAME_WS_CLIENT_TO_LOCAL = 3;
const FRAME_WS_LOCAL_TO_CLIENT = 4;

export interface CustomSyncRelayBridgeStatus {
  readonly state: CustomSyncRelayState;
  readonly connectedAt: string | null;
  readonly lastError: string | null;
  readonly retryAttempt: number;
}

export interface CustomSyncRelayBridgeOptions {
  readonly relayUrl: string;
  readonly bridgeToken: string;
  readonly localOrigin: string;
  readonly caCertPath: string | null;
  readonly onStatus: (status: CustomSyncRelayBridgeStatus) => void;
}

interface LoopbackTarget {
  readonly requestHost: string;
  readonly wsHost: string;
  readonly port: number;
}

interface WsWithSocket extends WebSocket {
  readonly _socket?: {
    readonly destroyed?: boolean;
    once(event: "drain", listener: () => void): unknown;
  } | null;
}

interface BridgeInFlightOwner {
  inFlightBridgeBytes: number;
}

interface ActiveHttpEntry extends BridgeInFlightOwner {
  readonly id: number;
  readonly ownerWs: WebSocket;
  readonly ownerGen: number;
  localReq: NodeHttp.ClientRequest | null;
  localRes: NodeHttp.IncomingMessage | null;
  endReceived: boolean;
  reqDone: boolean;
  resDone: boolean;
  closed: boolean;
  waitingLocalDrain: boolean;
  reqPaused: boolean;
  resPausedByBridge: boolean;
  resPausedByRelay: boolean;
  resPaused: boolean;
  resCompress: boolean;
  pendingChunks: Array<Buffer | undefined>;
  pendingHead: number;
  pendingBytes: number;
  pendingEnd: boolean;
}

interface ActiveLocalWsEntry extends BridgeInFlightOwner {
  readonly id: number;
  readonly ownerWs: WebSocket;
  readonly ownerGen: number;
  opened: boolean;
  closed: boolean;
  unexpectedStarted: boolean;
  unexpectedReq: NodeHttp.ClientRequest | null;
  unexpectedRes: NodeHttp.IncomingMessage | null;
  unexpectedTimer: ReturnType<typeof setTimeout> | null;
  ws: WebSocket | null;
  pausedByBridge: boolean;
}

function parseStrictLoopbackOrigin(origin: string): LoopbackTarget | null {
  const trimmed = origin.trim();
  if (!trimmed || /[\s\r\n\0]/.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") return null;
  if (!/^\d+$/.test(parsed.port)) return null;
  const port = Number.parseInt(parsed.port, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") {
    return { requestHost: "127.0.0.1", wsHost: "127.0.0.1", port };
  }
  if (parsed.hostname === "[::1]" || parsed.hostname === "::1") {
    return { requestHost: "::1", wsHost: "[::1]", port };
  }
  return null;
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function encodeBinaryFrame(type: number, id: number, flags: number, payload: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(9 + payload.length);
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(id, 1);
  frame.writeUInt32BE(flags, 5);
  payload.copy(frame, 9);
  return frame;
}

function decodeBinaryFrame(buf: Buffer): {
  readonly type: number;
  readonly id: number;
  readonly flags: number;
  readonly payload: Buffer;
} | null {
  if (buf.length < 9) return null;
  return {
    type: buf.readUInt8(0),
    id: buf.readUInt32BE(1),
    flags: buf.readUInt32BE(5),
    payload: buf.subarray(9),
  };
}

function redactBridgeToken(text: string, token: string): string {
  if (token.length === 0 || text.length === 0) return text;
  return text.replaceAll(token, "[redacted]");
}

function truncateUtf8(str: string, maxBytes = 123): string {
  if (str.length === 0) return "";
  if (Buffer.byteLength(str, "utf8") <= maxBytes) return str;
  let out = "";
  let bytes = 0;
  for (const ch of str) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

function sanitizeCloseCode(code: unknown): number | undefined {
  if (typeof code !== "number" || !Number.isInteger(code)) return undefined;
  if (code === 1000 || code === 1001 || code === 1002 || code === 1003) return code;
  if (code >= 1007 && code <= 1014) return code;
  if (code >= 3000 && code <= 4999) return code;
  return undefined;
}

function isValidStreamId(id: unknown): id is number {
  return typeof id === "number" && Number.isInteger(id) && id >= 0 && id <= 0xffffffff;
}

function sanitizeIncomingHeaders(rawHeaders: unknown): NodeHttp.OutgoingHttpHeaders {
  const out: NodeHttp.OutgoingHttpHeaders = {};
  if (!rawHeaders || typeof rawHeaders !== "object" || Array.isArray(rawHeaders)) return out;
  for (const [key, value] of Object.entries(rawHeaders as Record<string, unknown>)) {
    if (typeof value === "string") {
      out[key] = value;
    } else if (Array.isArray(value)) {
      const items = value.filter((item): item is string => typeof item === "string");
      if (items.length > 0) out[key] = items;
    }
  }
  return out;
}

function pickSafeUpgradeErrorHeaders(
  rawHeaders: NodeHttp.IncomingHttpHeaders,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    const lower = key.toLowerCase();
    if (
      lower === "www-authenticate" ||
      lower === "content-type" ||
      lower === "retry-after" ||
      lower.startsWith("x-t3-")
    ) {
      if (typeof value === "string") {
        out[lower] = value;
      } else if (Array.isArray(value)) {
        out[lower] = value.join(", ");
      }
    }
  }
  return out;
}

function sanitizeLocalPath(rawUrl: unknown): string {
  if (typeof rawUrl !== "string" || !rawUrl.startsWith("/")) return "/";
  return rawUrl;
}

function shouldCompressHttpPayload(headers: NodeHttp.IncomingHttpHeaders): boolean {
  const encodingRaw = headers["content-encoding"];
  const encoding = (Array.isArray(encodingRaw) ? encodingRaw.join(",") : (encodingRaw ?? ""))
    .trim()
    .toLowerCase();
  if (encoding.length > 0 && encoding !== "identity") {
    return false;
  }
  const typeRaw = headers["content-type"];
  const contentType = (Array.isArray(typeRaw) ? typeRaw[0] : (typeRaw ?? ""))
    .split(";")[0]!
    .trim()
    .toLowerCase();
  if (
    (contentType.startsWith("image/") && contentType !== "image/svg+xml") ||
    contentType.startsWith("video/") ||
    contentType.startsWith("audio/") ||
    contentType === "font/woff" ||
    contentType === "font/woff2" ||
    contentType === "application/gzip" ||
    contentType === "application/x-gzip" ||
    contentType === "application/zip" ||
    contentType === "application/pdf" ||
    contentType === "application/octet-stream"
  ) {
    return false;
  }
  return true;
}

function isStreamCongestedOnBridge(
  ws: WebSocket,
  ownerEntry: BridgeInFlightOwner,
  frameBytes: number,
): boolean {
  // Evict only a stream that holds queued bytes and exceeds its own budget or saturates the bridge.
  const overOwnHardLimit =
    ownerEntry.inFlightBridgeBytes > 0 &&
    ownerEntry.inFlightBridgeBytes + frameBytes > STREAM_HARD_LIMIT;
  const offenderDuringBridgeSaturation =
    ws.bufferedAmount > BRIDGE_HARD_LIMIT && ownerEntry.inFlightBridgeBytes >= STREAM_HIGH_WATER;
  return overOwnHardLimit || offenderDuringBridgeSaturation;
}

function cleanupUnexpectedResponse(wsEntry: ActiveLocalWsEntry): void {
  if (wsEntry.unexpectedTimer) {
    clearTimeout(wsEntry.unexpectedTimer);
    wsEntry.unexpectedTimer = null;
  }
  if (wsEntry.unexpectedRes && !wsEntry.unexpectedRes.destroyed) {
    try {
      wsEntry.unexpectedRes.destroy();
    } catch {}
  }
  wsEntry.unexpectedRes = null;
  if (wsEntry.unexpectedReq && !wsEntry.unexpectedReq.destroyed) {
    try {
      wsEntry.unexpectedReq.destroy();
    } catch {}
  }
  wsEntry.unexpectedReq = null;
}

function closeLocalWsWithSemantics(
  localWs: WebSocket,
  code: unknown,
  reason: unknown,
  abnormal: unknown,
): void {
  const safeCode = sanitizeCloseCode(code);
  const isAbnormal = abnormal === true || safeCode === undefined;
  const safeReason = truncateUtf8(typeof reason === "string" ? reason : "", 123);
  try {
    if (isAbnormal) {
      localWs.terminate();
    } else if (localWs.readyState === WebSocket.OPEN) {
      localWs.close(safeCode, safeReason);
    } else {
      localWs.terminate();
    }
  } catch {
    try {
      localWs.terminate();
    } catch {}
  }
}

export class CustomSyncRelayBridge {
  private readonly relayUrl: string;
  private readonly bridgeToken: string;
  private readonly localOrigin: string;
  private readonly caCertPath: string | null;
  private readonly onStatus: (status: CustomSyncRelayBridgeStatus) => void;

  private target: LoopbackTarget | null = null;
  private caCert: Buffer | null = null;
  private bridgeWs: WebSocket | null = null;
  private bridgeGen = 0;
  private reconnectDelayMs = RECONNECT_MIN_MS;
  private retryAttempt = 0;
  private lastError: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stabilityTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongReceived = true;
  private stopped = false;
  private bridgeDrainWatchArmed = false;
  private anyPausedByBridge = false;

  private readonly activeHttp = new Map<number, ActiveHttpEntry>();
  private readonly activeLocalWs = new Map<number, ActiveLocalWsEntry>();

  constructor(options: CustomSyncRelayBridgeOptions) {
    this.relayUrl = options.relayUrl;
    this.bridgeToken = options.bridgeToken;
    this.localOrigin = options.localOrigin;
    this.caCertPath = options.caCertPath;
    this.onStatus = options.onStatus;
  }

  start(): CustomSyncRelayBridgeStatus {
    this.stopped = false;
    this.target = parseStrictLoopbackOrigin(this.localOrigin);
    if (this.target === null) {
      this.stopped = true;
      return {
        state: "error",
        connectedAt: null,
        lastError: "Invalid local server origin for custom sync relay.",
        retryAttempt: 0,
      };
    }

    if (this.caCertPath !== null) {
      try {
        this.caCert = NodeFS.readFileSync(this.caCertPath);
      } catch {
        this.stopped = true;
        return {
          state: "error",
          connectedAt: null,
          lastError: "Failed to read custom sync relay CA certificate file.",
          retryAttempt: 0,
        };
      }
    } else {
      this.caCert = null;
    }

    return this.connect(false);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.bridgeGen += 1;
    this.clearTimers();
    this.cleanupAllLocalStreams();
    if (this.bridgeWs) {
      const ws = this.bridgeWs;
      this.bridgeWs = null;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(1001, "Bridge stopped");
        } else {
          ws.terminate();
        }
      } catch {
        try {
          ws.terminate();
        } catch {}
      }
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.stabilityTimer !== null) {
      clearTimeout(this.stabilityTimer);
      this.stabilityTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private emitStatus(status: CustomSyncRelayBridgeStatus): void {
    if (this.stopped) return;
    this.onStatus(status);
  }

  private syncResFlow(entry: ActiveHttpEntry): void {
    if (entry.closed || entry.resDone || !entry.localRes) return;
    const shouldPause = entry.resPausedByBridge || entry.resPausedByRelay;
    if (shouldPause && !entry.resPaused) {
      entry.resPaused = true;
      try {
        entry.localRes.pause();
      } catch {}
    } else if (!shouldPause && entry.resPaused) {
      entry.resPaused = false;
      try {
        entry.localRes.resume();
      } catch {}
    }
  }

  private armBridgeDrainWatch(ws: WebSocket, gen: number): void {
    if (this.bridgeDrainWatchArmed || ws !== this.bridgeWs || gen !== this.bridgeGen) return;
    const sock = (ws as WsWithSocket)._socket;
    if (!sock || sock.destroyed) return;
    this.bridgeDrainWatchArmed = true;
    sock.once("drain", () => {
      if (ws === this.bridgeWs && gen === this.bridgeGen) {
        this.bridgeDrainWatchArmed = false;
      }
      this.onBridgeDrain(ws, gen);
    });
  }

  private onBridgeDrain(ws: WebSocket, gen: number): void {
    if (!this.anyPausedByBridge) return;
    if (ws !== this.bridgeWs || gen !== this.bridgeGen || ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > BRIDGE_HIGH_WATER) {
      this.armBridgeDrainWatch(ws, gen);
      return;
    }
    this.anyPausedByBridge = false;
    for (const entry of this.activeHttp.values()) {
      if (entry.ownerWs === ws && entry.ownerGen === gen && entry.resPausedByBridge) {
        entry.resPausedByBridge = false;
        this.syncResFlow(entry);
      }
    }
    for (const wsEntry of this.activeLocalWs.values()) {
      if (wsEntry.ownerWs === ws && wsEntry.ownerGen === gen && wsEntry.pausedByBridge) {
        wsEntry.pausedByBridge = false;
        try {
          wsEntry.ws?.resume();
        } catch {}
      }
    }
  }

  private sendControlFor(ws: WebSocket, gen: number, msg: Record<string, unknown>): boolean {
    if (ws !== this.bridgeWs || gen !== this.bridgeGen || ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      const payload = JSON.stringify(msg);
      ws.send(payload, {
        compress: Buffer.byteLength(payload, "utf8") >= BRIDGE_COMPRESS_THRESHOLD_BYTES,
      });
      return true;
    } catch {
      return false;
    }
  }

  private sendBinaryFor(
    ws: WebSocket,
    gen: number,
    type: number,
    id: number,
    flags: number,
    payload: Buffer,
    ownerEntry: BridgeInFlightOwner | null = null,
    compress = true,
  ): boolean {
    if (ws !== this.bridgeWs || gen !== this.bridgeGen || ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    const frame = encodeBinaryFrame(type, id, flags, payload);
    const frameBytes = frame.length;
    const shouldCompress = compress && frameBytes >= BRIDGE_COMPRESS_THRESHOLD_BYTES;
    if (ownerEntry) ownerEntry.inFlightBridgeBytes += frameBytes;
    try {
      ws.send(frame, { binary: true, compress: shouldCompress }, () => {
        if (ownerEntry) {
          ownerEntry.inFlightBridgeBytes = Math.max(0, ownerEntry.inFlightBridgeBytes - frameBytes);
        }
        this.onBridgeDrain(ws, gen);
      });
      return true;
    } catch {
      if (ownerEntry) {
        ownerEntry.inFlightBridgeBytes = Math.max(0, ownerEntry.inFlightBridgeBytes - frameBytes);
      }
      return false;
    }
  }

  private maybeFinalizeHttp(entry: ActiveHttpEntry): void {
    if (entry.closed || (entry.reqDone && entry.resDone)) {
      entry.closed = true;
      entry.pendingChunks = [];
      entry.pendingHead = 0;
      entry.pendingBytes = 0;
      this.activeHttp.delete(entry.id);
    }
  }

  private abortHttpEntry(
    entry: ActiveHttpEntry,
    errorStatus: number | null = null,
    errorMessage: string | null = null,
  ): void {
    if (entry.closed) return;
    entry.closed = true;
    entry.pendingChunks = [];
    entry.pendingHead = 0;
    entry.pendingBytes = 0;
    this.activeHttp.delete(entry.id);
    if (entry.localReq && !entry.localReq.destroyed) {
      try {
        entry.localReq.destroy();
      } catch {}
    }
    if (entry.localRes && !entry.localRes.destroyed) {
      try {
        entry.localRes.destroy();
      } catch {}
    }
    if (errorStatus !== null && !entry.resDone) {
      entry.resDone = true;
      this.sendControlFor(entry.ownerWs, entry.ownerGen, {
        t: "http-res-error",
        id: entry.id,
        status: errorStatus,
        message: errorMessage ?? GENERIC_OFFLINE_MSG,
      });
    }
  }

  private cleanupAllLocalStreams(): void {
    this.anyPausedByBridge = false;
    this.bridgeDrainWatchArmed = false;

    const httpEntries = Array.from(this.activeHttp.values());
    this.activeHttp.clear();
    for (const entry of httpEntries) {
      entry.closed = true;
      entry.pendingChunks = [];
      entry.pendingHead = 0;
      entry.pendingBytes = 0;
      if (entry.localReq && !entry.localReq.destroyed) {
        try {
          entry.localReq.destroy();
        } catch {}
      }
      if (entry.localRes && !entry.localRes.destroyed) {
        try {
          entry.localRes.destroy();
        } catch {}
      }
    }

    const wsEntries = Array.from(this.activeLocalWs.values());
    this.activeLocalWs.clear();
    for (const wsEntry of wsEntries) {
      wsEntry.closed = true;
      cleanupUnexpectedResponse(wsEntry);
      if (wsEntry.ws) {
        try {
          if (wsEntry.ws.readyState === WebSocket.OPEN) {
            wsEntry.ws.close(1001, "Bridge disconnected");
          } else {
            wsEntry.ws.terminate();
          }
        } catch {
          try {
            wsEntry.ws.terminate();
          } catch {}
        }
      }
    }
  }

  private pumpPendingReqChunks(entry: ActiveHttpEntry): void {
    const localReq = entry.localReq;
    if (!localReq || entry.closed || entry.reqDone || entry.resDone || localReq.destroyed) return;
    if (entry.waitingLocalDrain) return;

    while (entry.pendingHead < entry.pendingChunks.length) {
      if (entry.closed || entry.reqDone || entry.resDone || localReq.destroyed) return;
      const chunk = entry.pendingChunks[entry.pendingHead];
      entry.pendingChunks[entry.pendingHead] = undefined;
      entry.pendingHead += 1;
      if (chunk === undefined) continue;
      entry.pendingBytes -= chunk.length;
      if (entry.pendingHead >= entry.pendingChunks.length) {
        entry.pendingChunks = [];
        entry.pendingHead = 0;
        entry.pendingBytes = 0;
      }

      if (localReq.writableLength > STREAM_HARD_LIMIT) {
        this.abortHttpEntry(entry, 503, "Local upstream request buffer saturated.");
        return;
      }

      const ok = localReq.write(chunk);
      if (!ok) {
        entry.waitingLocalDrain = true;
        if (!entry.reqPaused && !entry.endReceived) {
          entry.reqPaused = true;
          this.sendControlFor(entry.ownerWs, entry.ownerGen, {
            t: "http-req-pause",
            id: entry.id,
          });
        }
        localReq.once("drain", () => {
          if (entry.closed || entry.reqDone || entry.resDone) return;
          entry.waitingLocalDrain = false;
          this.pumpPendingReqChunks(entry);
        });
        return;
      }
    }

    if (entry.pendingEnd) {
      entry.pendingEnd = false;
      entry.reqDone = true;
      entry.reqPaused = false;
      try {
        localReq.end();
      } catch {}
      this.maybeFinalizeHttp(entry);
      return;
    }

    if (entry.reqPaused) {
      entry.reqPaused = false;
      this.sendControlFor(entry.ownerWs, entry.ownerGen, { t: "http-req-resume", id: entry.id });
    }
  }

  private enqueueReqChunk(entry: ActiveHttpEntry, payload: Buffer): void {
    if (entry.closed || entry.endReceived || entry.reqDone || entry.resDone) return;
    const queuedPlusSocket =
      entry.pendingBytes + (entry.localReq ? entry.localReq.writableLength : 0);
    if (queuedPlusSocket + payload.length > STREAM_HARD_LIMIT) {
      this.abortHttpEntry(entry, 503, "Local upstream request buffer saturated.");
      return;
    }

    if (
      entry.localReq &&
      entry.pendingHead >= entry.pendingChunks.length &&
      !entry.waitingLocalDrain
    ) {
      const localReq = entry.localReq;
      if (localReq.destroyed) return;
      const ok = localReq.write(payload);
      if (!ok) {
        entry.waitingLocalDrain = true;
        if (!entry.reqPaused) {
          entry.reqPaused = true;
          this.sendControlFor(entry.ownerWs, entry.ownerGen, {
            t: "http-req-pause",
            id: entry.id,
          });
        }
        localReq.once("drain", () => {
          if (entry.closed || entry.reqDone || entry.resDone) return;
          entry.waitingLocalDrain = false;
          this.pumpPendingReqChunks(entry);
        });
      }
      return;
    }

    const copy = Buffer.from(payload);
    entry.pendingChunks.push(copy);
    entry.pendingBytes += copy.length;
    if (entry.pendingBytes > STREAM_HIGH_WATER && !entry.reqPaused) {
      entry.reqPaused = true;
      this.sendControlFor(entry.ownerWs, entry.ownerGen, { t: "http-req-pause", id: entry.id });
    }
    if (!entry.waitingLocalDrain) {
      this.pumpPendingReqChunks(entry);
    }
  }

  private startLocalHttpRequest(
    entry: ActiveHttpEntry,
    msg: Record<string, unknown>,
    currentWs: WebSocket,
    currentGen: number,
  ): void {
    const target = this.target;
    if (target === null) {
      this.abortHttpEntry(entry, 503, GENERIC_OFFLINE_MSG);
      return;
    }

    let localReq: NodeHttp.ClientRequest;
    try {
      localReq = NodeHttp.request(
        {
          host: target.requestHost,
          port: target.port,
          method: typeof msg.method === "string" && msg.method.length > 0 ? msg.method : "GET",
          path: sanitizeLocalPath(msg.url),
          headers: sanitizeIncomingHeaders(msg.headers),
        },
        (localRes) => {
          if (entry.closed || this.bridgeWs !== currentWs || this.bridgeGen !== currentGen) {
            try {
              localRes.destroy();
            } catch {}
            return;
          }
          entry.localRes = localRes;
          entry.resCompress = shouldCompressHttpPayload(localRes.headers);
          this.sendControlFor(currentWs, currentGen, {
            t: "http-res-start",
            id: entry.id,
            status: localRes.statusCode ?? 200,
            headers: localRes.headers,
          });
          this.syncResFlow(entry);

          localRes.on("data", (rawChunk: Buffer | string) => {
            if (entry.closed || entry.resDone) return;
            if (
              currentWs !== this.bridgeWs ||
              currentGen !== this.bridgeGen ||
              currentWs.readyState !== WebSocket.OPEN
            ) {
              this.abortHttpEntry(entry);
              return;
            }
            const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
            const frameBytes = 9 + chunk.length;
            if (isStreamCongestedOnBridge(currentWs, entry, frameBytes)) {
              this.abortHttpEntry(entry, 503, "Sync bridge response buffer saturated.");
              return;
            }
            if (currentWs.bufferedAmount + frameBytes > BRIDGE_HIGH_WATER) {
              entry.resPausedByBridge = true;
              this.anyPausedByBridge = true;
              this.syncResFlow(entry);
            }
            this.sendBinaryFor(
              currentWs,
              currentGen,
              FRAME_HTTP_RES_CHUNK,
              entry.id,
              0,
              chunk,
              entry,
              entry.resCompress,
            );
            if (
              this.bridgeWs === currentWs &&
              this.bridgeGen === currentGen &&
              (currentWs.bufferedAmount > BRIDGE_HIGH_WATER || entry.resPausedByRelay)
            ) {
              if (currentWs.bufferedAmount > BRIDGE_HIGH_WATER) {
                entry.resPausedByBridge = true;
                this.anyPausedByBridge = true;
                this.armBridgeDrainWatch(currentWs, currentGen);
              }
              this.syncResFlow(entry);
            }
          });

          localRes.on("end", () => {
            if (entry.closed || entry.resDone) return;
            entry.resDone = true;
            this.sendControlFor(currentWs, currentGen, { t: "http-res-end", id: entry.id });
            if (!entry.reqDone) {
              if (entry.localReq && !entry.localReq.destroyed) {
                try {
                  entry.localReq.destroy();
                } catch {}
              }
              entry.closed = true;
              entry.pendingChunks = [];
              entry.pendingHead = 0;
              entry.pendingBytes = 0;
              this.activeHttp.delete(entry.id);
              return;
            }
            this.maybeFinalizeHttp(entry);
          });

          localRes.on("close", () => {
            if (!entry.closed && !entry.resDone && !localRes.complete) {
              this.abortHttpEntry(entry, 502, GENERIC_OFFLINE_MSG);
            }
          });

          localRes.on("error", () => {
            if (entry.closed || entry.resDone) return;
            this.abortHttpEntry(entry, 502, GENERIC_OFFLINE_MSG);
          });
        },
      );
    } catch {
      this.abortHttpEntry(entry, 400, "Invalid forwarded HTTP request.");
      return;
    }

    entry.localReq = localReq;
    localReq.on("error", () => {
      if (entry.closed || entry.resDone) return;
      this.abortHttpEntry(entry, 503, GENERIC_OFFLINE_MSG);
    });
  }

  private startLocalWebSocket(
    wsEntry: ActiveLocalWsEntry,
    msg: Record<string, unknown>,
    currentWs: WebSocket,
    currentGen: number,
  ): void {
    const target = this.target;
    if (target === null) {
      wsEntry.closed = true;
      this.activeLocalWs.delete(wsEntry.id);
      this.sendControlFor(currentWs, currentGen, {
        t: "ws-open-error",
        id: wsEntry.id,
        status: 503,
        statusMessage: "Service Unavailable",
        headers: { "content-type": "text/plain; charset=utf-8" },
        bodyBase64: GENERIC_OFFLINE_MSG_B64,
      });
      return;
    }

    const protocols =
      Array.isArray(msg.protocols) && msg.protocols.length > 0
        ? msg.protocols.filter(
            (item): item is string => typeof item === "string" && item.length > 0,
          )
        : undefined;
    const localUrl = `ws://${target.wsHost}:${target.port}${sanitizeLocalPath(msg.url)}`;
    let localWs: WebSocket;
    try {
      localWs = new WebSocket(localUrl, protocols && protocols.length > 0 ? protocols : undefined, {
        headers: sanitizeIncomingHeaders(msg.headers),
        maxPayload: MAX_CLIENT_WS_PAYLOAD,
        handshakeTimeout: LOCAL_WS_HANDSHAKE_TIMEOUT_MS,
        perMessageDeflate: false,
      });
    } catch {
      wsEntry.closed = true;
      this.activeLocalWs.delete(wsEntry.id);
      this.sendControlFor(currentWs, currentGen, {
        t: "ws-open-error",
        id: wsEntry.id,
        status: 400,
        statusMessage: "Bad Request",
        headers: {},
        bodyBase64: "",
      });
      return;
    }

    wsEntry.ws = localWs;

    localWs.on("open", () => {
      if (wsEntry.closed || this.bridgeWs !== currentWs || this.bridgeGen !== currentGen) {
        try {
          localWs.terminate();
        } catch {}
        return;
      }
      wsEntry.opened = true;
      this.sendControlFor(currentWs, currentGen, {
        t: "ws-opened",
        id: wsEntry.id,
        protocol: localWs.protocol || "",
      });
    });

    localWs.on("unexpected-response", (req, res) => {
      if (wsEntry.opened || wsEntry.closed || wsEntry.unexpectedStarted) {
        try {
          res.destroy();
        } catch {}
        return;
      }
      wsEntry.unexpectedStarted = true;
      wsEntry.unexpectedReq = req;
      wsEntry.unexpectedRes = res;

      const status = typeof res.statusCode === "number" ? res.statusCode : 502;
      const statusMessage = typeof res.statusMessage === "string" ? res.statusMessage : "";
      const headers = pickSafeUpgradeErrorHeaders(res.headers);
      const chunks: Array<Buffer> = [];
      let total = 0;

      const finalizeUnexpected = (shouldSend: boolean) => {
        if (wsEntry.closed) return;
        wsEntry.closed = true;
        this.activeLocalWs.delete(wsEntry.id);
        cleanupUnexpectedResponse(wsEntry);
        if (!shouldSend) return;
        const rawBuf = total > 0 ? Buffer.concat(chunks, total) : Buffer.alloc(0);
        this.sendControlFor(currentWs, currentGen, {
          t: "ws-open-error",
          id: wsEntry.id,
          status,
          statusMessage,
          headers,
          bodyBase64: rawBuf.length > 0 ? rawBuf.toString("base64") : "",
        });
      };

      wsEntry.unexpectedTimer = setTimeout(() => {
        finalizeUnexpected(false);
      }, UNEXPECTED_RESPONSE_TIMEOUT_MS);
      wsEntry.unexpectedTimer.unref?.();

      res.on("data", (rawChunk: Buffer | string) => {
        if (wsEntry.closed || total >= MAX_WS_ERROR_BODY_BYTES) return;
        const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        const remaining = MAX_WS_ERROR_BODY_BYTES - total;
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
        chunks.push(slice);
        total += slice.length;
        if (total >= MAX_WS_ERROR_BODY_BYTES) {
          finalizeUnexpected(true);
        }
      });
      res.on("end", () => finalizeUnexpected(true));
      res.on("close", () => finalizeUnexpected(true));
      res.on("error", () => finalizeUnexpected(true));
    });

    localWs.on("message", (data, isBinary) => {
      if (wsEntry.closed || this.activeLocalWs.get(wsEntry.id) !== wsEntry) return;
      if (
        currentWs !== this.bridgeWs ||
        currentGen !== this.bridgeGen ||
        currentWs.readyState !== WebSocket.OPEN
      ) {
        return;
      }
      const buf = rawDataToBuffer(data);
      const frameBytes = 9 + buf.length;
      if (isStreamCongestedOnBridge(currentWs, wsEntry, frameBytes)) {
        wsEntry.closed = true;
        this.activeLocalWs.delete(wsEntry.id);
        this.sendControlFor(currentWs, currentGen, {
          t: "ws-close",
          id: wsEntry.id,
          code: 1011,
          reason: "Bridge send queue saturated",
          abnormal: false,
        });
        closeLocalWsWithSemantics(localWs, 1011, "Bridge send queue saturated", false);
        return;
      }
      if (currentWs.bufferedAmount + frameBytes > BRIDGE_HIGH_WATER && !wsEntry.pausedByBridge) {
        wsEntry.pausedByBridge = true;
        this.anyPausedByBridge = true;
        try {
          localWs.pause();
        } catch {}
      }
      this.sendBinaryFor(
        currentWs,
        currentGen,
        FRAME_WS_LOCAL_TO_CLIENT,
        wsEntry.id,
        isBinary ? 1 : 0,
        buf,
        wsEntry,
        !isBinary,
      );
      if (
        this.bridgeWs === currentWs &&
        this.bridgeGen === currentGen &&
        currentWs.bufferedAmount > BRIDGE_HIGH_WATER
      ) {
        if (!wsEntry.pausedByBridge) {
          wsEntry.pausedByBridge = true;
          this.anyPausedByBridge = true;
          try {
            localWs.pause();
          } catch {}
        }
        this.armBridgeDrainWatch(currentWs, currentGen);
      }
    });

    localWs.on("close", (code, reasonBuf) => {
      if (
        wsEntry.closed ||
        wsEntry.unexpectedStarted ||
        this.activeLocalWs.get(wsEntry.id) !== wsEntry
      ) {
        return;
      }
      wsEntry.closed = true;
      this.activeLocalWs.delete(wsEntry.id);
      if (!wsEntry.opened) {
        this.sendControlFor(currentWs, currentGen, {
          t: "ws-open-error",
          id: wsEntry.id,
          status: 502,
          statusMessage: "Bad Gateway",
          headers: {},
          bodyBase64: "",
        });
        return;
      }
      const safeCode = sanitizeCloseCode(code);
      const abnormal = safeCode === undefined;
      const reason = Buffer.isBuffer(reasonBuf)
        ? truncateUtf8(reasonBuf.toString("utf8"), 123)
        : "";
      this.sendControlFor(currentWs, currentGen, {
        t: "ws-close",
        id: wsEntry.id,
        code: safeCode ?? null,
        reason,
        abnormal,
      });
    });

    localWs.on("error", () => {
      if (
        wsEntry.closed ||
        wsEntry.unexpectedStarted ||
        this.activeLocalWs.get(wsEntry.id) !== wsEntry
      ) {
        return;
      }
      wsEntry.closed = true;
      this.activeLocalWs.delete(wsEntry.id);
      if (!wsEntry.opened) {
        this.sendControlFor(currentWs, currentGen, {
          t: "ws-open-error",
          id: wsEntry.id,
          status: 503,
          statusMessage: "Service Unavailable",
          headers: { "content-type": "text/plain; charset=utf-8" },
          bodyBase64: GENERIC_OFFLINE_MSG_B64,
        });
      } else {
        this.sendControlFor(currentWs, currentGen, {
          t: "ws-close",
          id: wsEntry.id,
          code: null,
          reason: "Local WebSocket error",
          abnormal: true,
        });
      }
    });
  }

  private handleControl(raw: unknown, currentWs: WebSocket, currentGen: number): void {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const msg = raw as Record<string, unknown>;
    const type = msg.t;
    if (type === "hello-ack") return;

    const id = msg.id;
    if (!isValidStreamId(id)) return;

    if (type === "http-res-pause") {
      const entry = this.activeHttp.get(id);
      if (
        !entry ||
        entry.closed ||
        entry.resDone ||
        entry.ownerWs !== currentWs ||
        entry.ownerGen !== currentGen
      ) {
        return;
      }
      entry.resPausedByRelay = true;
      this.syncResFlow(entry);
      return;
    }

    if (type === "http-res-resume") {
      const entry = this.activeHttp.get(id);
      if (
        !entry ||
        entry.closed ||
        entry.resDone ||
        entry.ownerWs !== currentWs ||
        entry.ownerGen !== currentGen
      ) {
        return;
      }
      entry.resPausedByRelay = false;
      this.syncResFlow(entry);
      return;
    }

    if (type === "http-req-start") {
      if (this.activeHttp.has(id)) return;
      if (this.activeHttp.size >= MAX_CONCURRENT_HTTP) {
        this.sendControlFor(currentWs, currentGen, {
          t: "http-res-error",
          id,
          status: 503,
          message: "Local sync bridge is overloaded.",
        });
        return;
      }
      const entry: ActiveHttpEntry = {
        id,
        ownerWs: currentWs,
        ownerGen: currentGen,
        localReq: null,
        localRes: null,
        endReceived: false,
        reqDone: false,
        resDone: false,
        closed: false,
        waitingLocalDrain: false,
        reqPaused: false,
        resPausedByBridge: false,
        resPausedByRelay: false,
        resPaused: false,
        resCompress: true,
        inFlightBridgeBytes: 0,
        pendingChunks: [],
        pendingHead: 0,
        pendingBytes: 0,
        pendingEnd: false,
      };
      this.activeHttp.set(id, entry);
      this.startLocalHttpRequest(entry, msg, currentWs, currentGen);
      return;
    }

    if (type === "http-req-end") {
      const entry = this.activeHttp.get(id);
      if (
        !entry ||
        entry.closed ||
        entry.endReceived ||
        entry.reqDone ||
        entry.resDone ||
        entry.ownerWs !== currentWs ||
        entry.ownerGen !== currentGen
      ) {
        return;
      }
      entry.endReceived = true;
      entry.pendingEnd = true;
      if (!entry.waitingLocalDrain) {
        this.pumpPendingReqChunks(entry);
      }
      return;
    }

    if (type === "http-req-abort") {
      const entry = this.activeHttp.get(id);
      if (entry && entry.ownerWs === currentWs && entry.ownerGen === currentGen) {
        this.abortHttpEntry(entry);
      }
      return;
    }

    if (type === "ws-open") {
      if (this.activeLocalWs.has(id)) return;
      if (this.activeLocalWs.size >= MAX_ACTIVE_WS) {
        this.sendControlFor(currentWs, currentGen, {
          t: "ws-open-error",
          id,
          status: 503,
          statusMessage: "Service Unavailable",
          headers: { "retry-after": "1" },
          bodyBase64: "",
        });
        return;
      }
      const wsEntry: ActiveLocalWsEntry = {
        id,
        ownerWs: currentWs,
        ownerGen: currentGen,
        opened: false,
        closed: false,
        unexpectedStarted: false,
        unexpectedReq: null,
        unexpectedRes: null,
        unexpectedTimer: null,
        ws: null,
        pausedByBridge: false,
        inFlightBridgeBytes: 0,
      };
      this.activeLocalWs.set(id, wsEntry);
      this.startLocalWebSocket(wsEntry, msg, currentWs, currentGen);
      return;
    }

    if (type === "ws-close") {
      const wsEntry = this.activeLocalWs.get(id);
      if (!wsEntry || wsEntry.ownerWs !== currentWs || wsEntry.ownerGen !== currentGen) return;
      wsEntry.closed = true;
      this.activeLocalWs.delete(id);
      cleanupUnexpectedResponse(wsEntry);
      if (wsEntry.ws) {
        closeLocalWsWithSemantics(wsEntry.ws, msg.code, msg.reason, msg.abnormal);
      }
    }
  }

  private handleBinary(buf: Buffer, currentWs: WebSocket, currentGen: number): void {
    const frame = decodeBinaryFrame(buf);
    if (!frame) return;

    if (frame.type === FRAME_HTTP_REQ_CHUNK) {
      const entry = this.activeHttp.get(frame.id);
      if (
        !entry ||
        entry.closed ||
        entry.endReceived ||
        entry.reqDone ||
        entry.resDone ||
        entry.ownerWs !== currentWs ||
        entry.ownerGen !== currentGen
      ) {
        return;
      }
      this.enqueueReqChunk(entry, frame.payload);
      return;
    }

    if (frame.type === FRAME_WS_CLIENT_TO_LOCAL) {
      const wsEntry = this.activeLocalWs.get(frame.id);
      if (
        !wsEntry ||
        wsEntry.closed ||
        wsEntry.ownerWs !== currentWs ||
        wsEntry.ownerGen !== currentGen ||
        !wsEntry.ws ||
        wsEntry.ws.readyState !== WebSocket.OPEN
      ) {
        return;
      }
      const localWs = wsEntry.ws;
      // Permit a single large frame on an idle socket while evicting a backed-up local WS.
      if (
        localWs.bufferedAmount > 0 &&
        localWs.bufferedAmount + frame.payload.length > STREAM_HARD_LIMIT
      ) {
        wsEntry.closed = true;
        this.activeLocalWs.delete(frame.id);
        this.sendControlFor(currentWs, currentGen, {
          t: "ws-close",
          id: frame.id,
          code: 1011,
          reason: "Slow local WebSocket",
          abnormal: false,
        });
        closeLocalWsWithSemantics(localWs, 1011, "Slow local WebSocket", false);
        return;
      }
      const isBinary = (frame.flags & 1) !== 0;
      try {
        localWs.send(isBinary ? frame.payload : frame.payload.toString("utf8"), {
          binary: isBinary,
        });
      } catch {
        if (this.activeLocalWs.get(frame.id) === wsEntry) {
          wsEntry.closed = true;
          this.activeLocalWs.delete(frame.id);
          this.sendControlFor(currentWs, currentGen, {
            t: "ws-close",
            id: frame.id,
            code: null,
            reason: "Local WebSocket send error",
            abnormal: true,
          });
          try {
            localWs.terminate();
          } catch {}
        }
      }
    }
  }

  private connect(emitConnecting: boolean): CustomSyncRelayBridgeStatus {
    if (this.stopped) {
      return {
        state: "disconnected",
        connectedAt: null,
        lastError: this.lastError,
        retryAttempt: this.retryAttempt,
      };
    }

    this.clearTimers();
    this.bridgeGen += 1;
    const gen = this.bridgeGen;

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.relayUrl, {
        ...(this.caCert !== null ? { ca: this.caCert } : {}),
        rejectUnauthorized: true,
        headers: {
          authorization: `Bearer ${this.bridgeToken}`,
        },
        maxPayload: MAX_BRIDGE_PAYLOAD,
        handshakeTimeout: BRIDGE_HANDSHAKE_TIMEOUT_MS,
        perMessageDeflate: BRIDGE_PER_MESSAGE_DEFLATE,
      });
    } catch {
      this.stopped = true;
      const errorStatus: CustomSyncRelayBridgeStatus = {
        state: "error",
        connectedAt: null,
        lastError: "Failed to initialize relay WebSocket connection.",
        retryAttempt: this.retryAttempt,
      };
      if (emitConnecting) this.onStatus(errorStatus);
      return errorStatus;
    }

    this.bridgeWs = ws;
    this.bridgeDrainWatchArmed = false;
    this.anyPausedByBridge = false;
    let opened = false;

    const connectingStatus: CustomSyncRelayBridgeStatus = {
      state: "connecting",
      connectedAt: null,
      lastError: this.lastError,
      retryAttempt: this.retryAttempt,
    };
    if (emitConnecting) {
      this.emitStatus(connectingStatus);
    }

    ws.on("open", () => {
      if (this.bridgeWs !== ws || this.bridgeGen !== gen || this.stopped) {
        try {
          ws.terminate();
        } catch {}
        return;
      }
      opened = true;
      this.pongReceived = true;
      this.lastError = null;
      const connectedAt = DateTime.formatIso(DateTime.nowUnsafe());
      this.emitStatus({
        state: "connected",
        connectedAt,
        lastError: null,
        retryAttempt: 0,
      });

      this.stabilityTimer = setTimeout(() => {
        this.stabilityTimer = null;
        if (this.bridgeWs === ws && this.bridgeGen === gen && !this.stopped) {
          this.reconnectDelayMs = RECONNECT_MIN_MS;
          this.retryAttempt = 0;
        }
      }, STABILITY_WINDOW_MS);
      this.stabilityTimer.unref?.();

      this.pingTimer = setInterval(() => {
        if (this.bridgeWs !== ws || this.bridgeGen !== gen || ws.readyState !== WebSocket.OPEN) {
          return;
        }
        if (!this.pongReceived) {
          try {
            ws.terminate();
          } catch {}
          return;
        }
        this.pongReceived = false;
        try {
          ws.ping();
        } catch {}
      }, HEARTBEAT_MS);
      this.pingTimer.unref?.();
    });

    ws.on("pong", () => {
      if (this.bridgeWs !== ws || this.bridgeGen !== gen) return;
      this.pongReceived = true;
    });

    ws.on("message", (data, isBinary) => {
      if (this.bridgeWs !== ws || this.bridgeGen !== gen) return;
      this.pongReceived = true;
      const buf = rawDataToBuffer(data);
      if (isBinary) {
        this.handleBinary(buf, ws, gen);
        return;
      }
      try {
        this.handleControl(JSON.parse(buf.toString("utf8")), ws, gen);
      } catch {}
    });

    const scheduleReconnect = (reason: string) => {
      if (this.stopped || this.bridgeWs !== ws || this.bridgeGen !== gen) return;
      this.clearTimers();
      this.bridgeWs = null;
      this.bridgeGen += 1;
      this.cleanupAllLocalStreams();
      this.retryAttempt += 1;
      const safeReason = redactBridgeToken(reason, this.bridgeToken);
      this.lastError = safeReason;
      this.emitStatus({
        state: "error",
        connectedAt: null,
        lastError: safeReason,
        retryAttempt: this.retryAttempt,
      });

      const baseDelay = this.reconnectDelayMs;
      const jitterFactor = NodeCrypto.randomInt(750, 1251) / 1000;
      const delay = Math.min(RECONNECT_MAX_MS, Math.max(250, Math.round(baseDelay * jitterFactor)));
      this.reconnectDelayMs = Math.min(baseDelay * 2, RECONNECT_MAX_MS);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect(true);
      }, delay);
      this.reconnectTimer.unref?.();
    };

    ws.on("close", (code) => {
      if (this.stopped || this.bridgeWs !== ws || this.bridgeGen !== gen) return;
      if (code === CLOSE_CODE_REPLACED) {
        this.clearTimers();
        this.bridgeWs = null;
        this.bridgeGen += 1;
        this.cleanupAllLocalStreams();
        this.lastError = REPLACED_ERROR_MSG;
        this.retryAttempt = 0;
        this.emitStatus({
          state: "replaced",
          connectedAt: null,
          lastError: REPLACED_ERROR_MSG,
          retryAttempt: 0,
        });
        this.stopped = true;
        return;
      }
      scheduleReconnect(`Relay connection closed (code ${code}).`);
    });

    ws.on("error", (err) => {
      if (this.stopped || this.bridgeWs !== ws || this.bridgeGen !== gen) return;
      const detail = redactBridgeToken(err.message.trim(), this.bridgeToken);
      const boundedDetail = detail.length > 160 ? detail.slice(0, 160) : detail;
      const phase = opened ? "Relay connection error" : "Relay handshake failed";
      scheduleReconnect(boundedDetail ? `${phase}: ${boundedDetail}` : `${phase}.`);
    });

    return connectingStatus;
  }
}

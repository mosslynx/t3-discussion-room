// oxlint-disable effecttsgo/node-builtin-import -- Bind isolated loopback HTTP/TLS fixtures for relay bridge testing.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { CustomSyncRelayStatus } from "@t3tools/contracts/customSyncRelay";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import WebSocket, { WebSocketServer, type RawData } from "ws";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as CustomSyncRelayService from "./CustomSyncRelayService.ts";

const FRAME_HTTP_REQ_CHUNK = 1;
const FRAME_HTTP_RES_CHUNK = 2;
const FRAME_WS_CLIENT_TO_LOCAL = 3;
const FRAME_WS_LOCAL_TO_CLIENT = 4;

const derLength = (length: number): Buffer => {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};

const derTlv = (tag: number, value: Buffer): Buffer =>
  Buffer.concat([Buffer.from([tag]), derLength(value.length), value]);

const derSequence = (...items: ReadonlyArray<Buffer>): Buffer => derTlv(0x30, Buffer.concat(items));
const derSet = (...items: ReadonlyArray<Buffer>): Buffer => derTlv(0x31, Buffer.concat(items));
const derInteger = (value: Buffer): Buffer => derTlv(0x02, value);
const derBitString = (value: Buffer): Buffer =>
  derTlv(0x03, Buffer.concat([Buffer.from([0x00]), value]));
const derOctetString = (value: Buffer): Buffer => derTlv(0x04, value);
const derUtf8String = (value: string): Buffer => derTlv(0x0c, Buffer.from(value, "utf8"));
const derUtcTime = (value: string): Buffer => derTlv(0x17, Buffer.from(value, "ascii"));

const derOid = (oid: string): Buffer => {
  const parts = oid.split(".").map((part) => Number.parseInt(part, 10));
  const out = [parts[0]! * 40 + parts[1]!];
  for (const part of parts.slice(2)) {
    const encoded: number[] = [part & 0x7f];
    let current = part >> 7;
    while (current > 0) {
      encoded.unshift((current & 0x7f) | 0x80);
      current >>= 7;
    }
    out.push(...encoded);
  }
  return derTlv(0x06, Buffer.from(out));
};

function generateLoopbackSelfSignedCert(): { readonly certPem: string; readonly keyPem: string } {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const sigAlg = derSequence(derOid("1.2.840.10045.4.3.2"));
  const name = derSequence(derSet(derSequence(derOid("2.5.4.3"), derUtf8String("127.0.0.1"))));
  const validity = derSequence(derUtcTime("200101000000Z"), derUtcTime("491231235959Z"));
  const spki = publicKey.export({ type: "spki", format: "der" });
  const basicConstraints = derSequence(
    derOid("2.5.29.19"),
    derTlv(0x01, Buffer.from([0xff])),
    derOctetString(derSequence(derTlv(0x01, Buffer.from([0xff])))),
  );
  const san = derSequence(
    derOid("2.5.29.17"),
    derOctetString(derSequence(derTlv(0x87, Buffer.from([127, 0, 0, 1])))),
  );
  const tbs = derSequence(
    derTlv(0xa0, derInteger(Buffer.from([2]))),
    derInteger(Buffer.from([1])),
    sigAlg,
    name,
    validity,
    name,
    spki,
    derTlv(0xa3, derSequence(basicConstraints, san)),
  );
  const signature = NodeCrypto.sign("sha256", tbs, privateKey);
  const certDer = derSequence(tbs, sigAlg, derBitString(signature));
  const base64 = certDer.toString("base64").replace(/.{1,64}/g, "$&\n");
  return {
    certPem: `-----BEGIN CERTIFICATE-----\n${base64}-----END CERTIFICATE-----\n`,
    keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

function encodeBinaryFrame(type: number, id: number, flags: number, payload: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(9 + payload.length);
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(id, 1);
  frame.writeUInt32BE(flags, 5);
  payload.copy(frame, 9);
  return frame;
}

function decodeBinaryFrame(buf: Buffer) {
  return {
    type: buf.readUInt8(0),
    id: buf.readUInt32BE(1),
    flags: buf.readUInt32BE(5),
    payload: buf.subarray(9),
  };
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

const makeSecretStoreLayer = () => {
  const platform = Layer.mergeAll(NodeServices.layer, EffectNodeCrypto.layer);
  return ServerSecretStore.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-custom-sync-relay-test-" })),
    Layer.provide(platform),
  );
};

const makeServiceLayer = () =>
  CustomSyncRelayService.layer.pipe(Layer.provideMerge(makeSecretStoreLayer()));

const listenServer = (server: NodeHttp.Server | NodeHttps.Server) =>
  Effect.promise(
    () =>
      new Promise<number>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          if (!address || typeof address === "string") {
            reject(new Error("Expected TCP address"));
            return;
          }
          resolve(address.port);
        });
      }),
  );

const closeServer = (server: NodeHttp.Server | NodeHttps.Server) =>
  Effect.promise(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );

describe("CustomSyncRelayService", () => {
  it.effect(
    "guards redirected secrets, never leaks tokens, and handles configure/disable/clear cleanly",
    () =>
      Effect.gen(function* () {
        const service = yield* CustomSyncRelayService.CustomSyncRelayService;
        const secrets = yield* ServerSecretStore.ServerSecretStore;

        const initial = yield* service.getStatus;
        assert.equal(initial.state, "disabled");
        assert.equal(initial.enabled, false);
        assert.equal(initial.hasToken, false);
        assert.isNull(initial.relayUrl);
        assert.isNull(initial.publicOrigin);
        assert.isNull(initial.caCertPath);

        const missingToken = yield* service
          .configure({ enabled: true, relayUrl: "https://t3.lwfmt.top" })
          .pipe(Effect.flip);
        assert.equal(missingToken._tag, "CustomSyncRelayConfigError");

        const badUrl = yield* service
          .configure({
            enabled: true,
            relayUrl: "http://t3.lwfmt.top",
            bridgeToken: "secret-a",
          })
          .pipe(Effect.flip);
        assert.equal(badUrl._tag, "CustomSyncRelayConfigError");

        const saved = yield* service.configure({
          enabled: true,
          relayUrl: "https://t3.lwfmt.top/",
          bridgeToken: "super-secret-token-a",
        });
        assert.equal(saved.enabled, true);
        assert.equal(saved.hasToken, true);
        assert.equal(saved.relayUrl, "wss://t3.lwfmt.top/_t3_bridge");
        assert.equal(saved.publicOrigin, "https://t3.lwfmt.top");
        assert.notInclude(JSON.stringify(saved), "super-secret-token-a");

        const disabledKeepToken = yield* service.configure({
          enabled: false,
          relayUrl: "https://t3.lwfmt.top",
        });
        assert.equal(disabledKeepToken.state, "disabled");
        assert.equal(disabledKeepToken.hasToken, true);

        const redirectedError = yield* service
          .configure({
            enabled: true,
            relayUrl: "https://evil.example",
          })
          .pipe(Effect.flip);
        assert.equal(redirectedError._tag, "CustomSyncRelayConfigError");
        assert.notInclude(redirectedError.message, "super-secret-token-a");
        assert.equal((yield* service.getStatus).relayUrl, "wss://t3.lwfmt.top/_t3_bridge");

        const reconnectWhileDisabled = yield* service.reconnect.pipe(Effect.flip);
        assert.equal(reconnectWhileDisabled._tag, "CustomSyncRelayConfigError");

        const clearedToken = yield* service.configure({
          enabled: false,
          relayUrl: "https://other.example",
          bridgeToken: "",
        });
        assert.equal(clearedToken.hasToken, false);
        assert.equal(clearedToken.relayUrl, "wss://other.example/_t3_bridge");
        const persistedAfterTokenClear = yield* secrets.get("custom-sync-relay-state");
        assert.isTrue(Option.isSome(persistedAfterTokenClear));
        if (Option.isSome(persistedAfterTokenClear)) {
          const rawJson = new TextDecoder().decode(persistedAfterTokenClear.value);
          assert.notInclude(rawJson, "super-secret-token-a");
          assert.isNull((JSON.parse(rawJson) as { bridgeToken: string | null }).bridgeToken);
        }

        const clearedAll = yield* service.configure({ enabled: false, relayUrl: "" });
        assert.equal(clearedAll.state, "disabled");
        assert.isNull(clearedAll.relayUrl);
        assert.isNull(clearedAll.publicOrigin);
        assert.equal(clearedAll.hasToken, false);
        assert.isTrue(Option.isNone(yield* secrets.get("custom-sync-relay-state")));

        yield* service.start("http://127.0.0.1:45555");
        const missingCa = yield* service.configure({
          enabled: true,
          relayUrl: "https://127.0.0.1:45556",
          bridgeToken: "token-with-missing-ca",
          caCertPath: NodePath.join(NodeOS.tmpdir(), "non-existent-t3-ca-cert.pem"),
        });
        assert.equal(missingCa.state, "error");
        assert.isNotNull(missingCa.lastError);
        assert.notInclude(JSON.stringify(missingCa), "token-with-missing-ca");
      }).pipe(Effect.provide(makeServiceLayer())),
  );

  it.live(
    "forwards HTTP and WebSocket traffic over TLS relay and halts reconnect on close code 4001",
    () =>
      Effect.gen(function* () {
        const service = yield* CustomSyncRelayService.CustomSyncRelayService;
        const cert = generateLoopbackSelfSignedCert();
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relay-tls-"));
        const caCertPath = NodePath.join(tempDir, "ca.pem");
        NodeFS.writeFileSync(caCertPath, cert.certPem, "utf8");

        const localServer = NodeHttp.createServer((req, res) => {
          const chunks: Array<Buffer> = [];
          req.on("data", (chunk: Buffer) => chunks.push(chunk));
          req.on("end", () => {
            const body = Buffer.concat(chunks).toString("utf8");
            res.writeHead(200, {
              "content-type": "application/json",
              "x-local-echo": "ok",
            });
            res.end(
              JSON.stringify({
                method: req.method,
                url: req.url,
                header: req.headers["x-test-header"] ?? null,
                body,
              }),
            );
          });
        });
        const localWss = new WebSocketServer({ noServer: true });
        const localWsClosed = yield* Queue.unbounded<number>();
        localServer.on("upgrade", (req, socket, head) => {
          if (req.url === "/ws-echo") {
            localWss.handleUpgrade(req, socket, head, (ws) => {
              ws.on("message", (data, isBinary) => {
                ws.send(data, { binary: isBinary });
              });
              ws.on("close", (code) => {
                Queue.offerUnsafe(localWsClosed, code);
              });
            });
            return;
          }
          socket.destroy();
        });

        const relayHttpsServer = NodeHttps.createServer({
          cert: cert.certPem,
          key: cert.keyPem,
        });
        const relayWss = new WebSocketServer({ server: relayHttpsServer, path: "/_t3_bridge" });
        const controlFrames = yield* Queue.unbounded<Record<string, unknown>>();
        const binaryFrames = yield* Queue.unbounded<ReturnType<typeof decodeBinaryFrame>>();
        const bridgeConnections = yield* Queue.unbounded<{
          readonly ws: WebSocket;
          readonly authHeader: string | undefined;
        }>();

        relayWss.on("connection", (ws, req) => {
          ws.on("message", (data, isBinary) => {
            const buf = rawDataToBuffer(data);
            if (isBinary) {
              Queue.offerUnsafe(binaryFrames, decodeBinaryFrame(buf));
              return;
            }
            Queue.offerUnsafe(
              controlFrames,
              JSON.parse(buf.toString("utf8")) as Record<string, unknown>,
            );
          });
          ws.send(JSON.stringify({ t: "hello-ack" }));
          Queue.offerUnsafe(bridgeConnections, {
            ws,
            authHeader: req.headers.authorization,
          });
        });

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            yield* service.stop;
            relayWss.close();
            localWss.close();
            yield* closeServer(relayHttpsServer);
            yield* closeServer(localServer);
            NodeFS.rmSync(tempDir, { recursive: true, force: true });
          }),
        );

        const localPort = yield* listenServer(localServer);
        const relayPort = yield* listenServer(relayHttpsServer);

        const awaitState = (target: CustomSyncRelayStatus["state"]) =>
          service.subscribeStatus.pipe(
            Stream.filter((status) => status.state === target),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );

        yield* service.start(`http://127.0.0.1:${localPort}`);
        const token = "loopback-bridge-secret-token";
        yield* service.configure({
          enabled: true,
          relayUrl: `https://127.0.0.1:${relayPort}`,
          bridgeToken: token,
          caCertPath,
        });

        const connectedStatus = yield* awaitState("connected");
        assert.equal(connectedStatus.relayUrl, `wss://127.0.0.1:${relayPort}/_t3_bridge`);
        assert.equal(connectedStatus.publicOrigin, `https://127.0.0.1:${relayPort}`);
        assert.equal(connectedStatus.hasToken, true);
        assert.isNotNull(connectedStatus.connectedAt);
        assert.notInclude(JSON.stringify(connectedStatus), token);

        const firstConn = yield* Queue.take(bridgeConnections);
        assert.equal(firstConn.authHeader, `Bearer ${token}`);

        // Forward an HTTP POST request with headers and body through the bridge.
        firstConn.ws.send(
          JSON.stringify({
            t: "http-req-start",
            id: 1,
            method: "POST",
            url: "/echo?foo=bar",
            headers: { "x-test-header": "relay-ok" },
          }),
        );
        firstConn.ws.send(
          encodeBinaryFrame(FRAME_HTTP_REQ_CHUNK, 1, 0, Buffer.from("hello-relay", "utf8")),
        );
        firstConn.ws.send(JSON.stringify({ t: "http-req-end", id: 1 }));

        const resStart = yield* Queue.take(controlFrames);
        assert.equal(resStart.t, "http-res-start");
        assert.equal(resStart.id, 1);
        assert.equal(resStart.status, 200);
        const resChunk = yield* Queue.take(binaryFrames);
        assert.equal(resChunk.type, FRAME_HTTP_RES_CHUNK);
        assert.equal(resChunk.id, 1);
        const resEnd = yield* Queue.take(controlFrames);
        assert.equal(resEnd.t, "http-res-end");
        assert.equal(resEnd.id, 1);
        assert.deepEqual(JSON.parse(resChunk.payload.toString("utf8")), {
          method: "POST",
          url: "/echo?foo=bar",
          header: "relay-ok",
          body: "hello-relay",
        });

        // Forward a local WebSocket session (text + binary + clean close).
        firstConn.ws.send(JSON.stringify({ t: "ws-open", id: 2, url: "/ws-echo", headers: {} }));
        const wsOpened = yield* Queue.take(controlFrames);
        assert.equal(wsOpened.t, "ws-opened");
        assert.equal(wsOpened.id, 2);

        firstConn.ws.send(
          encodeBinaryFrame(FRAME_WS_CLIENT_TO_LOCAL, 2, 0, Buffer.from("ping-text", "utf8")),
        );
        const wsTextReply = yield* Queue.take(binaryFrames);
        assert.equal(wsTextReply.type, FRAME_WS_LOCAL_TO_CLIENT);
        assert.equal(wsTextReply.id, 2);
        assert.equal(wsTextReply.flags, 0);
        assert.equal(wsTextReply.payload.toString("utf8"), "ping-text");

        const binaryPayload = Buffer.from([1, 2, 3, 4]);
        firstConn.ws.send(encodeBinaryFrame(FRAME_WS_CLIENT_TO_LOCAL, 2, 1, binaryPayload));
        const wsBinaryReply = yield* Queue.take(binaryFrames);
        assert.equal(wsBinaryReply.type, FRAME_WS_LOCAL_TO_CLIENT);
        assert.equal(wsBinaryReply.id, 2);
        assert.equal(wsBinaryReply.flags, 1);
        assert.deepEqual(Array.from(wsBinaryReply.payload), [1, 2, 3, 4]);

        firstConn.ws.send(
          JSON.stringify({ t: "ws-close", id: 2, code: 1000, reason: "done", abnormal: false }),
        );
        assert.equal(yield* Queue.take(localWsClosed), 1000);

        // Simulate replacement by another bridge (close code 4001): must not exit or reconnect.
        firstConn.ws.close(4001, "Replaced by newer bridge");
        const replacedStatus = yield* awaitState("replaced");
        assert.equal(replacedStatus.state, "replaced");
        assert.isNotNull(replacedStatus.lastError);
        assert.equal(yield* Queue.size(bridgeConnections), 0);

        // Manual reconnect recovers from replaced state.
        yield* service.reconnect;
        const reconnectedStatus = yield* awaitState("connected");
        assert.equal(reconnectedStatus.state, "connected");
        const secondConn = yield* Queue.take(bridgeConnections);
        assert.equal(secondConn.authHeader, `Bearer ${token}`);
      }).pipe(Effect.scoped, Effect.provide(makeServiceLayer())),
  );

  it.effect(
    "persists relay config and token atomically so failed updates or clears never split state",
    () =>
      Effect.gen(function* () {
        const baseSecrets = yield* ServerSecretStore.ServerSecretStore;
        const decoder = new TextDecoder();
        let failNextSet = false;
        let failNextRemove = false;
        let setCalls = 0;

        const faultInjectedSecrets = ServerSecretStore.ServerSecretStore.of({
          ...baseSecrets,
          set: (name, value) => {
            setCalls += 1;
            if (failNextSet) {
              failNextSet = false;
              return Effect.fail(
                new ServerSecretStore.SecretStorePersistError({
                  resource: `secret ${name}`,
                  cause: new Error("injected persist failure"),
                }),
              );
            }
            return baseSecrets.set(name, value);
          },
          remove: (name) => {
            if (failNextRemove) {
              failNextRemove = false;
              return Effect.fail(
                new ServerSecretStore.SecretStoreRemoveError({
                  resource: `secret ${name}`,
                  cause: new Error("injected remove failure"),
                }),
              );
            }
            return baseSecrets.remove(name);
          },
        });

        const freshServiceLayer = CustomSyncRelayService.layer.pipe(
          Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, faultInjectedSecrets)),
        );

        const readPersistedState = Effect.gen(function* () {
          const raw = yield* baseSecrets.get("custom-sync-relay-state");
          return Option.map(
            raw,
            (bytes) =>
              JSON.parse(decoder.decode(bytes)) as {
                enabled: boolean;
                relayUrl: string | null;
                publicOrigin: string | null;
                caCertPath: string | null;
                bridgeToken: string | null;
              },
          );
        });

        const verifyReloadedState = (expected: {
          readonly enabled: boolean;
          readonly relayUrl: string | null;
          readonly publicOrigin: string | null;
          readonly bridgeToken: string | null;
        }) =>
          Effect.gen(function* () {
            const reloaded = yield* CustomSyncRelayService.CustomSyncRelayService;
            const reloadedStatus = yield* reloaded.getStatus;
            assert.equal(reloadedStatus.enabled, expected.enabled);
            assert.equal(reloadedStatus.relayUrl, expected.relayUrl);
            assert.equal(reloadedStatus.publicOrigin, expected.publicOrigin);
            assert.equal(reloadedStatus.hasToken, expected.bridgeToken !== null);
            if (expected.bridgeToken !== null) {
              const redirectBlocked = yield* reloaded
                .configure({ enabled: true, relayUrl: "https://relay-c.example" })
                .pipe(Effect.flip);
              assert.equal(redirectBlocked._tag, "CustomSyncRelayConfigError");
            }
          }).pipe(Effect.provide(freshServiceLayer));

        yield* Effect.gen(function* () {
          const service = yield* CustomSyncRelayService.CustomSyncRelayService;

          const initialSaved = yield* service.configure({
            enabled: true,
            relayUrl: "https://relay-a.example",
            bridgeToken: "token-a",
          });
          assert.equal(setCalls, 1);
          assert.equal(initialSaved.relayUrl, "wss://relay-a.example/_t3_bridge");
          assert.equal(initialSaved.hasToken, true);

          // Inject a persistence failure while switching to relay B + token B.
          failNextSet = true;
          const updateFailed = yield* service
            .configure({
              enabled: true,
              relayUrl: "https://relay-b.example",
              bridgeToken: "token-b",
            })
            .pipe(Effect.flip);
          assert.equal(updateFailed._tag, "CustomSyncRelayConfigError");
          assert.notInclude(updateFailed.message, "token-a");
          assert.notInclude(updateFailed.message, "token-b");

          const statusAfterUpdateFail = yield* service.getStatus;
          assert.equal(statusAfterUpdateFail.enabled, true);
          assert.equal(statusAfterUpdateFail.relayUrl, "wss://relay-a.example/_t3_bridge");
          assert.equal(statusAfterUpdateFail.hasToken, true);

          const persistedAfterUpdateFail = yield* readPersistedState;
          assert.isTrue(Option.isSome(persistedAfterUpdateFail));
          if (Option.isSome(persistedAfterUpdateFail)) {
            assert.equal(
              persistedAfterUpdateFail.value.relayUrl,
              "wss://relay-a.example/_t3_bridge",
            );
            assert.equal(persistedAfterUpdateFail.value.bridgeToken, "token-a");
          }
          yield* verifyReloadedState({
            enabled: true,
            relayUrl: "wss://relay-a.example/_t3_bridge",
            publicOrigin: "https://relay-a.example",
            bridgeToken: "token-a",
          });

          // Inject a failure when disabling and clearing the token.
          failNextSet = true;
          const disableFailed = yield* service
            .configure({
              enabled: false,
              relayUrl: "https://relay-a.example",
              bridgeToken: "",
            })
            .pipe(Effect.flip);
          assert.equal(disableFailed._tag, "CustomSyncRelayConfigError");

          const statusAfterDisableFail = yield* service.getStatus;
          assert.equal(statusAfterDisableFail.enabled, true);
          assert.equal(statusAfterDisableFail.relayUrl, "wss://relay-a.example/_t3_bridge");
          assert.equal(statusAfterDisableFail.hasToken, true);
          yield* verifyReloadedState({
            enabled: true,
            relayUrl: "wss://relay-a.example/_t3_bridge",
            publicOrigin: "https://relay-a.example",
            bridgeToken: "token-a",
          });

          // Inject a failure when removing the persisted state completely.
          failNextRemove = true;
          const clearFailed = yield* service
            .configure({ enabled: false, relayUrl: "" })
            .pipe(Effect.flip);
          assert.equal(clearFailed._tag, "CustomSyncRelayConfigError");

          const statusAfterClearFail = yield* service.getStatus;
          assert.equal(statusAfterClearFail.enabled, true);
          assert.equal(statusAfterClearFail.relayUrl, "wss://relay-a.example/_t3_bridge");
          assert.equal(statusAfterClearFail.hasToken, true);
          yield* verifyReloadedState({
            enabled: true,
            relayUrl: "wss://relay-a.example/_t3_bridge",
            publicOrigin: "https://relay-a.example",
            bridgeToken: "token-a",
          });

          // Once persistence recovers, clearing removes the single state record cleanly.
          const cleared = yield* service.configure({ enabled: false, relayUrl: "" });
          assert.equal(cleared.state, "disabled");
          assert.isNull(cleared.relayUrl);
          assert.equal(cleared.hasToken, false);
          assert.isTrue(Option.isNone(yield* readPersistedState));
          yield* verifyReloadedState({
            enabled: false,
            relayUrl: null,
            publicOrigin: null,
            bridgeToken: null,
          });
        }).pipe(Effect.provide(freshServiceLayer));
      }).pipe(Effect.provide(makeSecretStoreLayer())),
  );

  it.live("never exposes remote WebSocket close reasons or bridge tokens in lastError", () =>
    Effect.gen(function* () {
      const service = yield* CustomSyncRelayService.CustomSyncRelayService;
      const cert = generateLoopbackSelfSignedCert();
      const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relay-redact-"));
      const caCertPath = NodePath.join(tempDir, "ca.pem");
      NodeFS.writeFileSync(caCertPath, cert.certPem, "utf8");

      let rejectUpgrade = false;
      const relayHttpsServer = NodeHttps.createServer({
        cert: cert.certPem,
        key: cert.keyPem,
      });
      const relayWss = new WebSocketServer({ noServer: true });
      const bridgeConnections = yield* Queue.unbounded<WebSocket>();

      relayHttpsServer.on("upgrade", (req, socket, head) => {
        if (rejectUpgrade) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
        relayWss.handleUpgrade(req, socket, head, (ws) => {
          ws.send(JSON.stringify({ t: "hello-ack" }));
          Queue.offerUnsafe(bridgeConnections, ws);
        });
      });

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          yield* service.stop;
          relayWss.close();
          yield* closeServer(relayHttpsServer);
          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }),
      );

      const relayPort = yield* listenServer(relayHttpsServer);
      const awaitState = (target: CustomSyncRelayStatus["state"]) =>
        service.subscribeStatus.pipe(
          Stream.filter((status) => status.state === target),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

      const token = "bridge-secret-close-reason-token";
      yield* service.start("http://127.0.0.1:45555");
      yield* service.configure({
        enabled: true,
        relayUrl: `https://127.0.0.1:${relayPort}`,
        bridgeToken: token,
        caCertPath,
      });

      yield* awaitState("connected");
      const firstConn = yield* Queue.take(bridgeConnections);

      // Non-4001 close carrying the bridge token in the remote close reason.
      firstConn.close(1008, token);
      const closedStatus = yield* awaitState("error");
      assert.equal(closedStatus.lastError, "Relay connection closed (code 1008).");
      assert.notInclude(closedStatus.lastError ?? "", token);
      assert.notInclude(JSON.stringify(closedStatus), token);

      // 4001 replacement close carrying the bridge token in the remote close reason.
      yield* service.reconnect;
      yield* awaitState("connected");
      const secondConn = yield* Queue.take(bridgeConnections);
      secondConn.close(4001, token);
      const replacedStatus = yield* awaitState("replaced");
      assert.equal(
        replacedStatus.lastError,
        "Disconnected because another bridge connected to this relay.",
      );
      assert.notInclude(replacedStatus.lastError ?? "", token);
      assert.notInclude(JSON.stringify(replacedStatus), token);

      // WS handshake error whose message matches the configured bridge token is redacted.
      rejectUpgrade = true;
      const handshakeToken = "Unexpected";
      yield* service.configure({
        enabled: true,
        relayUrl: `https://127.0.0.1:${relayPort}`,
        bridgeToken: handshakeToken,
        caCertPath,
      });
      const handshakeErrorStatus = yield* awaitState("error");
      assert.equal(
        handshakeErrorStatus.lastError,
        "Relay handshake failed: [redacted] server response: 401",
      );
      assert.notInclude(handshakeErrorStatus.lastError ?? "", handshakeToken);
    }).pipe(Effect.scoped, Effect.provide(makeServiceLayer())),
  );

  it.live(
    "negotiates permessage-deflate over the relay bridge, skips loopback WS deflate, and falls back cleanly on uncompressed relays",
    () =>
      Effect.gen(function* () {
        const service = yield* CustomSyncRelayService.CustomSyncRelayService;
        const cert = generateLoopbackSelfSignedCert();
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relay-deflate-"));
        const caCertPath = NodePath.join(tempDir, "ca.pem");
        NodeFS.writeFileSync(caCertPath, cert.certPem, "utf8");

        const largeJsonText = JSON.stringify({
          type: "discussion-snapshot",
          turns: Array.from({ length: 120 }, (_, index) => ({
            turn: index,
            summary: `第 ${index} 轮讨论结论：保持渲染帧率稳定并减少重复同步负载。`,
          })),
        });
        const pngBytes = Buffer.alloc(16 * 1024, 0x89);
        const localServer = NodeHttp.createServer((req, res) => {
          if (req.url === "/img.png") {
            res.writeHead(200, { "content-type": "image/png" });
            res.end(pngBytes);
            return;
          }
          if (req.url === "/large-headers") {
            res.writeHead(200, {
              "content-type": "application/json",
              "x-large-meta": "h".repeat(1200),
            });
            res.end("{}");
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(largeJsonText);
        });
        const localWss = new WebSocketServer({ noServer: true, perMessageDeflate: true });
        const localWsExtensions = yield* Queue.unbounded<string>();
        localServer.on("upgrade", (req, socket, head) => {
          localWss.handleUpgrade(req, socket, head, (ws) => {
            Queue.offerUnsafe(localWsExtensions, ws.extensions);
            ws.on("message", (data, isBinary) => {
              ws.send(data, { binary: isBinary });
            });
          });
        });

        const compressedRelayServer = NodeHttps.createServer({
          cert: cert.certPem,
          key: cert.keyPem,
        });
        const compressedRelayWss = new WebSocketServer({
          server: compressedRelayServer,
          path: "/_t3_bridge",
          perMessageDeflate: {
            zlibDeflateOptions: { level: 3 },
            threshold: 1024,
            concurrencyLimit: 10,
          },
        });
        const compressedBridgeQueue = yield* Queue.unbounded<{
          readonly ws: WebSocket;
          readonly socketBytesRead: () => number;
        }>();
        const compressedControl = yield* Queue.unbounded<{
          readonly msg: Record<string, unknown>;
          readonly compressed: boolean;
        }>();
        const compressedBinary = yield* Queue.unbounded<{
          readonly frame: ReturnType<typeof decodeBinaryFrame>;
          readonly compressed: boolean;
        }>();
        compressedRelayWss.on("connection", (ws) => {
          const receiver = (ws as unknown as { _receiver?: { _compressed?: boolean } })._receiver;
          ws.on("message", (data, isBinary) => {
            const compressed = receiver?._compressed === true;
            const buf = rawDataToBuffer(data);
            if (isBinary) {
              Queue.offerUnsafe(compressedBinary, {
                frame: decodeBinaryFrame(buf),
                compressed,
              });
              return;
            }
            Queue.offerUnsafe(compressedControl, {
              msg: JSON.parse(buf.toString("utf8")) as Record<string, unknown>,
              compressed,
            });
          });
          ws.send(JSON.stringify({ t: "hello-ack" }));
          const rawSocket = (ws as unknown as { _socket?: { bytesRead: number } })._socket;
          Queue.offerUnsafe(compressedBridgeQueue, {
            ws,
            socketBytesRead: () => rawSocket?.bytesRead ?? 0,
          });
        });

        const legacyRelayServer = NodeHttps.createServer({
          cert: cert.certPem,
          key: cert.keyPem,
        });
        const legacyRelayWss = new WebSocketServer({
          server: legacyRelayServer,
          path: "/_t3_bridge",
          perMessageDeflate: false,
        });
        const legacyBridgeQueue = yield* Queue.unbounded<WebSocket>();
        const legacyControl = yield* Queue.unbounded<Record<string, unknown>>();
        const legacyBinary = yield* Queue.unbounded<ReturnType<typeof decodeBinaryFrame>>();
        legacyRelayWss.on("connection", (ws) => {
          ws.on("message", (data, isBinary) => {
            const buf = rawDataToBuffer(data);
            if (isBinary) {
              Queue.offerUnsafe(legacyBinary, decodeBinaryFrame(buf));
              return;
            }
            Queue.offerUnsafe(
              legacyControl,
              JSON.parse(buf.toString("utf8")) as Record<string, unknown>,
            );
          });
          ws.send(JSON.stringify({ t: "hello-ack" }));
          Queue.offerUnsafe(legacyBridgeQueue, ws);
        });

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            yield* service.stop;
            compressedRelayWss.close();
            legacyRelayWss.close();
            localWss.close();
            yield* closeServer(compressedRelayServer);
            yield* closeServer(legacyRelayServer);
            yield* closeServer(localServer);
            NodeFS.rmSync(tempDir, { recursive: true, force: true });
          }),
        );

        const localPort = yield* listenServer(localServer);
        const compressedPort = yield* listenServer(compressedRelayServer);
        const legacyPort = yield* listenServer(legacyRelayServer);

        const awaitState = (target: CustomSyncRelayStatus["state"]) =>
          service.subscribeStatus.pipe(
            Stream.filter((status) => status.state === target),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );

        yield* service.start(`http://127.0.0.1:${localPort}`);
        yield* service.configure({
          enabled: true,
          relayUrl: `https://127.0.0.1:${compressedPort}`,
          bridgeToken: "deflate-bridge-secret-token",
          caCertPath,
        });
        yield* awaitState("connected");

        const compressedConn = yield* Queue.take(compressedBridgeQueue);
        assert.include(compressedConn.ws.extensions, "permessage-deflate");

        // Open a tunneled WS: small control message stays uncompressed and loopback stays uncompressed.
        compressedConn.ws.send(
          JSON.stringify({ t: "ws-open", id: 10, url: "/ws-echo", headers: {}, protocols: [] }),
        );
        const opened = yield* Queue.take(compressedControl);
        assert.equal(opened.msg.t, "ws-opened");
        assert.equal(opened.compressed, false);
        const loopbackExt = yield* Queue.take(localWsExtensions);
        assert.notInclude(loopbackExt, "permessage-deflate");

        // Exact 1023 vs 1024 byte bridge frame boundary (9-byte header + payload).
        const payload1023 = Buffer.from("a".repeat(1023 - 9), "utf8");
        compressedConn.ws.send(encodeBinaryFrame(FRAME_WS_CLIENT_TO_LOCAL, 10, 0, payload1023));
        const echoed1023 = yield* Queue.take(compressedBinary);
        assert.equal(echoed1023.frame.payload.length, 1014);
        assert.equal(echoed1023.compressed, false);

        const payload1024 = Buffer.from("b".repeat(1024 - 9), "utf8");
        compressedConn.ws.send(encodeBinaryFrame(FRAME_WS_CLIENT_TO_LOCAL, 10, 0, payload1024));
        const echoed1024 = yield* Queue.take(compressedBinary);
        assert.equal(echoed1024.frame.payload.length, 1015);
        assert.equal(echoed1024.compressed, true);

        // Large binary WS payload (flags=1) must skip compression even above 1024 B.
        const binaryWsPayload = Buffer.alloc(16 * 1024, 0x42);
        compressedConn.ws.send(encodeBinaryFrame(FRAME_WS_CLIENT_TO_LOCAL, 10, 1, binaryWsPayload));
        const echoedBinary = yield* Queue.take(compressedBinary);
        assert.equal(echoedBinary.frame.flags, 1);
        assert.isTrue(echoedBinary.frame.payload.equals(binaryWsPayload));
        assert.equal(echoedBinary.compressed, false);

        // Large JSON text WS frame compresses dramatically on the wire.
        const rawPayload = Buffer.from(largeJsonText, "utf8");
        assert.isAbove(rawPayload.length, 10_000);
        const bytesBefore = compressedConn.socketBytesRead();
        compressedConn.ws.send(encodeBinaryFrame(FRAME_WS_CLIENT_TO_LOCAL, 10, 0, rawPayload));
        const echoed = yield* Queue.take(compressedBinary);
        const wireBytesDelta = compressedConn.socketBytesRead() - bytesBefore;
        assert.equal(echoed.frame.type, FRAME_WS_LOCAL_TO_CLIENT);
        assert.equal(echoed.frame.id, 10);
        assert.equal(echoed.frame.flags, 0);
        assert.equal(echoed.compressed, true);
        assert.equal(echoed.frame.payload.toString("utf8"), largeJsonText);
        assert.isBelow(wireBytesDelta, Math.floor(rawPayload.length / 2));

        // Already-compressed HTTP media (image/png) skips bridge compression (RSV1=0).
        compressedConn.ws.send(
          JSON.stringify({
            t: "http-req-start",
            id: 11,
            method: "GET",
            url: "/img.png",
            headers: {},
          }),
        );
        compressedConn.ws.send(JSON.stringify({ t: "http-req-end", id: 11 }));
        const imgStart = yield* Queue.take(compressedControl);
        assert.equal(imgStart.msg.t, "http-res-start");
        assert.equal(imgStart.compressed, false);
        const imgChunk = yield* Queue.take(compressedBinary);
        assert.equal(imgChunk.frame.type, FRAME_HTTP_RES_CHUNK);
        assert.equal(imgChunk.compressed, false);
        assert.isTrue(imgChunk.frame.payload.equals(pngBytes));
        const imgEnd = yield* Queue.take(compressedControl);
        assert.equal(imgEnd.msg.t, "http-res-end");
        assert.equal(imgEnd.compressed, false);

        // Control frame >= 1024 B compresses, while tiny HTTP body stays uncompressed.
        compressedConn.ws.send(
          JSON.stringify({
            t: "http-req-start",
            id: 12,
            method: "GET",
            url: "/large-headers",
            headers: {},
          }),
        );
        compressedConn.ws.send(JSON.stringify({ t: "http-req-end", id: 12 }));
        const largeCtrlStart = yield* Queue.take(compressedControl);
        assert.equal(largeCtrlStart.msg.t, "http-res-start");
        assert.equal(largeCtrlStart.compressed, true);
        const tinyChunk = yield* Queue.take(compressedBinary);
        assert.equal(tinyChunk.compressed, false);
        const largeCtrlEnd = yield* Queue.take(compressedControl);
        assert.equal(largeCtrlEnd.msg.t, "http-res-end");
        assert.equal(largeCtrlEnd.compressed, false);

        // Backward compatibility: legacy relay with perMessageDeflate disabled still connects and forwards cleanly.
        yield* service.configure({
          enabled: true,
          relayUrl: `https://127.0.0.1:${legacyPort}`,
          bridgeToken: "legacy-bridge-secret-token",
          caCertPath,
        });
        yield* awaitState("connected");
        const legacyWs = yield* Queue.take(legacyBridgeQueue);
        assert.notInclude(legacyWs.extensions, "permessage-deflate");

        legacyWs.send(
          JSON.stringify({ t: "http-req-start", id: 20, method: "GET", url: "/json", headers: {} }),
        );
        legacyWs.send(JSON.stringify({ t: "http-req-end", id: 20 }));
        const legacyStart = yield* Queue.take(legacyControl);
        assert.equal(legacyStart.t, "http-res-start");
        const legacyChunk = yield* Queue.take(legacyBinary);
        assert.equal(legacyChunk.payload.toString("utf8"), largeJsonText);
        const legacyEnd = yield* Queue.take(legacyControl);
        assert.equal(legacyEnd.t, "http-res-end");
      }).pipe(Effect.scoped, Effect.provide(makeServiceLayer())),
  );
});

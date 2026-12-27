// oxlint-disable-next-line effecttsgo/node-builtin-import -- The fixture accepts CONNECT upgrades and speaks SOCKS over the socket.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import { makeProviderProxyBindings } from "./ProviderProxy.ts";

const local = "127.0.0.1";
const send = (port: number, request: string, until: string) =>
  Effect.callback<string>((resume) => {
    const socket = NodeNet.connect(port, local, () => socket.write(request));
    let response = "";
    socket.on("data", (chunk) => {
      response += chunk.toString();
      if (response.includes(until)) socket.destroy();
    });
    socket.on("error", () => socket.destroy());
    socket.once("close", () => resume(Effect.succeed(response)));
    return Effect.sync(() => socket.destroy());
  });

it.live(
  "shares a loopback bridge, tunnels HTTP and CONNECT through the front, and closes the last binding",
  () =>
    Effect.gen(function* () {
      const authorities: string[] = [];
      const targets: string[] = [];
      const messages: string[] = [];
      let refuse = false;
      const front = NodeHttp.createServer();
      front.on("connect", (request, socket) => {
        authorities.push(request.url ?? "");
        socket.on("error", () => socket.destroy());
        if (refuse) {
          socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
          return;
        }
        socket.write("HTTP/1.1 200 OK\r\n\r\n");
        socket.once("data", () => {
          socket.write(Buffer.from([5, 2]));
          socket.once("data", (auth: Buffer) => {
            if (!auth.equals(Buffer.from([1, 1, 97, 1, 98]))) {
              socket.end(Buffer.from([1, 1]));
              return;
            }
            socket.write(Buffer.from([1, 0]));
            socket.once("data", (target: Buffer) => {
              targets.push(
                target.toString("ascii", 5, -2 + target.length) +
                  ":" +
                  target.readUInt16BE(target.length - 2),
              );
              socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]));
              socket.once("data", (data: Buffer) => {
                messages.push(data.toString());
                socket.end(
                  data.toString() === "ping"
                    ? "pong"
                    : "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok",
                );
              });
            });
          });
        });
      });
      yield* Effect.callback<void>((resume) => {
        front.listen(0, local, () => resume(Effect.void));
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          front.close();
        }),
      );
      const address = front.address();
      assert.isTrue(address !== null && typeof address === "object");
      if (!address || typeof address === "string") return;
      const bindings = yield* makeProviderProxyBindings();
      const key = "route-home";
      const route = { label: "home", host: "8.8.8.8", port: 1080, username: "a", password: "b" };
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerProxyPort: address.port,
        providerProxyRoutes: { [key]: route },
      };
      const a = ProviderInstanceId.make("antigravity");
      const b = ProviderInstanceId.make("codex");
      const legacy = [{ name: "HTTPS_PROXY", value: "http://localhost:9001", sensitive: false }];
      const entries: ProviderInstanceConfigMap = {
        [a]: {
          driver: ProviderDriverKind.make("antigravity"),
          proxyRoute: key,
          environment: legacy,
        },
        [b]: { driver: ProviderDriverKind.make("codex"), proxyRoute: key },
      };
      const active = yield* bindings.bind(settings, entries);
      const proxy = (map: ProviderInstanceConfigMap, id: ProviderInstanceId) =>
        map[id]?.environment?.find((v) => v.name === "HTTPS_PROXY")?.value;
      const url = String(proxy(active, a));
      const port = Number(new URL(url).port);
      assert.equal(url, "http://127.0.0.1:" + port);
      assert.equal(proxy(active, b), url);
      assert.equal(proxy(entries, a), legacy[0]?.value);
      const tunnel = "CONNECT chat.example:443 HTTP/1.1\r\nHost: chat.example:443\r\n\r\nping";
      assert.include(yield* send(port, tunnel, "pong"), "pong");
      const switched = yield* bindings.bind(settings, {
        ...entries,
        [a]: { ...entries[a]!, proxyRoute: "system" },
      });
      assert.isUndefined(proxy(switched, a));
      assert.equal(proxy(switched, b), url);
      assert.include(
        yield* send(
          port,
          "GET http://chat.example/path?q=1 HTTP/1.1\r\nHost: chat.example\r\nProxy-Authorization: hidden\r\n\r\n",
          "\r\n\r\nok",
        ),
        "\r\n\r\nok",
      );
      assert.deepStrictEqual(targets, ["chat.example:443", "chat.example:80"]);
      assert.include(messages[1]!, "GET /path?q=1 HTTP/1.1");
      assert.notInclude(messages[1]!, "hidden");
      refuse = true;
      assert.include(yield* send(port, tunnel, "502"), "502");
      assert.deepStrictEqual(authorities, Array(3).fill("8.8.8.8:1080"));
      const removed = yield* bindings.bind(settings, {
        [a]: { ...entries[a]!, proxyRoute: "front" },
      });
      assert.equal(proxy(removed, a), "http://127.0.0.1:" + address.port);
      assert.equal(yield* send(port, tunnel, "200"), "");
      assert.isUndefined(bindings.resolve(settings, entries[b]!));
    }).pipe(Effect.scoped),
);

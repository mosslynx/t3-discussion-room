// oxlint-disable-next-line effecttsgo/node-builtin-import -- CONNECT hands the raw socket to the SOCKS client.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node types upgraded CONNECT sockets as Duplex.
import type * as NodeStream from "node:stream";
import {
  isProviderProxyVariable,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts/providerInstance";
import type { ProviderProxyRoute, ServerSettings } from "@t3tools/contracts/settings";
import { isPrivateNetworkHost, isPublicIpv4Host } from "@t3tools/shared/hostClassification";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SocksClient } from "socks";
import type { ServerSettingsService } from "../serverSettings.ts";

const loopback = "127.0.0.1";
const timeout = 10_000;
type Route = { port: number; upstream: ProviderProxyRoute };
type Destination = { host: string; port: number };

function validProxyRoute(route: ProviderProxyRoute) {
  return (
    NodeNet.isIPv4(route.host) &&
    isPublicIpv4Host(route.host) &&
    [route.username, route.password].every(
      (value) => value.length > 0 && Buffer.byteLength(value) <= 255,
    )
  );
}

export function validProxyBindings(settings: ServerSettings) {
  return (
    Object.values(settings.providerProxyRoutes).every(validProxyRoute) &&
    Object.values(settings.providerInstances).every(
      ({ proxyRoute }) =>
        !proxyRoute ||
        proxyRoute === "system" ||
        proxyRoute === "front" ||
        Object.hasOwn(settings.providerProxyRoutes, proxyRoute),
    )
  );
}

function connectFront(port: number, target: Destination, signal: AbortSignal) {
  const authority = target.host + ":" + target.port;
  return new Promise<NodeNet.Socket>((resolve, reject) => {
    const request = NodeHttp.request({
      method: "CONNECT",
      host: loopback,
      port,
      path: authority,
      agent: false,
      signal,
      headers: { Host: authority },
    });
    request.once("error", reject);
    request.once("connect", (response, socket, head) => {
      if (response.statusCode !== 200 || head.length !== 0 || signal.aborted) {
        socket.destroy();
        reject(new Error("Front proxy rejected the connection"));
        return;
      }
      resolve(socket);
    });
    request.end();
  });
}

// This adapter owns the raw CONNECT stream until SOCKS negotiation hands it to the provider.
async function dial(
  port: number,
  target: Destination,
  upstream: ProviderProxyRoute | undefined,
  signal: AbortSignal,
) {
  const socket = await connectFront(port, upstream ?? target, signal);
  if (!upstream) return socket;
  const cancel = () => socket.destroy();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    await SocksClient.createConnection({
      proxy: {
        host: upstream.host,
        port: upstream.port,
        type: 5,
        userId: upstream.username,
        password: upstream.password,
      },
      destination: target,
      command: "connect",
      existing_socket: socket,
      timeout,
    });
    return socket;
  } catch {
    socket.destroy();
    // SOCKS errors contain connection options, including the upstream password.
    throw new Error("Static proxy negotiation failed");
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export const checkProviderProxy = Effect.fn("ProviderProxy.check")(function* (
  settings: ServerSettingsService["Service"],
  id: string,
) {
  const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
  if (!current) return "unavailable" as const;
  const upstream = id === "front" ? undefined : current.providerProxyRoutes[id];
  if (id !== "front" && (!upstream || !validProxyRoute(upstream))) return "unavailable" as const;
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const socket = await dial(
        current.providerProxyPort,
        { host: "www.gstatic.com", port: 443 },
        upstream,
        AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      );
      socket.destroy();
      return "connected" as const;
    },
    catch: () => (upstream ? ("routeFailed" as const) : ("frontFailed" as const)),
  }).pipe(Effect.catch((result) => Effect.succeed(result)));
});

function destination(value: string, tunnel: boolean): Destination | undefined {
  const url = URL.parse(tunnel ? "http://" + value : value);
  if (
    !url ||
    url.protocol !== "http:" ||
    url.username ||
    url.password ||
    isPrivateNetworkHost(url.hostname) ||
    url.hostname.length > 253 ||
    (tunnel && !/^[a-z0-9.-]+:\d+$/i.test(value))
  )
    return;
  const port = Number(url.port || 80);
  if (!port) return;
  return { host: url.hostname, port };
}

function createBridge(route: Route) {
  const clients = new Set<NodeNet.Socket>();
  const forward = async (client: NodeStream.Duplex, target: Destination) => {
    const abort = new AbortController();
    const closed = () => abort.abort();
    client.once("close", closed);
    try {
      const socket = await dial(
        route.port,
        target,
        route.upstream,
        AbortSignal.any([abort.signal, AbortSignal.timeout(timeout)]),
      );
      if (client.destroyed) {
        socket.destroy();
        return;
      }
      socket.on("error", () => client.destroy());
      client.once("close", () => socket.destroy());
      return socket;
    } catch {
      return undefined;
    } finally {
      client.off("close", closed);
    }
  };
  const server = NodeHttp.createServer({ headersTimeout: timeout }, (request, response) => {
    const raw = request.url ?? "";
    const target = destination(raw, false);
    if (!target) {
      response.writeHead(400).end();
      return;
    }
    void forward(request.socket, target).then((socket) => {
      if (!socket) {
        response.writeHead(502).end();
        return;
      }
      const url = new URL(raw);
      const headers: NodeHttp.OutgoingHttpHeaders = {
        ...request.headers,
        host: url.host,
        connection: "close",
      };
      delete headers["proxy-authorization"];
      delete headers["proxy-connection"];
      const outgoing = NodeHttp.request(
        {
          ...target,
          method: request.method,
          path: url.pathname + url.search,
          headers,
          createConnection: () => socket,
        },
        (incoming) => {
          response.writeHead(incoming.statusCode ?? 502, {
            ...incoming.headers,
            connection: "close",
          });
          incoming.on("error", () => response.destroy());
          incoming.pipe(response);
        },
      );
      outgoing.on("error", () => {
        if (response.headersSent) response.destroy();
        else response.writeHead(502).end();
      });
      request.pipe(outgoing);
    });
  });
  server.maxConnections = 128;
  server.on("connection", (socket) => {
    clients.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => clients.delete(socket));
  });
  server.on("connect", (request, client, head) => {
    const target = destination(request.url ?? "", true);
    if (!target) {
      client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    void forward(client, target).then((socket) => {
      if (!socket) {
        client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        return;
      }
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) socket.write(head);
      socket.once("close", () => client.destroy());
      client.pipe(socket);
      socket.pipe(client);
    });
  });
  return {
    server,
    close: () => {
      server.close();
      for (const client of clients) client.destroy();
    },
  };
}

class ProxyListenError extends Schema.TaggedError<ProxyListenError>()("ProxyListenError", {
  cause: Schema.Defect(),
}) {}

const listen = Effect.fn("ProviderProxy.listen")(function* (route: Route) {
  const bridge = createBridge(route);
  return yield* Effect.callback<{ url: string; close: () => void }, ProxyListenError>((resume) => {
    bridge.server.once("error", (cause) => {
      bridge.close();
      resume(Effect.fail(new ProxyListenError({ cause })));
    });
    bridge.server.listen(0, loopback, () => {
      const address = bridge.server.address();
      if (!address || typeof address === "string") {
        bridge.close();
        resume(Effect.fail(new ProxyListenError({ cause: "Missing local address" })));
        return;
      }
      resume(
        Effect.succeed({ url: "http://" + loopback + ":" + address.port, close: bridge.close }),
      );
    });
    return Effect.sync(bridge.close);
  });
});

type Bridge = { route: Route; url: string; close: () => void };
export class ProviderProxyBindings extends Context.Service<
  ProviderProxyBindings,
  {
    readonly resolve: (
      settings: ServerSettings,
      instance: ProviderInstanceConfig,
    ) => ProviderInstanceConfig | undefined;
  }
>()("t3/provider/ProviderProxy/ProviderProxyBindings") {}

const unchanged = (a: Route, b: Route) =>
  a.port === b.port &&
  a.upstream.host === b.upstream.host &&
  a.upstream.port === b.upstream.port &&
  a.upstream.username === b.upstream.username &&
  a.upstream.password === b.upstream.password;

function withProxy(
  instance: ProviderInstanceConfig,
  url: string | undefined,
): ProviderInstanceConfig {
  const environment = (instance.environment ?? []).filter(
    (item) =>
      !isProviderProxyVariable(item.name) && (!url || item.name.toUpperCase() !== "NO_PROXY"),
  );
  if (url) {
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]) {
      const value = key === "NO_PROXY" ? "localhost,127.0.0.1,::1" : url;
      for (const name of [key, key.toLowerCase()])
        environment.push({ name, value, sensitive: false });
    }
  }
  return { ...instance, environment };
}

export const makeProviderProxyBindings = Effect.fn("ProviderProxy.makeBindings")(function* () {
  const bridges = new Map<string, Bridge>();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const bridge of bridges.values()) bridge.close();
      bridges.clear();
    }),
  );
  const resolve = (settings: ServerSettings, instance: ProviderInstanceConfig) => {
    const key = instance.proxyRoute;
    if (!key) return instance;
    if (key === "system") return withProxy(instance, undefined);
    const port = settings.providerProxyPort;
    if (key === "front") return withProxy(instance, "http://" + loopback + ":" + port);
    const upstream = settings.providerProxyRoutes[key];
    const bridge = bridges.get(key);
    return upstream && bridge && unchanged(bridge.route, { port, upstream })
      ? withProxy(instance, bridge.url)
      : undefined;
  };
  const bind = Effect.fn("ProviderProxy.bind")(function* (
    settings: ServerSettings,
    instances: ProviderInstanceConfigMap,
  ) {
    const result: Record<string, ProviderInstanceConfig> = { ...instances };
    const used = new Set<string>();
    const port = settings.providerProxyPort;
    for (const [id, instance] of Object.entries(instances)) {
      const key = instance.proxyRoute;
      if (!key) continue;
      const upstream = settings.providerProxyRoutes[key];
      if (upstream && validProxyRoute(upstream) && !used.has(key)) {
        used.add(key);
        const previous = bridges.get(key);
        const route = { port, upstream };
        if (!previous || !unchanged(previous.route, route)) {
          previous?.close();
          bridges.delete(key);
          const bridge = yield* listen(route).pipe(
            Effect.catch(() => Effect.logError("Could not start a local provider proxy.")),
          );
          if (bridge) bridges.set(key, { ...bridge, route });
        }
      }
      // Registry refuses a static selection with no bound environment.
      result[id] = resolve(settings, instance) ?? withProxy(instance, "http://127.0.0.1:1");
    }
    for (const [key, bridge] of bridges) {
      if (!used.has(key)) {
        bridge.close();
        bridges.delete(key);
      }
    }
    return result as ProviderInstanceConfigMap;
  });
  return { bind, resolve };
});

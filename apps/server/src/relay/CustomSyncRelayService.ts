import {
  CustomSyncRelayConfigError,
  normalizeCustomSyncRelayUrl,
  type CustomSyncRelayConfigureInput,
  type CustomSyncRelayStatus,
} from "@t3tools/contracts/customSyncRelay";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  CustomSyncRelayBridge,
  type CustomSyncRelayBridgeStatus,
} from "./CustomSyncRelayBridge.ts";

const CUSTOM_SYNC_RELAY_STATE_SECRET = "custom-sync-relay-state";

const PersistedCustomSyncRelayStateSchema = Schema.fromJsonString(
  Schema.Struct({
    enabled: Schema.Boolean,
    relayUrl: Schema.NullOr(Schema.String),
    publicOrigin: Schema.NullOr(Schema.String),
    caCertPath: Schema.optional(Schema.NullOr(Schema.String)),
    bridgeToken: Schema.NullOr(Schema.String),
  }),
);
const decodePersistedState = Schema.decodeUnknownOption(PersistedCustomSyncRelayStateSchema);
const encodePersistedState = Schema.encodeEffect(PersistedCustomSyncRelayStateSchema);

interface CustomSyncRelayConfig {
  readonly enabled: boolean;
  readonly relayUrl: string | null;
  readonly publicOrigin: string | null;
  readonly caCertPath: string | null;
}

const DEFAULT_CONFIG: CustomSyncRelayConfig = {
  enabled: false,
  relayUrl: null,
  publicOrigin: null,
  caCertPath: null,
};

interface BridgeStatusEvent {
  readonly bridgeId: number;
  readonly update: CustomSyncRelayBridgeStatus;
}

export class CustomSyncRelayService extends Context.Service<
  CustomSyncRelayService,
  {
    readonly getStatus: Effect.Effect<CustomSyncRelayStatus>;
    readonly subscribeStatus: Stream.Stream<CustomSyncRelayStatus>;
    readonly configure: (
      input: CustomSyncRelayConfigureInput,
    ) => Effect.Effect<CustomSyncRelayStatus, CustomSyncRelayConfigError>;
    readonly reconnect: Effect.Effect<CustomSyncRelayStatus, CustomSyncRelayConfigError>;
    readonly start: (localOrigin: string) => Effect.Effect<void>;
    readonly stop: Effect.Effect<void>;
  }
>()("t3/relay/CustomSyncRelayService") {}

function buildStatus(
  config: CustomSyncRelayConfig,
  hasToken: boolean,
  bridge: CustomSyncRelayBridgeStatus,
): CustomSyncRelayStatus {
  return {
    state: bridge.state,
    enabled: config.enabled,
    relayUrl: config.relayUrl,
    publicOrigin: config.publicOrigin,
    caCertPath: config.caCertPath,
    hasToken,
    connectedAt: bridge.connectedAt,
    lastError: bridge.lastError,
    retryAttempt: bridge.retryAttempt,
  };
}

function idleStatus(config: CustomSyncRelayConfig, hasToken: boolean): CustomSyncRelayStatus {
  return buildStatus(config, hasToken, {
    state: config.enabled && config.relayUrl !== null && hasToken ? "disconnected" : "disabled",
    connectedAt: null,
    lastError: null,
    retryAttempt: 0,
  });
}

function normalizeCaCertPath(
  input: string | null | undefined,
  previous: string | null,
  keepPreviousOnUndefined: boolean,
): string | null {
  if (input === undefined) {
    return keepPreviousOnUndefined ? previous : null;
  }
  if (input === null) return null;
  const trimmed = input.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  const readSecretString = (name: string) =>
    secrets.get(name).pipe(
      Effect.map((bytes) => (Option.isSome(bytes) ? decoder.decode(bytes.value) : null)),
      Effect.catch((error) =>
        Effect.logWarning("Failed to read custom sync relay secret", {
          secret: name,
          errorTag: error._tag,
        }).pipe(Effect.as(null)),
      ),
    );

  const loadInitialState = Effect.gen(function* () {
    const rawState = yield* readSecretString(CUSTOM_SYNC_RELAY_STATE_SECRET);
    if (rawState === null) {
      return { config: DEFAULT_CONFIG, token: null };
    }
    const decoded = decodePersistedState(rawState);
    if (Option.isNone(decoded)) {
      yield* Effect.logWarning("Ignoring malformed persisted custom sync relay configuration");
      return { config: DEFAULT_CONFIG, token: null };
    }
    const normalized =
      decoded.value.relayUrl !== null ? normalizeCustomSyncRelayUrl(decoded.value.relayUrl) : null;
    if (normalized === null) {
      return { config: DEFAULT_CONFIG, token: null };
    }
    const caCertPath = normalizeCaCertPath(decoded.value.caCertPath ?? null, null, false);
    const trimmedToken = decoded.value.bridgeToken !== null ? decoded.value.bridgeToken.trim() : "";
    const token = trimmedToken.length > 0 ? trimmedToken : null;
    const config: CustomSyncRelayConfig = {
      enabled: decoded.value.enabled && token !== null,
      relayUrl: normalized.relayUrl,
      publicOrigin: normalized.publicOrigin,
      caCertPath,
    };
    return { config, token };
  });

  const initial = yield* loadInitialState;
  let currentConfig: CustomSyncRelayConfig = initial.config;
  let currentToken: string | null = initial.token;
  let currentLocalOrigin: string | null = null;
  let activeBridge: CustomSyncRelayBridge | null = null;
  let activeBridgeId = 0;

  const statusRef = yield* SubscriptionRef.make<CustomSyncRelayStatus>(
    idleStatus(currentConfig, currentToken !== null),
  );
  const mutationSemaphore = yield* Semaphore.make(1);
  const statusSemaphore = yield* Semaphore.make(1);
  const statusUpdates = yield* Queue.unbounded<BridgeStatusEvent>();

  yield* Stream.fromQueue(statusUpdates).pipe(
    Stream.runForEach(({ bridgeId, update }) =>
      statusSemaphore.withPermits(1)(
        Effect.suspend(() => {
          if (bridgeId !== activeBridgeId) return Effect.void;
          return SubscriptionRef.set(
            statusRef,
            buildStatus(currentConfig, currentToken !== null, update),
          );
        }),
      ),
    ),
    Effect.forkScoped,
  );

  const stopActiveBridgeLocked = Effect.sync(() => {
    activeBridgeId += 1;
    const existing = activeBridge;
    activeBridge = null;
    if (existing !== null) {
      existing.stop();
    }
  });

  const publishStatusLocked = (status: CustomSyncRelayStatus) =>
    statusSemaphore.withPermits(1)(SubscriptionRef.set(statusRef, status));

  const startBridgeLocked = Effect.gen(function* () {
    yield* stopActiveBridgeLocked;
    if (
      !currentConfig.enabled ||
      currentConfig.relayUrl === null ||
      currentToken === null ||
      currentLocalOrigin === null
    ) {
      yield* publishStatusLocked(idleStatus(currentConfig, currentToken !== null));
      return;
    }

    const bridgeId = activeBridgeId;
    const bridge = new CustomSyncRelayBridge({
      relayUrl: currentConfig.relayUrl,
      bridgeToken: currentToken,
      localOrigin: currentLocalOrigin,
      caCertPath: currentConfig.caCertPath,
      onStatus: (update) => {
        Queue.offerUnsafe(statusUpdates, { bridgeId, update });
      },
    });
    activeBridge = bridge;
    const initialBridgeStatus = bridge.start();
    yield* publishStatusLocked(
      buildStatus(currentConfig, currentToken !== null, initialBridgeStatus),
    );
  });

  const configure = Effect.fn("CustomSyncRelayService.configure")(function* (
    input: CustomSyncRelayConfigureInput,
  ) {
    return yield* mutationSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const rawUrl = input.relayUrl.trim();
        const normalized = rawUrl.length === 0 ? null : normalizeCustomSyncRelayUrl(rawUrl);

        if (rawUrl.length > 0 && normalized === null) {
          return yield* new CustomSyncRelayConfigError({
            message:
              "Relay URL must be a valid https:// or wss:// URL without credentials, query parameters, or fragments.",
          });
        }
        if (input.enabled && normalized === null) {
          return yield* new CustomSyncRelayConfigError({
            message: "Relay URL is required when Custom Sync Relay is enabled.",
          });
        }

        const nextRelayUrl = normalized?.relayUrl ?? null;
        const nextPublicOrigin = normalized?.publicOrigin ?? null;
        const urlChanged = nextRelayUrl !== currentConfig.relayUrl;

        let nextToken: string | null;
        if (input.bridgeToken === undefined) {
          if (nextRelayUrl === null) {
            nextToken = null;
          } else if (urlChanged && currentToken !== null) {
            return yield* new CustomSyncRelayConfigError({
              message: "Enter a bridge token when changing the relay URL.",
            });
          } else {
            nextToken = currentToken;
          }
        } else if (input.bridgeToken === null || input.bridgeToken.trim().length === 0) {
          nextToken = null;
        } else {
          nextToken = input.bridgeToken.trim();
        }

        if (input.enabled && nextToken === null) {
          return yield* new CustomSyncRelayConfigError({
            message: "Bridge token is required when Custom Sync Relay is enabled.",
          });
        }

        const nextCaCertPath = normalizeCaCertPath(
          input.caCertPath,
          currentConfig.caCertPath,
          nextRelayUrl !== null && !urlChanged,
        );

        const nextConfig: CustomSyncRelayConfig = {
          enabled: input.enabled,
          relayUrl: nextRelayUrl,
          publicOrigin: nextPublicOrigin,
          caCertPath: nextCaCertPath,
        };

        const isEmptyDisabled =
          !nextConfig.enabled &&
          nextConfig.relayUrl === null &&
          nextConfig.publicOrigin === null &&
          nextConfig.caCertPath === null &&
          nextToken === null;

        if (isEmptyDisabled) {
          yield* secrets.remove(CUSTOM_SYNC_RELAY_STATE_SECRET).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("Failed to clear custom sync relay configuration", {
                errorTag: error._tag,
              }),
            ),
            Effect.mapError(
              () =>
                new CustomSyncRelayConfigError({
                  message: "Failed to persist custom sync relay configuration.",
                }),
            ),
          );
        } else {
          const encodedState = yield* encodePersistedState({
            ...nextConfig,
            bridgeToken: nextToken,
          }).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("Failed to encode custom sync relay configuration", {
                errorTag: error._tag,
              }),
            ),
            Effect.mapError(
              () =>
                new CustomSyncRelayConfigError({
                  message: "Failed to encode custom sync relay configuration.",
                }),
            ),
          );

          yield* secrets.set(CUSTOM_SYNC_RELAY_STATE_SECRET, encoder.encode(encodedState)).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("Failed to persist custom sync relay configuration", {
                errorTag: error._tag,
              }),
            ),
            Effect.mapError(
              () =>
                new CustomSyncRelayConfigError({
                  message: "Failed to persist custom sync relay configuration.",
                }),
            ),
          );
        }

        currentConfig = nextConfig;
        currentToken = nextToken;
        yield* startBridgeLocked;
        return yield* SubscriptionRef.get(statusRef);
      }),
    );
  });

  const runReconnect = Effect.fn("CustomSyncRelayService.reconnect")(function* () {
    return yield* mutationSemaphore.withPermits(1)(
      Effect.gen(function* () {
        if (!currentConfig.enabled || currentConfig.relayUrl === null || currentToken === null) {
          return yield* new CustomSyncRelayConfigError({
            message:
              "Custom Sync Relay must be enabled with a relay URL and bridge token before reconnecting.",
          });
        }
        if (currentLocalOrigin === null) {
          return yield* new CustomSyncRelayConfigError({
            message: "Local server origin is not ready yet.",
          });
        }
        yield* startBridgeLocked;
        return yield* SubscriptionRef.get(statusRef);
      }),
    );
  });

  const start = Effect.fn("CustomSyncRelayService.start")(function* (localOrigin: string) {
    yield* mutationSemaphore.withPermits(1)(
      Effect.gen(function* () {
        currentLocalOrigin = localOrigin;
        if (currentConfig.enabled && currentConfig.relayUrl !== null && currentToken !== null) {
          yield* startBridgeLocked;
        }
      }),
    );
  });

  const runStop = Effect.fn("CustomSyncRelayService.stop")(function* () {
    yield* mutationSemaphore.withPermits(1)(
      Effect.gen(function* () {
        yield* stopActiveBridgeLocked;
        yield* publishStatusLocked(idleStatus(currentConfig, currentToken !== null));
      }),
    );
  });

  yield* Effect.addFinalizer(() => runStop());

  return CustomSyncRelayService.of({
    getStatus: SubscriptionRef.get(statusRef),
    subscribeStatus: SubscriptionRef.changes(statusRef),
    configure,
    reconnect: runReconnect(),
    start,
    stop: runStop(),
  });
});

export const layer = Layer.effect(CustomSyncRelayService, make);

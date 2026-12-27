import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

const scheduler = createAtomCommandScheduler();
const concurrency = {
  mode: "serial" as const,
  key: ({ environmentId }: { readonly environmentId: EnvironmentId }) => environmentId,
};

const customSyncRelayStatusSubscription = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:custom-sync-relay:status",
    tag: WS_METHODS.customSyncRelaySubscribeStatus,
    idleTtlMs: 30_000,
  },
);

export function customSyncRelayStatusAtom(environmentId: EnvironmentId) {
  return customSyncRelayStatusSubscription({ environmentId, input: {} });
}

export const configureCustomSyncRelay = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:custom-sync-relay:configure",
  tag: WS_METHODS.customSyncRelayConfigure,
  scheduler,
  concurrency,
});

export const reconnectCustomSyncRelay = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:custom-sync-relay:reconnect",
  tag: WS_METHODS.customSyncRelayReconnect,
  scheduler,
  concurrency,
});

import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt } from "./baseSchemas.ts";

const DEFAULT_CUSTOM_SYNC_RELAY_PATH = "/_t3_bridge";

export const CustomSyncRelayState = Schema.Literals([
  "disabled",
  "disconnected",
  "connecting",
  "connected",
  "error",
  "replaced",
]);
export type CustomSyncRelayState = typeof CustomSyncRelayState.Type;

export const CustomSyncRelayStatus = Schema.Struct({
  state: CustomSyncRelayState,
  enabled: Schema.Boolean,
  relayUrl: Schema.NullOr(Schema.String),
  publicOrigin: Schema.NullOr(Schema.String),
  caCertPath: Schema.NullOr(Schema.String),
  hasToken: Schema.Boolean,
  connectedAt: Schema.NullOr(IsoDateTime),
  lastError: Schema.NullOr(Schema.String),
  retryAttempt: NonNegativeInt,
});
export type CustomSyncRelayStatus = typeof CustomSyncRelayStatus.Type;

export const CustomSyncRelayConfigureInput = Schema.Struct({
  enabled: Schema.Boolean,
  relayUrl: Schema.String,
  bridgeToken: Schema.optional(Schema.NullOr(Schema.String)),
  caCertPath: Schema.optional(Schema.NullOr(Schema.String)),
});
export type CustomSyncRelayConfigureInput = typeof CustomSyncRelayConfigureInput.Type;

export class CustomSyncRelayConfigError extends Schema.TaggedError<CustomSyncRelayConfigError>()(
  "CustomSyncRelayConfigError",
  {
    message: Schema.String,
  },
) {}

export interface NormalizedCustomSyncRelayUrl {
  readonly relayUrl: string;
  readonly publicOrigin: string;
}

export function normalizeCustomSyncRelayUrl(raw: string): NormalizedCustomSyncRelayUrl | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\s\r\n\0]/.test(trimmed)) return null;
  if (!/^(?:https|wss):\/\//i.test(trimmed)) return null;
  if (trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("\\")) return null;

  const authority = trimmed.slice(trimmed.indexOf("://") + 3).split("/", 1)[0] ?? "";
  if (!authority || authority.includes("@") || authority.endsWith(":")) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "wss:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;
  if (!parsed.hostname) return null;

  if (parsed.port !== "") {
    if (!/^\d+$/.test(parsed.port)) return null;
    const port = Number.parseInt(parsed.port, 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }

  const pathname =
    parsed.pathname === "" || parsed.pathname === "/"
      ? DEFAULT_CUSTOM_SYNC_RELAY_PATH
      : parsed.pathname;

  return {
    relayUrl: `wss://${parsed.host}${pathname}`,
    publicOrigin: `https://${parsed.host}`,
  };
}

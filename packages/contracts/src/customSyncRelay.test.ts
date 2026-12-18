import { describe, expect, it } from "vite-plus/test";
import { AuthRelayConfigureScope, AuthRelayWriteScope } from "./auth.ts";
import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { normalizeCustomSyncRelayUrl } from "./customSyncRelay.ts";
import { WS_METHODS } from "./rpc.ts";

describe("normalizeCustomSyncRelayUrl", () => {
  it("normalizes root https and wss origins to the /_t3_bridge path", () => {
    expect(normalizeCustomSyncRelayUrl("https://t3.lwfmt.top")).toEqual({
      relayUrl: "wss://t3.lwfmt.top/_t3_bridge",
      publicOrigin: "https://t3.lwfmt.top",
    });
    expect(normalizeCustomSyncRelayUrl("https://t3.lwfmt.top/")).toEqual({
      relayUrl: "wss://t3.lwfmt.top/_t3_bridge",
      publicOrigin: "https://t3.lwfmt.top",
    });
    expect(normalizeCustomSyncRelayUrl("wss://t3.lwfmt.top")).toEqual({
      relayUrl: "wss://t3.lwfmt.top/_t3_bridge",
      publicOrigin: "https://t3.lwfmt.top",
    });
    expect(normalizeCustomSyncRelayUrl("wss://t3.lwfmt.top/")).toEqual({
      relayUrl: "wss://t3.lwfmt.top/_t3_bridge",
      publicOrigin: "https://t3.lwfmt.top",
    });
    expect(normalizeCustomSyncRelayUrl("  https://T3.LWFMT.TOP:443/  ")).toEqual({
      relayUrl: "wss://t3.lwfmt.top/_t3_bridge",
      publicOrigin: "https://t3.lwfmt.top",
    });
  });

  it("preserves explicit non-root pathnames and non-default ports", () => {
    expect(normalizeCustomSyncRelayUrl("wss://t3.lwfmt.top/_t3_bridge")).toEqual({
      relayUrl: "wss://t3.lwfmt.top/_t3_bridge",
      publicOrigin: "https://t3.lwfmt.top",
    });
    expect(normalizeCustomSyncRelayUrl("wss://relay.example:8443/custom_path")).toEqual({
      relayUrl: "wss://relay.example:8443/custom_path",
      publicOrigin: "https://relay.example:8443",
    });
    expect(normalizeCustomSyncRelayUrl("https://relay.example:8443/custom_path")).toEqual({
      relayUrl: "wss://relay.example:8443/custom_path",
      publicOrigin: "https://relay.example:8443",
    });
  });

  it("rejects insecure schemes, userinfo, queries, fragments, whitespace, and invalid ports", () => {
    for (const invalid of [
      "",
      "   ",
      "http://t3.lwfmt.top",
      "ws://t3.lwfmt.top/_t3_bridge",
      "https://user:pass@t3.lwfmt.top",
      "https://@t3.lwfmt.top",
      "wss://t3.lwfmt.top/_t3_bridge?token=abc",
      "https://t3.lwfmt.top?",
      "https://t3.lwfmt.top#frag",
      "https://t3.lwfmt.top#",
      "https://",
      "https://t3.lwfmt.top:0",
      "https://t3.lwfmt.top:99999",
      "https://t3.lwfmt.top:",
      "https://t3.lwfmt.top/path with space",
      "https://t3.lwfmt.top\\bridge",
    ]) {
      expect(normalizeCustomSyncRelayUrl(invalid)).toBeNull();
    }
  });
});

describe("customSyncRelay client RPC scopes", () => {
  it("requires both relay configure and relay write scopes to configure the relay", () => {
    expect(clientRpcRequiredScopes(WS_METHODS.customSyncRelayConfigure, undefined)).toEqual([
      AuthRelayConfigureScope,
      AuthRelayWriteScope,
    ]);
    expect(clientRpcRequiredScopes(WS_METHODS.customSyncRelayReconnect, undefined)).toEqual([
      AuthRelayWriteScope,
    ]);
  });
});

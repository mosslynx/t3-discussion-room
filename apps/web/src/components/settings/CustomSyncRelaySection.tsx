import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthRelayReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type CustomSyncRelayConfigureInput,
  type CustomSyncRelayStatus,
  normalizeCustomSyncRelayUrl,
} from "@t3tools/contracts/customSyncRelay";
import { T, Var, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";

import { cn } from "../../lib/utils";
import {
  configureCustomSyncRelay,
  customSyncRelayStatusAtom,
  reconnectCustomSyncRelay,
} from "../../state/customSyncRelay";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const DEFAULT_BRIDGE_PATH = "/_t3_bridge";
const EXAMPLE_RELAY_URL = "https://relay.example.com";
const HTTPS_URL_EXAMPLE = "https://host[:port]";
const WSS_URL_EXAMPLE = "wss://host[:port]/_t3_bridge";

function formatRelayUrlForInput(status: CustomSyncRelayStatus | null): string {
  if (status === null || status.relayUrl === null) return "";
  if (
    status.publicOrigin !== null &&
    status.relayUrl === `${status.publicOrigin.replace(/^https:/u, "wss:")}${DEFAULT_BRIDGE_PATH}`
  ) {
    return status.publicOrigin;
  }
  return status.relayUrl;
}

export function CustomSyncRelaySection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const canReadRelay = useEnvironmentScope(environmentId, AuthRelayReadScope);

  if (!canReadRelay) {
    return (
      <SettingsRow
        title={searchableSetting("custom-sync-relay").title}
        description={gt`To view or edit Custom Sync Relay settings, pair this connection with relay read permission.`}
      />
    );
  }

  return <CustomSyncRelaySectionContent key={environmentId} environmentId={environmentId} />;
}

function CustomSyncRelaySectionContent({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const relayUrlId = useId();
  const bridgeTokenId = useId();
  const caCertPathId = useId();

  const statusQuery = useEnvironmentQuery(customSyncRelayStatusAtom(environmentId), m);
  const canConfigure = useAtomValue(configureCustomSyncRelay.permissionAtom(environmentId));
  const canReconnect = useAtomValue(reconnectCustomSyncRelay.permissionAtom(environmentId));
  const configure = useAtomCommand(configureCustomSyncRelay, { reportFailure: false });
  const reconnect = useAtomCommand(reconnectCustomSyncRelay, { reportFailure: false });

  // Nullable drafts track unsaved edits so live status stream updates never clobber user input.
  const [draftEnabled, setDraftEnabled] = useState<boolean | null>(null);
  const [draftRelayUrl, setDraftRelayUrl] = useState<string | null>(null);
  const [draftBridgeToken, setDraftBridgeToken] = useState("");
  const [clearSavedToken, setClearSavedToken] = useState(false);
  const [draftCaCertPath, setDraftCaCertPath] = useState<string | null>(null);
  const [advancedOpenOverride, setAdvancedOpenOverride] = useState<boolean | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const status = statusQuery.data;
  const serverEnabled = status?.enabled ?? false;
  const serverRelayUrlDisplay = formatRelayUrlForInput(status);
  const serverCaCertPath = status?.caCertPath ?? "";

  const enabledValue = draftEnabled ?? serverEnabled;
  const relayUrlValue = draftRelayUrl ?? serverRelayUrlDisplay;
  const caCertPathValue = draftCaCertPath ?? serverCaCertPath;
  const isAdvancedOpen = advancedOpenOverride ?? serverCaCertPath.length > 0;

  const trimmedRelayUrl = relayUrlValue.trim();
  const normalizedDraftUrl =
    trimmedRelayUrl.length > 0 ? normalizeCustomSyncRelayUrl(trimmedRelayUrl) : null;
  const urlChanged =
    status !== null &&
    status.relayUrl !== null &&
    normalizedDraftUrl !== null &&
    normalizedDraftUrl.relayUrl !== status.relayUrl;

  const hasFieldEdits =
    relayUrlValue.trim() !== serverRelayUrlDisplay.trim() ||
    draftBridgeToken.trim().length > 0 ||
    clearSavedToken ||
    caCertPathValue.trim() !== serverCaCertPath.trim();
  const hasUnsavedChanges = status !== null && (enabledValue !== serverEnabled || hasFieldEdits);

  const canTriggerReconnect =
    canReconnect &&
    status !== null &&
    status.enabled &&
    status.relayUrl !== null &&
    status.hasToken;
  const reconnectDisabled = isSaving || isReconnecting || !canTriggerReconnect;

  const displayedError = formError ?? statusQuery.error;
  const activeTargetDisplay = status?.publicOrigin ?? status?.relayUrl ?? "";

  const statusPresentation = (() => {
    switch (status?.state) {
      case "connected":
        return {
          badgeVariant: "success" as const,
          dotClassName: "bg-success",
          label: gt({ context: "custom sync relay connection state" })`Connected`,
        };
      case "connecting":
        return {
          badgeVariant: "warning" as const,
          dotClassName: "bg-warning",
          label: gt({ context: "custom sync relay connection state" })`Connecting`,
        };
      case "replaced":
        return {
          badgeVariant: "warning" as const,
          dotClassName: "bg-warning",
          label: gt({ context: "custom sync relay connection state" })`Replaced`,
        };
      case "error":
        return {
          badgeVariant: "error" as const,
          dotClassName: "bg-destructive",
          label: gt({ context: "custom sync relay connection state" })`Error`,
        };
      case "disconnected":
        return {
          badgeVariant: "secondary" as const,
          dotClassName: "bg-muted-foreground/40",
          label: gt({ context: "custom sync relay connection state" })`Disconnected`,
        };
      default:
        return {
          badgeVariant: "secondary" as const,
          dotClassName: "bg-muted-foreground/40",
          label: gt({ context: "custom sync relay connection state" })`Disabled`,
        };
    }
  })();

  const bridgeTokenPlaceholder =
    urlChanged && status?.hasToken
      ? gt`Enter a bridge token for the new relay URL`
      : status?.hasToken && !clearSavedToken
        ? gt`Leave blank to keep the saved token`
        : gt`Enter your relay bridge token`;

  const applyConfiguration = async (input: CustomSyncRelayConfigureInput) => {
    setIsSaving(true);
    setFormError(null);
    const result = await configure({ environmentId, input });
    setIsSaving(false);
    if (result._tag === "Success") {
      setDraftEnabled(null);
      setDraftRelayUrl(null);
      setDraftBridgeToken("");
      setClearSavedToken(false);
      setDraftCaCertPath(null);
      toastManager.add({
        type: "success",
        title: input.enabled
          ? gt`Custom Sync Relay saved`
          : serverEnabled
            ? gt`Custom Sync Relay disabled`
            : gt`Custom Sync Relay saved`,
        description:
          input.enabled && result.value.publicOrigin
            ? gt`Connecting to ${{ origin: result.value.publicOrigin }}.`
            : gt`Custom Sync Relay settings saved.`,
      });
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message =
        errorDisplayMessage(error, m) ?? gt`Failed to save Custom Sync Relay settings.`;
      setFormError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not save Custom Sync Relay`,
          description: message,
        }),
      );
    }
  };

  const handleSave = async () => {
    if (!canConfigure || isSaving || status === null) return;
    if (trimmedRelayUrl.length > 0 && normalizedDraftUrl === null) {
      setFormError(
        gt`Relay URL must be a valid https:// or wss:// URL without credentials, query parameters, or fragments.`,
      );
      return;
    }
    if (enabledValue && normalizedDraftUrl === null) {
      setFormError(gt`Enter a relay URL before enabling Custom Sync Relay.`);
      return;
    }

    const trimmedToken = draftBridgeToken.trim();
    if (urlChanged && status.hasToken && trimmedToken.length === 0 && !clearSavedToken) {
      setFormError(gt`Enter a bridge token when changing the relay URL.`);
      return;
    }

    const hasEffectiveToken =
      trimmedToken.length > 0 ||
      (status.hasToken && !clearSavedToken && !urlChanged && normalizedDraftUrl !== null);
    if (enabledValue && !hasEffectiveToken) {
      setFormError(gt`Enter a bridge token before enabling Custom Sync Relay.`);
      return;
    }

    const trimmedCaCertPath = caCertPathValue.trim();
    const input: CustomSyncRelayConfigureInput = {
      enabled: enabledValue,
      relayUrl: trimmedRelayUrl,
      ...(trimmedToken.length > 0
        ? { bridgeToken: trimmedToken }
        : clearSavedToken
          ? { bridgeToken: null }
          : {}),
      caCertPath: trimmedCaCertPath.length > 0 ? trimmedCaCertPath : null,
    };
    await applyConfiguration(input);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleSave();
  };

  const handleToggleEnabled = (checked: boolean) => {
    if (!canConfigure || isSaving || status === null) return;
    setFormError(null);
    const canApplyImmediately =
      !hasFieldEdits && (!checked || (status.relayUrl !== null && status.hasToken));
    if (canApplyImmediately) {
      const trimmedCa = serverCaCertPath.trim();
      void applyConfiguration({
        enabled: checked,
        relayUrl: serverRelayUrlDisplay,
        caCertPath: trimmedCa.length > 0 ? trimmedCa : null,
      });
      return;
    }
    setDraftEnabled(checked === serverEnabled ? null : checked);
  };

  const handleReconnect = async () => {
    if (reconnectDisabled) return;
    setIsReconnecting(true);
    setFormError(null);
    const result = await reconnect({ environmentId, input: {} });
    setIsReconnecting(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Reconnecting Custom Sync Relay`,
        description: result.value.publicOrigin
          ? gt`Reconnecting to ${{ origin: result.value.publicOrigin }}.`
          : gt`Restarting the relay bridge.`,
      });
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message = errorDisplayMessage(error, m) ?? gt`Failed to reconnect Custom Sync Relay.`;
      setFormError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not reconnect Custom Sync Relay`,
          description: message,
        }),
      );
    }
  };

  return (
    <SettingsRow
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          <span>{searchableSetting("custom-sync-relay").title}</span>
          {status ? (
            <Badge variant={statusPresentation.badgeVariant} size="sm">
              {statusPresentation.label}
            </Badge>
          ) : null}
        </span>
      }
      description={gt`Connect this machine to your self-hosted sync relay for remote web and mobile access. Connects on startup and disconnects cleanly on exit.`}
      control={
        canConfigure ? (
          <Switch
            checked={enabledValue}
            disabled={isSaving || status === null}
            onCheckedChange={handleToggleEnabled}
            aria-label={gt`Enable Custom Sync Relay`}
          />
        ) : canTriggerReconnect ? (
          <Button
            size="sm"
            variant="outline"
            disabled={isReconnecting}
            onClick={() => void handleReconnect()}
          >
            {isReconnecting ? <Spinner size="sm" /> : <RefreshCwIcon aria-hidden />}
            {isReconnecting ? gt`Reconnecting…` : gt`Reconnect`}
          </Button>
        ) : undefined
      }
    >
      {statusQuery.isPending && status === null ? (
        <div className="flex items-center gap-2 pt-2 pb-2 text-xs text-muted-foreground">
          <Spinner size="xs" />
          <span>
            <T>Loading relay status…</T>
          </span>
        </div>
      ) : null}

      {status !== null ? (
        <div className="mt-2.5 space-y-1.5 rounded-lg border border-border/50 bg-muted/20 px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <ConnectionStatusDot dotClassName={statusPresentation.dotClassName} />
            <p className="min-w-0 flex-1 break-words text-muted-foreground">
              {status.state === "connected" ? (
                activeTargetDisplay ? (
                  <T>
                    Connected via{" "}
                    <code className="font-mono text-foreground">
                      <Var>{activeTargetDisplay}</Var>
                    </code>
                  </T>
                ) : (
                  <T>Connected to the relay server.</T>
                )
              ) : status.state === "connecting" ? (
                status.retryAttempt > 0 ? (
                  <T>
                    Connecting to{" "}
                    <code className="font-mono text-foreground">
                      <Var>{activeTargetDisplay}</Var>
                    </code>{" "}
                    (attempt <Var>{status.retryAttempt}</Var>)…
                  </T>
                ) : (
                  <T>
                    Connecting to{" "}
                    <code className="font-mono text-foreground">
                      <Var>{activeTargetDisplay}</Var>
                    </code>
                    …
                  </T>
                )
              ) : status.state === "replaced" ? (
                <span className="text-warning-foreground">
                  <T>
                    Another bridge connected to this relay with the same token, so automatic
                    reconnecting paused. Stop the other bridge, then click Reconnect.
                  </T>
                </span>
              ) : status.state === "error" ? (
                <span className="text-destructive">
                  <T>Could not connect to the relay server.</T>
                </span>
              ) : status.state === "disconnected" ? (
                <T>Disconnected. Waiting to connect to the relay server.</T>
              ) : activeTargetDisplay ? (
                <T>
                  Disabled. Saved relay:{" "}
                  <code className="font-mono text-foreground">
                    <Var>{activeTargetDisplay}</Var>
                  </code>
                </T>
              ) : (
                <T>Disabled. Enter a relay URL and bridge token to connect.</T>
              )}
            </p>
          </div>
          {status.lastError &&
          (status.state === "error" ||
            status.state === "replaced" ||
            status.state === "connecting") ? (
            <p
              className={cn(
                "break-words pl-5 text-2xs",
                status.state === "replaced" ? "text-warning-foreground" : "text-destructive",
              )}
            >
              {status.lastError}
            </p>
          ) : null}
        </div>
      ) : null}

      {canConfigure ? (
        <form className="mt-3 space-y-3 pb-2" onSubmit={handleSubmit}>
          <div className="space-y-1">
            <label htmlFor={relayUrlId} className="block text-xs font-medium text-foreground">
              <T>Relay URL</T>
            </label>
            <Input
              id={relayUrlId}
              type="text"
              inputMode="url"
              size="sm"
              font="mono"
              value={relayUrlValue}
              onChange={(event) => {
                setDraftRelayUrl(event.target.value);
                setFormError(null);
              }}
              placeholder={EXAMPLE_RELAY_URL}
              autoComplete="off"
              spellCheck={false}
              disabled={isSaving || status === null}
            />
            <p className="text-2xs text-muted-foreground">
              <T>
                Accepts{" "}
                <code className="font-mono">
                  <Var>{HTTPS_URL_EXAMPLE}</Var>
                </code>{" "}
                or{" "}
                <code className="font-mono">
                  <Var>{WSS_URL_EXAMPLE}</Var>
                </code>
                .
              </T>
            </p>
          </div>

          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <label htmlFor={bridgeTokenId} className="text-xs font-medium text-foreground">
                  <T>Bridge token</T>
                </label>
                {status?.hasToken && !clearSavedToken ? (
                  <Badge variant="success" size="sm">
                    <T context="secret credential is stored on the server">Saved</T>
                  </Badge>
                ) : null}
                {status?.hasToken && clearSavedToken ? (
                  <Badge variant="warning" size="sm">
                    <T>Will clear on save</T>
                  </Badge>
                ) : null}
              </div>
              {status?.hasToken ? (
                clearSavedToken ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={isSaving}
                    onClick={() => {
                      setClearSavedToken(false);
                      setFormError(null);
                    }}
                  >
                    <T>Keep saved token</T>
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="ghost-destructive"
                    disabled={isSaving}
                    onClick={() => {
                      setClearSavedToken(true);
                      setDraftBridgeToken("");
                      setFormError(null);
                    }}
                  >
                    <T>Clear token</T>
                  </Button>
                )
              ) : null}
            </div>
            <Input
              id={bridgeTokenId}
              type="password"
              size="sm"
              font="mono"
              value={draftBridgeToken}
              onChange={(event) => {
                const next = event.target.value;
                setDraftBridgeToken(next);
                if (clearSavedToken && next.length > 0) {
                  setClearSavedToken(false);
                }
                setFormError(null);
              }}
              placeholder={bridgeTokenPlaceholder}
              autoComplete="new-password"
              disabled={isSaving || status === null}
            />
            {urlChanged && status?.hasToken && draftBridgeToken.trim().length === 0 ? (
              <p className="text-2xs text-warning-foreground">
                <T>Relay URL changed. Enter the bridge token for the new server before saving.</T>
              </p>
            ) : null}
          </div>

          <div>
            <Collapsible open={isAdvancedOpen} onOpenChange={setAdvancedOpenOverride}>
              <CollapsibleTrigger render={<Button variant="ghost-muted" size="xs" />}>
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    "transition-transform duration-150 motion-reduce:transition-none",
                    isAdvancedOpen && "rotate-90",
                  )}
                />
                <T>Advanced (self-signed CA)</T>
              </CollapsibleTrigger>
              <CollapsiblePanel>
                <div className="mt-2 space-y-1">
                  <label
                    htmlFor={caCertPathId}
                    className="block text-xs font-medium text-foreground"
                  >
                    <T>Custom CA certificate path</T>
                  </label>
                  <Input
                    id={caCertPathId}
                    type="text"
                    size="sm"
                    font="mono"
                    value={caCertPathValue}
                    onChange={(event) => {
                      setDraftCaCertPath(event.target.value);
                      setFormError(null);
                    }}
                    placeholder={gt`Optional path to a local PEM CA file`}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={isSaving || status === null}
                  />
                  <p className="text-2xs text-muted-foreground">
                    <T>
                      Leave blank for standard HTTPS certificates such as Let&apos;s Encrypt. Set a
                      local PEM CA file only for a self-signed relay server.
                    </T>
                  </p>
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </div>

          {displayedError ? (
            <p role="alert" className="text-xs text-destructive">
              {displayedError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Button
              type="submit"
              size="sm"
              variant="default"
              disabled={isSaving || status === null || !hasUnsavedChanges}
            >
              {isSaving ? <Spinner size="sm" /> : null}
              {isSaving ? gt`Saving…` : gt({ context: "verb, persist settings" })`Save`}
            </Button>
            {canReconnect ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={reconnectDisabled}
                onClick={() => void handleReconnect()}
              >
                {isReconnecting ? <Spinner size="sm" /> : <RefreshCwIcon aria-hidden />}
                {isReconnecting ? gt`Reconnecting…` : gt`Reconnect`}
              </Button>
            ) : null}
          </div>
        </form>
      ) : (
        <div className="mt-2 space-y-1.5 pb-2">
          {displayedError ? (
            <p role="alert" className="text-xs text-destructive">
              {displayedError}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            <T>Edit the relay URL, bridge token, or CA certificate on the host desktop.</T>
          </p>
        </div>
      )}
    </SettingsRow>
  );
}

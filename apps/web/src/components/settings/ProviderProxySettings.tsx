import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderProxyRouteId } from "@t3tools/contracts/providerInstance";
import type { ProviderProxyRoute, UnifiedSettings } from "@t3tools/contracts/settings";
import { isPublicIpv4Host } from "@t3tools/shared/hostClassification";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useId, useRef, useState } from "react";
import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const validPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535;

export function ProviderProxyDialog({
  editing,
  onClose,
  onSave,
}: {
  readonly editing?: { id: string; route: ProviderProxyRoute } | undefined;
  readonly onClose: () => void;
  readonly onSave: (
    id: string,
    route: ProviderProxyRoute,
    finish: (saved: boolean) => void,
  ) => void;
}) {
  const gt = useGT();
  const formId = useId();
  const stored = editing?.route;
  const [draft, setDraft] = useState({
    label: stored?.label ?? "",
    host: stored?.host ?? "",
    port: String(stored?.port ?? 1080),
    username: "",
    password: "",
  });
  const [saving, setSaving] = useState(false);
  const host = draft.host.trim();
  const port = Number(draft.port);
  const keep = stored && stored.host === host && stored.port === port;
  const username = draft.username || (keep ? stored.username : "");
  const password = draft.password || (keep ? stored.password : "");
  const label = draft.label.trim();
  const validHost =
    /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host) && isPublicIpv4Host(host);
  const canSave =
    label &&
    validHost &&
    validPort(port) &&
    username &&
    password &&
    [username, password].every((value) => new TextEncoder().encode(value).length <= 255);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? gt`Edit proxy` : gt`Add proxy`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid grid-cols-3 gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canSave || saving) return;
              setSaving(true);
              const id = editing?.id ?? ProviderProxyRouteId.make("route-" + randomUUID());
              onSave(id, { label, host, port, username, password }, (saved) => {
                setSaving(false);
                if (saved) onClose();
              });
            }}
          >
            {(
              [
                ["label", gt`Name`],
                ["host", gt`Static IPv4 address`],
                ["port", gt`SOCKS5 port`],
                ["username", gt`Username`],
                ["password", gt`Password`],
              ] as const
            ).map(([field, title]) => (
              <div
                key={field}
                className={
                  field === "host"
                    ? "col-span-2 grid gap-1.5"
                    : field === "port"
                      ? "grid gap-1.5"
                      : "col-span-3 grid gap-1.5"
                }
              >
                <Label htmlFor={formId + field}>{title}</Label>
                <Input
                  id={formId + field}
                  type={field === "password" ? "password" : field === "port" ? "number" : "text"}
                  autoComplete={field === "password" ? "new-password" : "off"}
                  autoFocus={field === "label"}
                  maxLength={field === "label" ? 64 : 255}
                  min={field === "port" ? 1 : undefined}
                  max={field === "port" ? 65535 : undefined}
                  aria-invalid={field === "host" && host !== "" && !validHost}
                  placeholder={
                    keep && (field === "password" || field === "username") ? gt`Saved` : undefined
                  }
                  disabled={saving}
                  value={draft[field]}
                  onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
                />
              </div>
            ))}
            {host && !validHost ? (
              <p
                role="alert"
                className="col-span-3 text-xs text-destructive"
              >{gt`Enter a public IPv4 address.`}</p>
            ) : stored && !keep ? (
              <p className="col-span-3 text-xs text-muted-foreground">{gt`Re-enter the username and password for the new address or port.`}</p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={!canSave || saving}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ProxyTest({
  port,
  test,
  route,
}: {
  readonly port: number;
  readonly test: (route: string) => Promise<{ port: number; connected: boolean } | null>;
  readonly route: string;
}) {
  const gt = useGT();
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ port: number; connected: boolean } | null>(null);
  const connected = result?.port === port ? result.connected : undefined;
  return (
    <>
      <span
        role="status"
        className={
          connected === false && !checking
            ? "text-xs text-destructive"
            : "text-xs text-muted-foreground"
        }
      >
        {checking
          ? gt`Testing connection`
          : connected
            ? gt`Connected`
            : connected === false
              ? gt`Unavailable`
              : null}
      </span>
      <Button
        size="xs"
        variant="ghost"
        disabled={checking || !validPort(port)}
        onClick={async () => {
          setChecking(true);
          setResult(await test(route));
          setChecking(false);
        }}
      >
        <T>Test</T>
      </Button>
    </>
  );
}

export function ProviderProxySettings({
  environmentId,
  routes,
  instances,
  port,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly routes: UnifiedSettings["providerProxyRoutes"];
  readonly instances: UnifiedSettings["providerInstances"];
  readonly port: number;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canTest = useAtomValue(serverEnvironment.checkProviderProxy.permissionAtom(environmentId));
  const check = useAtomCommand(serverEnvironment.checkProviderProxy, { reportFailure: false });
  const [draft, setDraft] = useState<string | null>(null);
  const draftPort = draft === null ? port : Number(draft);
  // A click on Test blurs the port field before the settings RPC has finished.
  const pendingPort = useRef<Promise<number | null> | null>(null);
  const savePort = () => {
    if (!validPort(draftPort)) return;
    setDraft(null);
    if (draftPort === port) return;
    const save = new Promise<number | null>((resolve) =>
      updateSettings(
        { providerProxyPort: draftPort },
        {
          onSaved: () => resolve(draftPort),
          onFailed: () => resolve(null),
        },
      ),
    );
    pendingPort.current = save;
    void save.then(() => {
      if (pendingPort.current === save) pendingPort.current = null;
    });
  };
  const test = async (route: string) => {
    const saved = pendingPort.current ? await pendingPort.current : port;
    if (saved === null) return null;
    const result = await check({ environmentId, input: { route } });
    return { port: saved, connected: result._tag === "Success" && result.value === "connected" };
  };
  const [editing, setEditing] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const counts = new Map<string, number>();
  for (const { proxyRoute } of Object.values(instances)) {
    if (proxyRoute) counts.set(proxyRoute, (counts.get(proxyRoute) ?? 0) + 1);
  }
  return (
    <SettingsSection
      {...searchableSetting("provider-proxies")}
      headerAction={
        !readOnly ? (
          <Button size="xs" variant="outline" onClick={() => setEditing("add")}>
            <PlusIcon className="size-3" aria-hidden />
            {gt`Add proxy`}
          </Button>
        ) : null
      }
    >
      <SettingsRow
        title={gt`Clash front proxy port`}
        description={
          validPort(draftPort) ? (
            gt`T3 uses this local HTTP port before a static SOCKS5 route.`
          ) : (
            <span
              role="alert"
              className="text-destructive"
            >{gt`Enter a port from 1 to 65535.`}</span>
          )
        }
        control={
          <>
            <Input
              aria-label={gt`Clash front proxy port`}
              className="w-24"
              type="number"
              min={1}
              max={65535}
              aria-invalid={!validPort(draftPort)}
              value={draft ?? String(port)}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={savePort}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") setDraft(null);
              }}
              disabled={readOnly}
            />
            {!readOnly && canTest ? <ProxyTest port={draftPort} test={test} route="front" /> : null}
          </>
        }
      />
      {Object.entries(routes).map(([id, route]) => {
        const count = counts.get(id) ?? 0;
        return (
          <SettingsRow
            key={id}
            title={
              <span className="break-all" dir="auto">
                {route.label}
              </span>
            }
            description={route.host + ":" + route.port + " · " + gt`Linked accounts ${{ count }}`}
            control={
              !readOnly ? (
                <div className="flex flex-wrap items-center gap-1">
                  {canTest ? (
                    <ProxyTest
                      key={`${route.host}:${route.port}:${revision}`}
                      port={draftPort}
                      test={test}
                      route={id}
                    />
                  ) : null}
                  <Button size="xs" variant="ghost" onClick={() => setEditing(id)}>
                    <T>Edit</T>
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost-destructive"
                    disabled={count > 0}
                    onClick={() => updateSettings({ providerProxyRoutes: { [id]: null } })}
                    aria-label={gt`Remove proxy`}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
              ) : null
            }
          />
        );
      })}
      {editing && !readOnly && (editing === "add" || routes[editing]) ? (
        <ProviderProxyDialog
          editing={editing === "add" ? undefined : { id: editing, route: routes[editing]! }}
          onClose={() => setEditing(null)}
          onSave={(id, route, finish) =>
            updateSettings(
              { providerProxyRoutes: { [id]: route } },
              {
                onFailed: () => finish(false),
                onSaved: () => {
                  setRevision((current) => current + 1);
                  finish(true);
                },
              },
            )
          }
        />
      ) : null}
    </SettingsSection>
  );
}

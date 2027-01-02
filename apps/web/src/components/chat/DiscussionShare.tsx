import { useState } from "react";
import { part, plural, T, useGT } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  LockKeyholeIcon,
  MinusIcon,
  PaperclipIcon,
  PlusIcon,
  UsersIcon,
  WrenchIcon,
} from "lucide-react";
import { resolveDiscussionAccountDisplay } from "@t3tools/client-runtime/state/provider-instance-display";
import { MAX_DISCUSSION_FOLLOW_UPS, MIN_DISCUSSION_FOLLOW_UPS } from "@t3tools/contracts/workflow";
import { cn } from "../../lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  DISCUSSION_FOLLOW_UP_PRESETS,
  clampDiscussionFollowUps,
  isDiscussionFollowUpPreset,
  nextCustomFollowUpsDraft,
  parseDiscussionFollowUpsInput,
  shareSelection,
  type DiscussionSource,
} from "./discussion.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export type Audience = readonly number[] | null;
export type ResponseMode = "normal" | "independent" | "free" | "share";
type Members = readonly { name: string }[];

export function audienceTitle(audience: Audience, members: Members, everyone: string) {
  return audience === null ? everyone : audience.map((i) => members[i]?.name).join(", ");
}

function ChooseAudience({
  audience,
  members,
  activeMemberIndices,
  onChange,
}: {
  audience: Audience;
  members: Members;
  activeMemberIndices?: ReadonlyArray<number> | undefined;
  onChange: (value: Audience) => void;
}) {
  const selectableIndices = (activeMemberIndices ?? members.map((_, index) => index)).filter(
    (index) => members[index] !== undefined,
  );
  return (
    <div className="grid gap-2 text-sm">
      <label className="flex cursor-pointer items-center gap-2">
        <Checkbox
          checked={audience === null}
          onCheckedChange={(checked) => onChange(checked ? null : [])}
        />
        <T>Everyone</T>
      </label>
      {selectableIndices.map((i) => {
        const { name } = members[i]!;
        return (
          <label key={`${i}:${name}`} className="flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={audience?.includes(i) ?? false}
              onCheckedChange={(checked) => {
                const next = checked
                  ? [...new Set([...(audience ?? []), i])].sort((a, b) => a - b)
                  : (audience ?? []).filter((n) => n !== i);
                onChange(next.length === selectableIndices.length ? null : next);
              }}
            />
            <span dir="auto">{name}</span>
          </label>
        );
      })}
    </div>
  );
}

export function AudiencePicker({
  audience,
  members,
  onChange,
  disabled,
}: {
  audience: Audience;
  members: Members;
  onChange: (value: Audience) => void;
  disabled: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<Audience>(audience);
  const title = audienceTitle(audience, members, gt`Everyone`);
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        if (value) setPending(audience);
        setOpen(value);
      }}
    >
      <PopoverTrigger
        render={<Button size="xs" variant="ghost-muted" disabled={disabled} title={title} />}
      >
        {audience ? <LockKeyholeIcon /> : <UsersIcon />}
        <span className="max-w-32 truncate sm:max-w-44">{title}</span>
        <ChevronDownIcon />
      </PopoverTrigger>
      <PopoverPopup side="top" align="start">
        <div className="grid min-w-48 gap-3">
          <span className="text-xs text-muted-foreground">
            <T>Visible to</T>
          </span>
          <ChooseAudience members={members} audience={pending} onChange={setPending} />
          <Button
            size="sm"
            disabled={pending?.length === 0}
            onClick={() => {
              onChange(pending);
              setOpen(false);
            }}
          >
            <T>Apply</T>
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function FollowUpCustomControl({
  followUps,
  active,
  draftText,
  onDraftTextChange,
  disabled,
  onSelect,
  onSubmit,
}: {
  readonly followUps: number;
  readonly active: boolean;
  readonly draftText: string | null;
  readonly onDraftTextChange: (next: string | null) => void;
  readonly disabled: boolean;
  readonly onSelect: (count: number) => void;
  readonly onSubmit?: (committedFollowUps?: number) => void;
}) {
  const gt = useGT();
  const canonical = clampDiscussionFollowUps(followUps);
  const inputValue = draftText ?? String(canonical);
  const effectiveCount = parseDiscussionFollowUpsInput(inputValue) ?? canonical;
  const isCustomSelected = active && !isDiscussionFollowUpPreset(canonical);
  const rangeLabel = gt`${{ min: MIN_DISCUSSION_FOLLOW_UPS }}-${{ max: MAX_DISCUSSION_FOLLOW_UPS }}`;

  const commitDraft = (raw: string, closeAfter: boolean) => {
    const parsed = parseDiscussionFollowUpsInput(raw);
    onDraftTextChange(null);
    if (parsed !== null) {
      onSelect(parsed);
    }
    if (closeAfter) {
      onSubmit?.(parsed ?? undefined);
    }
  };

  return (
    <div className="mt-1 border-t border-border/60 px-2 pt-2 pb-1">
      <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <T context="discussion follow-up count option">Custom</T>
          {isCustomSelected ? <CheckIcon className="size-3.5 text-foreground" aria-hidden /> : null}
        </span>
        <span className="tabular-nums">{rangeLabel}</span>
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          size="icon-xs"
          variant="outline"
          disabled={disabled || effectiveCount <= MIN_DISCUSSION_FOLLOW_UPS}
          aria-label={gt`Decrease follow-up count`}
          onClick={() => {
            onDraftTextChange(null);
            onSelect(clampDiscussionFollowUps(effectiveCount - 1));
          }}
        >
          <MinusIcon aria-hidden />
        </Button>
        <div className="min-w-0 flex-1">
          <Input
            size="compact"
            font="mono"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={4}
            disabled={disabled}
            value={inputValue}
            placeholder={rangeLabel}
            aria-label={gt`Custom follow-up count`}
            onChange={(event) => {
              const nextDraft = nextCustomFollowUpsDraft(event.target.value);
              if (nextDraft === null) return;
              if (draftText === null && nextDraft === String(canonical)) return;
              onDraftTextChange(nextDraft);
              const parsed = parseDiscussionFollowUpsInput(nextDraft, { clamp: false });
              if (parsed !== null) {
                onSelect(parsed);
              }
            }}
            onBlur={() => {
              if (draftText !== null) {
                commitDraft(draftText, false);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitDraft(draftText ?? String(canonical), true);
              }
            }}
          />
        </div>
        <Button
          size="icon-xs"
          variant="outline"
          disabled={disabled || effectiveCount >= MAX_DISCUSSION_FOLLOW_UPS}
          aria-label={gt`Increase follow-up count`}
          onClick={() => {
            onDraftTextChange(null);
            onSelect(clampDiscussionFollowUps(effectiveCount + 1));
          }}
        >
          <PlusIcon aria-hidden />
        </Button>
      </div>
    </div>
  );
}

export function ResponsePicker({
  mode,
  onChange,
  single,
  sharing,
  disabled,
  followUps,
  onFollowUpsChange,
  autoSummarize,
  onAutoSummarizeChange,
}: {
  mode: ResponseMode;
  onChange: (value: ResponseMode) => void;
  single: boolean;
  sharing: boolean;
  disabled: boolean;
  followUps?: number;
  onFollowUpsChange?: (value: number) => void;
  autoSummarize?: boolean;
  onAutoSummarizeChange?: (value: boolean) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState<string | null>(null);
  const labels = {
    normal: gt`Discussion`,
    independent: gt`Independent answers`,
    free: gt`Open floor`,
    share: gt`Share only`,
  };
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && customDraft !== null) {
      const parsed = parseDiscussionFollowUpsInput(customDraft);
      if (parsed !== null) {
        onFollowUpsChange?.(parsed);
      }
      setCustomDraft(null);
    }
    setOpen(nextOpen);
  };
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger render={<Button size="xs" variant="ghost-muted" disabled={disabled} />}>
        {labels[mode]}
        <ChevronDownIcon />
      </PopoverTrigger>
      <PopoverPopup side="top" padding="compact">
        <div className="grid gap-1">
          {(["normal", "independent", "free", "share"] as const).map((value) =>
            value === "share" && !sharing ? null : (
              <Button
                key={value}
                size="sm"
                variant={value === mode ? "secondary" : "ghost"}
                disabled={single && (value === "free" || value === "independent")}
                onClick={() => {
                  setCustomDraft(null);
                  onChange(value);
                  if (value !== "free" || followUps === undefined || !onFollowUpsChange) {
                    setOpen(false);
                  }
                }}
              >
                {labels[value]}
              </Button>
            ),
          )}
          {mode === "free" && followUps !== undefined && onFollowUpsChange ? (
            <div className="mt-2 border-t pt-2">
              <span className="px-2 text-xs text-muted-foreground">
                <T>Follow-up limit</T>
              </span>
              <div className="mt-1 flex gap-1 px-2">
                {DISCUSSION_FOLLOW_UP_PRESETS.map((count) => (
                  <Button
                    key={count}
                    size="xs"
                    variant={followUps === count ? "outline" : "ghost-muted"}
                    onClick={() => {
                      setCustomDraft(null);
                      onFollowUpsChange(count);
                    }}
                  >
                    {count}
                  </Button>
                ))}
              </div>
              <FollowUpCustomControl
                followUps={followUps}
                active
                draftText={customDraft}
                onDraftTextChange={setCustomDraft}
                disabled={disabled}
                onSelect={onFollowUpsChange}
                onSubmit={() => setOpen(false)}
              />
              {onAutoSummarizeChange ? (
                <label className="mt-2 flex cursor-pointer items-center gap-2 px-2 py-1 text-xs text-muted-foreground hover:text-foreground">
                  <Checkbox
                    checked={autoSummarize ?? false}
                    onCheckedChange={(checked) => onAutoSummarizeChange(checked === true)}
                  />
                  <span>
                    <T>Auto-summarize when done</T>
                  </span>
                </label>
              ) : null}
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function DiscussionModeBar({
  audience,
  members,
  response,
  followUps,
  autoSummarize,
  includeHistory,
  priorDiscussionCount,
  sharesCount,
  speakers,
  disabled,
  canUseMultiMemberModes = true,
  onSelectGroup,
  onSelectIndependent,
  onDisableAutoFollowUp,
  onSelectFollowUps,
  onAutoSummarizeChange,
  onIncludeHistoryChange,
  onToggleShareOnly,
  showAutopilotAction = false,
  autopilotArmed = false,
  onOpenAutopilot,
  t3Tools = false,
  onT3ToolsChange,
  aiFollowUpInherit,
  onAiFollowUpInheritChange,
  onFollowUpPopoverClose,
}: {
  readonly audience: Audience;
  readonly members: Members;
  readonly response: ResponseMode;
  readonly followUps: number;
  readonly autoSummarize: boolean;
  readonly includeHistory: boolean;
  readonly priorDiscussionCount: number;
  readonly sharesCount: number;
  readonly speakers: readonly number[];
  readonly disabled: boolean;
  readonly canUseMultiMemberModes?: boolean | undefined;
  readonly onSelectGroup: () => void;
  readonly onSelectIndependent: () => void;
  readonly onDisableAutoFollowUp: () => void;
  readonly onSelectFollowUps: (count: number) => void;
  readonly onAutoSummarizeChange: (value: boolean) => void;
  readonly onIncludeHistoryChange: (value: boolean) => void;
  readonly onToggleShareOnly: () => void;
  readonly showAutopilotAction?: boolean | undefined;
  readonly autopilotArmed?: boolean | undefined;
  readonly onOpenAutopilot?: (() => void) | undefined;
  readonly t3Tools?: boolean | undefined;
  readonly onT3ToolsChange?: ((value: boolean) => void) | undefined;
  readonly aiFollowUpInherit?: boolean | undefined;
  readonly onAiFollowUpInheritChange?:
    | ((
        value: boolean,
        override?: {
          readonly followUps?: number | undefined;
          readonly response?: "normal" | "free" | undefined;
        },
      ) => void)
    | undefined;
  readonly onFollowUpPopoverClose?:
    | ((override?: {
        readonly followUps?: number | undefined;
        readonly response?: "normal" | "free" | undefined;
      }) => void)
    | undefined;
}) {
  const gt = useGT();
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState<string | null>(null);
  const multiMemberDisabled = disabled || !canUseMultiMemberModes;
  if (multiMemberDisabled && followUpOpen) {
    setFollowUpOpen(false);
    if (customDraft !== null) setCustomDraft(null);
  }
  const handleFollowUpOpenChange = (nextOpen: boolean) => {
    let committedFollowUps: number | undefined;
    if (!nextOpen && customDraft !== null) {
      const parsed = parseDiscussionFollowUpsInput(customDraft);
      if (parsed !== null) {
        onSelectFollowUps(parsed);
        committedFollowUps = parsed;
      }
      setCustomDraft(null);
    }
    setFollowUpOpen(nextOpen);
    if (!nextOpen) {
      onFollowUpPopoverClose?.(
        committedFollowUps !== undefined
          ? { followUps: committedFollowUps, response: "free" }
          : undefined,
      );
    }
  };
  const multiMemberDisabledReason = !canUseMultiMemberModes
    ? gt`Needs at least 2 active members`
    : null;

  const t3ToolsToggle = onT3ToolsChange ? (
    <SharedTooltipTrigger
      render={
        <Button
          size="xs"
          variant={t3Tools ? "secondary" : "ghost-muted"}
          disabled={disabled}
          aria-pressed={t3Tools}
          onClick={() => onT3ToolsChange(!t3Tools)}
        >
          <WrenchIcon className={t3Tools ? "text-info" : undefined} aria-hidden />
          <T>T3 tools</T>
        </Button>
      }
      label={gt`Allow members to use T3 thread and orchestration tools in this round`}
      side="top"
    />
  ) : null;

  if (audience?.length === 1) {
    const privateMemberName = members[audience[0]!]?.name ?? "";
    return (
      <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
          <LockKeyholeIcon className="size-3.5 shrink-0" aria-hidden />
          <span role="status" className="truncate">
            {gt`Only visible to you and ${{ name: privateMemberName }}, and won’t flow back to the main room`}
          </span>
        </span>
        {t3ToolsToggle}
        {sharesCount > 0 ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="xs"
              variant={response === "share" ? "secondary" : "ghost-muted"}
              disabled={disabled}
              aria-pressed={response === "share"}
              onClick={onToggleShareOnly}
            >
              <T>Share only</T>
            </Button>
            {response === "share" ? (
              <span className="text-xs text-muted-foreground">{gt`No immediate reply`}</span>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  const isGroupMode = response === "normal" || response === "free";
  const effectiveIncludeHistory = includeHistory && priorDiscussionCount > 0;
  const speakerNames = speakers
    .map((index) => members[index]?.name)
    .filter(Boolean)
    .join(", ");
  const statusText =
    response === "share"
      ? gt`No immediate reply`
      : response === "independent"
        ? speakers.length === 1
          ? gt`Independent answers require at least 2 models`
          : speakers.length > 1
            ? gt`Only ${{ names: speakerNames }} will reply`
            : gt`Replies hidden from each other`
        : speakers.length > 0 && response === "free"
          ? gt`${{ names: speakerNames }} reply first, others may follow up`
          : speakers.length > 0
            ? gt`Only ${{ names: speakerNames }} will reply`
            : audience && audience.length > 1
              ? gt`Only selected members can see this`
              : null;

  const autoFollowUpLabel =
    response === "free"
      ? autoSummarize
        ? gt`Auto follow-up · ${{ count: followUps }} · Auto-summarize`
        : gt`Auto follow-up · ${{ count: followUps }}`
      : gt`Auto follow-up`;
  const independentButton = (
    <button
      type="button"
      disabled={multiMemberDisabled}
      aria-pressed={response === "independent"}
      onClick={onSelectIndependent}
      className={cn(
        "inline-flex h-6 cursor-pointer items-center rounded-md px-2 transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 sm:h-5",
        response === "independent"
          ? "bg-background font-medium text-foreground shadow-xs"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <T context="discussion composer mode option">Independent</T>
    </button>
  );

  return (
    <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1">
      <div
        role="group"
        aria-label={gt`Response mode`}
        className="inline-flex shrink-0 items-center rounded-lg bg-muted/40 p-0.5 text-xs"
      >
        <button
          type="button"
          disabled={disabled}
          aria-pressed={isGroupMode}
          onClick={onSelectGroup}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center rounded-md px-2 transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 sm:h-5",
            isGroupMode
              ? "bg-background font-medium text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <T context="discussion composer mode option">Group chat</T>
        </button>
        {multiMemberDisabledReason ? (
          <SharedTooltipTrigger
            render={<span className="inline-flex">{independentButton}</span>}
            label={multiMemberDisabledReason}
            side="top"
          />
        ) : (
          independentButton
        )}
      </div>

      {isGroupMode ? (
        multiMemberDisabledReason ? (
          <SharedTooltipTrigger
            render={
              <span className="inline-flex">
                <Button
                  size="xs"
                  variant={response === "free" ? "secondary" : "ghost-muted"}
                  disabled
                >
                  {autoFollowUpLabel}
                  <ChevronDownIcon aria-hidden />
                </Button>
              </span>
            }
            label={multiMemberDisabledReason}
            side="top"
          />
        ) : (
          <Popover open={followUpOpen} onOpenChange={handleFollowUpOpenChange}>
            <PopoverTrigger
              render={
                <Button
                  size="xs"
                  variant={response === "free" ? "secondary" : "ghost-muted"}
                  disabled={disabled}
                />
              }
            >
              {autoFollowUpLabel}
              <ChevronDownIcon aria-hidden />
            </PopoverTrigger>
            <PopoverPopup side="top" align="start" padding="compact">
              <div className="grid min-w-48 gap-1">
                <Button
                  size="sm"
                  variant={response !== "free" ? "secondary" : "ghost"}
                  className="w-full justify-between"
                  disabled={disabled}
                  onClick={() => {
                    setCustomDraft(null);
                    onDisableAutoFollowUp();
                    setFollowUpOpen(false);
                    onFollowUpPopoverClose?.({ response: "normal" });
                  }}
                >
                  <span>
                    <T>Off (single round)</T>
                  </span>
                  {response !== "free" ? <CheckIcon aria-hidden /> : null}
                </Button>
                {DISCUSSION_FOLLOW_UP_PRESETS.map((count) => {
                  const isSelected = response === "free" && followUps === count;
                  return (
                    <Button
                      key={count}
                      size="sm"
                      variant={isSelected ? "secondary" : "ghost"}
                      className="w-full justify-between"
                      disabled={disabled}
                      onClick={() => {
                        setCustomDraft(null);
                        onSelectFollowUps(count);
                      }}
                    >
                      <span>{gt`Up to ${{ count }} follow-ups`}</span>
                      {isSelected ? <CheckIcon aria-hidden /> : null}
                    </Button>
                  );
                })}
                <FollowUpCustomControl
                  followUps={followUps}
                  active={response === "free"}
                  draftText={customDraft}
                  onDraftTextChange={setCustomDraft}
                  disabled={disabled}
                  onSelect={onSelectFollowUps}
                  onSubmit={(committedFollowUps) => {
                    setFollowUpOpen(false);
                    onFollowUpPopoverClose?.(
                      committedFollowUps !== undefined
                        ? { followUps: committedFollowUps, response: "free" }
                        : undefined,
                    );
                  }}
                />
                {response === "free" || onAiFollowUpInheritChange ? (
                  <div className="mt-1 grid gap-0.5 border-t border-border/60 pt-1.5">
                    {response === "free" ? (
                      <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground">
                        <Checkbox
                          checked={autoSummarize}
                          disabled={disabled}
                          onCheckedChange={(checked) => onAutoSummarizeChange(checked === true)}
                        />
                        <span>
                          <T>Auto-summarize when done</T>
                        </span>
                      </label>
                    ) : null}
                    {onAiFollowUpInheritChange ? (
                      <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground">
                        <Checkbox
                          checked={aiFollowUpInherit ?? true}
                          disabled={disabled}
                          onCheckedChange={(checked) => {
                            let committedFollowUps: number | undefined;
                            if (customDraft !== null) {
                              const parsed = parseDiscussionFollowUpsInput(customDraft);
                              setCustomDraft(null);
                              if (parsed !== null) {
                                onSelectFollowUps(parsed);
                                committedFollowUps = parsed;
                              }
                            }
                            onAiFollowUpInheritChange(
                              checked === true,
                              committedFollowUps !== undefined
                                ? { followUps: committedFollowUps, response: "free" }
                                : undefined,
                            );
                          }}
                        />
                        <span>
                          <T>AI dispatches use this config</T>
                        </span>
                      </label>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </PopoverPopup>
          </Popover>
        )
      ) : null}

      {response === "independent" ? (
        <label
          className={cn(
            "flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground",
            priorDiscussionCount === 0 ? "cursor-not-allowed opacity-60" : "cursor-pointer",
          )}
        >
          <Checkbox
            checked={effectiveIncludeHistory}
            disabled={disabled || priorDiscussionCount === 0}
            onCheckedChange={(checked) => onIncludeHistoryChange(checked === true)}
          />
          <span>
            {priorDiscussionCount > 0
              ? gt`${plural(
                  { count: priorDiscussionCount },
                  {
                    one: part`Include prior discussion (${{ count: priorDiscussionCount }} round)`,
                    other: part`Include prior discussion (${{ count: priorDiscussionCount }} rounds)`,
                  },
                )}`
              : gt`Include prior discussion (none yet)`}
          </span>
        </label>
      ) : null}

      {sharesCount > 0 ? (
        <Button
          size="xs"
          variant={response === "share" ? "secondary" : "ghost-muted"}
          disabled={disabled}
          aria-pressed={response === "share"}
          onClick={onToggleShareOnly}
        >
          <T>Share only</T>
        </Button>
      ) : null}

      {showAutopilotAction && onOpenAutopilot ? (
        <Button
          size="xs"
          variant={autopilotArmed ? "secondary" : "ghost-muted"}
          disabled={disabled}
          aria-pressed={autopilotArmed ? true : undefined}
          onClick={onOpenAutopilot}
        >
          <BotIcon className={autopilotArmed ? "text-info" : undefined} aria-hidden />
          {autopilotArmed ? <T>Autopilot armed</T> : <T>Autopilot…</T>}
        </Button>
      ) : null}

      {t3ToolsToggle}

      {statusText ? (
        <span role="status" className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
          {statusText}
        </span>
      ) : null}
    </div>
  );
}

export function SourcePreview({ source }: { source: DiscussionSource }) {
  const gt = useGT();
  return (
    <div className="min-w-0 text-sm">
      <div className="font-medium">{source.author ?? gt`You`}</div>
      <div className="whitespace-pre-wrap wrap-anywhere" dir="auto">
        {source.text}
      </div>
      {source.files.map(({ id, name }) => (
        <div key={id} className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
          <PaperclipIcon className="size-3" />
          {name}
        </div>
      ))}
      {source.context.map((record) => (
        <details key={record.contextId} className="mt-1 text-xs">
          <summary className="cursor-pointer">{record.label}</summary>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere">
            {"text" in record && record.kind === "terminal"
              ? record.text
              : "diff" in record
                ? record.text + "\n" + record.diff
                : "path" in record
                  ? record.path
                  : "name" in record
                    ? record.name
                    : JSON.stringify(record, null, 2)}
          </pre>
        </details>
      ))}
    </div>
  );
}

export function DiscussionShare({
  anchor,
  sources,
  members,
  activeMemberIndices,
  onCancel,
  onConfirm,
  followUps,
  onFollowUpsChange,
  autoSummarize,
  onAutoSummarizeChange,
}: {
  anchor: DiscussionSource;
  sources: readonly DiscussionSource[];
  members: Members;
  activeMemberIndices?: ReadonlyArray<number> | undefined;
  onCancel: () => void;
  onConfirm: (ids: string[], audience: Audience, mode: ResponseMode) => void;
  followUps: number;
  onFollowUpsChange: (value: number) => void;
  autoSummarize?: boolean;
  onAutoSummarizeChange?: (value: boolean) => void;
}) {
  const [ids, setIds] = useState([anchor.id]);
  const [audience, setAudience] = useState<Audience>([]);
  const [mode, setMode] = useState<ResponseMode>("normal");
  const [multi, setMulti] = useState(false);
  const selectableCount = (activeMemberIndices ?? members.map((_, index) => index)).filter(
    (index) => members[index] !== undefined,
  ).length;
  const singleTarget = audience?.length === 1 || (audience === null && selectableCount < 2);
  const available = sources.filter((s) => s.scope === anchor.scope);
  const selected = available.filter((s) => ids.includes(s.id));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Share messages</T>
          </DialogTitle>
          <DialogDescription>
            <T>Review what to include. Future messages stay in the original conversation.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            <div className="flex flex-wrap gap-1">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setIds([anchor.id]);
                  setMulti(false);
                }}
              >
                <T>This message</T>
              </Button>
              {anchor.author ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setIds(shareSelection(sources, anchor, "pair"));
                    setMulti(false);
                  }}
                >
                  <T>Include question</T>
                </Button>
              ) : null}
              <Button size="xs" variant="outline" onClick={() => setMulti(!multi)}>
                <T>Select messages</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setIds(shareSelection(sources, anchor, "all"));
                  setMulti(false);
                }}
              >
                <T>Whole conversation</T>
              </Button>
            </div>
            <div className="grid max-h-[34vh] gap-3 overflow-y-auto rounded-lg border p-3">
              {(multi ? available : selected).map((source) => (
                <div key={source.id} className="flex items-start gap-2">
                  {multi ? (
                    <Checkbox
                      aria-label={source.text.slice(0, 60)}
                      checked={ids.includes(source.id)}
                      onCheckedChange={(value) =>
                        setIds(value ? [...ids, source.id] : ids.filter((id) => id !== source.id))
                      }
                    />
                  ) : null}
                  <SourcePreview source={source} />
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="grid gap-2">
                <span className="text-xs text-muted-foreground">
                  <T>Visible to</T>
                </span>
                <ChooseAudience
                  members={members}
                  activeMemberIndices={activeMemberIndices}
                  audience={audience}
                  onChange={(value) => {
                    setAudience(value);
                    const isSingle = value?.length === 1 || (value === null && selectableCount < 2);
                    if (isSingle && mode !== "share") setMode("normal");
                  }}
                />
              </div>
              <ResponsePicker
                single={singleTarget}
                sharing
                mode={mode}
                onChange={setMode}
                disabled={false}
                {...(singleTarget
                  ? {}
                  : {
                      followUps,
                      onFollowUpsChange,
                      ...(onAutoSummarizeChange
                        ? { autoSummarize: autoSummarize ?? false, onAutoSummarizeChange }
                        : {}),
                    })}
              />
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button
            disabled={!selected.length || audience?.length === 0}
            onClick={() =>
              onConfirm(
                selected.map((s) => s.id),
                audience,
                mode,
              )
            }
          >
            <T>Add to draft</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function DiscussionSideChatDialog({
  members,
  activeMemberIndices,
  providers,
  onCancel,
  onConfirm,
}: {
  readonly members: ReadonlyArray<{ readonly name: string; readonly instanceId: string }>;
  readonly activeMemberIndices?: ReadonlyArray<number> | undefined;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly onCancel: () => void;
  readonly onConfirm: (audience: Audience) => void;
}) {
  const gt = useGT();
  const [selected, setSelected] = useState<number[]>([]);
  const selectableIndices = (activeMemberIndices ?? members.map((_, index) => index)).filter(
    (index) => members[index] !== undefined,
  );
  const effectiveSelected = selected.filter((index) => selectableIndices.includes(index));
  const toggleIndex = (index: number, checked: boolean) => {
    setSelected((previous) =>
      checked
        ? [...new Set([...previous, index])].sort((a, b) => a - b)
        : previous.filter((value) => value !== index),
    );
  };
  const confirmLabel =
    effectiveSelected.length === 0
      ? gt`Start side chat`
      : effectiveSelected.length === 1
        ? gt`Start private chat`
        : effectiveSelected.length === selectableIndices.length
          ? gt`Open public discussion`
          : gt`Start group discussion`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <T>New side chat</T>
          </DialogTitle>
          <DialogDescription>
            <T>Pick 1 member for a private chat, or 2+ for a group.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-2 text-sm">
            {selectableIndices.map((index) => {
              const member = members[index]!;
              const provider = providers.find((item) => item.instanceId === member.instanceId);
              const account = resolveDiscussionAccountDisplay({
                instanceId: member.instanceId,
                providers,
                protocolName: member.name,
                peerInstanceIds: members.map((item) => item.instanceId),
              });
              return (
                <label
                  key={`${index}:${member.name}`}
                  className="flex cursor-pointer items-center gap-2"
                >
                  <Checkbox
                    checked={effectiveSelected.includes(index)}
                    onCheckedChange={(checked) => toggleIndex(index, checked === true)}
                  />
                  {provider ? (
                    <ProviderInstanceIcon
                      {...provider}
                      size="compact"
                      showBadge={account.showIconBadge}
                      badgeText={account.iconBadgeText}
                      className="shrink-0"
                      iconClassName="size-4"
                    />
                  ) : null}
                  <span className="min-w-0 truncate" dir="auto">
                    {member.name}
                  </span>
                  {account.tag ? (
                    <span className="ms-auto max-w-28 shrink-0 truncate rounded bg-muted/70 px-1 py-px text-3xs font-normal text-muted-foreground">
                      {account.tag}
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button
            disabled={effectiveSelected.length === 0}
            onClick={() =>
              onConfirm(
                effectiveSelected.length === selectableIndices.length ? null : effectiveSelected,
              )
            }
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

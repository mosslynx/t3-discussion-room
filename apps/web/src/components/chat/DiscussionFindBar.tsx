import type { DiscussionInput } from "@t3tools/contracts/workflow";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, LockKeyholeIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { findStepFromShortcut } from "~/keybindings";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import type { DiscussionOtherViewMatchSummary } from "./discussion.logic";
import type { Audience } from "./DiscussionShare";
import {
  formatThreadFindCount,
  nextThreadFindAnnouncement,
  type ThreadFindAnnouncement,
} from "./threadFind";

export function DiscussionFindBar({
  open,
  query,
  matchCount,
  activeIndex,
  navigationId,
  focusRequestId,
  onQueryChange,
  onNext,
  onPrevious,
  onClose,
  otherViews,
  members,
  onSelectAudience,
  hasUnloadedHistory = false,
  loadingHistory = false,
  onLoadAllHistory,
}: {
  readonly open: boolean;
  readonly query: string;
  readonly matchCount: number;
  readonly activeIndex: number;
  readonly navigationId: number;
  readonly focusRequestId: number;
  readonly onQueryChange: (query: string) => void;
  readonly onNext: () => void;
  readonly onPrevious: () => void;
  readonly onClose: () => void;
  readonly otherViews: readonly DiscussionOtherViewMatchSummary[];
  readonly members: DiscussionInput["participants"];
  readonly onSelectAudience: (audience: Audience) => void;
  readonly hasUnloadedHistory?: boolean | undefined;
  readonly loadingHistory?: boolean | undefined;
  readonly onLoadAllHistory?: (() => void) | undefined;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const gt = useGT();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses and selects the input DOM node when the bar opens or a find shortcut fires
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each find shortcut bumps the request id, so an already-open bar refocuses and reselects its query.
    focusRequestId,
    open,
  ]);

  const hasQuery = query.trim().length > 0;
  const noResults = hasQuery && matchCount === 0;
  const label = hasQuery ? formatThreadFindCount(activeIndex, matchCount) : "";
  const [storedAnnouncement, setAnnouncement] = useState<ThreadFindAnnouncement | null>(null);
  const announcement = nextThreadFindAnnouncement(storedAnnouncement, {
    navigationId,
    text: label,
    settled: true,
    provisional: false,
  });
  if (announcement !== storedAnnouncement) setAnnouncement(announcement);

  if (!open) return null;

  const navigationDisabled = matchCount === 0;
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const step =
      event.key === "Enter" ? (event.shiftKey ? -1 : 1) : findStepFromShortcut(event.nativeEvent);
    if (step === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (step === -1) onPrevious();
    else onNext();
  };

  return (
    <div
      data-thread-find-bar
      className={cn(
        "z-40 flex flex-col gap-1.5",
        "shrink-0 border-b border-border/60 bg-background/95 px-3 py-2 backdrop-blur-sm",
        "@2xl/discussion-pane:pointer-events-none @2xl/discussion-pane:absolute @2xl/discussion-pane:top-3 @2xl/discussion-pane:right-3 @2xl/discussion-pane:w-(--thread-details-panel-width) @2xl/discussion-pane:border-0 @2xl/discussion-pane:bg-transparent @2xl/discussion-pane:p-0 @2xl/discussion-pane:backdrop-blur-none",
      )}
    >
      <div className="pointer-events-auto w-full transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none">
        <InputGroup
          variant="popover"
          size="lg"
          onContextMenu={(event) => event.stopPropagation()}
          role="search"
          aria-label={gt`Find in discussion`}
          className="w-full"
        >
          <InputGroupInput
            ref={inputRef}
            type="search"
            size="sm"
            value={query}
            aria-label={gt`Find in discussion`}
            placeholder={gt`Find in discussion`}
            maxLength={200}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          <InputGroupAddon align="inline-end" inset="pill">
            <span aria-live="polite" className="sr-only">
              {announcement.text}
            </span>
            <span
              aria-hidden
              className={cn(
                "min-w-10 text-center text-xs tabular-nums",
                noResults ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {label}
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Previous match`}
              disabled={navigationDisabled}
              onClick={onPrevious}
            >
              <ChevronUpIcon />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Next match`}
              disabled={navigationDisabled}
              onClick={onNext}
            >
              <ChevronDownIcon />
            </Button>
            <Button size="icon-xs" variant="ghost" aria-label={gt`Close find`} onClick={onClose}>
              <XIcon />
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </div>
      {hasQuery && hasUnloadedHistory && onLoadAllHistory ? (
        <div className="dropdown-glass pointer-events-auto flex flex-wrap items-center justify-between gap-1.5 rounded-xl border border-border/70 px-2.5 py-1.5 text-xs text-muted-foreground shadow-sm">
          <span>
            <T>Searching loaded rounds only</T>
          </span>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={loadingHistory}
            onClick={onLoadAllHistory}
          >
            {loadingHistory ? gt`Loading earlier rounds…` : gt`Load all rounds`}
          </Button>
        </div>
      ) : null}
      {otherViews.length > 0 ? (
        <div className="dropdown-glass pointer-events-auto flex flex-wrap items-center gap-1 rounded-xl border border-border/70 px-2.5 py-1.5 text-xs text-muted-foreground shadow-sm">
          <span className="shrink-0">
            <T>Matches in other views:</T>
          </span>
          {otherViews.map(({ scope, audience, count }) => (
            <Button
              key={scope}
              size="xs"
              variant="ghost-muted"
              onClick={() => onSelectAudience(audience)}
            >
              {audience ? <LockKeyholeIcon aria-hidden /> : null}
              <span className="max-w-36 truncate">
                {audience ? audience.map((i) => members[i]?.name).join(", ") : gt`Everyone`}
              </span>
              <span className="tabular-nums">({count})</span>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

import type { DiscussionInput } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { LockKeyholeIcon } from "lucide-react";
import { Button } from "../ui/button";
import type { DiscussionOtherViewMatchSummary } from "./discussion.logic";
import type { Audience } from "./DiscussionShare";
import { ThreadFindBar } from "./ThreadFindBar";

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
}) {
  const gt = useGT();
  if (!open) return null;

  return (
    <div
      data-thread-find-bar
      className="pointer-events-none absolute top-3 right-3 z-40 flex w-[min(var(--thread-details-panel-width),calc(100%-1.5rem))] flex-col gap-1.5 [&>[data-thread-find-bar]]:pointer-events-auto [&>[data-thread-find-bar]]:static [&>[data-thread-find-bar]]:w-full"
    >
      <ThreadFindBar
        open={open}
        query={query}
        matchCount={matchCount}
        activeIndex={activeIndex}
        status={null}
        onRetry={() => {}}
        navigationId={navigationId}
        settled={true}
        focusRequestId={focusRequestId}
        onQueryChange={onQueryChange}
        onNext={onNext}
        onPrevious={onPrevious}
        onClose={onClose}
      />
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

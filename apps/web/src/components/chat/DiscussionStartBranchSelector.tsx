import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VcsRef } from "@t3tools/contracts/git";
import { part, plural, T, useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, GitBranchIcon, SearchIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

const LOCAL_BRANCH_LIMIT = 100;

export interface DiscussionStartBranchSelectorProps {
  readonly environmentId: EnvironmentId;
  readonly gitCwd: string | null;
  readonly value: string | null;
  readonly onValueChange: (branch: string | null) => void;
  readonly disabled?: boolean | undefined;
}

function sortLocalBranches(refs: ReadonlyArray<VcsRef>): ReadonlyArray<VcsRef> {
  return refs
    .filter((branch) => branch.isRemote !== true)
    .toSorted((left, right) => {
      if (left.current !== right.current) return left.current ? -1 : 1;
      if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
}

function mergeUniqueLocalBranches(
  first: ReadonlyArray<VcsRef>,
  extra: ReadonlyArray<VcsRef>,
): ReadonlyArray<VcsRef> {
  const byName = new Map<string, VcsRef>();
  for (const branch of first) {
    if (branch.isRemote !== true) byName.set(branch.name, branch);
  }
  for (const branch of extra) {
    if (branch.isRemote !== true && !byName.has(branch.name)) {
      byName.set(branch.name, branch);
    }
  }
  return sortLocalBranches([...byName.values()]);
}

export function DiscussionStartBranchSelector(props: DiscussionStartBranchSelectorProps) {
  const gt = useGT();
  const triggerId = useId();
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const trimmedSearch = searchText.trim();
  const paginationScopeKey = JSON.stringify([
    props.environmentId,
    props.gitCwd ?? "",
    trimmedSearch,
  ]);
  const [paginationState, setPaginationState] = useState<{
    readonly scopeKey: string;
    readonly requestedCursor: number | null;
    readonly extraRefs: ReadonlyArray<VcsRef>;
    readonly mergedCursor: number | null;
    readonly nextCursorOverride: number | null | undefined;
  }>(() => ({
    scopeKey: paginationScopeKey,
    requestedCursor: null,
    extraRefs: [],
    mergedCursor: null,
    nextCursorOverride: undefined,
  }));

  if (props.disabled === true && open) {
    setOpen(false);
    setSearchText("");
  }

  const activePagination =
    paginationState.scopeKey === paginationScopeKey
      ? paginationState
      : {
          scopeKey: paginationScopeKey,
          requestedCursor: null,
          extraRefs: [],
          mergedCursor: null,
          nextCursorOverride: undefined,
        };

  const baseRefsQuery = useEnvironmentQuery(
    props.gitCwd !== null
      ? vcsEnvironment.listRefs({
          environmentId: props.environmentId,
          input: {
            cwd: props.gitCwd,
            refKind: "local",
            limit: LOCAL_BRANCH_LIMIT,
            ...(trimmedSearch ? { query: trimmedSearch } : {}),
          },
        })
      : null,
  );
  const nextPageQuery = useEnvironmentQuery(
    props.gitCwd !== null && activePagination.requestedCursor !== null
      ? vcsEnvironment.listRefs({
          environmentId: props.environmentId,
          input: {
            cwd: props.gitCwd,
            refKind: "local",
            limit: LOCAL_BRANCH_LIMIT,
            cursor: activePagination.requestedCursor,
            ...(trimmedSearch ? { query: trimmedSearch } : {}),
          },
        })
      : null,
  );

  if (
    activePagination.requestedCursor !== null &&
    activePagination.mergedCursor !== activePagination.requestedCursor &&
    !nextPageQuery.isPending &&
    nextPageQuery.data !== null
  ) {
    const mergedExtra = mergeUniqueLocalBranches(
      activePagination.extraRefs,
      nextPageQuery.data.refs,
    );
    setPaginationState({
      scopeKey: paginationScopeKey,
      requestedCursor: activePagination.requestedCursor,
      extraRefs: mergedExtra,
      mergedCursor: activePagination.requestedCursor,
      nextCursorOverride: nextPageQuery.data.nextCursor,
    });
  }

  const [knownCurrentBranchName, setKnownCurrentBranchName] = useState<{
    readonly repoKey: string;
    readonly branchName: string | null;
  }>({ repoKey: `${props.environmentId}:${props.gitCwd ?? ""}`, branchName: null });
  const repoKey = `${props.environmentId}:${props.gitCwd ?? ""}`;
  const firstPageBranches = baseRefsQuery.data ? sortLocalBranches(baseRefsQuery.data.refs) : [];
  const listedCurrentBranch = firstPageBranches.find((branch) => branch.current)?.name ?? null;
  if (
    trimmedSearch === "" &&
    baseRefsQuery.data !== null &&
    (knownCurrentBranchName.repoKey !== repoKey ||
      knownCurrentBranchName.branchName !== listedCurrentBranch)
  ) {
    setKnownCurrentBranchName({ repoKey, branchName: listedCurrentBranch });
  }

  if (props.gitCwd === null || baseRefsQuery.data?.isRepo === false) {
    return null;
  }

  const localBranches = mergeUniqueLocalBranches(firstPageBranches, activePagination.extraRefs);
  const currentBranchName =
    listedCurrentBranch ??
    (knownCurrentBranchName.repoKey === repoKey ? knownCurrentBranchName.branchName : null);
  const trimmedValue = props.value?.trim() || null;
  const isWorkspaceHeadSelected = trimmedValue === null && currentBranchName === null;
  const effectiveBranchName = trimmedValue ?? currentBranchName;
  const hasSelectedInList =
    trimmedValue !== null && localBranches.some((branch) => branch.name === trimmedValue);

  const selectedBranch =
    !isWorkspaceHeadSelected && effectiveBranchName !== null
      ? (localBranches.find((branch) => branch.name === effectiveBranchName) ?? null)
      : null;

  const triggerLabel =
    isWorkspaceHeadSelected || effectiveBranchName === null
      ? gt`Current workspace HEAD`
      : selectedBranch?.current ||
          (currentBranchName !== null && effectiveBranchName === currentBranchName)
        ? gt`${{ branch: effectiveBranchName }} (current)`
        : effectiveBranchName;

  const effectiveNextCursor =
    activePagination.nextCursorOverride !== undefined
      ? activePagination.nextCursorOverride
      : (baseRefsQuery.data?.nextCursor ?? null);
  const totalBranchCount = baseRefsQuery.data?.totalCount ?? localBranches.length;
  const isLoadingMore = activePagination.requestedCursor !== null && nextPageQuery.isPending;

  const selectWorkspaceHead = () => {
    props.onValueChange(null);
    setOpen(false);
    setSearchText("");
  };

  const selectNamedBranch = (branchName: string) => {
    if (currentBranchName !== null && branchName === currentBranchName) {
      props.onValueChange(null);
    } else {
      props.onValueChange(branchName);
    }
    setOpen(false);
    setSearchText("");
  };

  return (
    <div className="grid gap-1.5" data-discussion-start-branch-selector="">
      <label htmlFor={triggerId} className="text-xs font-medium text-muted-foreground">
        <T>Start branch</T>
      </label>
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) setSearchText("");
        }}
      >
        <PopoverTrigger
          render={
            <Button
              id={triggerId}
              type="button"
              role="combobox"
              aria-expanded={open}
              aria-controls={open ? listboxId : undefined}
              aria-label={gt`Start branch`}
              variant="outline"
              size="sm"
              disabled={
                props.disabled === true ||
                (trimmedSearch === "" && baseRefsQuery.isPending && localBranches.length === 0)
              }
              className="w-full justify-between"
            />
          }
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 truncate font-mono text-xs">{triggerLabel}</span>
          </span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        </PopoverTrigger>
        <PopoverPopup align="start" side="bottom" className="w-(--anchor-width) min-w-72">
          <div className="grid gap-1.5">
            <div className="flex items-center gap-1.5">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <Input
                size="sm"
                aria-label={gt`Search local branches`}
                placeholder={gt`Search local branches…`}
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
              />
            </div>
            <div
              id={listboxId}
              role="listbox"
              aria-label={gt`Start branch`}
              className="max-h-56 overflow-y-auto py-0.5"
            >
              {currentBranchName === null && trimmedSearch === "" ? (
                <button
                  type="button"
                  role="option"
                  aria-selected={isWorkspaceHeadSelected}
                  onClick={selectWorkspaceHead}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground",
                    isWorkspaceHeadSelected && "bg-accent/70 font-medium text-foreground",
                  )}
                >
                  <span className="min-w-0 truncate">
                    <T>Current workspace HEAD</T>
                  </span>
                  {isWorkspaceHeadSelected ? (
                    <CheckIcon className="size-3.5 shrink-0" aria-hidden />
                  ) : null}
                </button>
              ) : null}
              {trimmedValue !== null && !hasSelectedInList && trimmedSearch === "" ? (
                <button
                  type="button"
                  role="option"
                  aria-selected={!isWorkspaceHeadSelected && effectiveBranchName === trimmedValue}
                  onClick={() => selectNamedBranch(trimmedValue)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md bg-accent/70 px-2 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  <span className="min-w-0 truncate font-mono">{trimmedValue}</span>
                  <CheckIcon className="size-3.5 shrink-0" aria-hidden />
                </button>
              ) : null}
              {localBranches.map((branch) => {
                const isSelected = !isWorkspaceHeadSelected && effectiveBranchName === branch.name;
                const tag = branch.current
                  ? gt({ context: "git ref badge, the checked-out branch" })`current`
                  : branch.isDefault
                    ? gt({ context: "git ref badge, the default branch" })`default`
                    : null;
                return (
                  <button
                    key={branch.name}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => selectNamedBranch(branch.name)}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground",
                      isSelected && "bg-accent/70 font-medium text-foreground",
                    )}
                  >
                    <span className="min-w-0 truncate font-mono">{branch.name}</span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {tag ? <span className="text-3xs text-muted-foreground">{tag}</span> : null}
                      {isSelected ? <CheckIcon className="size-3.5 shrink-0" aria-hidden /> : null}
                    </span>
                  </button>
                );
              })}
              {localBranches.length === 0 && !baseRefsQuery.isPending ? (
                <p className="px-2 py-2 text-center text-2xs text-muted-foreground">
                  <T>No matching local branches.</T>
                </p>
              ) : null}
            </div>
            {effectiveNextCursor !== null ? (
              <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-1.5">
                <span className="text-2xs tabular-nums text-muted-foreground">
                  {gt`${plural(
                    { total: totalBranchCount },
                    {
                      one: part`Showing ${{ shown: localBranches.length }} of ${{ total: totalBranchCount }} branch`,
                      other: part`Showing ${{ shown: localBranches.length }} of ${{ total: totalBranchCount }} branches`,
                    },
                  )}`}
                </span>
                <Button
                  size="micro"
                  variant="ghost-muted"
                  disabled={isLoadingMore}
                  onClick={() =>
                    setPaginationState({
                      scopeKey: paginationScopeKey,
                      requestedCursor: effectiveNextCursor,
                      extraRefs: activePagination.extraRefs,
                      mergedCursor: activePagination.mergedCursor,
                      nextCursorOverride: activePagination.nextCursorOverride,
                    })
                  }
                >
                  {isLoadingMore ? gt`Loading…` : gt`Load more branches`}
                </Button>
              </div>
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

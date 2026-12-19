// oxlint-disable-next-line effecttsgo/node-builtin-import -- synchronous realpath and bounded fd reads for screenshot ingestion.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- path containment checks for screenshot ingestion.
import * as NodePath from "node:path";

import {
  CheckpointRef,
  DISCUSSION_STAGE_REVIEW_MAX_SCREENSHOTS,
  getProviderAttachmentLimitError,
  type ChatAttachment,
  type DiscussionStageReport,
  type DiscussionStageReviewReasonCode,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2Run,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import { ServerConfig } from "../config.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { branchNameFromHeadRef } from "../vcs/gitRefs.ts";
import { fileHeaderMimeType } from "../workspace/fileHeaderMimeType.ts";
import {
  discussionReviewRefPrefix,
  inspectWorkspaceRepoLayout,
  validateDiscussionImplementationThread,
} from "./discussionImplementation.ts";

const MAX_STAGE_SCREENSHOT_BYTES = 10 * 1024 * 1024;
const SCREENSHOT_READ_CHUNK_BYTES = 64 * 1024;
const GIT_STAGE_FREEZE_TIMEOUT_MS = 30_000;
const ALLOWED_IMAGE_MIME_TYPES = new Map<string, string>([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/webp", ".webp"],
]);

export function stageReviewCheckpointRef(runId: string, reviewId: string): CheckpointRef {
  const safeId = reviewId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "stage";
  return CheckpointRef.make(`${discussionReviewRefPrefix(runId)}/stage-${safeId}`);
}

export function buildStageReviewServerQuestion(input: {
  readonly stage: string;
  readonly focus?: string | undefined;
  readonly implementerLabel?: string | undefined;
  readonly branch?: string | null | undefined;
}): string {
  const who = input.implementerLabel?.trim();
  const branch = input.branch?.trim();
  const header = who
    ? branch
      ? `Stage review for ${input.stage} (${who} on ${branch}): review the frozen code snapshot and untrusted implementation report below against the discussion plan.`
      : `Stage review for ${input.stage} (${who}): review the frozen code snapshot and untrusted implementation report below against the discussion plan.`
    : `Stage review for ${input.stage}: review the frozen code snapshot and untrusted implementation report below against the discussion plan.`;
  const focusLine = input.focus?.trim() ? `\nReview focus: ${input.focus.trim()}` : "";
  return `${header}${focusLine}\nCheck correctness, visual/UX quality, edge cases, regressions, and alignment with the agreed plan, then give concrete revision items or confirm readiness.`;
}

function normalizeRealPath(targetPath: string): string | null {
  try {
    return NodeFS.realpathSync(targetPath);
  } catch {
    return null;
  }
}

function isPathInsideRoot(candidatePath: string, rootPath: string, isWin32: boolean): boolean {
  const normalizedCandidate = isWin32 ? candidatePath.toLowerCase() : candidatePath;
  const normalizedRoot = isWin32 ? rootPath.toLowerCase() : rootPath;
  const rel = NodePath.relative(normalizedRoot, normalizedCandidate);
  return rel !== "" && !rel.startsWith("..") && !NodePath.isAbsolute(rel);
}

function readBoundedFileFromFd(fd: number, maxBytes: number): Buffer | null {
  const chunks: Array<Buffer> = [];
  let total = 0;
  const scratch = Buffer.allocUnsafe(SCREENSHOT_READ_CHUNK_BYTES);
  while (true) {
    const remaining = maxBytes + 1 - total;
    const toRead = Math.min(scratch.length, remaining);
    const bytesRead = NodeFS.readSync(fd, scratch, 0, toRead, null);
    if (bytesRead <= 0) break;
    total += bytesRead;
    if (total > maxBytes) {
      return null;
    }
    chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
  }
  if (total <= 0) return null;
  return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
}

export const ingestStageReviewScreenshots = Effect.fn("DiscussionStageReview.ingestScreenshots")(
  function* (input: {
    readonly screenshotPaths: ReadonlyArray<string> | undefined;
    readonly implCwd: string | null;
  }): Effect.fn.Return<ReadonlyArray<ChatAttachment>> {
    if (!input.screenshotPaths || input.screenshotPaths.length === 0) {
      return [];
    }
    const canonicalImplRoot = input.implCwd ? normalizeRealPath(input.implCwd) : null;
    if (canonicalImplRoot === null) {
      return [];
    }
    const configOption = yield* Effect.serviceOption(ServerConfig);
    if (Option.isNone(configOption)) {
      return [];
    }
    const platform = yield* HostProcess.Platform;
    const isWin32 = platform === "win32";
    const { attachmentsDir } = configOption.value;

    const attachments: ChatAttachment[] = [];
    const seenRealPaths = new Set<string>();
    const uniquePaths = input.screenshotPaths.slice(0, DISCUSSION_STAGE_REVIEW_MAX_SCREENSHOTS);

    for (const rawPath of uniquePaths) {
      const trimmed = rawPath.trim();
      if (!trimmed) continue;
      const candidatePath = NodePath.isAbsolute(trimmed)
        ? trimmed
        : NodePath.resolve(canonicalImplRoot, trimmed);
      const realPath = normalizeRealPath(candidatePath);
      if (!realPath || seenRealPaths.has(realPath)) continue;
      if (!isPathInsideRoot(realPath, canonicalImplRoot, isWin32)) {
        yield* Effect.logWarning("Skipping stage review screenshot outside implementation root", {
          path: trimmed,
        });
        continue;
      }

      const loaded = yield* Effect.try({
        try: () => {
          let fd: number | null = null;
          let targetFile: string | null = null;
          try {
            // Reject special files (FIFOs, sockets, devices, symlinks) before opening so POSIX
            // openSync can never block the Node event loop on an unbuffered named pipe.
            const preStat = NodeFS.lstatSync(realPath, { bigint: true });
            if (
              !preStat.isFile() ||
              preStat.size <= 0n ||
              preStat.size > BigInt(MAX_STAGE_SCREENSHOT_BYTES)
            ) {
              return null;
            }
            const openFlags =
              NodeFS.constants.O_RDONLY |
              (NodeFS.constants.O_NONBLOCK ?? 0) |
              (NodeFS.constants.O_NOFOLLOW ?? 0);
            fd = NodeFS.openSync(realPath, openFlags);
            const fstat = NodeFS.fstatSync(fd, { bigint: true });
            if (
              !fstat.isFile() ||
              fstat.dev !== preStat.dev ||
              fstat.ino !== preStat.ino ||
              fstat.size <= 0n ||
              fstat.size > BigInt(MAX_STAGE_SCREENSHOT_BYTES)
            ) {
              return null;
            }
            const verifiedPath = normalizeRealPath(realPath);
            if (!verifiedPath || !isPathInsideRoot(verifiedPath, canonicalImplRoot, isWin32)) {
              return null;
            }
            const pathStat = NodeFS.lstatSync(verifiedPath, { bigint: true });
            if (!pathStat.isFile() || pathStat.dev !== fstat.dev || pathStat.ino !== fstat.ino) {
              return null;
            }
            const bytes = readBoundedFileFromFd(fd, MAX_STAGE_SCREENSHOT_BYTES);
            if (
              bytes === null ||
              bytes.byteLength <= 0 ||
              bytes.byteLength > MAX_STAGE_SCREENSHOT_BYTES
            ) {
              return null;
            }
            const mimeType = fileHeaderMimeType(bytes.subarray(0, 64));
            if (!mimeType) return null;
            const ext = ALLOWED_IMAGE_MIME_TYPES.get(mimeType);
            if (!ext) return null;
            NodeFS.mkdirSync(attachmentsDir, { recursive: true });
            const id = createPendingAttachmentId(ext);
            const fileName = NodePath.basename(verifiedPath).slice(0, 120) || `screenshot${ext}`;
            const attachment: ChatAttachment = {
              type: "image",
              id,
              name: fileName,
              mimeType,
              sizeBytes: bytes.byteLength,
            };
            targetFile = resolveAttachmentPath({ attachmentsDir, attachment });
            if (!targetFile) return null;
            NodeFS.writeFileSync(targetFile, bytes);
            return attachment;
          } catch {
            if (targetFile) {
              try {
                NodeFS.rmSync(targetFile, { force: true });
              } catch {
                // ignore cleanup failure
              }
            }
            return null;
          } finally {
            if (fd !== null) {
              try {
                NodeFS.closeSync(fd);
              } catch {
                // ignore close failure
              }
            }
          }
        },
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));

      if (loaded !== null) {
        if (getProviderAttachmentLimitError([...attachments, loaded]) !== undefined) {
          const targetFile = resolveAttachmentPath({ attachmentsDir, attachment: loaded });
          if (targetFile) {
            yield* Effect.try({
              try: () => NodeFS.rmSync(targetFile, { force: true }),
              catch: () => undefined,
            }).pipe(Effect.ignore);
          }
          continue;
        }
        seenRealPaths.add(realPath);
        attachments.push(loaded);
      }
    }

    return attachments;
  },
);

export const cleanupPendingStageReviewAttachments = Effect.fn(
  "DiscussionStageReview.cleanupPendingAttachments",
)(function* (attachments: ReadonlyArray<ChatAttachment>): Effect.fn.Return<void> {
  if (attachments.length === 0) return;
  const configOption = yield* Effect.serviceOption(ServerConfig);
  if (Option.isNone(configOption)) return;
  const { attachmentsDir } = configOption.value;
  for (const attachment of attachments) {
    if (attachment.type !== "image") continue;
    const targetFile = resolveAttachmentPath({ attachmentsDir, attachment });
    if (!targetFile) continue;
    yield* Effect.try({
      try: () => NodeFS.rmSync(targetFile, { force: true }),
      catch: () => undefined,
    }).pipe(Effect.ignore);
  }
});

export const deleteStageReviewSnapshotRef = Effect.fn("DiscussionStageReview.deleteSnapshotRef")(
  function* (cwd: string, snapshotRef: string): Effect.fn.Return<boolean> {
    const git = Option.getOrNull(yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver));
    if (git === null) return false;
    const exists = yield* Effect.try({
      try: () => NodeFS.existsSync(cwd),
      catch: () => false,
    }).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return false;
    const result = yield* Effect.result(
      git.execute({
        operation: "DiscussionStageReview.deleteSnapshotRef",
        cwd,
        args: ["update-ref", "-d", snapshotRef],
        allowNonZeroExit: true,
        timeoutMs: GIT_STAGE_FREEZE_TIMEOUT_MS,
      }),
    );
    return Result.isSuccess(result) && result.success.exitCode === 0;
  },
);

export const deleteStageReviewSnapshotRefFromCandidates = Effect.fn(
  "DiscussionStageReview.deleteSnapshotRefFromCandidates",
)(function* (
  candidateCwds: ReadonlyArray<string | null | undefined>,
  snapshotRef: string,
): Effect.fn.Return<boolean> {
  const uniqueCwds: Array<string> = [];
  for (const candidate of candidateCwds) {
    if (candidate != null && !uniqueCwds.includes(candidate)) {
      uniqueCwds.push(candidate);
    }
  }
  for (const cwd of uniqueCwds) {
    const deleted = yield* deleteStageReviewSnapshotRef(cwd, snapshotRef).pipe(
      Effect.orElseSucceed(() => false),
    );
    if (deleted) return true;
  }
  return false;
});

export type NewerImplementationRunCheck = "none" | "newer" | "thread_gone" | "transient_error";

function collectAnchorCohortRunIds(
  runs: ReadonlyArray<OrchestrationV2Run>,
  anchor: {
    readonly implementationRunId?: RunId | undefined;
    readonly settledRunId?: RunId | undefined;
  },
): ReadonlySet<RunId> {
  const cohort = new Set<RunId>();
  if (anchor.implementationRunId !== undefined) cohort.add(anchor.implementationRunId);
  if (anchor.settledRunId !== undefined) cohort.add(anchor.settledRunId);
  let grew = true;
  while (grew) {
    grew = false;
    for (const run of runs) {
      if (cohort.has(run.id)) {
        if (
          run.restartContinuationOfRunId !== undefined &&
          !cohort.has(run.restartContinuationOfRunId)
        ) {
          cohort.add(run.restartContinuationOfRunId);
          grew = true;
        }
        if (
          run.manualContinuationOfRunId !== undefined &&
          !cohort.has(run.manualContinuationOfRunId)
        ) {
          cohort.add(run.manualContinuationOfRunId);
          grew = true;
        }
        if (
          run.usageLimitContinuationOfRunId !== undefined &&
          !cohort.has(run.usageLimitContinuationOfRunId)
        ) {
          cohort.add(run.usageLimitContinuationOfRunId);
          grew = true;
        }
        continue;
      }
      if (
        (run.restartContinuationOfRunId !== undefined &&
          cohort.has(run.restartContinuationOfRunId)) ||
        (run.manualContinuationOfRunId !== undefined &&
          cohort.has(run.manualContinuationOfRunId)) ||
        (run.usageLimitContinuationOfRunId !== undefined &&
          cohort.has(run.usageLimitContinuationOfRunId))
      ) {
        cohort.add(run.id);
        grew = true;
      }
    }
  }
  return cohort;
}

export function detectNewerRunInRecords(
  runs: ReadonlyArray<OrchestrationV2Run>,
  anchor: {
    readonly implementationRunId?: RunId | undefined;
    readonly settledRunId?: RunId | undefined;
  },
): boolean {
  const cohort = collectAnchorCohortRunIds(runs, anchor);
  if (cohort.size === 0) return false;
  const anchorRuns = runs.filter((run) => cohort.has(run.id));
  if (anchorRuns.length === 0) return false;
  let referenceRun = anchorRuns[0]!;
  for (let index = 1; index < anchorRuns.length; index += 1) {
    const candidate = anchorRuns[index]!;
    if (runRanAfter(candidate, referenceRun)) {
      referenceRun = candidate;
    }
  }
  return runs.some((run) => {
    if (cohort.has(run.id)) return false;
    // Align with latestExecutedRun: a run that already started before being cancelled (for
    // example during crash recovery) may have mutated the worktree or screenshots.
    if (run.status === "queued" || (run.status === "cancelled" && run.startedAt === null)) {
      return false;
    }
    return runRanAfter(run, referenceRun);
  });
}

export const checkNewerImplementationRun = Effect.fn(
  "DiscussionStageReview.checkNewerImplementationRun",
)(function* (
  threads: ThreadManagement.ThreadManagementService["Service"],
  threadId: ThreadId,
  anchor: {
    readonly implementationRunId?: RunId | undefined;
    readonly settledRunId?: RunId | undefined;
  },
): Effect.fn.Return<NewerImplementationRunCheck> {
  const shellResult = yield* Effect.result(
    threads.getThreadShell(threadId).pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
  );
  if (Result.isFailure(shellResult)) {
    return "transient_error";
  }
  const shell = shellResult.success;
  if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) {
    return "thread_gone";
  }
  const result = yield* Effect.result(
    threads
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
  );
  if (Result.isFailure(result)) {
    return "transient_error";
  }
  return detectNewerRunInRecords(result.success.runs, anchor) ? "newer" : "none";
});

export const hasNewerImplementationRun = Effect.fn(
  "DiscussionStageReview.hasNewerImplementationRun",
)(function* (
  threads: ThreadManagement.ThreadManagementService["Service"],
  threadId: ThreadId,
  anchorRunId: RunId,
  implementationRunId?: RunId,
): Effect.fn.Return<boolean> {
  const checked = yield* checkNewerImplementationRun(threads, threadId, {
    implementationRunId: implementationRunId ?? anchorRunId,
    settledRunId: anchorRunId,
  });
  return checked === "newer";
});

function findBoundRunCheckpointRef(
  runs: ReadonlyArray<OrchestrationV2Run>,
  checkpoints: ReadonlyArray<OrchestrationV2Checkpoint>,
  anchor: {
    readonly implementationRunId?: RunId | undefined;
    readonly settledRunId?: RunId | undefined;
  },
): CheckpointRef | null {
  const cohort = collectAnchorCohortRunIds(runs, anchor);
  if (cohort.size === 0) return null;
  const preferredOrder = [anchor.settledRunId, anchor.implementationRunId].filter(
    (id): id is RunId => id !== undefined,
  );
  const byId = new Map(checkpoints.map((cp) => [cp.id, cp]));
  for (const runId of preferredOrder) {
    const run = runs.find((item) => item.id === runId);
    if (run?.checkpointId !== null && run?.checkpointId !== undefined) {
      const cp = byId.get(run.checkpointId);
      if (cp && cp.status === "ready" && cp.conversationOnly !== true) {
        return cp.ref;
      }
    }
  }
  const matching = checkpoints
    .filter(
      (cp) =>
        cp.status === "ready" &&
        cp.conversationOnly !== true &&
        cp.runId !== null &&
        cohort.has(cp.runId),
    )
    .toSorted((left, right) => right.ordinalWithinScope - left.ordinalWithinScope);
  return matching[0]?.ref ?? null;
}

export type FreezeStageReviewSnapshotResult =
  | {
      readonly ok: true;
      readonly threadTitle: string;
      readonly implCwd: string;
      readonly targetOid: string | null;
      readonly snapshotRef: string | null;
      readonly branch: string | null;
      readonly dirty: boolean;
      readonly alreadyStale: boolean;
      readonly attachments: ReadonlyArray<ChatAttachment>;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly reasonCode: DiscussionStageReviewReasonCode;
      readonly status?: "failed" | "cancelled";
    };

export const freezeDiscussionStageReviewSnapshot = Effect.fn(
  "DiscussionStageReview.freezeSnapshot",
)(function* (input: {
  readonly runId: string;
  readonly reviewId: string;
  readonly discussionProject: string;
  readonly threadId: ThreadId;
  readonly implementationRunId?: RunId | undefined;
  readonly settledRunId?: RunId | undefined;
  readonly report: DiscussionStageReport;
}): Effect.fn.Return<FreezeStageReviewSnapshotResult> {
  const validated = yield* Effect.result(
    validateDiscussionImplementationThread({
      discussionProject: input.discussionProject,
      threadId: input.threadId,
    }),
  );
  if (Result.isFailure(validated)) {
    return {
      ok: false,
      reasonCode: "workspace_unavailable",
      reason: validated.failure.reason,
    };
  }
  const { thread: implThread, project: implProject, cwd: implCwd } = validated.success;
  if (implThread.archivedAt !== null || implThread.deletedAt !== null) {
    return {
      ok: false,
      status: "cancelled",
      reasonCode: "thread_deleted_or_archived",
      reason: "Implementation thread was deleted or archived.",
    };
  }
  if (implCwd === null) {
    return {
      ok: false,
      reasonCode: "workspace_unavailable",
      reason: "Implementation workspace directory is unavailable; review manually.",
    };
  }
  const repoLayout = yield* inspectWorkspaceRepoLayout(implThread.projectId);
  if (repoLayout === "multi") {
    return {
      ok: false,
      reasonCode: "multi_repo_unsupported",
      reason: "Automatic stage review requires a single Git repository workspace; review manually.",
    };
  }
  if (repoLayout === "unavailable") {
    return {
      ok: false,
      reasonCode: "workspace_unavailable",
      reason: "Could not verify single-repository layout for this workspace; review manually.",
    };
  }
  const checkpoints = Option.getOrNull(
    yield* Effect.serviceOption(CheckpointStore.CheckpointStore),
  );
  const git = Option.getOrNull(yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver));
  const threads = Option.getOrNull(
    yield* Effect.serviceOption(ThreadManagement.ThreadManagementService),
  );

  if (checkpoints === null || git === null) {
    return {
      ok: false,
      reasonCode: "git_unavailable",
      reason: "Git checkpointing is unavailable on this server; review manually.",
    };
  }

  const isGitResult = yield* Effect.result(checkpoints.isGitRepository(implCwd));
  if (Result.isFailure(isGitResult) || !isGitResult.success) {
    return {
      ok: false,
      reasonCode: "git_unavailable",
      reason: Result.isFailure(isGitResult)
        ? "Could not verify Git repository state for the implementation workspace; review manually."
        : "Automatic stage review requires a Git repository workspace; review manually.",
    };
  }

  let branch: string | null = implThread.branch ?? null;
  let targetOid: string | null = null;
  let snapshotRef: string | null = null;
  let dirty = false;
  let alreadyStale = false;
  let allowLiveScreenshots = true;
  let createdAttachments: ReadonlyArray<ChatAttachment> = [];
  let createdRefToClean: string | null = null;
  let transferredOwnership = false;

  const anchor = {
    implementationRunId: input.implementationRunId,
    settledRunId: input.settledRunId,
  };

  return yield* Effect.gen(function* () {
    if (isGitResult.success) {
      if (branch === null) {
        const headRef = yield* git
          .execute({
            operation: "DiscussionStageReview.readBranch",
            cwd: implCwd,
            args: ["symbolic-ref", "--quiet", "HEAD"],
            allowNonZeroExit: true,
            timeoutMs: GIT_STAGE_FREEZE_TIMEOUT_MS,
          })
          .pipe(Effect.orElseSucceed(() => null));
        if (headRef !== null && headRef.exitCode === 0) {
          branch = branchNameFromHeadRef(headRef.stdout);
        }
      }

      const threadRecords =
        threads !== null &&
        (anchor.implementationRunId !== undefined || anchor.settledRunId !== undefined)
          ? yield* Effect.result(
              threads
                .getThreadRecords(input.threadId, ["runs", "checkpoints"])
                .pipe(Effect.provideService(SqlClient.SafeIntegers, false)),
            )
          : null;
      if (threadRecords !== null && Result.isFailure(threadRecords)) {
        return {
          ok: false as const,
          reasonCode: "snapshot_freeze_failed" as const,
          reason:
            "Could not verify implementation run history before freezing snapshot; review manually.",
        };
      }

      const preFreezeNewer =
        threadRecords !== null && Result.isSuccess(threadRecords)
          ? detectNewerRunInRecords(threadRecords.success.runs, anchor)
          : false;
      const boundCheckpointRef =
        threadRecords !== null && Result.isSuccess(threadRecords)
          ? findBoundRunCheckpointRef(
              threadRecords.success.runs,
              threadRecords.success.checkpoints,
              anchor,
            )
          : null;

      if (preFreezeNewer) {
        // On a shared project root, synthetic checkpoints stage the whole working tree and may
        // contain unrelated user edits, so never fall back to a bound checkpoint there.
        if (implThread.worktreePath === null) {
          return {
            ok: false as const,
            reasonCode: "newer_run_started" as const,
            reason:
              "A newer run already started on the shared workspace before a clean snapshot could be proven; review manually.",
          };
        }
        if (boundCheckpointRef === null) {
          return {
            ok: false as const,
            reasonCode: "newer_run_started" as const,
            reason:
              "A newer run already started on the implementation thread before a snapshot could be frozen; review manually.",
          };
        }
        const checkpointOid = yield* git
          .execute({
            operation: "DiscussionStageReview.resolveBoundCheckpointOid",
            cwd: implCwd,
            args: ["rev-parse", "--verify", `${boundCheckpointRef}^{commit}`],
            allowNonZeroExit: true,
            timeoutMs: GIT_STAGE_FREEZE_TIMEOUT_MS,
          })
          .pipe(
            Effect.map((res) => (res.exitCode === 0 ? res.stdout.trim() || null : null)),
            Effect.orElseSucceed(() => null),
          );
        if (checkpointOid === null) {
          return {
            ok: false as const,
            reasonCode: "newer_run_started" as const,
            reason:
              "A newer run already started on the implementation thread and the bound checkpoint could not be resolved; review manually.",
          };
        }
        targetOid = checkpointOid;
        snapshotRef = null;
        dirty = false;
        alreadyStale = true;
        // A newer run has already mutated implCwd; drop live screenshots rather than mixing them
        // with an older bound code checkpoint.
        allowLiveScreenshots = false;
      } else {
        const cleanHeadResult = yield* Effect.result(checkpoints.resolveCleanHead(implCwd));
        if (Result.isSuccess(cleanHeadResult) && cleanHeadResult.success !== null) {
          targetOid = cleanHeadResult.success;
          dirty = false;
          snapshotRef = null;
        } else {
          dirty = true;
          // Shared project root with uncommitted changes could include unrelated local user edits;
          // degrade cleanly to manual review rather than silently snapshotting the shared workspace.
          if (implThread.worktreePath === null) {
            return {
              ok: false as const,
              reasonCode: "shared_root_dirty" as const,
              reason:
                "Current workspace has uncommitted changes; commit them or review manually so unrelated edits are not shared.",
            };
          }
          const ref = stageReviewCheckpointRef(input.runId, input.reviewId);
          // Register ref for cleanup BEFORE capturing so interrupts or OID-resolution failures
          // never orphan the temporary git ref.
          createdRefToClean = ref;
          const captured = yield* checkpoints
            .captureCheckpoint({ cwd: implCwd, checkpointRef: ref })
            .pipe(
              Effect.timeout("30 seconds"),
              Effect.andThen(
                git
                  .execute({
                    operation: "DiscussionStageReview.resolveFrozenOid",
                    cwd: implCwd,
                    args: ["rev-parse", "--verify", `${ref}^{commit}`],
                    allowNonZeroExit: true,
                    timeoutMs: GIT_STAGE_FREEZE_TIMEOUT_MS,
                  })
                  .pipe(
                    Effect.map((res) => (res.exitCode === 0 ? res.stdout.trim() || null : null)),
                    Effect.orElseSucceed(() => null),
                  ),
              ),
              Effect.catch((cause) =>
                Effect.logWarning("Stage review snapshot freeze failed", {
                  runId: input.runId,
                  reviewId: input.reviewId,
                  cwd: implCwd,
                  cause,
                }).pipe(Effect.as(null)),
              ),
            );
          if (captured === null) {
            return {
              ok: false as const,
              reasonCode: "snapshot_freeze_failed" as const,
              reason: "Could not freeze a code snapshot for the implementation worktree.",
            };
          }
          targetOid = captured;
          snapshotRef = ref;
        }
      }
    }

    if (allowLiveScreenshots) {
      createdAttachments = yield* ingestStageReviewScreenshots({
        screenshotPaths: input.report.screenshots,
        implCwd,
      });
    }

    // Re-verify no newer independent run started during freeze OR screenshot ingestion so code
    // snapshot and live screenshots are guaranteed to belong to the bound run.
    if (
      allowLiveScreenshots &&
      threads !== null &&
      (anchor.implementationRunId !== undefined || anchor.settledRunId !== undefined)
    ) {
      const postFreezeCheck = yield* checkNewerImplementationRun(threads, input.threadId, anchor);
      if (postFreezeCheck !== "none") {
        if (postFreezeCheck === "transient_error") {
          return {
            ok: false as const,
            status: "failed" as const,
            reasonCode: "snapshot_freeze_failed" as const,
            reason:
              "Could not verify implementation run history after freezing the snapshot; review manually.",
          };
        }
        return {
          ok: false as const,
          status: postFreezeCheck === "thread_gone" ? ("cancelled" as const) : ("failed" as const),
          reasonCode:
            postFreezeCheck === "thread_gone"
              ? ("thread_deleted_or_archived" as const)
              : ("newer_run_started" as const),
          reason:
            postFreezeCheck === "thread_gone"
              ? "Implementation thread was deleted during snapshot capture."
              : "A newer run started on the implementation thread while freezing the snapshot; review manually.",
        };
      }
    }

    transferredOwnership = true;
    return {
      ok: true as const,
      threadTitle: implThread.title,
      implCwd,
      targetOid,
      snapshotRef,
      branch,
      dirty,
      alreadyStale,
      attachments: createdAttachments,
    };
  }).pipe(
    Effect.ensuring(
      Effect.gen(function* () {
        if (transferredOwnership) return;
        if (createdAttachments.length > 0) {
          yield* cleanupPendingStageReviewAttachments(createdAttachments);
        }
        if (createdRefToClean !== null) {
          yield* deleteStageReviewSnapshotRefFromCandidates(
            [implCwd, implProject?.workspaceRoot],
            createdRefToClean,
          );
        }
      }),
    ),
  );
});

export const nowIsoTimestamp = Effect.map(DateTime.now, DateTime.formatIso);

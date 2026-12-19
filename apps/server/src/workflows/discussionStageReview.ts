// oxlint-disable-next-line effecttsgo/node-builtin-import -- synchronous realpath/file checks inside bounded screenshot ingestion.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- path containment checks for screenshot ingestion.
import * as NodePath from "node:path";

import {
  CheckpointRef,
  DISCUSSION_STAGE_REVIEW_MAX_SCREENSHOTS,
  getProviderAttachmentLimitError,
  type ChatAttachment,
  type DiscussionStageReport,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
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
  isMultiRepoTaskFolderProject,
  validateDiscussionImplementationThread,
} from "./discussionImplementation.ts";

const MAX_STAGE_SCREENSHOT_BYTES = 10 * 1024 * 1024;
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

function resolveAllowedScreenshotRoots(input: {
  readonly implCwd: string | null;
  readonly projectRoot: string | null;
  readonly baseDir: string | null;
}): ReadonlyArray<string> {
  const rawRoots = [input.implCwd, input.projectRoot, input.baseDir, NodeOS.tmpdir()];
  const roots: string[] = [];
  for (const raw of rawRoots) {
    if (!raw) continue;
    const real = normalizeRealPath(raw);
    if (real !== null && !roots.includes(real)) {
      roots.push(real);
    }
  }
  return roots;
}

export const ingestStageReviewScreenshots = Effect.fn("DiscussionStageReview.ingestScreenshots")(
  function* (input: {
    readonly screenshotPaths: ReadonlyArray<string> | undefined;
    readonly implCwd: string | null;
    readonly projectRoot: string | null;
  }): Effect.fn.Return<ReadonlyArray<ChatAttachment>> {
    if (!input.screenshotPaths || input.screenshotPaths.length === 0) {
      return [];
    }
    const configOption = yield* Effect.serviceOption(ServerConfig);
    if (Option.isNone(configOption)) {
      return [];
    }
    const platform = yield* HostProcess.Platform;
    const isWin32 = platform === "win32";
    const { attachmentsDir, baseDir } = configOption.value;
    const allowedRoots = resolveAllowedScreenshotRoots({
      implCwd: input.implCwd,
      projectRoot: input.projectRoot,
      baseDir,
    });
    if (allowedRoots.length === 0) {
      return [];
    }

    const attachments: ChatAttachment[] = [];
    const seenRealPaths = new Set<string>();
    const uniquePaths = input.screenshotPaths.slice(0, DISCUSSION_STAGE_REVIEW_MAX_SCREENSHOTS);

    for (const rawPath of uniquePaths) {
      const trimmed = rawPath.trim();
      if (!trimmed) continue;
      const candidatePath = NodePath.isAbsolute(trimmed)
        ? trimmed
        : input.implCwd
          ? NodePath.resolve(input.implCwd, trimmed)
          : null;
      if (!candidatePath) continue;
      const realPath = normalizeRealPath(candidatePath);
      if (!realPath || seenRealPaths.has(realPath)) continue;
      if (!allowedRoots.some((root) => isPathInsideRoot(realPath, root, isWin32))) {
        yield* Effect.logWarning("Skipping stage review screenshot outside allowed roots", {
          path: trimmed,
        });
        continue;
      }

      const loaded = yield* Effect.try({
        try: () => {
          const stat = NodeFS.statSync(realPath);
          if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_STAGE_SCREENSHOT_BYTES) {
            return null;
          }
          const bytes = NodeFS.readFileSync(realPath);
          const mimeType = fileHeaderMimeType(bytes.subarray(0, 64));
          if (!mimeType) return null;
          const ext = ALLOWED_IMAGE_MIME_TYPES.get(mimeType);
          if (!ext) return null;
          NodeFS.mkdirSync(attachmentsDir, { recursive: true });
          const id = createPendingAttachmentId(ext);
          const fileName = NodePath.basename(realPath).slice(0, 120) || `screenshot${ext}`;
          const attachment: ChatAttachment = {
            type: "image",
            id,
            name: fileName,
            mimeType,
            sizeBytes: bytes.byteLength,
          };
          const targetFile = resolveAttachmentPath({ attachmentsDir, attachment });
          if (!targetFile) return null;
          NodeFS.writeFileSync(targetFile, bytes);
          return attachment;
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

export type FreezeStageReviewSnapshotResult =
  | {
      readonly ok: true;
      readonly threadTitle: string;
      readonly targetOid: string | null;
      readonly snapshotRef: string | null;
      readonly branch: string | null;
      readonly dirty: boolean;
      readonly attachments: ReadonlyArray<ChatAttachment>;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export const freezeDiscussionStageReviewSnapshot = Effect.fn(
  "DiscussionStageReview.freezeSnapshot",
)(function* (input: {
  readonly runId: string;
  readonly reviewId: string;
  readonly discussionProject: string;
  readonly threadId: ThreadId;
  readonly report: DiscussionStageReport;
}): Effect.fn.Return<FreezeStageReviewSnapshotResult> {
  const validated = yield* Effect.result(
    validateDiscussionImplementationThread({
      discussionProject: input.discussionProject,
      threadId: input.threadId,
    }),
  );
  if (Result.isFailure(validated)) {
    return { ok: false, reason: validated.failure.reason };
  }
  const { thread: implThread, project, cwd: implCwd } = validated.success;
  const multiRepo = yield* isMultiRepoTaskFolderProject(implThread.projectId);
  const checkpoints = Option.getOrNull(
    yield* Effect.serviceOption(CheckpointStore.CheckpointStore),
  );
  const git = Option.getOrNull(yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver));

  let branch: string | null = implThread.branch ?? null;
  let targetOid: string | null = null;
  let snapshotRef: string | null = null;
  let dirty = false;

  const canInspectGit =
    implCwd !== null &&
    !multiRepo &&
    checkpoints !== null &&
    git !== null &&
    (yield* checkpoints.isGitRepository(implCwd).pipe(Effect.orElseSucceed(() => false)));

  if (canInspectGit) {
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
          ok: false,
          reason:
            "Current workspace has uncommitted changes; commit them or review manually so unrelated edits are not shared.",
        };
      }
      const ref = stageReviewCheckpointRef(input.runId, input.reviewId);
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
          ok: false,
          reason: "Could not freeze a code snapshot for the implementation worktree.",
        };
      }
      targetOid = captured;
      snapshotRef = ref;
    }
  }

  const attachments = yield* ingestStageReviewScreenshots({
    screenshotPaths: input.report.screenshots,
    implCwd,
    projectRoot: project?.workspaceRoot ?? null,
  });

  return {
    ok: true,
    threadTitle: implThread.title,
    targetOid,
    snapshotRef,
    branch,
    dirty,
    attachments,
  };
});

export const hasNewerImplementationRun = Effect.fn(
  "DiscussionStageReview.hasNewerImplementationRun",
)(function* (
  threads: ThreadManagement.ThreadManagementService["Service"],
  threadId: ThreadId,
  anchorRunId: RunId,
): Effect.fn.Return<boolean> {
  const records = yield* threads.getThreadRecords(threadId, ["runs"]).pipe(
    Effect.provideService(SqlClient.SafeIntegers, false),
    Effect.orElseSucceed(() => null),
  );
  if (records === null) return false;
  const target = records.runs.find((run) => run.id === anchorRunId);
  if (!target) return false;
  return records.runs.some(
    (run) =>
      run.ordinal > target.ordinal &&
      run.restartContinuationOfRunId !== anchorRunId &&
      run.status !== "cancelled" &&
      run.status !== "queued",
  );
});

export const nowIsoTimestamp = Effect.map(DateTime.now, DateTime.formatIso);

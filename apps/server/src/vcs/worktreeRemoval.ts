import { GitCommandError } from "@t3tools/contracts/git";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import { parseGitfileTarget } from "../project/worktreeContainer.ts";
import type * as GitVcsDriver from "./GitVcsDriver.ts";

const INDEX_LIST_MAX_BYTES = 64 * 1024 * 1024;
const STATUS_CHECK_MAX_BYTES = 64 * 1024;
const STDERR_TAIL_CHARS = 2000;
const encodeFolders = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const CREATION_LOCK_REASON =
  /^t3-create-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Kept in the worktree's Git admin folder while its files move out, naming where they go. It
// outlasts a killed server and leaves with the worktree.
export const REMOVAL_MARK = "t3-removing";
// Git's own removal and the checks that mirror it share one bound.
export const WORKTREE_REMOVE_TIMEOUT_MS = 5 * 60_000;

/**
 * git-annex replaces a linked worktree's `.git` file with a symlink to its admin
 * directory, so its symlinks into `.git/annex` resolve. Git then refuses to remove it.
 */
const annexedAdminDir = Effect.fn("WorktreeRemoval.annexedAdminDir")(
  function* (worktreePath: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const adminDir = path.resolve(
      worktreePath,
      yield* fileSystem.readLink(path.join(worktreePath, ".git")),
    );
    const pointsBackTo = path.dirname(
      path.resolve(
        adminDir,
        (yield* fileSystem.readFileString(path.join(adminDir, "gitdir"))).trim(),
      ),
    );
    return (yield* fileSystem.realPath(pointsBackTo)) === (yield* fileSystem.realPath(worktreePath))
      ? Option.some(adminDir)
      : Option.none();
  },
  Effect.orElseSucceed(() => Option.none<string>()),
);

export const isLinkedWorktree = Effect.fn("WorktreeRemoval.isLinkedWorktree")(function* (
  worktreePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return (
    (yield* fileSystem.stat(path.join(worktreePath, ".git"))).type === "File" ||
    Option.isSome(yield* annexedAdminDir(worktreePath))
  );
});

/** A linked worktree's folder under its repository's `.git/worktrees`, read without Git. */
export const linkedAdminDir = Effect.fn("WorktreeRemoval.linkedAdminDir")(function* (
  worktreePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem.readFileString(path.join(worktreePath, ".git")).pipe(
    Effect.map((contents) =>
      Option.map(Option.fromUndefinedOr(parseGitfileTarget(contents)), (target) =>
        path.resolve(worktreePath, target),
      ),
    ),
    Effect.catch(() => annexedAdminDir(worktreePath)),
  );
});

/** Whether everything in `from` is now in `to`. What `to` already has is newer, so it stays. */
const putBack = Effect.fnUntraced(function* (
  from: string,
  to: string,
): Effect.fn.Return<boolean, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let emptied = true;
  for (const { name, type } of yield* fileSystem.readDirectoryEntries(from)) {
    const source = path.join(from, name);
    const target = path.join(to, name);
    const existing = yield* fileSystem.lstat(target).pipe(
      Effect.map((info) => info.type),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)),
    );
    if (existing === null) yield* fileSystem.rename(source, target);
    else if (type !== "Directory" || existing !== "Directory" || !(yield* putBack(source, target)))
      emptied = false;
  }
  if (emptied) yield* fileSystem.remove(from, { recursive: true });
  return emptied;
});

/**
 * Puts back the files of a removal that was killed while it moved them (see
 * `worktreeContentsWorker.ts`). Hold the worktree's workspace lease: a running removal has the
 * same mark. The worker finishes one folder before the next, so only the folders on one path are
 * split and every other one returns in a single rename.
 */
export const undoStoppedRemoval = Effect.fn("WorktreeRemoval.undoStoppedRemoval")(function* (
  worktreePath: string,
  adminDir: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const mark = path.join(adminDir, REMOVAL_MARK);
  const aside = yield* fileSystem
    .readFileString(mark)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)));
  if (aside === null) return;
  const root = yield* fileSystem.realPath(worktreePath);
  // A mark cut short while it was written names no such folder, and nothing had moved yet.
  if (
    path.isAbsolute(aside) &&
    path.basename(aside).startsWith(`${path.basename(root)}.removing-`) &&
    (yield* fileSystem.exists(aside))
  ) {
    yield* Effect.logWarning("undoing a stopped worktree removal", { worktreePath, aside });
    if (!(yield* putBack(aside, root)))
      yield* Effect.logWarning("kept files a stopped worktree removal moved and that exist again", {
        worktreePath,
        aside,
      });
  }
  yield* fileSystem.remove(mark, { force: true });
});

/**
 * Removing a worktree with `node_modules` in the server process would stall its other file I/O
 * for minutes. A child process removes the folders instead, or leaves them as they were and
 * returns why (see `worktreeContentsWorker.ts`).
 */
const runRemovalWorker = Effect.fn("WorktreeRemoval.runRemovalWorker")(function* (
  args: ReadonlyArray<string>,
  stdin?: string,
) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // In a bundle import.meta.url is bin.mjs; development and tests use this source module.
  const entry = yield* path
    .fromFileUrl(
      new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url),
    )
    .pipe(Effect.orDie);
  const child = yield* spawner.spawn(
    ChildProcess.make(
      yield* HostProcess.ExecutablePath,
      [...((yield* HostProcess.IsExecutable) ? [] : [entry]), ...args],
      {
        env: { ...(yield* HostProcess.Environment), ELECTRON_RUN_AS_NODE: "1" },
        stdin:
          stdin === undefined
            ? "ignore"
            : { stream: Stream.encodeText(Stream.make(stdin)), endOnDone: true },
        stdout: "ignore",
        stderr: "pipe",
      },
    ),
  );
  const [stderr, exitCode] = yield* Effect.all(
    [child.stderr.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
    { concurrency: 2 },
  );
  return exitCode === 0
    ? undefined
    : stderr.trim().slice(-STDERR_TAIL_CHARS) || `exited with code ${exitCode}`;
}, Effect.scoped);

export class RebuildableFoldersRemovalError extends Schema.TaggedError<RebuildableFoldersRemovalError>()(
  "RebuildableFoldersRemovalError",
  { worktreePath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not delete installed packages and build output";
  }
}

/** Deletes folders inside a worktree that stays (see `removeRebuildableFolders`). */
export const removeWorktreeRebuildableFolders = Effect.fn(
  "WorktreeRemoval.removeRebuildableFolders",
)(function* (worktreePath: string, folders: ReadonlyArray<string>) {
  const failed = (cause: unknown) => new RebuildableFoldersRemovalError({ worktreePath, cause });
  const failure = yield* runRemovalWorker(
    ["__remove-rebuildable-folders"],
    yield* encodeFolders(folders).pipe(Effect.orDie),
  ).pipe(
    Effect.mapError(failed),
    // Synchronous spawn throws arrive as defects.
    Effect.catchDefect((cause) => Effect.fail(failed(cause))),
  );
  if (failure !== undefined) return yield* failed(failure);
});

/**
 * Git drops a worktree's metadata even when it fails to delete the folder partway, leaving a
 * folder no repository lists; Git for Windows before 2.54 also follows NTFS junctions. So mirror
 * Git's removal checks, remove the folder whole or not at all, without following junctions, and
 * only then let Git remove the metadata.
 */
export interface PreStagedWorktreeRemoval {
  readonly stagedPath: string;
  readonly adminDir: string;
  readonly commonDir: string;
  readonly skipPhysicalDelete?: boolean;
}

export const removeLinkedWorktree = Effect.fn("WorktreeRemoval.removeLinkedWorktree")(function* <
  A,
  E,
  R,
>(input: {
  readonly operation: string;
  readonly cwd: string;
  readonly worktreePath: string;
  readonly force: boolean;
  readonly allowUntracked?: boolean;
  readonly requireHeadReachableFromBranch?: boolean;
  readonly preStaged?: PreStagedWorktreeRemoval;
  readonly execute: GitVcsDriver.GitVcsDriver["Service"]["execute"];
  readonly run: (args: ReadonlyArray<string>, cwd: string) => Effect.Effect<A, E, R>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Deleting through a symlink would only unlink the alias and leave the checkout.
  const worktreePath =
    input.preStaged !== undefined
      ? path.resolve(input.cwd, input.worktreePath)
      : yield* fileSystem
          .realPath(input.worktreePath)
          .pipe(Effect.orElseSucceed(() => input.worktreePath));
  const physicalPath =
    input.preStaged !== undefined
      ? yield* fileSystem
          .realPath(input.preStaged.stagedPath)
          .pipe(Effect.orElseSucceed(() => input.preStaged!.stagedPath))
      : worktreePath;
  const gitFile = path.join(physicalPath, ".git");
  // Git's own refusals, worded the way it prints them.
  const refuse = (message: string, cause?: unknown) =>
    new GitCommandError({
      operation: input.operation,
      command: "git worktree remove",
      cwd: input.cwd,
      detail: `fatal: ${message}`,
      ...(cause === undefined ? {} : { cause }),
    });
  const annexed =
    input.preStaged === undefined ? yield* annexedAdminDir(worktreePath) : Option.none();
  if (Option.isSome(annexed)) {
    const adminDir = annexed.value;
    const writeGitFile = fileSystem.writeFileString(gitFile, `gitdir: ${adminDir}\n`);
    // A kept worktree's annexed files resolve only through the symlink; a gitdir
    // file is the fallback when it cannot be recreated.
    yield* Effect.addFinalizer(() =>
      fileSystem.exists(worktreePath).pipe(
        Effect.flatMap((kept) =>
          kept
            ? fileSystem.remove(gitFile, { force: true }).pipe(
                Effect.andThen(fileSystem.symlink(adminDir, gitFile)),
                Effect.catch(() => writeGitFile),
              )
            : Effect.void,
        ),
        Effect.ignore,
      ),
    );
    yield* fileSystem.remove(gitFile).pipe(
      Effect.andThen(writeGitFile),
      Effect.mapError((cause) => refuse(`failed to replace '${gitFile}'`, cause)),
    );
  }
  const gitFileStat = yield* Effect.result(fileSystem.stat(gitFile));
  const linked = Result.isSuccess(gitFileStat) && gitFileStat.success.type === "File";
  if (!linked) {
    if (input.requireHeadReachableFromBranch === true || input.preStaged !== undefined) {
      return yield* refuse(
        `cannot verify linked worktree identity for '${worktreePath}' before removal`,
        Result.isFailure(gitFileStat) ? gitFileStat.failure : undefined,
      );
    }
    return yield* input.run(
      [
        // Git's own check honors status.showUntrackedFiles=no and would delete untracked files.
        "-c",
        "status.showUntrackedFiles=normal",
        "worktree",
        "remove",
        ...(input.force ? ["--force"] : []),
        "--",
        worktreePath,
      ],
      input.cwd,
    );
  }

  const gitOutput = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
    input
      .execute({
        operation: input.operation,
        cwd,
        args,
        maxOutputBytes: INDEX_LIST_MAX_BYTES,
        timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
        ...(env === undefined ? {} : { env }),
      })
      .pipe(Effect.map((result) => result.stdout));
  // Windows paths ignore case. Elsewhere two repositories' paths can differ only in case,
  // so the files themselves are compared.
  const isWindows = yield* HostProcess.isWindows;
  const samePath = isWindows
    ? (left: string, right: string) =>
        Effect.all([fileSystem.realPath(left), fileSystem.realPath(right)]).pipe(
          Effect.map(([a, b]) => a.toLowerCase() === b.toLowerCase()),
          Effect.orElseSucceed(() => false),
        )
    : (left: string, right: string) =>
        Effect.all([fileSystem.stat(left), fileSystem.stat(right)]).pipe(
          Effect.map(
            ([a, b]) =>
              a.dev === b.dev &&
              Option.isSome(a.ino) &&
              a.ino.value === Option.getOrUndefined(b.ino),
          ),
          Effect.orElseSucceed(() => false),
        );
  const sameRegisteredPath = (left: string, right: string) => {
    if (input.preStaged === undefined) return samePath(left, right);
    const normLeft = path.resolve(left);
    const normRight = path.resolve(right);
    return Effect.succeed(
      isWindows ? normLeft.toLowerCase() === normRight.toLowerCase() : normLeft === normRight,
    );
  };

  // A registered worktree of this repository: its `.git` file names an admin
  // directory under the common `worktrees/`, whose `gitdir` points back.
  const notAWorktree = refuse(`'${worktreePath}' is not a working tree`);
  const adminDir =
    input.preStaged !== undefined
      ? path.resolve(input.preStaged.adminDir)
      : path.resolve(
          worktreePath,
          (yield* gitOutput(worktreePath, ["rev-parse", "--absolute-git-dir"]).pipe(
            Effect.mapError(() => notAWorktree),
          )).replace(/\n$/, ""),
        );
  // `safe.bareRepository=explicit` refuses to discover a bare repository from its own folder,
  // so the common directory comes from the worktree, and `cwd` only has to be or discover it.
  const commonDir =
    input.preStaged !== undefined
      ? path.resolve(input.preStaged.commonDir)
      : path.resolve(
          worktreePath,
          (yield* gitOutput(worktreePath, ["rev-parse", "--git-common-dir"])).replace(/\n$/, ""),
        );
  if (!(yield* samePath(input.cwd, commonDir))) {
    const cwdCommonDir = path.resolve(
      input.cwd,
      (yield* gitOutput(input.cwd, ["rev-parse", "--git-common-dir"])).replace(/\n$/, ""),
    );
    if (!(yield* samePath(cwdCommonDir, commonDir))) return yield* notAWorktree;
  }
  const pointsBack = yield* fileSystem.readFileString(path.join(adminDir, "gitdir")).pipe(
    // Folders, not `.git` files: a hard-linked copy of the checkout shares its `.git` file.
    Effect.flatMap((gitdir) => {
      const backlink = path.resolve(adminDir, gitdir.trim());
      return path.basename(backlink) === ".git"
        ? sameRegisteredPath(path.dirname(backlink), worktreePath)
        : Effect.succeed(false);
    }),
    Effect.orElseSucceed(() => false),
  );
  if (!pointsBack || !(yield* samePath(path.dirname(adminDir), path.join(commonDir, "worktrees"))))
    return yield* notAWorktree;
  // Git counts the file's existence as a lock. T3 passes at most one
  // `--force`, which never removes a locked worktree. Anything but a
  // confirmed absence refuses.
  const lockFile = path.join(adminDir, "locked");
  const locked = yield* fileSystem.stat(lockFile).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(false)
        : Effect.fail(refuse(`cannot inspect the lock of '${worktreePath}'`, error)),
    ),
  );
  if (locked) {
    const reason = (yield* fileSystem.readFileString(lockFile).pipe(Effect.option)).pipe(
      Option.map((text) => text.trim()),
      Option.getOrElse(() => ""),
    );
    // Storage cleanup reports only the first line. The reason alone cannot prove the lock is stale.
    if (CREATION_LOCK_REASON.test(reason)) {
      return yield* refuse(
        `cannot remove a locked working tree (${reason}). If T3 worktree creation was interrupted, confirm this is still your lock and that Git and all hooks have stopped. Save any local work, run 'git worktree unlock -- .' from the worktree root, then retry cleanup.`,
      );
    }
    return yield* refuse(
      reason === ""
        ? "cannot remove a locked working tree;\nuse 'remove -f -f' to override or unlock first"
        : `cannot remove a locked working tree, lock reason: ${reason}\nuse 'remove -f -f' to override or unlock first`,
    );
  }
  // Moving the rest aside as well would leave the first removal's files behind for good.
  yield* undoStoppedRemoval(physicalPath, adminDir).pipe(
    Effect.mapError((cause) =>
      refuse(`failed to undo an earlier removal of '${worktreePath}'`, cause),
    ),
  );
  if (!input.force) {
    // Bound like Git's own check, so `core.worktree` can't point it elsewhere.
    const boundEnv = {
      GIT_DIR: input.preStaged !== undefined ? adminDir : gitFile,
      GIT_WORK_TREE: physicalPath,
    };
    const submodules = refuse("working trees containing submodules cannot be moved or removed");
    // An unreadable path counts as present, so a doubt refuses.
    const present = (target: string) =>
      fileSystem.exists(target).pipe(Effect.orElseSucceed(() => true));
    if (yield* present(path.join(adminDir, "modules"))) return yield* submodules;
    const index = yield* gitOutput(physicalPath, ["ls-files", "--stage", "-z"], boundEnv);
    for (const entry of index.split("\0")) {
      if (!entry.startsWith("160000 ")) continue;
      const submodule = entry.slice(entry.indexOf("\t") + 1);
      if (yield* present(path.join(physicalPath, submodule, ".git"))) return yield* submodules;
    }
    const status = yield* input.execute({
      operation: input.operation,
      cwd: physicalPath,
      args: [
        "status",
        "--porcelain",
        // Leave untracked files for the removal worker so a refusal or rollback keeps them.
        input.allowUntracked ? "--untracked-files=no" : "--untracked-files=normal",
        "--ignore-submodules=none",
      ],
      maxOutputBytes: STATUS_CHECK_MAX_BYTES,
      appendTruncationMarker: true,
      timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
      env: boundEnv,
    });
    if (status.stdout !== "" || status.stdoutTruncated)
      return yield* refuse(
        `'${worktreePath}' contains modified or untracked files, use --force to delete it`,
      );
    if (input.requireHeadReachableFromBranch === true) {
      const probeMarker = (target: string) =>
        fileSystem.lstat(target).pipe(
          Effect.as("present" as const),
          Effect.catch((error) =>
            Effect.succeed(
              error.reason._tag === "NotFound" ? ("absent" as const) : ("unreadable" as const),
            ),
          ),
        );
      for (const marker of [
        "MERGE_HEAD",
        "REBASE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "BISECT_LOG",
        "BISECT_START",
        "rebase-merge",
        "rebase-apply",
      ]) {
        const presence = yield* probeMarker(path.join(adminDir, marker));
        if (presence !== "absent") {
          return yield* refuse(
            `'${worktreePath}' has an in-progress or unreadable Git operation (${marker})`,
          );
        }
      }
      const sequencerPath = path.join(adminDir, "sequencer");
      const sequencerPresence = yield* probeMarker(sequencerPath);
      if (sequencerPresence === "unreadable") {
        return yield* refuse(`'${worktreePath}' has unreadable Git sequencer state`);
      }
      if (sequencerPresence === "present") {
        const entries = yield* fileSystem
          .readDirectory(sequencerPath)
          .pipe(Effect.orElseSucceed(() => null));
        if (entries === null || entries.length > 0) {
          return yield* refuse(`'${worktreePath}' has an in-progress Git sequencer operation`);
        }
      }
      const headSymRef = yield* input.execute({
        operation: input.operation,
        cwd: physicalPath,
        args: ["symbolic-ref", "--quiet", "HEAD"],
        allowNonZeroExit: true,
        timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
        env: boundEnv,
      });
      if (headSymRef.exitCode !== 0) {
        const headOidRes = yield* input.execute({
          operation: input.operation,
          cwd: physicalPath,
          args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
          allowNonZeroExit: true,
          timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
          env: boundEnv,
        });
        const headOid = headOidRes.exitCode === 0 ? headOidRes.stdout.trim() : "";
        if (!/^[0-9a-f]{40,64}$/i.test(headOid)) {
          return yield* refuse(
            `'${worktreePath}' has a detached HEAD whose commit could not be verified`,
          );
        }
        const containingRes = yield* input.execute({
          operation: input.operation,
          cwd: physicalPath,
          args: [
            "for-each-ref",
            "--count=1",
            "--contains",
            headOid,
            "--format=%(refname)",
            "refs/heads",
          ],
          allowNonZeroExit: true,
          timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
          env: boundEnv,
        });
        if (containingRes.exitCode !== 0 || containingRes.stdout.trim().length === 0) {
          return yield* refuse(
            `'${worktreePath}' is on a detached HEAD commit not contained in any local branch`,
          );
        }
      }
    }
  }

  if (input.preStaged?.skipPhysicalDelete !== true) {
    const failedToDelete = (cause: unknown) => refuse(`failed to delete '${worktreePath}'`, cause);
    const folderFailure = yield* runRemovalWorker([
      "__remove-worktree-contents",
      physicalPath,
      path.join(adminDir, REMOVAL_MARK),
      String(process.pid),
    ]).pipe(
      Effect.mapError(failedToDelete),
      // Synchronous spawn throws (such as E2BIG) arrive as defects.
      Effect.catchDefect((cause) => Effect.fail(failedToDelete(cause))),
    );
    if (folderFailure !== undefined) return yield* failedToDelete(folderFailure);
  }
  // The folder is already absent from `worktreePath`, so Git only drops the worktree's metadata.
  // The caller's `cwd` may have been inside it; the common Git directory survives, and is named
  // explicitly because `safe.bareRepository=explicit` refuses to discover it.
  return yield* input.run(
    [
      `--git-dir=${commonDir}`,
      "worktree",
      "remove",
      ...(input.force ? ["--force"] : []),
      "--",
      worktreePath,
    ],
    commonDir,
  );
}, Effect.scoped);

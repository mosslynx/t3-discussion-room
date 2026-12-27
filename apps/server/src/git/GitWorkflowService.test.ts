import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as FileSystem from "effect/FileSystem";
import { GitCommandError, VCS_MERGE_CONFLICT_MAX_PATHS } from "@t3tools/contracts/git";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";

const layerGitWorkflow = (platformLayer: Layer.Layer<never> = Layer.empty) =>
  GitWorkflowService.layerGitOnly.pipe(
    Layer.provide(VcsDriverRegistry.layer),
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-git-workflow-" }).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Layer.provideMerge(platformLayer),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const makeGitWorkflowTestLayer = () => layerGitWorkflow();

const gitCommitArgs = (message: string) => [
  "-c",
  "user.email=test@example.com",
  "-c",
  "user.name=Test User",
  "commit",
  "-m",
  message,
];
it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("GitWorkflowService", (it) => {
  it.effect("finds a name among the refs of every namespace", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ref-named-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["update-ref", "refs/remotes/upstream/feature/topic", "HEAD"],
        ["symbolic-ref", "refs/remotes/origin/alias", "refs/heads/main"],
        ["update-ref", "refs/mirror/origin/mirrored", "HEAD"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }
      const found = yield* Effect.forEach(
        ["main", "feature/topic", "alias", "mirrored", "t3/renamed", "feature/*"],
        (refName) => workflow.hasRefNamed({ cwd, refName }),
      );
      assert.deepEqual(found, [true, true, true, true, false, false]);
    }).pipe(Effect.scoped, Effect.provide(layerGitWorkflow())),
  );

  it.effect(
    "P1-2 local branch merge enforces safety guards, performs FF and merge-commit merges without deleting worktrees or branches",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workflow = yield* GitWorkflowService.GitWorkflowService;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-p12-merge-" });
        const repoDir = path.join(baseDir, "repo");
        const foreignRepoDir = path.join(baseDir, "foreign-repo");
        const wtFfDir = path.join(baseDir, "wt-ff");
        const wtMergeDir = path.join(baseDir, "wt-merge");
        const wtOtherDir = path.join(baseDir, "wt-other");
        yield* fs.makeDirectory(repoDir, { recursive: true });
        yield* fs.makeDirectory(foreignRepoDir, { recursive: true });

        const runGit = (cwd: string, args: ReadonlyArray<string>) =>
          driver
            .execute({ operation: "test.p12.git", cwd, args })
            .pipe(Effect.map((res) => res.stdout.trim()));

        // Seed primary repo on main and an unrelated foreign repo.
        yield* runGit(repoDir, ["init", "-b", "main"]);
        yield* runGit(repoDir, ["config", "user.email", "test@example.com"]);
        yield* runGit(repoDir, ["config", "user.name", "Test User"]);
        yield* fs.writeFileString(path.join(repoDir, "README.md"), "base\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("initial"));
        const baseOid = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        yield* runGit(foreignRepoDir, ["init", "-b", "main"]);
        yield* fs.writeFileString(path.join(foreignRepoDir, "other.txt"), "foreign\n");
        yield* runGit(foreignRepoDir, ["add", "."]);
        yield* runGit(foreignRepoDir, gitCommitArgs("foreign init"));

        // Create linked worktree feature/ff with one commit ahead of main.
        yield* runGit(repoDir, ["worktree", "add", "-b", "feature/ff", wtFfDir, "main"]);
        yield* fs.writeFileString(path.join(wtFfDir, "ff.txt"), "fast-forward\n");
        yield* runGit(wtFfDir, ["add", "."]);
        yield* runGit(wtFfDir, gitCommitArgs("ff commit"));
        const ffOid = yield* runGit(wtFfDir, ["rev-parse", "HEAD"]);

        // Guard 1: foreign repo worktree rejected as repo_mismatch.
        const foreignBlocked = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: foreignRepoDir,
          sourceRef: "feature/ff",
          targetRef: "main",
          expectedSourceOid: ffOid,
          expectedTargetOid: baseOid,
          operationId: "op-foreign",
        });
        assert.equal(foreignBlocked._tag, "blocked");
        if (foreignBlocked._tag === "blocked") {
          assert.equal(foreignBlocked.reason, "repo_mismatch");
        }

        // Guard 2: dirty source worktree rejected as source_dirty.
        yield* fs.writeFileString(path.join(wtFfDir, "dirty-source.txt"), "uncommitted\n");
        const sourceDirtyBlocked = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFfDir,
          sourceRef: "feature/ff",
          targetRef: "main",
          expectedSourceOid: ffOid,
          expectedTargetOid: baseOid,
          operationId: "op-source-dirty",
        });
        assert.equal(sourceDirtyBlocked._tag, "blocked");
        if (sourceDirtyBlocked._tag === "blocked") {
          assert.equal(sourceDirtyBlocked.reason, "source_dirty");
        }
        yield* fs.remove(path.join(wtFfDir, "dirty-source.txt"));

        // Guard 3: dirty target checkout rejected as target_dirty.
        yield* fs.writeFileString(path.join(repoDir, "dirty-target.txt"), "uncommitted\n");
        const targetDirtyBlocked = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFfDir,
          sourceRef: "feature/ff",
          targetRef: "main",
          expectedSourceOid: ffOid,
          expectedTargetOid: baseOid,
          operationId: "op-target-dirty",
        });
        assert.equal(targetDirtyBlocked._tag, "blocked");
        if (targetDirtyBlocked._tag === "blocked") {
          assert.equal(targetDirtyBlocked.reason, "target_dirty");
        }
        yield* fs.remove(path.join(repoDir, "dirty-target.txt"));

        // Guard 4: stale source OID and stale target OID rejected with current OIDs.
        const sourceDrift = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFfDir,
          sourceRef: "feature/ff",
          targetRef: "main",
          expectedSourceOid: "0".repeat(40),
          expectedTargetOid: baseOid,
          operationId: "op-source-drift",
        });
        assert.equal(sourceDrift._tag, "blocked");
        if (sourceDrift._tag === "blocked") {
          assert.equal(sourceDrift.reason, "source_oid_drift");
          assert.equal(sourceDrift.currentSourceOid, ffOid);
          assert.equal(sourceDrift.currentTargetOid, baseOid);
        }

        const targetDrift = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFfDir,
          sourceRef: "feature/ff",
          targetRef: "main",
          expectedSourceOid: ffOid,
          expectedTargetOid: "0".repeat(40),
          operationId: "op-target-drift",
        });
        assert.equal(targetDrift._tag, "blocked");
        if (targetDrift._tag === "blocked") {
          assert.equal(targetDrift.reason, "target_oid_drift");
          assert.equal(targetDrift.currentTargetOid, baseOid);
        }

        // Guard 5: target branch checked out elsewhere must NOT auto-switch repoDir.
        yield* runGit(repoDir, ["worktree", "add", "-b", "release", wtOtherDir, "main"]);
        const elsewhereBlocked = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFfDir,
          sourceRef: "feature/ff",
          targetRef: "release",
          expectedSourceOid: ffOid,
          expectedTargetOid: baseOid,
          operationId: "op-elsewhere",
        });
        assert.equal(elsewhereBlocked._tag, "blocked");
        if (elsewhereBlocked._tag === "blocked") {
          assert.equal(elsewhereBlocked.reason, "target_checked_out_elsewhere");
        }
        assert.equal(yield* runGit(repoDir, ["symbolic-ref", "--short", "HEAD"]), "main");

        // Fast-forward merge succeeds, preserves worktree + branch, and is idempotent on retry.
        const ffMerged = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFfDir,
          sourceRef: "feature/ff",
          targetRef: "main",
          expectedSourceOid: ffOid,
          expectedTargetOid: baseOid,
          operationId: "op-ff-merge",
        });
        assert.equal(ffMerged._tag, "merged");
        if (ffMerged._tag === "merged") {
          assert.equal(ffMerged.strategy, "fast_forward");
          assert.equal(ffMerged.newTargetOid, ffOid);
        }
        assert.equal(yield* fs.exists(wtFfDir), true);
        assert.equal(yield* workflow.hasRefNamed({ cwd: repoDir, refName: "feature/ff" }), true);

        const ffRetry = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFfDir,
          sourceRef: "feature/ff",
          targetRef: "main",
          expectedSourceOid: ffOid,
          expectedTargetOid: baseOid,
          operationId: "op-ff-merge",
        });
        assert.deepEqual(ffRetry, ffMerged);

        // Non-FF merge commit (two diverging non-conflicting files) succeeds cleanly.
        yield* runGit(repoDir, ["worktree", "add", "-b", "feature/merge", wtMergeDir, "main"]);
        yield* fs.writeFileString(path.join(wtMergeDir, "from-feature.txt"), "feature\n");
        yield* runGit(wtMergeDir, ["add", "."]);
        yield* runGit(wtMergeDir, gitCommitArgs("feature work"));
        const featureOid = yield* runGit(wtMergeDir, ["rev-parse", "HEAD"]);

        yield* fs.writeFileString(path.join(repoDir, "from-main.txt"), "main\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("main work"));
        const mainOid = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        const mergeCommitResult = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtMergeDir,
          sourceRef: "feature/merge",
          targetRef: "main",
          expectedSourceOid: featureOid,
          expectedTargetOid: mainOid,
          operationId: "op-merge-commit",
        });
        assert.equal(mergeCommitResult._tag, "merged");
        if (mergeCommitResult._tag === "merged") {
          assert.equal(mergeCommitResult.strategy, "merge_commit");
          assert.notEqual(mergeCommitResult.newTargetOid, mainOid);
          assert.notEqual(mergeCommitResult.newTargetOid, featureOid);
        }
        assert.equal(yield* fs.exists(wtMergeDir), true);
        assert.equal(yield* workflow.hasRefNamed({ cwd: repoDir, refName: "feature/merge" }), true);
      }).pipe(Effect.scoped, Effect.provide(makeGitWorkflowTestLayer())),
  );

  it.effect(
    "P1-2 local branch merge preserves conflict state with bounded paths and requires matching operationId to abort",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workflow = yield* GitWorkflowService.GitWorkflowService;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-p12-conflict-" });
        const repoDir = path.join(baseDir, "repo");
        const wtConflictDir = path.join(baseDir, "wt-conflict");
        yield* fs.makeDirectory(repoDir, { recursive: true });

        const runGit = (cwd: string, args: ReadonlyArray<string>) =>
          driver
            .execute({ operation: "test.p12.conflict.git", cwd, args })
            .pipe(Effect.map((res) => res.stdout.trim()));

        yield* runGit(repoDir, ["init", "-b", "main"]);
        yield* runGit(repoDir, ["config", "user.email", "test@example.com"]);
        yield* runGit(repoDir, ["config", "user.name", "Test User"]);

        // Create 55 files so we also prove the 50-path cap + totalConflictedCount === 55.
        const totalConflictFiles = VCS_MERGE_CONFLICT_MAX_PATHS + 5;
        for (let i = 0; i < totalConflictFiles; i++) {
          yield* fs.writeFileString(
            path.join(repoDir, `file-${String(i).padStart(2, "0")}.txt`),
            `base-${i}\n`,
          );
        }
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("base files"));

        yield* runGit(repoDir, [
          "worktree",
          "add",
          "-b",
          "feature/conflict",
          wtConflictDir,
          "main",
        ]);
        for (let i = 0; i < totalConflictFiles; i++) {
          yield* fs.writeFileString(
            path.join(wtConflictDir, `file-${String(i).padStart(2, "0")}.txt`),
            `feature-version-${i}\n`,
          );
        }
        yield* runGit(wtConflictDir, ["add", "."]);
        yield* runGit(wtConflictDir, gitCommitArgs("feature edits"));
        const sourceOid = yield* runGit(wtConflictDir, ["rev-parse", "HEAD"]);

        for (let i = 0; i < totalConflictFiles; i++) {
          yield* fs.writeFileString(
            path.join(repoDir, `file-${String(i).padStart(2, "0")}.txt`),
            `main-version-${i}\n`,
          );
        }
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("main edits"));
        const targetOid = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        const conflict = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtConflictDir,
          sourceRef: "feature/conflict",
          targetRef: "main",
          expectedSourceOid: sourceOid,
          expectedTargetOid: targetOid,
          operationId: "op-conflict-owner",
        });
        assert.equal(conflict._tag, "conflict");
        if (conflict._tag === "conflict") {
          assert.equal(conflict.operationId, "op-conflict-owner");
          assert.equal(conflict.conflictedPaths.length, VCS_MERGE_CONFLICT_MAX_PATHS);
          assert.equal(conflict.totalConflictedCount, totalConflictFiles);
          assert.equal(conflict.conflictedPathsTruncated, true);
          assert.equal(conflict.conflictedPaths[0], "file-00.txt");
        }

        // MERGE_HEAD must be preserved (never auto-aborted!).
        const gitDir = yield* runGit(repoDir, ["rev-parse", "--path-format=absolute", "--git-dir"]);
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), true);

        // Same operationId retries idempotently while conflict is active.
        const retryConflict = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtConflictDir,
          sourceRef: "feature/conflict",
          targetRef: "main",
          expectedSourceOid: sourceOid,
          expectedTargetOid: targetOid,
          operationId: "op-conflict-owner",
        });
        assert.equal(retryConflict._tag, "conflict");

        // Different operationId is rejected while conflict is in progress.
        const otherMerge = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtConflictDir,
          sourceRef: "feature/conflict",
          targetRef: "main",
          expectedSourceOid: sourceOid,
          expectedTargetOid: targetOid,
          operationId: "op-different",
        });
        assert.equal(otherMerge._tag, "blocked");
        if (otherMerge._tag === "blocked") {
          assert.equal(otherMerge.reason, "operation_in_progress");
        }

        // Abort with WRONG operationId is rejected and preserves MERGE_HEAD.
        const wrongAbort = yield* workflow.abortMerge({
          cwd: repoDir,
          operationId: "op-wrong-owner",
        });
        assert.equal(wrongAbort._tag, "blocked");
        if (wrongAbort._tag === "blocked") {
          assert.equal(wrongAbort.reason, "operation_mismatch");
        }
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), true);

        // Abort with MATCHING operationId cleanly aborts and restores target checkout.
        const aborted = yield* workflow.abortMerge({
          cwd: repoDir,
          operationId: "op-conflict-owner",
        });
        assert.equal(aborted._tag, "aborted");
        if (aborted._tag === "aborted") {
          assert.equal(aborted.headOid, targetOid);
        }
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), false);
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");

        // Subsequent abort with no merge in progress returns merge_not_in_progress.
        const noMergeAbort = yield* workflow.abortMerge({
          cwd: repoDir,
          operationId: "op-conflict-owner",
        });
        assert.equal(noMergeAbort._tag, "blocked");
        if (noMergeAbort._tag === "blocked") {
          assert.equal(noMergeAbort.reason, "merge_not_in_progress");
        }
      }).pipe(Effect.scoped, Effect.provide(makeGitWorkflowTestLayer())),
  );

  it.effect(
    "P1-3/P1-5/P1-6/P1-8: enforces full merge-site ownership, canonical repo trust, detached rebase guard, and --commit/--no-squash",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workflow = yield* GitWorkflowService.GitWorkflowService;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-p12-hardening-" });
        const repoDir = path.join(baseDir, "repo");
        const subdir = path.join(repoDir, "nested");
        const wtConflictDir = path.join(baseDir, "wt-conflict");
        const wtRebaseDir = path.join(baseDir, "wt-rebase");
        const wtOptionsDir = path.join(baseDir, "wt-options");
        yield* fs.makeDirectory(subdir, { recursive: true });

        const runGit = (cwd: string, args: ReadonlyArray<string>) =>
          driver
            .execute({ operation: "test.p12.hardening.git", cwd, args })
            .pipe(Effect.map((res) => res.stdout.trim()));

        yield* runGit(repoDir, ["init", "-b", "main"]);
        yield* runGit(repoDir, ["config", "user.email", "test@example.com"]);
        yield* runGit(repoDir, ["config", "user.name", "Test User"]);
        yield* fs.writeFileString(path.join(repoDir, "shared.txt"), "base\n");
        yield* fs.writeFileString(path.join(subdir, "keep.txt"), "nested\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("base"));
        const baseOid = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        // P1-3: T3 conflict feature/a -> main, user runs CLI `git merge --abort`, checks out release,
        // starts manual conflicting merge of feature/a -> abortMerge(oldOpId) MUST NOT abort manual merge!
        yield* runGit(repoDir, ["worktree", "add", "-b", "feature/a", wtConflictDir, "main"]);
        yield* fs.writeFileString(path.join(wtConflictDir, "shared.txt"), "feature-a\n");
        yield* runGit(wtConflictDir, ["add", "."]);
        yield* runGit(wtConflictDir, gitCommitArgs("feature a"));
        const featureAOid = yield* runGit(wtConflictDir, ["rev-parse", "HEAD"]);

        yield* fs.writeFileString(path.join(repoDir, "shared.txt"), "main-edit\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("main edit"));
        const mainOid = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        yield* runGit(repoDir, ["branch", "release", baseOid]);

        // P1-5: Trusting only repo/nested (not repoDir) MUST block both mergeBranch and abortMerge.
        const realSubdir = yield* fs.realPath(subdir);
        const subdirOnlyTrust = (candidate: string) =>
          fs.realPath(path.resolve(candidate)).pipe(
            Effect.map((resolved) => resolved === realSubdir),
            Effect.orElseSucceed(() => false),
          );
        const untrustedMerge = yield* workflow.mergeBranch(
          {
            cwd: subdir,
            sourceRef: "feature/a",
            targetRef: "main",
            expectedSourceOid: featureAOid,
            expectedTargetOid: mainOid,
            operationId: "op-untrusted-subdir",
          },
          { isKnownWorkspace: subdirOnlyTrust },
        );
        assert.equal(untrustedMerge._tag, "blocked");
        if (untrustedMerge._tag === "blocked") {
          assert.equal(untrustedMerge.reason, "untrusted_workspace");
        }

        const conflict = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtConflictDir,
          sourceRef: "feature/a",
          targetRef: "main",
          expectedSourceOid: featureAOid,
          expectedTargetOid: mainOid,
          operationId: "op-p13-t3",
        });
        assert.equal(conflict._tag, "conflict");

        const untrustedAbort = yield* workflow.abortMerge(
          {
            cwd: subdir,
            operationId: "op-p13-t3",
          },
          { isKnownWorkspace: subdirOnlyTrust },
        );
        assert.equal(untrustedAbort._tag, "blocked");
        if (untrustedAbort._tag === "blocked") {
          assert.equal(untrustedAbort.reason, "untrusted_workspace");
        }

        // User aborts via CLI, switches to release, makes a conflicting commit on release, and manually merges feature/a.
        yield* runGit(repoDir, ["merge", "--abort"]);
        yield* runGit(repoDir, ["checkout", "release"]);
        yield* fs.writeFileString(path.join(repoDir, "shared.txt"), "release-edit\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("release edit"));
        const manualMergeExit = yield* driver.execute({
          operation: "test.p13.manualMerge",
          cwd: repoDir,
          args: ["merge", "--no-edit", featureAOid],
          allowNonZeroExit: true,
        });
        assert.notEqual(manualMergeExit.exitCode, 0);

        const gitDir = yield* runGit(repoDir, ["rev-parse", "--path-format=absolute", "--git-dir"]);
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), true);

        const staleAbort = yield* workflow.abortMerge({
          cwd: repoDir,
          operationId: "op-p13-t3",
        });
        assert.equal(staleAbort._tag, "blocked");
        if (staleAbort._tag === "blocked") {
          assert.equal(staleAbort.reason, "operation_mismatch");
        }
        // Manual merge MUST remain untouched!
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), true);
        yield* runGit(repoDir, ["merge", "--abort"]);
        yield* runGit(repoDir, ["checkout", "main"]);

        // P1-6: Detached rebase in progress on feature/rebasing in a linked worktree blocks merge
        // even when sourceWorktreePath is omitted.
        yield* runGit(repoDir, ["worktree", "add", "-b", "feature/rebasing", wtRebaseDir, baseOid]);
        yield* fs.writeFileString(path.join(wtRebaseDir, "shared.txt"), "rebase-edit\n");
        yield* runGit(wtRebaseDir, ["add", "."]);
        yield* runGit(wtRebaseDir, gitCommitArgs("rebase commit"));
        const rebasingOid = yield* runGit(wtRebaseDir, ["rev-parse", "HEAD"]);
        const rebaseStart = yield* driver.execute({
          operation: "test.p16.rebaseStart",
          cwd: wtRebaseDir,
          args: ["rebase", "main"],
          allowNonZeroExit: true,
        });
        assert.notEqual(rebaseStart.exitCode, 0);

        const rebaseBlocked = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceRef: "feature/rebasing",
          targetRef: "main",
          expectedSourceOid: rebasingOid,
          expectedTargetOid: mainOid,
          operationId: "op-p16-rebase",
        });
        assert.equal(rebaseBlocked._tag, "blocked");
        if (rebaseBlocked._tag === "blocked") {
          assert.equal(rebaseBlocked.reason, "operation_in_progress");
        }
        yield* runGit(wtRebaseDir, ["rebase", "--abort"]);

        // P1-8: branch.main.mergeOptions = --no-commit --squash is overridden by explicit
        // -c merge.squash=false --no-squash --commit and produces a verified merge commit.
        yield* runGit(repoDir, ["worktree", "add", "-b", "feature/opts", wtOptionsDir, "main"]);
        yield* fs.writeFileString(path.join(wtOptionsDir, "opts.txt"), "opts\n");
        yield* runGit(wtOptionsDir, ["add", "."]);
        yield* runGit(wtOptionsDir, gitCommitArgs("opts commit"));
        const optsOid = yield* runGit(wtOptionsDir, ["rev-parse", "HEAD"]);

        yield* fs.writeFileString(path.join(repoDir, "main-opts.txt"), "main-opts\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("main opts commit"));
        const mainOptsOid = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        yield* runGit(repoDir, ["config", "branch.main.mergeOptions", "--no-commit --squash"]);
        const optsMerged = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtOptionsDir,
          sourceRef: "feature/opts",
          targetRef: "main",
          expectedSourceOid: optsOid,
          expectedTargetOid: mainOptsOid,
          operationId: "op-p18-opts",
        });
        assert.equal(optsMerged._tag, "merged");
        if (optsMerged._tag === "merged") {
          assert.equal(optsMerged.strategy, "merge_commit");
          assert.notEqual(optsMerged.newTargetOid, mainOptsOid);
          assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), false);
          const isAncestor = yield* driver.execute({
            operation: "test.p18.ancestor",
            cwd: repoDir,
            args: ["merge-base", "--is-ancestor", optsOid, optsMerged.newTargetOid],
            allowNonZeroExit: true,
          });
          assert.equal(isAncestor.exitCode, 0);
        }
      }).pipe(Effect.scoped, Effect.provide(makeGitWorkflowTestLayer())),
  );

  it.effect(
    "P1-4/P1-6/P1-8/P2-8: pins merge to verified OID on late ref race, fails closed on worktree list error, rejects fake exit-0 merge, and preserves unknown conflict counts",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const realDriver = yield* GitVcsDriver.GitVcsDriver;

        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-p12-hooks-" });
        const repoDir = path.join(baseDir, "repo");
        const wtRaceDir = path.join(baseDir, "wt-race");
        const wtNoCommitDir = path.join(baseDir, "wt-nocommit");
        const wtDiffErrDir = path.join(baseDir, "wt-differr");
        yield* fs.makeDirectory(repoDir, { recursive: true });

        const runGit = (cwd: string, args: ReadonlyArray<string>) =>
          realDriver
            .execute({ operation: "test.p12.hooks.git", cwd, args })
            .pipe(Effect.map((res) => res.stdout.trim()));

        yield* runGit(repoDir, ["init", "-b", "main"]);
        yield* runGit(repoDir, ["config", "user.email", "test@example.com"]);
        yield* runGit(repoDir, ["config", "user.name", "Test User"]);
        yield* fs.writeFileString(path.join(repoDir, "conflict.txt"), "base\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("base"));

        // Branch for P1-4 late-race test: commit A (confirmed) and commit C (advanced right before merge).
        yield* runGit(repoDir, ["worktree", "add", "-b", "feature/race", wtRaceDir, "main"]);
        yield* fs.writeFileString(path.join(wtRaceDir, "race-a.txt"), "a\n");
        yield* runGit(wtRaceDir, ["add", "."]);
        yield* runGit(wtRaceDir, gitCommitArgs("race commit A"));
        const raceCommitA = yield* runGit(wtRaceDir, ["rev-parse", "HEAD"]);
        yield* fs.writeFileString(path.join(wtRaceDir, "race-c.txt"), "c\n");
        yield* runGit(wtRaceDir, ["add", "."]);
        yield* runGit(wtRaceDir, gitCommitArgs("race commit C"));
        const raceCommitC = yield* runGit(wtRaceDir, ["rev-parse", "HEAD"]);
        // Reset feature/race back to A so initial checks & pre-merge check see A.
        yield* runGit(wtRaceDir, ["reset", "--hard", raceCommitA]);
        const mainOid1 = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        let mode:
          | "none"
          | "fail_worktree_list"
          | "advance_race_on_merge"
          | "force_no_commit_merge"
          | "fail_conflicts_diff"
          | "truncate_conflicts_diff" = "fail_worktree_list";

        const wrappedDriver = GitVcsDriver.GitVcsDriver.of({
          ...realDriver,
          execute: (input) => {
            if (
              mode === "fail_worktree_list" &&
              input.operation === "GitVcsDriver.listWorktreeEntries"
            ) {
              return Effect.succeed({
                stdout: "",
                stderr: "fatal: worktree list failed",
                code: 128,
                exitCode: ChildProcessSpawner.ExitCode(128),
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (
              mode === "advance_race_on_merge" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.updateRef"
            ) {
              // Simulate a concurrent branch advance from A -> C in the microsecond before update-ref runs.
              return realDriver
                .execute({
                  operation: "test.p14.advanceRef",
                  cwd: repoDir,
                  args: ["update-ref", "refs/heads/feature/race", raceCommitC],
                })
                .pipe(Effect.andThen(realDriver.execute(input)));
            }
            if (
              mode === "force_no_commit_merge" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.updateRef"
            ) {
              // Simulate an exit-0 ref update that fails to actually advance refs/heads/main.
              return Effect.succeed({
                stdout: "",
                stderr: "",
                code: 0,
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (
              mode === "fail_conflicts_diff" &&
              input.operation === "GitVcsDriver.readConflictedPaths"
            ) {
              return Effect.succeed({
                stdout: "",
                stderr: "fatal: diff failed",
                code: 128,
                exitCode: ChildProcessSpawner.ExitCode(128),
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (
              mode === "truncate_conflicts_diff" &&
              input.operation === "GitVcsDriver.readConflictedPaths"
            ) {
              return Effect.succeed({
                stdout: "conflict.txt\0",
                stderr: "",
                code: 0,
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdoutTruncated: true,
                stderrTruncated: false,
              });
            }
            return realDriver.execute(input);
          },
        });

        // P1-6: Failing worktree list MUST fail closed, never merge.
        const wtListFailed = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceRef: "feature/race",
          targetRef: "main",
          expectedSourceOid: raceCommitA,
          expectedTargetOid: mainOid1,
          operationId: "op-wtlist-fail",
        });
        assert.equal(wtListFailed._tag, "blocked");
        if (wtListFailed._tag === "blocked") {
          assert.equal(wtListFailed.reason, "merge_failed");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "HEAD"]), mainOid1);

        // P1-4: Even if refs/heads/feature/race moves A -> C right before git merge runs,
        // git merge receives pinned commit OID A and NEVER merges unconfirmed commit C.
        mode = "advance_race_on_merge";
        const pinnedMerge = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtRaceDir,
          sourceRef: "feature/race",
          targetRef: "main",
          expectedSourceOid: raceCommitA,
          expectedTargetOid: mainOid1,
          operationId: "op-p14-pinned",
        });
        assert.equal(pinnedMerge._tag, "merged");
        if (pinnedMerge._tag === "merged") {
          assert.equal(pinnedMerge.newTargetOid, raceCommitA);
        }
        const cIncluded = yield* realDriver.execute({
          operation: "test.p14.checkC",
          cwd: repoDir,
          args: ["merge-base", "--is-ancestor", raceCommitC, "HEAD"],
          allowNonZeroExit: true,
        });
        assert.notEqual(cIncluded.exitCode, 0);

        // P1-8: An exit-0 merge that leaves MERGE_HEAD without advancing HEAD MUST NOT report merged.
        mode = "none";
        yield* runGit(repoDir, [
          "worktree",
          "add",
          "-b",
          "feature/nocommit",
          wtNoCommitDir,
          "main",
        ]);
        yield* fs.writeFileString(path.join(wtNoCommitDir, "nc.txt"), "nc\n");
        yield* runGit(wtNoCommitDir, ["add", "."]);
        yield* runGit(wtNoCommitDir, gitCommitArgs("nc commit"));
        const ncOid = yield* runGit(wtNoCommitDir, ["rev-parse", "HEAD"]);
        const mainOid2 = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        mode = "force_no_commit_merge";
        const fakeZeroMerge = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtNoCommitDir,
          sourceRef: "feature/nocommit",
          targetRef: "main",
          expectedSourceOid: ncOid,
          expectedTargetOid: mainOid2,
          operationId: "op-p18-fakezero",
        });
        assert.equal(fakeZeroMerge._tag, "blocked");
        if (fakeZeroMerge._tag === "blocked") {
          assert.equal(fakeZeroMerge.reason, "merge_failed");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "HEAD"]), mainOid2);

        // P2-8: Conflicted diff failure or stdout truncation MUST report totalConflictedCount: null
        // and conflictedPathsTruncated: true instead of falsely reporting 0 conflicts.
        mode = "none";
        yield* runGit(repoDir, ["worktree", "add", "-b", "feature/differr", wtDiffErrDir, "main"]);
        yield* fs.writeFileString(path.join(wtDiffErrDir, "conflict.txt"), "feature-conflict\n");
        yield* runGit(wtDiffErrDir, ["add", "."]);
        yield* runGit(wtDiffErrDir, gitCommitArgs("feature conflict"));
        const diffErrSourceOid = yield* runGit(wtDiffErrDir, ["rev-parse", "HEAD"]);

        yield* fs.writeFileString(path.join(repoDir, "conflict.txt"), "main-conflict\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("main conflict"));
        const diffErrTargetOid = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        mode = "fail_conflicts_diff";
        const conflictDiffErr = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtDiffErrDir,
          sourceRef: "feature/differr",
          targetRef: "main",
          expectedSourceOid: diffErrSourceOid,
          expectedTargetOid: diffErrTargetOid,
          operationId: "op-p28-err",
        });
        assert.equal(conflictDiffErr._tag, "conflict");
        if (conflictDiffErr._tag === "conflict") {
          assert.deepEqual(conflictDiffErr.conflictedPaths, []);
          assert.isNull(conflictDiffErr.totalConflictedCount);
          assert.equal(conflictDiffErr.conflictedPathsTruncated, true);
          assert.isDefined(conflictDiffErr.conflictedPathsError);
        }

        // Same operationId retry with truncated stdout also reports null count + truncated flag.
        mode = "truncate_conflicts_diff";
        const conflictDiffTruncated = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtDiffErrDir,
          sourceRef: "feature/differr",
          targetRef: "main",
          expectedSourceOid: diffErrSourceOid,
          expectedTargetOid: diffErrTargetOid,
          operationId: "op-p28-err",
        });
        assert.equal(conflictDiffTruncated._tag, "conflict");
        if (conflictDiffTruncated._tag === "conflict") {
          assert.deepEqual(conflictDiffTruncated.conflictedPaths, ["conflict.txt"]);
          assert.isNull(conflictDiffTruncated.totalConflictedCount);
          assert.equal(conflictDiffTruncated.conflictedPathsTruncated, true);
          assert.isDefined(conflictDiffTruncated.conflictedPathsError);
        }
        yield* runGit(repoDir, ["merge", "--abort"]);
      }).pipe(Effect.scoped, Effect.provide(makeGitWorkflowTestLayer())),
  );

  it.effect(
    "Round 2 P1-A/P1-C/P1-D/P1-F/P2-E: prevents same-commit abort replay & wrong MERGE_HEAD claim, rejects switched-branch merge, fails closed on unreadable rebase/sequencer, blocks unreferenced detached worktree cleanup, and ignores same-name tags",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workflow = yield* GitWorkflowService.GitWorkflowService;
        const realDriver = yield* GitVcsDriver.GitVcsDriver;

        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-p12-r2-hardening-" });
        const repoDir = path.join(baseDir, "repo");
        const wtFeatureADir = path.join(baseDir, "wt-a");
        const wtFeatureCDir = path.join(baseDir, "wt-c");
        const wtDetachedDir = path.join(baseDir, "wt-detached");
        const wtFastDir = path.join(baseDir, "wt-fast");
        yield* fs.makeDirectory(repoDir, { recursive: true });

        const runGit = (cwd: string, args: ReadonlyArray<string>) =>
          realDriver
            .execute({ operation: "test.p12.r2.git", cwd, args })
            .pipe(Effect.map((res) => res.stdout.trim()));

        yield* runGit(repoDir, ["init", "-b", "main"]);
        yield* runGit(repoDir, ["config", "user.email", "test@example.com"]);
        yield* runGit(repoDir, ["config", "user.name", "Test User"]);
        yield* fs.writeFileString(path.join(repoDir, "conflict.txt"), "base\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("base"));
        const baseOid = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        // P2-E: Create a tag with the SAME name `refs/tags/main` alongside `refs/heads/main`.
        yield* runGit(repoDir, ["tag", "main", baseOid]);
        const snapshotWithTag = yield* workflow.inspectImplementationRepoSnapshot(repoDir);
        assert.equal(snapshotWithTag.isRepo, true);
        assert.equal(snapshotWithTag.defaultBranch, "main");
        assert.equal(snapshotWithTag.localBranches.get("main"), baseOid);
        assert.isUndefined(snapshotWithTag.localBranches.get("heads/main"));

        // P1-A (a): T3 conflict A -> main@B, user runs CLI `git merge --abort` (NO status query!),
        // then runs CLI `git merge A` (SAME A -> SAME main@B!) -> abortMerge(oldOpId) MUST block!
        yield* runGit(repoDir, [
          "worktree",
          "add",
          "-b",
          "feature/a",
          wtFeatureADir,
          "refs/heads/main",
        ]);
        yield* fs.writeFileString(path.join(wtFeatureADir, "conflict.txt"), "feature-a\n");
        yield* runGit(wtFeatureADir, ["add", "."]);
        yield* runGit(wtFeatureADir, gitCommitArgs("feature A"));
        const commitA = yield* runGit(wtFeatureADir, ["rev-parse", "HEAD"]);

        yield* runGit(repoDir, [
          "worktree",
          "add",
          "-b",
          "feature/c",
          wtFeatureCDir,
          "refs/heads/main",
        ]);
        yield* fs.writeFileString(path.join(wtFeatureCDir, "conflict.txt"), "feature-c\n");
        yield* runGit(wtFeatureCDir, ["add", "."]);
        yield* runGit(wtFeatureCDir, gitCommitArgs("feature C"));
        const commitC = yield* runGit(wtFeatureCDir, ["rev-parse", "HEAD"]);

        yield* fs.writeFileString(path.join(repoDir, "conflict.txt"), "main-b\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, gitCommitArgs("main B"));
        const commitB = yield* runGit(repoDir, ["rev-parse", "HEAD"]);

        const t3Conflict = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFeatureADir,
          sourceRef: "feature/a",
          targetRef: "main",
          expectedSourceOid: commitA,
          expectedTargetOid: commitB,
          operationId: "op-r2-same-ab",
        });
        assert.equal(t3Conflict._tag, "conflict");

        yield* runGit(repoDir, ["merge", "--abort"]);
        // Immediately re-merge the EXACT same commitA onto main@commitB via CLI (no status query).
        const manualSameAb = yield* realDriver.execute({
          operation: "test.r2.manualSameAb",
          cwd: repoDir,
          args: ["merge", "--no-edit", commitA],
          allowNonZeroExit: true,
        });
        assert.notEqual(manualSameAb.exitCode, 0);

        const gitDir = yield* runGit(repoDir, ["rev-parse", "--path-format=absolute", "--git-dir"]);
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), true);

        const replayAbort = yield* workflow.abortMerge({
          cwd: repoDir,
          operationId: "op-r2-same-ab",
        });
        assert.equal(replayAbort._tag, "blocked");
        if (replayAbort._tag === "blocked") {
          assert.equal(replayAbort.reason, "operation_mismatch");
        }
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), true);
        yield* runGit(repoDir, ["merge", "--abort"]);

        // P1-A (b): Concurrent MERGE_HEAD = C OR concurrent CLI conflict of SAME commit A (exiting 128)
        // MUST NOT be claimed by T3; abort calls MUST be blocked.
        let interceptMode:
          | "none"
          | "inject_concurrent_c"
          | "inject_concurrent_same_a"
          | "cli_replace_same_a_after_merge"
          | "conflict_switch_to_ancestor_release"
          | "conflict_switch_abort_128"
          | "switch_to_release"
          | "read_tree_timeout"
          | "switch_to_release_before_read_tree"
          | "switch_to_release_at_a_before_update_ref"
          | "switch_to_release_at_a_with_real_index_moved"
          | "post_update_ref_read_timeout_once"
          | "post_update_ref_read_timeout_always"
          | "external_advance_b_to_a_before_cas"
          | "update_ref_timeout_after_external_advance"
          | "external_index_to_c_while_tree_at_a"
          | "external_index_to_base_with_untracked_leftover_and_timeout"
          | "cas_ref_lock_exit_128"
          | "verify_merged_error"
          | "probe_cli_blocked_during_abort" = "inject_concurrent_c";
        let cliBlockedDuringAbort = false;
        let sawUpdateRefForTimeoutTest = false;
        let failedPostUpdateRefReadOnce = false;
        let rollbackRefCalls = 0;
        const wrappedDriver = GitVcsDriver.GitVcsDriver.of({
          ...realDriver,
          execute: (input) => {
            if (
              interceptMode === "inject_concurrent_c" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.merge"
            ) {
              // Simulate an unrelated concurrent manual conflict for commit C winning the race.
              return realDriver
                .execute({
                  operation: "test.r2.concurrentC",
                  cwd: repoDir,
                  args: ["merge", "--no-edit", commitC],
                  allowNonZeroExit: true,
                })
                .pipe(Effect.andThen(realDriver.execute(input)));
            }
            if (
              interceptMode === "inject_concurrent_same_a" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.merge"
            ) {
              // Simulate a concurrent manual CLI merge of the EXACT SAME commit A winning the race
              // so T3's `git merge` exits 128 instead of 1.
              return realDriver
                .execute({
                  operation: "test.r3.concurrentSameA",
                  cwd: repoDir,
                  args: ["merge", "--no-edit", commitA],
                  allowNonZeroExit: true,
                })
                .pipe(Effect.andThen(realDriver.execute(input)));
            }
            if (
              interceptMode === "cli_replace_same_a_after_merge" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.merge"
            ) {
              // R4-P1-3: T3's merge exits 1, then (simulating the window right after HEAD.lock
              // releases and before T3 inspects MERGE_HEAD/MERGE_MSG) CLI aborts T3's conflict and
              // immediately runs its own `git merge commitA`!
              return realDriver.execute(input).pipe(
                Effect.tap(() =>
                  fs.remove(path.join(gitDir, "HEAD.lock"), { force: true }).pipe(
                    Effect.ignore,
                    Effect.andThen(
                      realDriver.execute({
                        operation: "test.r4.cliAbort",
                        cwd: repoDir,
                        args: ["merge", "--abort"],
                      }),
                    ),
                    Effect.andThen(
                      realDriver.execute({
                        operation: "test.r4.cliMergeSameA",
                        cwd: repoDir,
                        args: ["merge", "--no-edit", commitA],
                        allowNonZeroExit: true,
                      }),
                    ),
                  ),
                ),
              );
            }
            if (
              (interceptMode === "conflict_switch_to_ancestor_release" ||
                interceptMode === "conflict_switch_abort_128") &&
              input.operation === "GitVcsDriver.mergeLocalBranch.merge"
            ) {
              // R4-P1-1: Bypass HEAD.lock (simulating non-files backend/race) and switch checkout to
              // `release-ancestor` (pointing at base, an ancestor of commitA) right before `git merge`.
              return fs.remove(path.join(gitDir, "HEAD.lock"), { force: true }).pipe(
                Effect.ignore,
                Effect.andThen(
                  realDriver.execute({
                    operation: "test.r4.switchReleaseAncestor",
                    cwd: repoDir,
                    args: ["checkout", "release-ancestor"],
                  }),
                ),
                Effect.andThen(realDriver.execute(input)),
              );
            }
            if (
              interceptMode === "conflict_switch_abort_128" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.abortUnexpected"
            ) {
              return Effect.succeed({
                code: 128,
                exitCode: ChildProcessSpawner.ExitCode(128),
                stdout: "",
                stderr: "fatal: simulated abort failure",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (
              interceptMode === "switch_to_release" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.updateRef"
            ) {
              // Switch HEAD symref to `release` (same commit B) right before update-ref executes.
              return realDriver
                .execute({
                  operation: "test.r2.switchRelease",
                  cwd: repoDir,
                  args: ["symbolic-ref", "HEAD", "refs/heads/release"],
                })
                .pipe(Effect.andThen(realDriver.execute(input)));
            }
            if (
              interceptMode === "switch_to_release_at_a_before_update_ref" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.readTree"
            ) {
              // R6-P1-1 (c1): After read-tree updates working tree to A, simulate plumbing
              // `symbolic-ref HEAD refs/heads/release-at-a` while index.lock keeps realIndex at B!
              return realDriver.execute(input).pipe(
                Effect.tap(() =>
                  realDriver.execute({
                    operation: "test.r5.switchReleaseAtA",
                    cwd: repoDir,
                    args: ["symbolic-ref", "HEAD", "refs/heads/release-at-a"],
                  }),
                ),
              );
            }
            if (
              interceptMode === "switch_to_release_at_a_with_real_index_moved" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.readTree"
            ) {
              // R6-P1-1 (c2): Simulate a full external checkout moving HEAD, realIndex, AND tree
              // to `release-at-a@A` (copying tempIndex -> realIndex to emulate real checkout).
              return realDriver.execute(input).pipe(
                Effect.tap(() =>
                  realDriver
                    .execute({
                      operation: "test.r6.switchReleaseAtAFull",
                      cwd: repoDir,
                      args: ["symbolic-ref", "HEAD", "refs/heads/release-at-a"],
                    })
                    .pipe(
                      Effect.andThen(
                        fs
                          .copyFile(input.env!.GIT_INDEX_FILE!, path.join(gitDir, "index"))
                          .pipe(Effect.orDie),
                      ),
                    ),
                ),
              );
            }
            if (input.operation === "GitVcsDriver.mergeLocalBranch.rollbackRef") {
              rollbackRefCalls += 1;
            }
            if (
              interceptMode === "cas_ref_lock_exit_128" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.updateRef"
            ) {
              return Effect.succeed({
                code: 128,
                exitCode: ChildProcessSpawner.ExitCode(128),
                stdout: "",
                stderr: "fatal: cannot lock ref 'refs/heads/main': Unable to create lock",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (
              interceptMode === "external_index_to_base_with_untracked_leftover_and_timeout" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.readTree"
            ) {
              // R9-P2-6: After read-tree replaces `old-on-b.txt` with `new-on-a.txt` (leaving
              // `conflict.txt` byte-for-byte identical to `commitB`), move external `realIndex` to
              // `commitB` so `diff-files --quiet` exits 0 and ONLY `ls-files --others` catches it!
              const tmpSubsetIndex = path.join(gitDir, "test-r9-subset-index.tmp");
              return realDriver.execute(input).pipe(
                Effect.tap(() =>
                  realDriver
                    .execute({
                      operation: "test.r9.buildSubsetIndex",
                      cwd: repoDir,
                      args: ["read-tree", "--reset", commitB],
                      env: { GIT_INDEX_FILE: tmpSubsetIndex },
                    })
                    .pipe(
                      Effect.andThen(
                        realDriver.execute({
                          operation: "test.r9.refreshSubsetIndex",
                          cwd: repoDir,
                          args: ["update-index", "-q", "--refresh"],
                          env: { GIT_INDEX_FILE: tmpSubsetIndex },
                          allowNonZeroExit: true,
                        }),
                      ),
                      Effect.andThen(
                        fs.copyFile(tmpSubsetIndex, path.join(gitDir, "index")).pipe(Effect.orDie),
                      ),
                      Effect.andThen(
                        fs.remove(tmpSubsetIndex, { force: true }).pipe(Effect.ignore),
                      ),
                    ),
                ),
              );
            }
            if (
              interceptMode === "external_index_to_base_with_untracked_leftover_and_timeout" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.updateRef"
            ) {
              return Effect.fail(
                new GitCommandError({
                  operation: input.operation,
                  command: "git update-ref",
                  cwd: repoDir,
                  detail: "simulated update-ref timeout with unchanged ref",
                }),
              );
            }
            if (
              interceptMode === "external_advance_b_to_a_before_cas" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.updateRef"
            ) {
              // R7-P1-1: External process advances `refs/heads/main` B -> A right before our CAS
              // so our `update-ref main A B` exits non-zero.
              return realDriver
                .execute({
                  operation: "test.r7.externalAdvanceBtoA",
                  cwd: repoDir,
                  args: ["update-ref", "refs/heads/main", input.args[4]!, input.args[5]!],
                })
                .pipe(Effect.andThen(realDriver.execute(input)));
            }
            if (
              interceptMode === "update_ref_timeout_after_external_advance" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.updateRef"
            ) {
              // R7-P1-1: External process advances `refs/heads/main` B -> A and our `update-ref`
              // times out (`casOutcomeUnknown`) -> must NOT roll back external A or claim merged!
              return realDriver
                .execute({
                  operation: "test.r7.externalAdvanceBeforeTimeout",
                  cwd: repoDir,
                  args: ["update-ref", "refs/heads/main", input.args[4]!, input.args[5]!],
                })
                .pipe(
                  Effect.andThen(
                    Effect.fail(
                      new GitCommandError({
                        operation: input.operation,
                        command: "git update-ref",
                        cwd: repoDir,
                        detail: "simulated update-ref timeout",
                      }),
                    ),
                  ),
                );
            }
            if (
              interceptMode === "external_index_to_c_while_tree_at_a" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.readTree"
            ) {
              // R7-P2-1: After read-tree updates working tree to A, simulate an external index
              // change to commit C (`branch-c`) while working tree stays at A!
              const tmpCIndex = path.join(gitDir, "test-r7-c-index.tmp");
              return realDriver.execute(input).pipe(
                Effect.tap(() =>
                  realDriver
                    .execute({
                      operation: "test.r7.buildCIndex",
                      cwd: repoDir,
                      args: ["read-tree", "--reset", "refs/heads/branch-c"],
                      env: { GIT_INDEX_FILE: tmpCIndex },
                    })
                    .pipe(
                      Effect.andThen(
                        fs.copyFile(tmpCIndex, path.join(gitDir, "index")).pipe(Effect.orDie),
                      ),
                      Effect.andThen(fs.remove(tmpCIndex, { force: true }).pipe(Effect.ignore)),
                      Effect.andThen(
                        realDriver.execute({
                          operation: "test.r7.switchHeadToC",
                          cwd: repoDir,
                          args: ["symbolic-ref", "HEAD", "refs/heads/branch-c"],
                        }),
                      ),
                    ),
                ),
              );
            }
            if (
              (interceptMode === "post_update_ref_read_timeout_once" ||
                interceptMode === "post_update_ref_read_timeout_always") &&
              input.operation === "GitVcsDriver.mergeLocalBranch.updateRef"
            ) {
              return realDriver.execute(input).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    sawUpdateRefForTimeoutTest = true;
                  }),
                ),
              );
            }
            if (
              sawUpdateRefForTimeoutTest &&
              input.operation === "GitVcsDriver.resolveLocalCommitOid" &&
              input.args.includes("refs/heads/main^{commit}")
            ) {
              if (
                interceptMode === "post_update_ref_read_timeout_always" ||
                (interceptMode === "post_update_ref_read_timeout_once" &&
                  !failedPostUpdateRefReadOnce)
              ) {
                failedPostUpdateRefReadOnce = true;
                return Effect.fail(
                  new GitCommandError({
                    operation: input.operation,
                    command: "git rev-parse refs/heads/main^{commit}",
                    cwd: repoDir,
                    detail: "simulated post-update-ref rev-parse timeout",
                  }),
                );
              }
            }
            if (
              interceptMode === "verify_merged_error" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.verifyMerged"
            ) {
              return Effect.fail(
                new GitCommandError({
                  operation: input.operation,
                  command: "git merge-base --is-ancestor",
                  cwd: repoDir,
                  detail: "simulated verifyMerged failure",
                }),
              );
            }
            if (
              interceptMode === "read_tree_timeout" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.readTree"
            ) {
              return Effect.fail(
                new GitCommandError({
                  operation: input.operation,
                  command: "git read-tree -u -m",
                  cwd: repoDir,
                  detail: "simulated read-tree timeout",
                }),
              );
            }
            if (
              interceptMode === "switch_to_release_before_read_tree" &&
              input.operation === "GitVcsDriver.mergeLocalBranch.readTree"
            ) {
              // R5-P1-1: Simulate plumbing symref switch to `release@B` right before read-tree runs.
              return realDriver
                .execute({
                  operation: "test.r4.switchReleaseBeforeReadTree",
                  cwd: repoDir,
                  args: ["symbolic-ref", "HEAD", "refs/heads/release"],
                })
                .pipe(Effect.andThen(realDriver.execute(input)));
            }
            if (
              interceptMode === "probe_cli_blocked_during_abort" &&
              input.operation === "GitVcsDriver.abortLocalMerge.abort"
            ) {
              // R5-P1-2: Verify concurrent CLI `git merge --abort` (without GIT_INDEX_FILE) is
              // blocked by `<realGitDir>/index.lock` while T3's isolated abort executes!
              return realDriver
                .execute({
                  operation: "test.r5.cliAbortWhileLocked",
                  cwd: repoDir,
                  args: ["merge", "--abort"],
                  allowNonZeroExit: true,
                })
                .pipe(
                  Effect.tap((probe) =>
                    Effect.sync(() => {
                      cliBlockedDuringAbort = probe.exitCode !== 0;
                    }),
                  ),
                  Effect.andThen(realDriver.execute(input)),
                );
            }
            return realDriver.execute(input);
          },
        });

        const wrongClaimAttempt = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFeatureADir,
          sourceRef: "feature/a",
          targetRef: "main",
          expectedSourceOid: commitA,
          expectedTargetOid: commitB,
          operationId: "op-r2-claim-c",
        });
        assert.equal(wrongClaimAttempt._tag, "blocked");
        if (wrongClaimAttempt._tag === "blocked") {
          assert.equal(wrongClaimAttempt.reason, "operation_in_progress");
        }
        const abortWrongClaim = yield* GitVcsDriver.abortLocalMerge(wrappedDriver, {
          cwd: repoDir,
          operationId: "op-r2-claim-c",
        });
        assert.equal(abortWrongClaim._tag, "blocked");
        if (abortWrongClaim._tag === "blocked") {
          assert.equal(abortWrongClaim.reason, "operation_mismatch");
        }
        yield* runGit(repoDir, ["merge", "--abort"]);

        // P1-A (exit 128): Concurrent CLI merge of SAME commit A -> T3's merge exits 128 ->
        // MUST return blocked("operation_in_progress"), NEVER claim ownership or allow abort!
        interceptMode = "inject_concurrent_same_a";
        const sameAConcurrent = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFeatureADir,
          sourceRef: "feature/a",
          targetRef: "main",
          expectedSourceOid: commitA,
          expectedTargetOid: commitB,
          operationId: "op-r3-same-a-128",
        });
        assert.equal(sameAConcurrent._tag, "blocked");
        if (sameAConcurrent._tag === "blocked") {
          assert.equal(sameAConcurrent.reason, "operation_in_progress");
        }
        const abortSameA128 = yield* GitVcsDriver.abortLocalMerge(wrappedDriver, {
          cwd: repoDir,
          operationId: "op-r3-same-a-128",
        });
        assert.equal(abortSameA128._tag, "blocked");
        if (abortSameA128._tag === "blocked") {
          assert.equal(abortSameA128.reason, "operation_mismatch");
        }
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), true);
        yield* runGit(repoDir, ["merge", "--abort"]);

        // R4-P1-3: CLI aborts T3's conflict and immediately re-merges the EXACT SAME commit A
        // between `git merge` exit 1 and ownership read -> T3 MUST NOT claim ownership or abort!
        interceptMode = "cli_replace_same_a_after_merge";
        const cliReplacedSameA = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFeatureADir,
          sourceRef: "feature/a",
          targetRef: "main",
          expectedSourceOid: commitA,
          expectedTargetOid: commitB,
          operationId: "op-r4-cli-replaced-same-a",
        });
        assert.equal(cliReplacedSameA._tag, "blocked");
        if (cliReplacedSameA._tag === "blocked") {
          assert.equal(cliReplacedSameA.reason, "operation_in_progress");
        }
        const abortCliReplaced = yield* GitVcsDriver.abortLocalMerge(realDriver, {
          cwd: repoDir,
          operationId: "op-r4-cli-replaced-same-a",
        });
        assert.equal(abortCliReplaced._tag, "blocked");
        if (abortCliReplaced._tag === "blocked") {
          assert.equal(abortCliReplaced.reason, "operation_mismatch");
        }
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), true);
        yield* runGit(repoDir, ["merge", "--abort"]);

        // R4-P1-1: Conflict path switches concurrently to `release-ancestor` (pointing at base,
        // an ancestor of commitA) right before `git merge --no-commit --no-ff`: `release-ancestor`
        // MUST stay at baseOid, `main` at commitB, and working tree completely clean!
        yield* runGit(repoDir, ["branch", "release-ancestor", baseOid]);
        interceptMode = "conflict_switch_to_ancestor_release";
        const conflictSwitchedAncestor = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFeatureADir,
          sourceRef: "feature/a",
          targetRef: "main",
          expectedSourceOid: commitA,
          expectedTargetOid: commitB,
          operationId: "op-r4-conflict-switch-ancestor",
        });
        assert.equal(conflictSwitchedAncestor._tag, "blocked");
        if (conflictSwitchedAncestor._tag === "blocked") {
          assert.equal(conflictSwitchedAncestor.reason, "merge_failed");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/release-ancestor"]), baseOid);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), false);
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");
        yield* runGit(repoDir, ["switch", "main"]);

        // R5-P1-2: If `abortUnexpected` exits 128 on the conflict drift path, MUST NOT claim
        // "aborted merge safely" — reports that automatic abort could not complete.
        interceptMode = "conflict_switch_abort_128";
        const failedAbortUnexpected = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFeatureADir,
          sourceRef: "feature/a",
          targetRef: "main",
          expectedSourceOid: commitA,
          expectedTargetOid: commitB,
          operationId: "op-r5-abort-unexpected-128",
        });
        assert.equal(failedAbortUnexpected._tag, "blocked");
        if (failedAbortUnexpected._tag === "blocked") {
          assert.equal(failedAbortUnexpected.reason, "merge_failed");
          assert.equal(failedAbortUnexpected.detail.includes("aborted merge safely"), false);
          assert.equal(
            failedAbortUnexpected.detail.includes("automatic abort could not complete"),
            true,
          );
        }
        yield* runGit(repoDir, ["merge", "--abort"]);
        yield* runGit(repoDir, ["switch", "main"]);

        // R5-P1-2 (real Git index.lock atomic abort + concurrent CLI lock exclusion):
        interceptMode = "none";
        const conflictForLockedAbort = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFeatureADir,
          sourceRef: "feature/a",
          targetRef: "main",
          expectedSourceOid: commitA,
          expectedTargetOid: commitB,
          operationId: "op-r5-atomic-index-lock-abort",
        });
        assert.equal(conflictForLockedAbort._tag, "conflict");
        cliBlockedDuringAbort = false;
        interceptMode = "probe_cli_blocked_during_abort";
        const atomicAborted = yield* GitVcsDriver.abortLocalMerge(wrappedDriver, {
          cwd: repoDir,
          operationId: "op-r5-atomic-index-lock-abort",
        });
        assert.equal(atomicAborted._tag, "aborted");
        assert.equal(cliBlockedDuringAbort, true);
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), false);
        assert.equal(yield* fs.exists(path.join(gitDir, "index.lock")), false);
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");
        // Ensure zero leftover t3-abort-index-*.tmp files remain in gitDir.
        const gitDirEntriesAfterAbort = yield* fs.readDirectory(gitDir);
        assert.equal(
          gitDirEntriesAfterAbort.some((entry) => entry.startsWith("t3-abort-index-")),
          false,
        );
        interceptMode = "none";

        // R4-P1-1 (real Git resolve + commit flow): conflict materialized with `--no-commit --no-ff`
        // + `# t3-merge-op:` nonce resolves and commits cleanly via `git merge --continue` with
        // nonce comment stripped from the final commit message!
        interceptMode = "none";
        const realResolveConflict = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFeatureADir,
          sourceRef: "feature/a",
          targetRef: "main",
          expectedSourceOid: commitA,
          expectedTargetOid: commitB,
          operationId: "op-r4-real-resolve-continue",
        });
        assert.equal(realResolveConflict._tag, "conflict");
        const liveMergeMsg = yield* fs.readFileString(path.join(gitDir, "MERGE_MSG"));
        assert.equal(
          liveMergeMsg.split(/\r?\n/).some((line) => line.startsWith("# t3-merge-op:")),
          true,
        );
        yield* fs.writeFileString(path.join(repoDir, "conflict.txt"), "resolved-cleanly\n");
        yield* runGit(repoDir, ["add", "conflict.txt"]);
        const continueRes = yield* realDriver.execute({
          operation: "test.r4.mergeContinue",
          cwd: repoDir,
          args: ["merge", "--continue"],
          env: {
            GIT_EDITOR: `"${process.execPath}" -e ""`,
            GIT_AUTHOR_NAME: "Test User",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test User",
            GIT_COMMITTER_EMAIL: "test@example.com",
          },
          allowNonZeroExit: true,
        });
        assert.equal(continueRes.exitCode, 0);
        const committedMsg = yield* runGit(repoDir, ["log", "-1", "--pretty=%B"]);
        assert.equal(committedMsg.includes("Merge branch 'feature/a' into main"), true);
        assert.equal(committedMsg.includes("# t3-merge-op:"), false);
        const parents = (yield* runGit(repoDir, ["log", "-1", "--pretty=%P"])).split(/\s+/);
        assert.deepEqual(parents, [commitB, commitA]);
        // Reset main back to commitB for subsequent assertions.
        yield* runGit(repoDir, ["reset", "--hard", commitB]);

        // P1-A (missing stat fields): matchesLiveMergeOperation MUST fail closed when all file
        // identity fields (ino, birthtimeNs, mtimeNs) are null, even when MERGE_MSG hash matches!
        assert.equal(
          GitVcsDriver.matchesLiveMergeOperation(
            {
              version: 2,
              operationId: "op-missing-stat",
              targetTopLevel: "/repo",
              sourceRef: "feature/a",
              targetRef: "main",
              targetHeadOid: commitB,
              sourceOid: commitA,
              targetOid: commitB,
              mergeHead: commitA,
              mergeHeadIno: null,
              mergeHeadBirthtimeNs: null,
              mergeHeadMtimeNs: null,
              mergeMsgSha256: "abc123",
            },
            {
              targetTopLevel: "/repo",
              currentTargetBranch: "main",
              currentHeadOid: commitB,
              fingerprint: {
                mergeHead: commitA,
                ino: null,
                birthtimeNs: null,
                mtimeNs: null,
                mergeMsgSha256: "abc123",
                mergeMsgRaw: null,
              },
            },
          ),
          false,
        );

        // P1-C + NEW-P1-3: Target switches from main@B to release@B right before ref update ->
        // object-DB CAS update-ref NEVER touches `release` AND rolls back `main` -> BOTH stay at B!
        interceptMode = "none";
        yield* runGit(repoDir, ["branch", "release", commitB]);
        yield* runGit(repoDir, [
          "worktree",
          "add",
          "-b",
          "feature/fast",
          wtFastDir,
          "refs/heads/main",
        ]);
        yield* fs.writeFileString(path.join(wtFastDir, "fast.txt"), "fast\n");
        yield* runGit(wtFastDir, ["add", "."]);
        yield* runGit(wtFastDir, gitCommitArgs("fast commit"));
        const fastOid = yield* runGit(wtFastDir, ["rev-parse", "HEAD"]);

        interceptMode = "switch_to_release";
        const switchedResult = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r2-switched-target",
        });
        assert.equal(switchedResult._tag, "blocked");
        if (switchedResult._tag === "blocked") {
          assert.equal(switchedResult.reason, "merge_failed");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/release"]), commitB);
        yield* runGit(repoDir, ["checkout", "refs/heads/main"]);
        yield* runGit(repoDir, ["switch", "main"]);

        // R5-P1-1 (a): Clean merge `verifyMerged` error (non-FF merge commit) runs BEFORE any
        // ref or working tree mutation, leaving `main === commitB` and clean tree at commitB!
        const wtNonFfDir = path.join(baseDir, "wt-non-ff-verify");
        yield* runGit(repoDir, ["worktree", "add", "-b", "feature/non-ff", wtNonFfDir, baseOid]);
        yield* fs.writeFileString(path.join(wtNonFfDir, "non-ff.txt"), "non-ff\n");
        yield* runGit(wtNonFfDir, ["add", "."]);
        yield* runGit(wtNonFfDir, gitCommitArgs("non-ff commit"));
        const nonFfOid = yield* runGit(wtNonFfDir, ["rev-parse", "HEAD"]);
        interceptMode = "verify_merged_error";
        const verifyMergedBlocked = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtNonFfDir,
          sourceRef: "feature/non-ff",
          targetRef: "main",
          expectedSourceOid: nonFfOid,
          expectedTargetOid: commitB,
          operationId: "op-r5-verify-merged-error",
        });
        assert.equal(verifyMergedBlocked._tag, "blocked");
        if (verifyMergedBlocked._tag === "blocked") {
          assert.equal(verifyMergedBlocked.reason, "merge_failed");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* fs.exists(path.join(repoDir, "non-ff.txt")), false);
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");

        // R5-P1-1 (b): Clean path `read-tree` timeout (GitCommandError) MUST release index.lock
        // and leave `refs/heads/main === commitB` and working tree at commitB (never advanced!).
        interceptMode = "read_tree_timeout";
        const readTreeTimeoutExit = yield* Effect.exit(
          GitVcsDriver.mergeLocalBranch(wrappedDriver, {
            cwd: repoDir,
            sourceWorktreePath: wtFastDir,
            sourceRef: "feature/fast",
            targetRef: "main",
            expectedSourceOid: fastOid,
            expectedTargetOid: commitB,
            operationId: "op-r4-read-tree-timeout",
          }),
        );
        assert.equal(readTreeTimeoutExit._tag, "Failure");
        assert.equal(yield* fs.exists(path.join(gitDir, "index.lock")), false);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");
        assert.equal(yield* fs.exists(path.join(repoDir, "fast.txt")), false);

        // R5-P1-1 (c): Clean path concurrent switch to `release@B` right before `read-tree` MUST
        // leave `main === B`, `release === B`, and `tree === B` (clean)!
        interceptMode = "switch_to_release_before_read_tree";
        const switchedBeforeReadTree = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r4-switch-before-read-tree",
        });
        assert.equal(switchedBeforeReadTree._tag, "blocked");
        if (switchedBeforeReadTree._tag === "blocked") {
          assert.equal(switchedBeforeReadTree.reason, "merge_failed");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/release"]), commitB);
        assert.equal(yield* fs.exists(path.join(repoDir, "fast.txt")), false);
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");
        yield* runGit(repoDir, ["switch", "main"]);

        // R6-P1-1: Assert ALL THREE (`HEAD`, `realIndex` via `write-tree`, AND working tree files
        // + `diff-files --quiet`) across all 4 clean-merge scenarios!
        const commitBTreeOid = yield* runGit(repoDir, ["rev-parse", `${commitB}^{tree}`]);
        const fastTreeOid = yield* runGit(repoDir, ["rev-parse", `${fastOid}^{tree}`]);
        const assertDiffFilesClean = () =>
          realDriver
            .execute({
              operation: "test.r6.diffFilesQuiet",
              cwd: repoDir,
              args: ["diff-files", "--quiet"],
              allowNonZeroExit: true,
            })
            .pipe(Effect.map((res) => assert.equal(res.exitCode, 0)));

        // (a) Normal clean merge -> A/A/A (HEAD, realIndex, and working tree all at fastOid).
        interceptMode = "none";
        const normalMerged = yield* GitVcsDriver.mergeLocalBranch(realDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r6-normal-clean-merge",
        });
        assert.equal(normalMerged._tag, "merged");
        assert.equal(yield* runGit(repoDir, ["rev-parse", "HEAD"]), fastOid);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), fastOid);
        assert.equal(yield* runGit(repoDir, ["write-tree"]), fastTreeOid);
        assert.equal(yield* fs.exists(path.join(repoDir, "fast.txt")), true);
        yield* assertDiffFilesClean();
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");
        yield* runGit(repoDir, ["reset", "--hard", commitB]);

        // (b) `commitTempIndex` rename denied -> MUST return blocked("merge_failed") (NEVER
        // "merged") AND roll back cleanly to B/B/B (HEAD, realIndex, and working tree)!
        const denyIndexRenameFs = FileSystem.makeNoop({
          ...fs,
          rename: (oldPath, newPath) =>
            newPath.endsWith(`${path.sep}index`) || newPath.endsWith("/index")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "rename",
                    pathOrDescriptor: newPath,
                  }),
                )
              : fs.rename(oldPath, newPath),
        });
        const indexCommitDenied = yield* GitVcsDriver.mergeLocalBranch(realDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r6-index-rename-denied",
        }).pipe(Effect.provideService(FileSystem.FileSystem, denyIndexRenameFs));
        assert.equal(indexCommitDenied._tag, "blocked");
        if (indexCommitDenied._tag === "blocked") {
          assert.equal(indexCommitDenied.reason, "merge_failed");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "HEAD"]), commitB);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* runGit(repoDir, ["write-tree"]), commitBTreeOid);
        assert.equal(yield* fs.exists(path.join(repoDir, "fast.txt")), false);
        yield* assertDiffFilesClean();
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");

        // (c1) Plumbing `symbolic-ref HEAD refs/heads/release-at-a` after read-tree while
        // `index.lock` held realIndex at B -> MUST reverse working tree back to B so
        // `realIndex === tree === B` (no leftover `fast.txt` mismatch!).
        yield* runGit(repoDir, ["branch", "release-at-a", fastOid]);
        interceptMode = "switch_to_release_at_a_before_update_ref";
        const switchedToReleaseAtA = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r6-switch-release-at-a-plumbing",
        });
        assert.equal(switchedToReleaseAtA._tag, "blocked");
        if (switchedToReleaseAtA._tag === "blocked") {
          assert.equal(switchedToReleaseAtA.reason, "merge_failed");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "HEAD"]), fastOid);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/release-at-a"]), fastOid);
        assert.equal(yield* runGit(repoDir, ["write-tree"]), commitBTreeOid);
        assert.equal(yield* fs.exists(path.join(repoDir, "fast.txt")), false);
        yield* assertDiffFilesClean();
        yield* runGit(repoDir, ["checkout", "--force", "main"]);

        // (c2) Full external checkout moving HEAD + realIndex + tree to `release-at-a@A` ->
        // realIndexTree !== B^{tree} -> MUST NOT reverse working tree (`HEAD=A, realIndex=A, tree=A`).
        interceptMode = "switch_to_release_at_a_with_real_index_moved";
        const switchedToReleaseAtAFull = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r6-switch-release-at-a-full",
        });
        assert.equal(switchedToReleaseAtAFull._tag, "blocked");
        if (switchedToReleaseAtAFull._tag === "blocked") {
          assert.equal(switchedToReleaseAtAFull.reason, "merge_failed");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "HEAD"]), fastOid);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* runGit(repoDir, ["write-tree"]), fastTreeOid);
        assert.equal(yield* fs.exists(path.join(repoDir, "fast.txt")), true);
        yield* assertDiffFilesClean();
        yield* runGit(repoDir, ["checkout", "--force", "main"]);

        // (d1) CAS `update-ref` succeeds, then post-read times out ONCE -> checked CAS rollback
        // MUST roll back `refs/heads/main` and restore working tree cleanly to B/B/B!
        sawUpdateRefForTimeoutTest = false;
        failedPostUpdateRefReadOnce = false;
        interceptMode = "post_update_ref_read_timeout_once";
        const casPostReadTransient = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r6-cas-post-read-timeout-once",
        });
        assert.equal(casPostReadTransient._tag, "blocked");
        if (casPostReadTransient._tag === "blocked") {
          assert.equal(casPostReadTransient.reason, "merge_failed");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "HEAD"]), commitB);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* runGit(repoDir, ["write-tree"]), commitBTreeOid);
        assert.equal(yield* fs.exists(path.join(repoDir, "fast.txt")), false);
        yield* assertDiffFilesClean();
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");

        // (d2) CAS `update-ref` succeeds, post-read AND rollback read fail persistently -> MUST
        // report unverified failure and NEVER falsely claim `"working tree was restored"`!
        sawUpdateRefForTimeoutTest = false;
        failedPostUpdateRefReadOnce = false;
        interceptMode = "post_update_ref_read_timeout_always";
        const casPostReadPersistent = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r6-cas-post-read-timeout-always",
        });
        assert.equal(casPostReadPersistent._tag, "blocked");
        if (casPostReadPersistent._tag === "blocked") {
          assert.equal(casPostReadPersistent.reason, "merge_failed");
          assert.equal(casPostReadPersistent.detail.includes("working tree was restored"), false);
          assert.equal(
            casPostReadPersistent.detail.includes(
              "could not be verified cleanly; inspect checkout state",
            ),
            true,
          );
        }
        interceptMode = "none";
        yield* runGit(repoDir, ["reset", "--hard", commitB]);
        yield* fs.remove(path.join(repoDir, "fast.txt"), { force: true });

        // R7-P1-1 (1): External process advances `main` B -> A right before our CAS (ours exits
        // non-zero) + temp index commit denied -> MUST return `target_oid_drift`, leave external
        // `main === A` untouched, and reverse our read-tree so `realIndex === tree === B`!
        interceptMode = "external_advance_b_to_a_before_cas";
        const externalAdvanceRes = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r7-external-advance-b-to-a",
        }).pipe(Effect.provideService(FileSystem.FileSystem, denyIndexRenameFs));
        assert.equal(externalAdvanceRes._tag, "blocked");
        if (externalAdvanceRes._tag === "blocked") {
          assert.equal(externalAdvanceRes.reason, "target_oid_drift");
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), fastOid);
        assert.equal(yield* runGit(repoDir, ["write-tree"]), commitBTreeOid);
        assert.equal(yield* fs.exists(path.join(repoDir, "fast.txt")), false);
        yield* assertDiffFilesClean();
        yield* runGit(repoDir, ["reset", "--hard", commitB]);

        // R7-P1-1 (2): `update-ref` times out (`casOutcomeUnknown`) after external B -> A ->
        // MUST NOT roll back `main` or claim merged; reports uncertain branch state!
        interceptMode = "update_ref_timeout_after_external_advance";
        const casUnknownRes = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r7-cas-unknown-timeout",
        });
        assert.equal(casUnknownRes._tag, "blocked");
        if (casUnknownRes._tag === "blocked") {
          assert.equal(casUnknownRes.reason, "merge_failed");
          assert.equal(
            casUnknownRes.detail.includes("uncertain branch state; inspect checkout state"),
            true,
          );
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), fastOid);
        interceptMode = "none";
        yield* runGit(repoDir, ["reset", "--hard", commitB]);
        yield* fs.remove(path.join(repoDir, "fast.txt"), { force: true });

        // R7-P2-1: External `realIndex` moves to `branch-c` (commit C) while working tree stays
        // at A -> `restoreWorktreeMatchingRealIndex()` checks `verifyWorktreeMatchesRealIndex()`
        // and returns `false` -> response uses unverified-recovery message (never claims restored)!
        yield* runGit(repoDir, ["branch", "branch-c", commitC]);
        const commitCTreeOid = yield* runGit(repoDir, ["rev-parse", `${commitC}^{tree}`]);
        interceptMode = "external_index_to_c_while_tree_at_a";
        const externalIndexMismatchRes = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r7-external-index-c-tree-a",
        });
        assert.equal(externalIndexMismatchRes._tag, "blocked");
        if (externalIndexMismatchRes._tag === "blocked") {
          assert.equal(externalIndexMismatchRes.reason, "merge_failed");
          assert.equal(
            externalIndexMismatchRes.detail.includes("working tree was restored"),
            false,
          );
          assert.equal(
            externalIndexMismatchRes.detail.includes(
              "could not be verified cleanly; inspect checkout state",
            ),
            true,
          );
        }
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* runGit(repoDir, ["write-tree"]), commitCTreeOid);
        interceptMode = "none";
        yield* runGit(repoDir, ["checkout", "--force", "main"]);
        yield* fs.remove(path.join(repoDir, "fast.txt"), { force: true });

        // R9-P2-6 (true-positive R8-P2-4 fixture): `targetB2` has `conflict.txt` + `old-on-b.txt`,
        // `candA` has identical `conflict.txt` + `new-on-a.txt` (deletes `old-on-b.txt`), and
        // external index `commitB` has ONLY `conflict.txt` -> `diff-files --quiet` exits 0 while
        // `ls-files --others` detects leftover untracked `new-on-a.txt`!
        yield* fs.writeFileString(path.join(repoDir, "old-on-b.txt"), "old\n");
        yield* runGit(repoDir, ["add", "old-on-b.txt"]);
        yield* runGit(repoDir, gitCommitArgs("target B2 with old-on-b"));
        const targetB2Oid = yield* runGit(repoDir, ["rev-parse", "HEAD"]);
        const wtR9UntrackedDir = path.join(baseDir, "wt-r9-untracked");
        yield* runGit(repoDir, [
          "worktree",
          "add",
          "-b",
          "feature/r9-untracked",
          wtR9UntrackedDir,
          targetB2Oid,
        ]);
        yield* fs.remove(path.join(wtR9UntrackedDir, "old-on-b.txt"), { force: true });
        yield* fs.writeFileString(path.join(wtR9UntrackedDir, "new-on-a.txt"), "new\n");
        yield* runGit(wtR9UntrackedDir, ["add", "-A"]);
        yield* runGit(wtR9UntrackedDir, gitCommitArgs("candA adds new-on-a"));
        const candAOid = yield* runGit(wtR9UntrackedDir, ["rev-parse", "HEAD"]);

        interceptMode = "external_index_to_base_with_untracked_leftover_and_timeout";
        const untrackedLeftoverRes = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtR9UntrackedDir,
          sourceRef: "feature/r9-untracked",
          targetRef: "main",
          expectedSourceOid: candAOid,
          expectedTargetOid: targetB2Oid,
          operationId: "op-r9-untracked-leftover-timeout",
        });
        assert.equal(untrackedLeftoverRes._tag, "blocked");
        if (untrackedLeftoverRes._tag === "blocked") {
          assert.equal(untrackedLeftoverRes.reason, "merge_failed");
          assert.equal(untrackedLeftoverRes.detail.includes("working tree was restored"), false);
          assert.equal(
            untrackedLeftoverRes.detail.includes("uncertain branch state; inspect checkout state"),
            true,
          );
        }
        // Explicitly prove tracked files match external index byte-for-byte (`diff-files` exit 0)
        // and ONLY `ls-files --others` (`new-on-a.txt`) forced the unverified-recovery verdict!
        const r9DiffFilesProbe = yield* realDriver.execute({
          operation: "test.r9.assertDiffFilesZero",
          cwd: repoDir,
          args: ["diff-files", "--quiet"],
          env: { GIT_INDEX_FILE: path.join(gitDir, "index"), GIT_OPTIONAL_LOCKS: "0" },
          allowNonZeroExit: true,
        });
        assert.equal(r9DiffFilesProbe.exitCode, 0);
        const r9OthersProbe = yield* realDriver.execute({
          operation: "test.r9.assertUntrackedNewFile",
          cwd: repoDir,
          args: ["ls-files", "--others", "--exclude-standard", "-z"],
          env: { GIT_INDEX_FILE: path.join(gitDir, "index"), GIT_OPTIONAL_LOCKS: "0" },
          allowNonZeroExit: true,
        });
        assert.equal(r9OthersProbe.exitCode, 0);
        assert.equal(r9OthersProbe.stdout.includes("new-on-a.txt"), true);

        interceptMode = "none";
        yield* runGit(repoDir, ["reset", "--hard", commitB]);
        yield* fs.remove(path.join(repoDir, "new-on-a.txt"), { force: true });
        yield* runGit(repoDir, ["worktree", "remove", "--force", wtR9UntrackedDir]);

        // R8-P2-6: CAS `update-ref` exits 128 due to ref-lock contention while `liveTargetOid`
        // stays at `targetOid` (B) -> returns `blocked("merge_failed")` (not `target_oid_drift`),
        // never calls `rollbackRef`, and restores working tree cleanly to B/B/B.
        rollbackRefCalls = 0;
        interceptMode = "cas_ref_lock_exit_128";
        const casLockFailRes = yield* GitVcsDriver.mergeLocalBranch(wrappedDriver, {
          cwd: repoDir,
          sourceWorktreePath: wtFastDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r8-cas-lock-128",
        });
        assert.equal(casLockFailRes._tag, "blocked");
        if (casLockFailRes._tag === "blocked") {
          assert.equal(casLockFailRes.reason, "merge_failed");
        }
        assert.equal(rollbackRefCalls, 0);
        assert.equal(yield* runGit(repoDir, ["rev-parse", "refs/heads/main"]), commitB);
        assert.equal(yield* runGit(repoDir, ["write-tree"]), commitBTreeOid);
        assert.equal(yield* fs.exists(path.join(repoDir, "fast.txt")), false);
        yield* assertDiffFilesClean();
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");
        interceptMode = "none";

        // R6-P2-2: Transiently unreadable MERGE_HEAD (both readFileString error and lstat error)
        // MUST preserve `t3-merge-operation.json` ownership and fail closed in BOTH abort and
        // merge; once the transient error clears, the subsequent abort succeeds!
        const transientConflict = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceWorktreePath: wtFeatureADir,
          sourceRef: "feature/a",
          targetRef: "main",
          expectedSourceOid: commitA,
          expectedTargetOid: commitB,
          operationId: "op-r6-transient-merge-head",
        });
        assert.equal(transientConflict._tag, "conflict");
        const ownershipFilePath = path.join(gitDir, "t3-merge-operation.json");
        assert.equal(yield* fs.exists(ownershipFilePath), true);

        const transientReadFailFs = FileSystem.makeNoop({
          ...fs,
          readFileString: (targetPath) =>
            targetPath.endsWith(`${path.sep}MERGE_HEAD`) || targetPath.endsWith("/MERGE_HEAD")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "readFileString",
                    pathOrDescriptor: targetPath,
                  }),
                )
              : fs.readFileString(targetPath),
        });
        const transientLstatFailFs = FileSystem.makeNoop({
          ...fs,
          lstat: (targetPath) =>
            targetPath.endsWith(`${path.sep}MERGE_HEAD`) || targetPath.endsWith("/MERGE_HEAD")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "lstat",
                    pathOrDescriptor: targetPath,
                  }),
                )
              : fs.lstat(targetPath),
        });
        for (const flakyFs of [transientReadFailFs, transientLstatFailFs]) {
          const abortWhileUnreadable = yield* GitVcsDriver.abortLocalMerge(realDriver, {
            cwd: repoDir,
            operationId: "op-r6-transient-merge-head",
          }).pipe(Effect.provideService(FileSystem.FileSystem, flakyFs));
          assert.equal(abortWhileUnreadable._tag, "blocked");
          if (abortWhileUnreadable._tag === "blocked") {
            assert.equal(abortWhileUnreadable.reason, "abort_failed");
          }
          assert.equal(yield* fs.exists(ownershipFilePath), true);

          const mergeWhileUnreadable = yield* GitVcsDriver.mergeLocalBranch(realDriver, {
            cwd: repoDir,
            sourceWorktreePath: wtFeatureADir,
            sourceRef: "feature/a",
            targetRef: "main",
            expectedSourceOid: commitA,
            expectedTargetOid: commitB,
            operationId: "op-r6-transient-merge-head",
          }).pipe(Effect.provideService(FileSystem.FileSystem, flakyFs));
          assert.equal(mergeWhileUnreadable._tag, "blocked");
          if (mergeWhileUnreadable._tag === "blocked") {
            assert.equal(mergeWhileUnreadable.reason, "operation_in_progress");
          }
          assert.equal(yield* fs.exists(ownershipFilePath), true);
        }

        // Transient error clears -> abort with the preserved ownership succeeds cleanly!
        const recoveredAbort = yield* GitVcsDriver.abortLocalMerge(realDriver, {
          cwd: repoDir,
          operationId: "op-r6-transient-merge-head",
        });
        assert.equal(recoveredAbort._tag, "aborted");
        assert.equal(yield* fs.exists(path.join(gitDir, "MERGE_HEAD")), false);
        assert.equal(yield* fs.exists(ownershipFilePath), false);
        assert.equal(yield* runGit(repoDir, ["status", "--porcelain"]), "");

        // P1-D (a): Detached worktree with unreadable/empty rebase-merge/head-name fails closed.
        yield* runGit(repoDir, ["worktree", "add", "--detach", wtDetachedDir, commitB]);
        const wtDetachedGitDir = yield* runGit(wtDetachedDir, [
          "rev-parse",
          "--path-format=absolute",
          "--git-dir",
        ]);
        yield* fs.makeDirectory(path.join(wtDetachedGitDir, "rebase-merge"), { recursive: true });
        yield* fs.writeFileString(path.join(wtDetachedGitDir, "rebase-merge", "head-name"), "");
        const unreadableRebaseBlocked = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r2-unreadable-rebase",
        });
        assert.equal(unreadableRebaseBlocked._tag, "blocked");
        if (unreadableRebaseBlocked._tag === "blocked") {
          assert.equal(unreadableRebaseBlocked.reason, "operation_in_progress");
        }
        yield* fs.remove(path.join(wtDetachedGitDir, "rebase-merge"), { recursive: true });

        // P1-D (b): sequencer-only state in detached worktree AND in target checkout BOTH fail closed.
        yield* fs.makeDirectory(path.join(wtDetachedGitDir, "sequencer"), { recursive: true });
        yield* fs.writeFileString(
          path.join(wtDetachedGitDir, "sequencer", "todo"),
          "pick deadbeef\n",
        );
        const detachedSequencerBlocked = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r2-wt-sequencer",
        });
        assert.equal(detachedSequencerBlocked._tag, "blocked");
        if (detachedSequencerBlocked._tag === "blocked") {
          assert.equal(detachedSequencerBlocked.reason, "operation_in_progress");
        }
        yield* fs.remove(path.join(wtDetachedGitDir, "sequencer"), { recursive: true });

        yield* fs.makeDirectory(path.join(gitDir, "sequencer"), { recursive: true });
        yield* fs.writeFileString(path.join(gitDir, "sequencer", "todo"), "pick deadbeef\n");
        const targetSequencerBlocked = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceRef: "feature/fast",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r2-target-sequencer",
        });
        assert.equal(targetSequencerBlocked._tag, "blocked");
        if (targetSequencerBlocked._tag === "blocked") {
          assert.equal(targetSequencerBlocked.reason, "operation_in_progress");
        }
        yield* fs.remove(path.join(gitDir, "sequencer"), { recursive: true });

        // P1-F: Detached HEAD commit NOT contained in any local branch blocks cleanup AND reports
        // headDetachedUnreferenced: true; once a local branch contains it, verification succeeds.
        yield* fs.writeFileString(path.join(wtDetachedDir, "orphan.txt"), "unreferenced\n");
        yield* runGit(wtDetachedDir, ["add", "."]);
        yield* runGit(wtDetachedDir, gitCommitArgs("orphan detached commit"));
        const orphanOid = yield* runGit(wtDetachedDir, ["rev-parse", "HEAD"]);

        const orphanInspection = yield* workflow.inspectImplementationWorktree({
          worktreePath: wtDetachedDir,
          expectedCommonGitDir: snapshotWithTag.commonGitDir!,
        });
        assert.equal(orphanInspection.headDetachedUnreferenced, true);

        const orphanVerify = yield* workflow.verifyCleanLinkedWorktreeForRemoval({
          cwd: repoDir,
          path: wtDetachedDir,
        });
        assert.equal(orphanVerify.ok, false);

        // Create a local branch pointing at orphanOid -> no longer unreferenced, cleanup allowed.
        yield* runGit(repoDir, ["branch", "saved-orphan", orphanOid]);
        const savedVerify = yield* workflow.verifyCleanLinkedWorktreeForRemoval({
          cwd: repoDir,
          path: wtDetachedDir,
        });
        assert.equal(savedVerify.ok, true);

        // P1-D (permission/I/O error on lstat probes): fail closed as operation_in_progress, never idle!
        for (const blockedSuffix of ["sequencer", "REBASE_HEAD"] as const) {
          const permFs = FileSystem.makeNoop({
            ...fs,
            lstat: (targetPath) =>
              targetPath.endsWith(`${path.sep}${blockedSuffix}`) ||
              targetPath.endsWith(`/${blockedSuffix}`)
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "PermissionDenied",
                      module: "FileSystem",
                      method: "lstat",
                      pathOrDescriptor: targetPath,
                    }),
                  )
                : fs.lstat(targetPath),
          });
          const permBlocked = yield* GitVcsDriver.mergeLocalBranch(realDriver, {
            cwd: repoDir,
            sourceWorktreePath: wtFastDir,
            sourceRef: "feature/fast",
            targetRef: "main",
            expectedSourceOid: fastOid,
            expectedTargetOid: commitB,
            operationId: `op-r3-perm-${blockedSuffix}`,
          }).pipe(Effect.provideService(FileSystem.FileSystem, permFs));
          assert.equal(permBlocked._tag, "blocked");
          if (permBlocked._tag === "blocked") {
            assert.equal(permBlocked.reason, "operation_in_progress");
          }
        }

        // P2-F & R4-P2-5: A literal local branch named `refs/heads/main` (at
        // `refs/heads/refs/heads/main`) is NOT double-stripped into `main`, merges cleanly, AND
        // idempotent retry returns cached `merged` (NOT `target_oid_drift`)!
        yield* runGit(repoDir, ["update-ref", "refs/heads/refs/heads/main", fastOid]);
        const literalRefMerged = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceRef: "refs/heads/main",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r3-literal-refs-heads-main",
        });
        assert.equal(literalRefMerged._tag, "merged");
        if (literalRefMerged._tag === "merged") {
          assert.equal(literalRefMerged.sourceRef, "refs/heads/main");
          assert.equal(literalRefMerged.newTargetOid, fastOid);
        }
        const literalRefRetry = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceRef: "refs/heads/main",
          targetRef: "main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r3-literal-refs-heads-main",
        });
        assert.equal(literalRefRetry._tag, "merged");
        if (literalRefRetry._tag === "merged") {
          assert.equal(literalRefRetry.sourceRef, "refs/heads/main");
          assert.equal(literalRefRetry.newTargetOid, fastOid);
        }
        const literalRefQualifiedRetry = yield* workflow.mergeBranch({
          cwd: repoDir,
          sourceRef: "refs/heads/refs/heads/main",
          targetRef: "refs/heads/main",
          expectedSourceOid: fastOid,
          expectedTargetOid: commitB,
          operationId: "op-r3-literal-refs-heads-main",
        });
        assert.equal(literalRefQualifiedRetry._tag, "merged");

        // R4-P2-6 & R5-P2-2: Unreadable OR corrupt MERGE_HEAD in BOTH repo snapshot and worktree
        // inspection MUST fail closed (`mergeInProgress: true`, `activeMergeOperation: null`).
        const unreadableMergeHeadFs = FileSystem.makeNoop({
          ...fs,
          lstat: (targetPath) =>
            targetPath.endsWith(`${path.sep}MERGE_HEAD`) || targetPath.endsWith("/MERGE_HEAD")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "lstat",
                    pathOrDescriptor: targetPath,
                  }),
                )
              : fs.lstat(targetPath),
        });
        const unreadableSnapshot = yield* GitVcsDriver.inspectImplementationRepoSnapshot(
          realDriver,
          repoDir,
        ).pipe(Effect.provideService(FileSystem.FileSystem, unreadableMergeHeadFs));
        assert.equal(unreadableSnapshot.isRepo, true);
        assert.equal(unreadableSnapshot.targetMergeInProgress, true);
        assert.isNull(unreadableSnapshot.activeMergeOperation);

        // Corrupt MERGE_HEAD (present on lstat, invalid OID content) in repo AND linked worktree:
        yield* fs.writeFileString(path.join(gitDir, "MERGE_HEAD"), "not-a-valid-commit-oid\n");
        const corruptRepoSnap = yield* workflow.inspectImplementationRepoSnapshot(repoDir);
        assert.equal(corruptRepoSnap.targetMergeInProgress, true);
        assert.isNull(corruptRepoSnap.activeMergeOperation);
        yield* fs.remove(path.join(gitDir, "MERGE_HEAD"));

        const wtFastGitDir = yield* runGit(wtFastDir, [
          "rev-parse",
          "--path-format=absolute",
          "--git-dir",
        ]);
        yield* fs.writeFileString(path.join(wtFastGitDir, "MERGE_HEAD"), "corrupt-oid\n");
        const corruptWtInsp = yield* workflow.inspectImplementationWorktree({
          worktreePath: wtFastDir,
          expectedCommonGitDir: snapshotWithTag.commonGitDir!,
        });
        assert.equal(corruptWtInsp.mergeInProgress, true);
        yield* fs.remove(path.join(wtFastGitDir, "MERGE_HEAD"));

        // Present on lstat + readFileString PermissionDenied on MERGE_HEAD:
        yield* fs.writeFileString(path.join(gitDir, "MERGE_HEAD"), `${commitA}\n`);
        const readBlockedFs = FileSystem.makeNoop({
          ...fs,
          readFileString: (targetPath) =>
            targetPath.endsWith(`${path.sep}MERGE_HEAD`) || targetPath.endsWith("/MERGE_HEAD")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "readFileString",
                    pathOrDescriptor: targetPath,
                  }),
                )
              : fs.readFileString(targetPath),
        });
        const readBlockedSnap = yield* GitVcsDriver.inspectImplementationRepoSnapshot(
          realDriver,
          repoDir,
        ).pipe(Effect.provideService(FileSystem.FileSystem, readBlockedFs));
        assert.equal(readBlockedSnap.targetMergeInProgress, true);
        assert.isNull(readBlockedSnap.activeMergeOperation);
        yield* fs.remove(path.join(gitDir, "MERGE_HEAD"));

        // R5-P2-1: `ls-files --stage -z` with >1MB stdout (40k+ file repo) MUST pass
        // verifyCleanLinkedWorktreeForRemoval with 64MB maxOutputBytes cap!
        let observedLsFilesMaxBytes: number | undefined;
        const largeIndexStdout =
          "100644 deadbeef00000000000000000000000000000000 0\tfile-entry.ts\0".repeat(22_000);
        assert.isAbove(largeIndexStdout.length, 1_024 * 1_024);
        const largeIndexDriver = GitVcsDriver.GitVcsDriver.of({
          ...realDriver,
          execute: (input) => {
            if (input.operation === "GitVcsDriver.verifyCleanLinkedWorktreeForRemoval.lsFiles") {
              observedLsFilesMaxBytes = input.maxOutputBytes;
              return Effect.succeed({
                code: 0,
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: largeIndexStdout,
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            return realDriver.execute(input);
          },
        });
        const largeIndexVerify = yield* GitVcsDriver.verifyCleanLinkedWorktreeForRemoval(
          largeIndexDriver,
          { cwd: repoDir, path: wtFastDir },
        );
        assert.equal(observedLsFilesMaxBytes, 64 * 1024 * 1024);
        assert.equal(largeIndexVerify.ok, true);
      }).pipe(Effect.scoped, Effect.provide(makeGitWorkflowTestLayer())),
  );

  // Status polls on a WSL drive mount relax the stat check while the index refresh runs.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "shows a WSL drive checkout's hidden edit once a slow refresh finishes, and never pulls over it",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const remote = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-wsl-remote-" });
        const mountPoint = yield* fileSystem.realPath(
          yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-wsl-drive-" }),
        );
        // The first refresh is held until released; any later one counts as slow and never ends.
        const refreshHeld = yield* Deferred.make<void>();
        const releaseRefresh = yield* Deferred.make<void>();
        const laterRefreshStarted = yield* Deferred.make<void>();
        const testDone = yield* Deferred.make<void>();
        let refreshes = 0;
        let released = false;
        const holdRefreshes = Layer.effect(
          ChildProcessSpawner.ChildProcessSpawner,
          Effect.map(ChildProcessSpawner.ChildProcessSpawner, (delegate) =>
            ChildProcessSpawner.make((command) =>
              Effect.map(delegate.spawn(command), (handle) => {
                if (!ChildProcess.isStandardCommand(command) || !command.args.includes("--refresh"))
                  return handle;
                const hold =
                  ++refreshes === 1
                    ? Deferred.succeed(refreshHeld, undefined).pipe(
                        Effect.andThen(Deferred.await(releaseRefresh)),
                      )
                    : released
                      ? Deferred.succeed(laterRefreshStarted, undefined).pipe(
                          Effect.andThen(Deferred.await(testDone)),
                        )
                      : Effect.void;
                return ChildProcessSpawner.makeHandle({
                  ...handle,
                  exitCode: hold.pipe(Effect.andThen(handle.exitCode)),
                });
              }),
            ),
          ),
        );
        const onWslDrive = Layer.mergeAll(
          holdRefreshes,
          Layer.succeed(HostProcess.Platform, "linux"),
          Layer.effect(
            FileSystem.FileSystem,
            Effect.map(FileSystem.FileSystem, (delegate) => ({
              ...delegate,
              readFileString: (path: string, encoding?: string) =>
                path === "/proc/self/mountinfo"
                  ? Effect.succeed(
                      [
                        "1 0 8:32 / / rw,relatime - ext4 /dev/sdc rw",
                        `2 1 0:52 / ${mountPoint} rw - 9p C:\\134 rw,aname=drvfs;path=C:\\`,
                      ].join("\n"),
                    )
                  : delegate.readFileString(path, encoding),
            })),
          ),
        ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

        yield* Effect.gen(function* () {
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const workflow = yield* GitWorkflowService.GitWorkflowService;
          const path = yield* Path.Path;
          const git = (cwd: string, args: ReadonlyArray<string>) =>
            driver
              .execute({
                operation: "test.setupRepo",
                cwd,
                args: ["-c", "user.email=t@t", "-c", "user.name=t", ...args],
              })
              .pipe(Effect.map((result) => result.stdout.trim()));
          const cwd = path.join(mountPoint, "repo");
          const assetPath = path.join(cwd, "asset.txt");
          yield* git(remote, ["init", "--bare", "-b", "main"]);
          yield* git(mountPoint, ["init", "-b", "main", "repo"]);
          // The host's own Git config may already relax the stat check; pin Git's default.
          yield* git(cwd, ["config", "core.checkStat", "default"]);
          yield* git(cwd, ["config", "core.trustctime", "true"]);
          yield* fileSystem.writeFileString(assetPath, "original\n");
          // An mtime older than the index keeps Git's racy-entry check from reading the file anyway.
          yield* fileSystem.utimes(assetPath, 1, 1);
          yield* git(cwd, ["add", "."]);
          yield* git(cwd, ["commit", "-m", "asset"]);
          yield* git(cwd, ["remote", "add", "origin", remote]);
          yield* git(cwd, ["commit", "--allow-empty", "-m", "upstream"]);
          yield* git(cwd, ["push", "-u", "origin", "main"]);
          yield* git(cwd, ["reset", "--keep", "HEAD~1"]);
          const head = yield* git(cwd, ["rev-parse", "HEAD"]);
          // Same size and mtime, new inode and contents.
          yield* fileSystem.writeFileString(`${assetPath}.copy`, "modified\n");
          yield* fileSystem.utimes(`${assetPath}.copy`, 1, 1);
          yield* fileSystem.rename(`${assetPath}.copy`, assetPath);

          const poll = yield* driver
            .statusDetailsLocal(cwd, { includeNumstat: false })
            .pipe(Effect.forkChild);
          yield* Deferred.await(refreshHeld);
          yield* TestClock.adjust("3 seconds");
          assert.isFalse((yield* Fiber.join(poll)).hasWorkingTreeChanges);

          assert.equal(yield* workflow.autoPullDefaultBranch(cwd, "main"), "working-tree-changes");
          assert.equal(yield* git(cwd, ["rev-parse", "HEAD"]), head);

          // The refresh leaves the dirty entry stale, so the index stays byte for byte the same.
          released = true;
          yield* Deferred.succeed(releaseRefresh, undefined);
          for (const _ of [1, 2]) {
            const status = yield* Effect.raceFirst(
              driver.statusDetailsLocal(cwd),
              Deferred.await(laterRefreshStarted).pipe(
                Effect.andThen(Effect.die("a poll waited on another timed index refresh")),
              ),
            );
            assert.deepStrictEqual(status.workingTree.files, [
              { path: "asset.txt", insertions: 1, deletions: 1 },
            ]);
          }
        }).pipe(
          Effect.ensuring(
            Deferred.succeed(releaseRefresh, undefined).pipe(
              Effect.andThen(Deferred.succeed(testDone, undefined)),
            ),
          ),
          Effect.provide(layerGitWorkflow(onWslDrive)),
        );
      }).pipe(Effect.scoped),
  );
});

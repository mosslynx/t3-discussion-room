import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { AssetCreateUrlResult, AttachmentCreateUploadUrlResult } from "./assets.ts";
import { AuthOrchestrationOperateScope, AuthSourceControlWriteScope } from "./auth.ts";
import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { VCS_IMPLEMENTATION_STATUS_MAX_BATCH, VcsMergeBranchResult } from "./git.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

describe("WebSocket RPC contracts", () => {
  it("only accepts asset and upload URLs on their own server routes", () => {
    const decodeAsset = Schema.decodeUnknownExit(AssetCreateUrlResult);
    const decodeUpload = Schema.decodeUnknownExit(AttachmentCreateUploadUrlResult);
    const expiresAt = 10_000;

    expect(
      Exit.isSuccess(
        decodeAsset({ relativeUrl: "/api/assets/token.sig/my%20file.png", expiresAt }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decodeUpload({
          relativeUrl: "/api/attachments/upload/token.sig",
          expiresAt,
          attachmentId: "attachment",
        }),
      ),
    ).toBe(true);

    for (const relativeUrl of [
      "data:text/plain,hello",
      "file:///tmp/document",
      "https://other.example/document",
      "//other.example/document",
      "/api/assets/token/../../../other",
    ]) {
      expect(Exit.isFailure(decodeAsset({ relativeUrl, expiresAt }))).toBe(true);
      expect(
        Exit.isFailure(decodeUpload({ relativeUrl, expiresAt, attachmentId: "attachment" })),
      ).toBe(true);
    }
  });

  it("rejects server-internal commands sent to dispatchCommand", () => {
    const dispatchCommand = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
    if (dispatchCommand === undefined) throw new Error("dispatchCommand is not registered");
    const decode = Schema.decodeUnknownExit(dispatchCommand.payloadSchema);

    expect(
      Exit.isFailure(
        decode({
          type: "checkpoint.rollback.fail",
          commandId: "forged-rollback-failure",
          threadId: "thread-1",
          requestId: "rollback-1",
          message: "Forged failure.",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decode({
          type: "checkpoint.rollback",
          commandId: "rollback-1",
          threadId: "thread-1",
          scopeId: "scope-1",
          checkpointId: "checkpoint-1",
        }),
      ),
    ).toBe(true);
  });

  it("lets the server pick a new worktree's folder", () => {
    const createWorktree = WsRpcGroup.requests.get(WS_METHODS.vcsCreateWorktree);
    if (createWorktree === undefined) throw new Error("vcs.createWorktree is not registered");
    const decode = Schema.decodeUnknownExit(createWorktree.payloadSchema);
    const request = { cwd: "/repo", refName: "main", newRefName: "feature/x" };

    expect(Exit.isSuccess(decode({ ...request, path: null }))).toBe(true);
    expect(Exit.isFailure(decode({ ...request, path: "/repo/.git/hooks" }))).toBe(true);
  });

  it("guards local branch merge/abort with source-control write scope and bounds implementation status batches", () => {
    expect(clientRpcRequiredScopes(WS_METHODS.vcsMergeBranch, undefined)).toEqual([
      AuthSourceControlWriteScope,
    ]);
    expect(clientRpcRequiredScopes(WS_METHODS.vcsAbortMerge, undefined)).toEqual([
      AuthSourceControlWriteScope,
    ]);
    expect(clientRpcRequiredScopes(WS_METHODS.vcsGetImplementationStatuses, undefined)).toEqual([]);

    const batchRpc = WsRpcGroup.requests.get(WS_METHODS.vcsGetImplementationStatuses);
    if (batchRpc === undefined) {
      throw new Error("vcs.getImplementationStatuses is not registered");
    }
    const decodeBatch = Schema.decodeUnknownExit(batchRpc.payloadSchema);
    expect(Exit.isFailure(decodeBatch({ items: [] }))).toBe(true);
    expect(
      Exit.isSuccess(
        decodeBatch({
          items: Array.from({ length: VCS_IMPLEMENTATION_STATUS_MAX_BATCH }, (_, index) => ({
            id: `thread-${index}`,
            projectCwd: "/repo",
          })),
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(
        decodeBatch({
          items: Array.from({ length: VCS_IMPLEMENTATION_STATUS_MAX_BATCH + 1 }, (_, index) => ({
            id: `thread-${index}`,
            projectCwd: "/repo",
          })),
        }),
      ),
    ).toBe(true);

    // P1-2: detaching an idle thread during worktree cleanup requires orchestration operate scope too.
    expect(
      clientRpcRequiredScopes(WS_METHODS.vcsRemoveWorktree, {
        cwd: "/repo",
        path: "/repo-wt",
      }),
    ).toEqual([AuthSourceControlWriteScope]);
    expect(
      clientRpcRequiredScopes(WS_METHODS.vcsRemoveWorktree, {
        cwd: "/repo",
        path: "/repo-wt",
        detachIdleThreadId: "thread-1",
      }),
    ).toEqual([AuthSourceControlWriteScope, AuthOrchestrationOperateScope]);

    // P2-8: conflict variant supports unknown total count + truncation/error markers.
    const decodeMergeResult = Schema.decodeUnknownExit(VcsMergeBranchResult);
    expect(
      Exit.isSuccess(
        decodeMergeResult({
          _tag: "conflict",
          operationId: "op-1",
          sourceRef: "feature/x",
          targetRef: "main",
          sourceOid: "a".repeat(40),
          targetOid: "b".repeat(40),
          targetCheckoutPath: "/repo",
          conflictedPaths: ["src/a.ts"],
          totalConflictedCount: null,
          conflictedPathsTruncated: true,
          conflictedPathsError: "Conflicted file list was truncated.",
        }),
      ),
    ).toBe(true);
  });
});

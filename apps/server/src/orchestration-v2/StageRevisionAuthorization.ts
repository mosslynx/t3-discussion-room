import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type * as DateTime from "effect/DateTime";
import { REUSABLE_DEV_SESSION_PREFIX, resolveReusableDevAuth } from "../auth/ReusableDevAuth.ts";
import type { ServerConfig } from "../config.ts";
import type { AuthSessionRecord } from "../persistence/AuthSessions.ts";

export const STAGE_REVISION_RUN_AUTH_PREFIX = "discussion-stage-revision-run-auth:";

export function isUnattendedStageRevisionRun(
  run: Pick<OrchestrationV2Run, "expectedRuntimeMode" | "expectedInteractionMode">,
): boolean {
  return run.expectedRuntimeMode !== undefined || run.expectedInteractionMode !== undefined;
}

export function stageRevisionSessionRefusal(
  session: AuthSessionRecord | undefined,
  now: DateTime.Utc,
  config: ServerConfig["Service"] | undefined,
): string | undefined {
  if (session === undefined) return "Initiating session no longer exists.";
  if (session.revokedAt !== null) return "Initiating session was revoked.";
  if (session.expiresAt.epochMilliseconds <= now.epochMilliseconds)
    return "Initiating session expired.";
  if (!session.scopes.includes(AuthOrchestrationOperateScope)) {
    return "Initiating session no longer has orchestration operate permission.";
  }
  if (
    session.sessionId.startsWith(REUSABLE_DEV_SESSION_PREFIX) &&
    (config === undefined || resolveReusableDevAuth(config)?.sessionId !== session.sessionId)
  ) {
    return "Reusable development session is no longer active.";
  }
  return undefined;
}

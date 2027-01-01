import { parseDiscussionSearchParam } from "@t3tools/client-runtime/discussion";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { NavigationState, PartialState } from "@react-navigation/native";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { DiscussionRouteParams } from "./contracts";

export function newDiscussionDraftKey(params: DiscussionRouteParams) {
  const scope = [params.projectId, params.baseRef, params.sourceThreadId, params.handoff?.draftId];
  return `${params.environmentId}:discussion:new:${JSON.stringify(scope)}`;
}

type LinkState = PartialState<NavigationState>;
type LinkRoute = LinkState["routes"][number];

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const RESERVED_TOP_LEVEL_SEGMENTS = new Set([
  "threads",
  "discussions",
  "draft",
  "settings",
  "workflows",
  "new",
  "pair",
  "connections",
  "connect-onboarding",
]);

function parseQueryParamLists(path: string): Map<string, string[]> {
  const params = new Map<string, string[]>();
  const queryStart = path.indexOf("?");
  if (queryStart < 0) return params;
  const hashStart = path.indexOf("#", queryStart);
  const rawQuery =
    hashStart < 0 ? path.slice(queryStart + 1) : path.slice(queryStart + 1, hashStart);
  for (const part of rawQuery.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const rawKey = eq < 0 ? part : part.slice(0, eq);
    const rawValue = eq < 0 ? "" : part.slice(eq + 1);
    let key = rawKey;
    let value = rawValue;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, " "));
      value = decodeURIComponent(rawValue.replace(/\+/g, " "));
    } catch {
      // Preserve raw components if percent-encoding is malformed.
    }
    if (!key) continue;
    const existing = params.get(key);
    if (existing) {
      existing.push(value);
    } else {
      params.set(key, [value]);
    }
  }
  return params;
}

function readSingleQueryParam(
  params: ReadonlyMap<string, readonly string[]>,
  key: string,
): { readonly ok: true; readonly value: string | undefined } | { readonly ok: false } {
  const values = params.get(key);
  if (!values || values.length === 0) return { ok: true, value: undefined };
  if (values.length > 1) return { ok: false };
  const trimmed = values[0]!.trim();
  if (trimmed.length === 0) return { ok: false };
  return { ok: true, value: trimmed };
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function readStrictParamString(
  params: Readonly<Record<string, unknown>> | undefined,
  key: string,
): { readonly ok: true; readonly value: string | undefined } | { readonly ok: false } {
  if (!params || !Object.hasOwn(params, key) || params[key] === undefined) {
    return { ok: true, value: undefined };
  }
  const raw = params[key];
  if (typeof raw !== "string") return { ok: false };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false };
  return { ok: true, value: trimmed };
}

function rawPathSegments(path: string): string[] {
  const pathname = (path.split(/[?#]/)[0] ?? "").replace(/^\/+|\/+$/g, "");
  return pathname.length === 0 ? [] : pathname.split("/");
}

function invalidDiscussionLinkState(state: LinkState | undefined, reason: string): LinkState {
  const routes: LinkRoute[] = [
    { name: "Home" },
    {
      name: "Discussion",
      params: { environmentId: "", invalidLinkReason: reason } satisfies DiscussionRouteParams,
    },
  ];
  return {
    ...state,
    index: routes.length - 1,
    routes,
  };
}

/**
 * Validates native `discussions/:envId/:runId?` URLs directly from raw path + query before
 * React Navigation collapses duplicate/conflicting params or accepts whitespace segments.
 */
function inspectNativeDiscussionPath(
  path: string,
  queryLists: ReadonlyMap<string, readonly string[]>,
): "not-native-discussion" | "valid" | "invalid" {
  const segments = rawPathSegments(path);
  if (segments.length === 0) return "not-native-discussion";
  const first = decodeSegment(segments[0]!).trim().toLowerCase();
  if (first !== "discussions") return "not-native-discussion";
  if (segments.length < 2 || segments.length > 3) return "invalid";

  const pathEnv = decodeSegment(segments[1]!).trim();
  if (!pathEnv || Option.isNone(decodeEnvironmentId(pathEnv))) return "invalid";

  const pathRun = segments[2] !== undefined ? decodeSegment(segments[2]).trim() : undefined;
  if (segments[2] !== undefined && !pathRun) return "invalid";

  const queryEnv = readSingleQueryParam(queryLists, "environmentId");
  const queryEnvAlias = readSingleQueryParam(queryLists, "env");
  const queryRun = readSingleQueryParam(queryLists, "runId");
  const queryMode = readSingleQueryParam(queryLists, "mode");
  const queryProject = readSingleQueryParam(queryLists, "projectId");
  const queryBaseRef = readSingleQueryParam(queryLists, "baseRef");
  const querySourceThread = readSingleQueryParam(queryLists, "sourceThreadId");
  const queryDiscussion = readSingleQueryParam(queryLists, "discussion");
  if (
    !queryEnv.ok ||
    !queryEnvAlias.ok ||
    !queryRun.ok ||
    !queryMode.ok ||
    !queryProject.ok ||
    !queryBaseRef.ok ||
    !querySourceThread.ok ||
    !queryDiscussion.ok
  ) {
    return "invalid";
  }

  if (queryEnv.value !== undefined && queryEnv.value !== pathEnv) return "invalid";
  if (queryEnvAlias.value !== undefined && queryEnvAlias.value !== pathEnv) return "invalid";
  if (pathRun !== undefined && queryRun.value !== undefined && queryRun.value !== pathRun) {
    return "invalid";
  }
  if (queryMode.value !== undefined && queryMode.value !== "new") return "invalid";
  if (
    querySourceThread.value !== undefined &&
    Option.isNone(decodeThreadId(querySourceThread.value))
  ) {
    return "invalid";
  }
  return "valid";
}

function extractRouteContextFromPath(path: string): {
  readonly ok: boolean;
  readonly environmentId?: string;
  readonly threadId?: string;
} {
  const segments = rawPathSegments(path).filter(Boolean);
  if (segments.length === 0) return { ok: true };
  const first = decodeSegment(segments[0]!).trim();
  if (!first) return { ok: false };

  if (first === "threads" && segments.length >= 2) {
    const env = decodeSegment(segments[1]!).trim();
    const thread = segments[2] ? decodeSegment(segments[2]).trim() : undefined;
    if (!env || (segments[2] !== undefined && !thread)) return { ok: false };
    return {
      ok: true,
      environmentId: env,
      ...(thread ? { threadId: thread } : {}),
    };
  }
  if (first === "discussions" && segments.length >= 2) {
    const env = decodeSegment(segments[1]!).trim();
    if (!env) return { ok: false };
    return { ok: true, environmentId: env };
  }
  // Web thread URLs use `/$environmentId/$threadId?discussion=<runId|new>`.
  if (segments.length === 2 && !RESERVED_TOP_LEVEL_SEGMENTS.has(first.toLowerCase())) {
    const thread = decodeSegment(segments[1]!).trim();
    if (!thread) return { ok: false };
    return {
      ok: true,
      environmentId: first,
      threadId: thread,
    };
  }
  return { ok: true };
}

function lastRouteOf(state: LinkState | undefined): LinkRoute | undefined {
  if (!state || state.routes.length === 0) return undefined;
  return state.routes[state.index ?? state.routes.length - 1] ?? state.routes.at(-1);
}

/**
 * Validates native `discussions/...` links and rewrites web-style `?discussion=<runId|new>` links
 * into the native `Discussion` route under `Home`, rejecting duplicate, blank, or conflicting params.
 */
export function redirectDiscussionQueryLink(
  state: LinkState | undefined,
  path: string,
): LinkState | undefined {
  const queryLists = parseQueryParamLists(path);

  const nativeCheck = inspectNativeDiscussionPath(path, queryLists);
  if (nativeCheck === "invalid") {
    return invalidDiscussionLinkState(state, "malformed-discussion-link");
  }

  const discussionParam = readSingleQueryParam(queryLists, "discussion");
  if (!discussionParam.ok || discussionParam.value === undefined) return state;
  const parsed = parseDiscussionSearchParam(discussionParam.value);
  if (parsed === null) return state;

  const target = lastRouteOf(state);
  const targetParams = target?.params as Readonly<Record<string, unknown>> | undefined;
  const fromPath = extractRouteContextFromPath(path);
  if (!fromPath.ok) return state;

  const queryEnv = readSingleQueryParam(queryLists, "environmentId");
  const queryEnvAlias = readSingleQueryParam(queryLists, "env");
  const stateEnv = readStrictParamString(targetParams, "environmentId");
  if (!queryEnv.ok || !queryEnvAlias.ok || !stateEnv.ok) return state;

  const pathEnv = fromPath.environmentId;
  const distinctEnvs = new Set(
    [queryEnv.value, queryEnvAlias.value, stateEnv.value, pathEnv].filter(
      (value): value is string => Boolean(value),
    ),
  );
  if (distinctEnvs.size !== 1) return state;
  const [environmentId] = distinctEnvs;
  if (!environmentId || Option.isNone(decodeEnvironmentId(environmentId))) return state;

  const querySourceThread = readSingleQueryParam(queryLists, "sourceThreadId");
  const queryProject = readSingleQueryParam(queryLists, "projectId");
  const queryBaseRef = readSingleQueryParam(queryLists, "baseRef");
  const stateThread =
    target?.name === "Thread"
      ? readStrictParamString(targetParams, "threadId")
      : { ok: true as const, value: undefined };
  const stateProject = readStrictParamString(targetParams, "projectId");
  const stateBaseRef = readStrictParamString(targetParams, "baseRef");
  if (
    !querySourceThread.ok ||
    !queryProject.ok ||
    !queryBaseRef.ok ||
    !stateThread.ok ||
    !stateProject.ok ||
    !stateBaseRef.ok
  ) {
    return state;
  }

  const sourceThreadId = querySourceThread.value ?? stateThread.value ?? fromPath.threadId;
  if (sourceThreadId !== undefined && Option.isNone(decodeThreadId(sourceThreadId))) {
    return state;
  }
  const projectId = queryProject.value ?? stateProject.value;
  const baseRef = queryBaseRef.value ?? stateBaseRef.value;

  const params: DiscussionRouteParams =
    parsed.kind === "new"
      ? {
          environmentId,
          mode: "new",
          ...(projectId ? { projectId } : {}),
          ...(baseRef ? { baseRef } : {}),
          ...(sourceThreadId ? { sourceThreadId } : {}),
        }
      : {
          environmentId,
          runId: parsed.runId,
        };

  const routes: LinkRoute[] = [{ name: "Home" }, { name: "Discussion", params }];
  return {
    ...state,
    index: routes.length - 1,
    routes,
  };
}

export type ValidatedDiscussionRouteParams =
  | {
      readonly ok: true;
      readonly environmentId: EnvironmentId;
      readonly mode: "new" | undefined;
      readonly runId: string | undefined;
      readonly projectId: string | undefined;
      readonly baseRef: string | undefined;
      readonly sourceThreadId: ThreadId | undefined;
    }
  | {
      readonly ok: false;
      readonly reason: "missing-environment" | "invalid-params";
    };

/** Strictly validates route params so malformed or duplicated deep-link values never throw. */
export function validateDiscussionRouteParams(raw: unknown): ValidatedDiscussionRouteParams {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "missing-environment" };
  }
  const record = raw as Readonly<Record<string, unknown>>;
  if (record.invalidLinkReason !== undefined) {
    return { ok: false, reason: "invalid-params" };
  }
  const envParam = readStrictParamString(record, "environmentId");
  if (!envParam.ok) return { ok: false, reason: "invalid-params" };
  if (envParam.value === undefined) return { ok: false, reason: "missing-environment" };
  const environmentId = decodeEnvironmentId(envParam.value);
  if (Option.isNone(environmentId)) return { ok: false, reason: "invalid-params" };

  const modeParam = readStrictParamString(record, "mode");
  if (!modeParam.ok || (modeParam.value !== undefined && modeParam.value !== "new")) {
    return { ok: false, reason: "invalid-params" };
  }
  const runIdParam = readStrictParamString(record, "runId");
  const projectIdParam = readStrictParamString(record, "projectId");
  const baseRefParam = readStrictParamString(record, "baseRef");
  const sourceThreadParam = readStrictParamString(record, "sourceThreadId");
  if (!runIdParam.ok || !projectIdParam.ok || !baseRefParam.ok || !sourceThreadParam.ok) {
    return { ok: false, reason: "invalid-params" };
  }

  let sourceThreadId: ThreadId | undefined;
  if (sourceThreadParam.value !== undefined) {
    const decoded = decodeThreadId(sourceThreadParam.value);
    if (Option.isNone(decoded)) return { ok: false, reason: "invalid-params" };
    sourceThreadId = decoded.value;
  }

  return {
    ok: true,
    environmentId: environmentId.value,
    mode: modeParam.value,
    runId: runIdParam.value,
    projectId: projectIdParam.value,
    baseRef: baseRefParam.value,
    sourceThreadId,
  };
}

/** Whether the active route in `state` is currently displaying the given discussion run. */
export function isActiveDiscussionRoute(
  state:
    | {
        readonly index: number;
        readonly routes: ReadonlyArray<{ readonly name: string; readonly params?: object }>;
      }
    | undefined,
  environmentId: string,
  runId: string,
): boolean {
  if (!state || state.routes.length === 0) return false;
  const current = state.routes[state.index] ?? state.routes.at(-1);
  if (!current) return false;
  if (current.name !== "Discussion" && current.name !== "WorkflowRun") return false;
  const params = current.params as Readonly<Record<string, unknown>> | undefined;
  const envParam = readStrictParamString(params, "environmentId");
  const runParam = readStrictParamString(params, "runId");
  return envParam.ok && runParam.ok && envParam.value === environmentId && runParam.value === runId;
}

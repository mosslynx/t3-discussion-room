import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  ModelSelection as ModelSelectionSchema,
  type ModelSelection,
} from "@t3tools/contracts/modelSelection";
import { normalizeSelectionOptions } from "@t3tools/shared/model";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { writeFileAtomically } from "../../lib/atomic-file";
import type { ModelOption } from "../../lib/modelOptions";
import { SerializedAsyncQueue } from "../../lib/serialized-async-queue";

const DISCUSSION_PREFS_SCHEMA_VERSION = 1;
const DISCUSSION_PREFS_DIRECTORY = "discussion-prefs";
const DISCUSSION_PREFS_FILE = "lineup.json";
const MAX_STORED_SCOPES = 50;

export interface SavedDiscussionLineup {
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly summaryModel: ModelSelection | null;
}

const SavedDiscussionLineupEntrySchema = Schema.Struct({
  selections: Schema.Array(ModelSelectionSchema),
  summaryModel: Schema.NullOr(ModelSelectionSchema),
  updatedAt: Schema.optional(Schema.String),
});

type SavedDiscussionLineupEntry = typeof SavedDiscussionLineupEntrySchema.Type;

const PersistedDiscussionPrefsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(DISCUSSION_PREFS_SCHEMA_VERSION),
  byScope: Schema.Record(Schema.String, SavedDiscussionLineupEntrySchema),
});

type PersistedDiscussionPrefs = typeof PersistedDiscussionPrefsSchema.Type;

const decodePersistedDiscussionPrefs = Schema.decodeUnknownOption(PersistedDiscussionPrefsSchema);

const EMPTY_PREFS: PersistedDiscussionPrefs = {
  schemaVersion: DISCUSSION_PREFS_SCHEMA_VERSION,
  byScope: {},
};

const persistenceQueue = new SerializedAsyncQueue();
let cachedPrefs: PersistedDiscussionPrefs | null = null;

export function discussionLineupScopeKeys(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
): ReadonlyArray<string> {
  const envKey = String(environmentId);
  if (projectId !== null && String(projectId).trim().length > 0) {
    return [`${envKey}:${projectId}`, envKey];
  }
  return [envKey];
}

function matchUsableModelOption(
  selection: ModelSelection,
  availableOptions: ReadonlyArray<ModelOption>,
): ModelSelection | null {
  const matched = availableOptions.find(
    (option) =>
      !option.isUnavailable &&
      !option.isRetired &&
      !option.isHidden &&
      option.selection.instanceId === selection.instanceId &&
      (option.selection.model === selection.model || option.slug === selection.model),
  );
  if (!matched) return null;
  const canonical: ModelSelection = {
    instanceId: matched.selection.instanceId,
    model: matched.selection.model,
    ...(selection.options && selection.options.length > 0 ? { options: selection.options } : {}),
  };
  return normalizeSelectionOptions(canonical, matched.providerDriver, matched.capabilities);
}

export function validateSavedDiscussionLineup(
  entry: SavedDiscussionLineup | null | undefined,
  availableOptions: ReadonlyArray<ModelOption>,
): SavedDiscussionLineup | null {
  if (!entry || entry.selections.length < 2) return null;
  const validSelections: ModelSelection[] = [];
  for (const selection of entry.selections) {
    const validated = matchUsableModelOption(selection, availableOptions);
    if (validated !== null) {
      validSelections.push(validated);
    }
  }
  if (validSelections.length < 2) return null;
  const validSummaryModel =
    entry.summaryModel !== null
      ? matchUsableModelOption(entry.summaryModel, availableOptions)
      : null;
  return {
    selections: validSelections,
    summaryModel: validSummaryModel,
  };
}

export function resolveSavedDiscussionLineupFromStore(input: {
  readonly byScope: Readonly<Record<string, SavedDiscussionLineup>>;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly availableOptions: ReadonlyArray<ModelOption>;
}): SavedDiscussionLineup | null {
  for (const key of discussionLineupScopeKeys(input.environmentId, input.projectId)) {
    const candidate = validateSavedDiscussionLineup(input.byScope[key], input.availableOptions);
    if (candidate !== null) return candidate;
  }
  return null;
}

async function getDiscussionPrefsFile() {
  const { Directory, File, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.document, DISCUSSION_PREFS_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  return new File(directory, DISCUSSION_PREFS_FILE);
}

async function readPrefsFromDisk(): Promise<PersistedDiscussionPrefs> {
  if (cachedPrefs !== null) return cachedPrefs;
  try {
    const file = await getDiscussionPrefsFile();
    if (!file.exists) {
      cachedPrefs = EMPTY_PREFS;
      return cachedPrefs;
    }
    const raw = await file.text();
    const decoded = decodePersistedDiscussionPrefs(JSON.parse(raw) as unknown);
    cachedPrefs = Option.isSome(decoded) ? decoded.value : EMPTY_PREFS;
    return cachedPrefs;
  } catch {
    return EMPTY_PREFS;
  }
}

function pruneStoredScopes(
  byScope: Readonly<Record<string, SavedDiscussionLineupEntry>>,
): Record<string, SavedDiscussionLineupEntry> {
  const entries = Object.entries(byScope);
  if (entries.length <= MAX_STORED_SCOPES) {
    return { ...byScope };
  }
  entries.sort(([, left], [, right]) =>
    (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""),
  );
  return Object.fromEntries(entries.slice(0, MAX_STORED_SCOPES));
}

export async function loadSavedDiscussionLineup(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly availableOptions: ReadonlyArray<ModelOption>;
}): Promise<SavedDiscussionLineup | null> {
  if (input.availableOptions.length === 0) return null;
  try {
    const prefs = await persistenceQueue.run(readPrefsFromDisk);
    return resolveSavedDiscussionLineupFromStore({
      byScope: prefs.byScope,
      environmentId: input.environmentId,
      projectId: input.projectId,
      availableOptions: input.availableOptions,
    });
  } catch {
    return null;
  }
}

export async function saveDiscussionLineup(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly summaryModel: ModelSelection | null;
}): Promise<void> {
  if (input.selections.length < 2) return;
  try {
    await persistenceQueue.run(async () => {
      const current = await readPrefsFromDisk();
      const entry: SavedDiscussionLineupEntry = {
        selections: [...input.selections],
        summaryModel: input.summaryModel,
        updatedAt: new Date().toISOString(),
      };
      const nextByScope: Record<string, SavedDiscussionLineupEntry> = { ...current.byScope };
      for (const key of discussionLineupScopeKeys(input.environmentId, input.projectId)) {
        nextByScope[key] = entry;
      }
      const nextPrefs: PersistedDiscussionPrefs = {
        schemaVersion: DISCUSSION_PREFS_SCHEMA_VERSION,
        byScope: pruneStoredScopes(nextByScope),
      };
      const file = await getDiscussionPrefsFile();
      await writeFileAtomically(file, JSON.stringify(nextPrefs));
      cachedPrefs = nextPrefs;
    });
  } catch {
    // Best-effort persistence: never crash UI on storage failures.
  }
}

export function resetDiscussionPrefsCacheForTests(): void {
  cachedPrefs = null;
}

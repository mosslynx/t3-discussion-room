import { useAtomValue } from "@effect/atom-react";
import {
  clampManagedRuntimeMode,
  discussionScope,
  PROVIDER_DISPLAY_NAMES,
  ThreadId,
  type ChatAttachment,
  discussionMessageStep,
  type DiscussionMessage,
  type ModelSelection,
  type ProviderInstanceId,
  type RuntimeMode,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  dedupeProviderSkillsByName,
  resolveProviderSkillsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import { useComposerDraftStore, useComposerThreadDraft } from "../../composerDraftStore";
import { buildMessageContext } from "../../lib/composerContextRecords";
import {
  awaitAttachmentUploads,
  readAttachmentUpload,
  releaseDraftAttachments,
  retryAttachmentUpload,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import {
  boundAttachmentIds,
  deriveComposerSendState,
  snapshotComposerSend,
} from "../ChatView.logic";
import { prepareTurnAttachments, resolveMultipleModelTargets } from "./chatViewSend";
import { composerDraftContentChanged, referencedThreadContexts } from "./composerSend.logic";
import type { ChatComposerHandle, ChatComposerProps } from "./ChatComposer";
import {
  AudiencePicker,
  DiscussionShare,
  ResponsePicker,
  SourcePreview,
  type Audience,
  type ResponseMode,
} from "./DiscussionShare";
import { useImperativeHandle, useRef, useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";

import { randomUUID } from "../../lib/utils";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import { isProviderInstancePickerReady } from "../../providerInstances";
import { formatEnvironmentQueryError } from "../../state/query";
import { useManagedPolicy } from "../../state/managedPolicy";
import {
  RuntimeModeLimitsTargetContext,
  runtimeModeLimitsTarget,
  useProviderRuntimeModeLimits,
} from "../../state/runtimeModeLimits";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";

import { DiscussionAudience } from "./DiscussionAudience";
import { DiscussionDetailsPanel } from "./DiscussionDetailsPanel";
import { DiscussionFindBar } from "./DiscussionFindBar";
import { ComposerFooterModeControls } from "./ComposerFooterControls";
import { ComposerEffortColumn } from "./ComposerModelEffort";
import { ComposerSurface } from "./ComposerSurface";
import type { DiscussionProps } from "./DiscussionButton";
import { DiscussionMessages } from "./DiscussionMessages";
import {
  draftRuntimeModeLimitsInstance,
  draftSupportedRuntimeModes,
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOptions,
  runtimeModeDenial,
} from "./runtimeModeConfig";
import {
  EMPTY_DISCUSSION_FIND_RESULT,
  discussionFindResult,
  discussionInput,
  discussionMentionedSkills,
  discussionMembers,
  discussionMentions,
  discussionPlainSummary,
  discussionTimeline,
  discussionSources,
  discussionViewItems,
  type DiscussionSource,
  toggleDiscussionModel,
} from "./discussion.logic";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { stepThreadFindIndex } from "./threadFind";

export function DiscussionComposer({
  renderComposer,
  gitCwd,
  environmentId,
  project,
  baseRef,
  providers,
  state: { draft, threadKey },
  onRunChange,
  controls,
  detailsHost,
  findOpen,
  onFindOpenChange,
  data,
  available,
  refresh,
}: DiscussionProps & {
  data: WorkflowRunDetail | null;
  available: boolean | undefined;
  refresh: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const managedPolicy = useManagedPolicy(environmentId);
  const input = data?.discussion;
  const timeline = input && data ? discussionTimeline(input, data.steps) : [];
  const latest = timeline.at(-1)?.message;
  const run = data?.run;
  const turn = timeline.length;
  const ready = !run || (run.status === "waiting" && run.detail === discussionMessageStep(turn));
  const ended = !!run && run.endedAt !== null;
  const canStart = useAtomValue(serverEnvironment.startDiscussion.permissionAtom(environmentId));
  const canUpdate = useAtomValue(serverEnvironment.updateDiscussion.permissionAtom(environmentId));
  const start = useAtomCommand(serverEnvironment.startDiscussion, { reportFailure: false });
  const update = useAtomCommand(serverEnvironment.updateDiscussion, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<{ id: string; payload: string } | null>(null);
  const composerRef = useRef<ChatComposerHandle>(null);
  const promptRef = useRef("");
  const composerImagesRef = useRef<ChatComposerProps["composerImagesRef"]["current"]>([]);
  const composerFilesRef = useRef<ChatComposerProps["composerFilesRef"]["current"]>([]);
  const composerTerminalContextsRef = useRef<
    ChatComposerProps["composerTerminalContextsRef"]["current"]
  >([]);
  const jumpToEnd = useRef<(() => void) | null>(null);
  const [audience, setAudience] = useState<Audience>(
    latest?.audience ?? (latest?.visibility === "single" ? latest.recipients : null),
  );
  const [response, setResponse] = useState<ResponseMode>(
    latest?.visibility === "independent" ? "independent" : latest?.automatic ? "free" : "normal",
  );
  const [followUps, setFollowUps] = useState(latest?.followUps ?? 3);
  const [includeHistory, setIncludeHistory] = useState(latest?.includeHistory ?? false);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(
    latest?.runtimeMode ?? input?.runtimeMode ?? "approval-required",
  );
  const [shares, setShares] = useState<string[]>([]);
  const [sharing, setSharing] = useState<DiscussionSource | null>(null);
  const [addressed, setAddressed] = useState<readonly number[]>([]);
  const [findQuery, setFindQuery] = useState("");
  const [findActiveIndex, setFindActiveIndex] = useState(0);
  const [findNavigationId, setFindNavigationId] = useState(0);
  const [findFocusRequestId, setFindFocusRequestId] = useState(0);
  const [active, setActive] = useState(latest?.recipients[0] ?? 0);
  const [picker, setPicker] = useState<"members" | "model" | null>(null);
  const editingMember = !!input || audience !== null || picker === "model";
  const entries = providers.filter(isProviderInstancePickerReady);
  const options = new Map(
    entries.map(
      (entry) => [entry.instanceId, getAppModelOptionsForInstance(settings, entry)] as const,
    ),
  );
  // Instance labels can be account emails. Meeting authors also appear in other providers' prompts.
  const names = new Map(
    entries.map(
      ({ instanceId, displayName, driverKind }) =>
        [
          instanceId,
          displayName.includes("@")
            ? (PROVIDER_DISPLAY_NAMES[driverKind] ?? driverKind)
            : displayName,
        ] as const,
    ),
  );
  const [selections, setSelections] = useState<ReadonlyArray<ModelSelection>>(() => {
    if (input)
      return input.participants.map(({ instanceId }, index) => ({
        instanceId,
        ...latest!.models[index]!,
      }));
    const initial = draft?.multipleModelSelections ?? (draft ? [draft.selectedModelSelection] : []);
    return initial.filter((item) =>
      options
        .get(item.instanceId)
        ?.some((model) => !model.isUnavailable && model.slug === item.model),
    );
  });
  const members = input?.participants ?? discussionMembers(selections, names);
  const labels = {
    single: gt`Private chat`,
    independent: gt`Independent answers`,
    public: gt`Public discussion`,
    group: gt`Group discussion`,
  };
  const sources = discussionSources(timeline, members);
  const sharePreview = sources.filter((source) => shares.includes(source.id));
  const mode =
    response === "independent"
      ? "independent"
      : audience === null
        ? "public"
        : audience.length === 1
          ? "single"
          : "group";
  const scope = audience?.join(",") ?? "public";
  const draftScope =
    !input && audience
      ? audience.map((i) => selections[i]?.instanceId + "-" + selections[i]?.model).join(",")
      : scope;
  const draftKey = `meeting-${run?.runId ?? threadKey}-${draftScope}-${response === "independent" ? "independent" : "chat"}${shares.length ? "-share-" + shares.join(",") : ""}`;
  const target = scopeThreadRef(environmentId, ThreadId.make(draftKey));
  const currentDraft = useComposerThreadDraft(target);
  const runtimeModeLimitsFor = runtimeModeLimitsTarget(
    environmentId,
    draftRuntimeModeLimitsInstance(
      undefined,
      selections.length ? selections : entries.length ? entries : null,
    ),
    gitCwd,
  );
  const runtimeModeLimits = useProviderRuntimeModeLimits(runtimeModeLimitsFor);
  const { modes: supportedRuntimeModes, mode: providerCompatibleRuntimeMode } =
    resolveCompatibleRuntimeMode(
      runtimeMode,
      draftSupportedRuntimeModes(
        undefined,
        selections.length ? selections : entries.length ? entries : null,
        providers.map((item) => item.snapshot),
      ),
    );
  const compatibleRuntimeMode =
    clampManagedRuntimeMode(managedPolicy, providerCompatibleRuntimeMode, supportedRuntimeModes) ??
    providerCompatibleRuntimeMode;
  const compatibleRuntimeModeOptions = resolveRuntimeModeOptions(
    supportedRuntimeModes,
    managedPolicy,
    m,
    runtimeModeLimits,
  );
  const runtimeModeCeilingDenial = runtimeModeDenial(managedPolicy, compatibleRuntimeMode, m);
  const question = currentDraft.prompt;
  const mentioned = discussionMentions(question, members);
  const eligible = audience ?? members.map((_, index) => index);
  const speakers = [...new Set([...addressed, ...(mentioned ?? [])])];
  const recipients = response === "share" || !speakers.length ? eligible : speakers;
  const automatic = response === "free" && (mode === "public" || mode === "group");
  const skillLists = members.map(({ instanceId }) => {
    const provider = entries.find((item) => item.instanceId === instanceId);
    return provider ? resolveProviderSkillsForCwd(provider.snapshot, gitCwd) : [];
  });
  const skills = dedupeProviderSkillsByName(skillLists.flat());
  const mentionedSkills = new Set(
    discussionMentionedSkills(question, skills).map(({ name }) => name),
  );
  const unsupported = skills
    .filter((skill) => mentionedSkills.has(skill.name))
    .flatMap((skill) =>
      recipients
        .filter((i) => !skillLists[i]?.some((s) => s.name === skill.name))
        .map((i) => `${members[i]?.name} · ${skill.name}`),
    );
  const oneModel = picker === "model" || mode === "single";
  const targetIndex = picker !== "model" && oneModel ? (recipients[0] ?? active) : active;
  const selected = selections[targetIndex];
  const entry = entries.find((item) => item.instanceId === selected?.instanceId);
  const currentId = selected?.instanceId ?? entries[0]?.instanceId;
  const toggle = (instanceId: ProviderInstanceId, model: string) => {
    if (input || audience !== null) return;
    const next = toggleDiscussionModel(selections, { instanceId, model });
    setSelections(next);
    setActive(Math.max(0, next.length - 1));
    setAddressed([]);
    setShares([]);
  };
  const choose = (instanceId: ProviderInstanceId, model: string) => {
    if (!editingMember) {
      const index = selections.findIndex(
        (item) => item.instanceId === instanceId && item.model === model,
      );
      if (index === -1) toggle(instanceId, model);
      else setActive(index);
      return;
    }
    const match = selections.findIndex(
      (item) => item.instanceId === instanceId && item.model === model,
    );
    const target =
      !oneModel && match !== -1
        ? match
        : instanceId === currentId
          ? targetIndex
          : selections.findIndex((item) => item.instanceId === instanceId);
    if (target < 0) return;
    if (!oneModel) setActive(target);
    if (model !== selections[target]?.model)
      setSelections(selections.map((item, i) => (i === target ? { instanceId, model } : item)));
  };
  const changeAudience = (value: Audience, next: ResponseMode = response) => {
    setAudience(value);
    setActive(value?.[0] ?? active);
    setAddressed([]);
    setResponse(value?.length === 1 && next !== "share" ? "normal" : next);
    setError(null);
    setShares([]);
    if (findOpen) {
      setFindActiveIndex(0);
      setFindNavigationId((count) => count + 1);
    }
  };
  const address = (index: number) => {
    if (!eligible.includes(index)) return;
    setActive(index);
    setAddressed(
      addressed.includes(index) ? addressed.filter((i) => i !== index) : [...addressed, index],
    );
  };
  const unavailable = selections.some(
    ({ instanceId, model }, i) =>
      (!input || recipients.includes(i) || (automatic && eligible.includes(i))) &&
      !options.get(instanceId)?.some((item) => item.slug === model && !item.isUnavailable),
  );
  const blocked = recipients.some((i) => !eligible.includes(i))
    ? gt`Choose speakers within the audience.`
    : unsupported.length && response !== "share"
      ? gt`Skill unavailable for ${{ members: unsupported.join(", ") }}`
      : referencedThreadContexts(currentDraft).length ||
          currentDraft.environmentContexts.length ||
          currentDraft.replyTo
        ? gt`Share selected text instead of linking another thread.`
        : /^\s*\/(?:clear|compact|goal|side|btw|logout|context|usage-limits)(?:\s|$)/.test(question)
          ? gt`Open the member thread to run this command.`
          : !(run ? canUpdate : canStart)
            ? gt`You don’t have permission to start a discussion.`
            : available === false
              ? gt`This server doesn’t support discussions.`
              : !input && !baseRef
                ? gt`Open a Git project with at least one commit.`
                : !entries.length || unavailable
                  ? gt`Choose available models.`
                  : runtimeModeCeilingDenial
                    ? runtimeModeCeilingDenial
                    : mentioned === null
                      ? gt`Check the name after @.`
                      : selections.length < 2
                        ? null
                        : mode === "single" && recipients.length !== 1
                          ? gt`Choose one person`
                          : mode === "independent" && recipients.length < 2
                            ? gt`Choose at least two models`
                            : !recipients.length
                              ? gt`Who should respond?`
                              : null;
  const canStop = !!run && !ended && !ready && !busy && canUpdate && turn > 0;
  const clearSent = (sent: typeof currentDraft) => {
    const store = useComposerDraftStore.getState();
    if (!composerDraftContentChanged(sent, store.getComposerDraft(target) ?? null)) {
      store.clearComposerContent(target);
      releaseDraftAttachments([...sent.images, ...sent.files]);
      promptRef.current = "";
      composerRef.current?.resetCursorState();
    }
    setAddressed([]);
    setShares([]);
    if (response === "share") setResponse("normal");
  };
  const deliver = async (post: { turn: number; id: string; message: DiscussionMessage }) => {
    if (!run) return;
    const result = await update({
      environmentId,
      input: {
        runId: run.runId,
        turn: post.turn,
        action: {
          _tag: "send",
          id: post.id,
          message: post.message,
          ...(!ready ? { interrupt: true } : {}),
        },
      },
    });
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
    else {
      setSubmitted(post.turn);
      jumpToEnd.current?.();
      clearSent(currentDraft);
      refresh();
    }
    setBusy(false);
  };
  const send = async () => {
    if (
      busy ||
      !(ready || canStop) ||
      blocked ||
      !available ||
      selections.length < 2 ||
      submitted === turn
    )
      return;
    const composer = composerRef.current;
    const content = composer?.getSendContext();
    if (!content || !composer || composer.hasPendingAttachments() || content.prompt !== question)
      return;
    const { sendableTerminalContexts } = deriveComposerSendState({
      prompt: question,
      imageCount: content.images.length + content.files.length,
      terminalContexts: content.terminalContexts,
      elementContextCount: content.previewAnnotations.length + content.reviewComments.length,
    });
    if (sendableTerminalContexts.length !== content.terminalContexts.length) {
      setError(gt`Reattach the expired terminal selection.`);
      return;
    }
    const snapshot = snapshotComposerSend({ ...content, sendableTerminalContexts, replyTo: null });
    const text = question.trim()
      ? question
      : snapshot.attachments.length
        ? ATTACHMENT_ONLY_BOOTSTRAP_PROMPT
        : shares.length
          ? gt`Shared messages`
          : "";
    if (!text || !composer.validateProviderInput(text)) return;
    for (const resolved of resolveMultipleModelTargets(
      {
        selections: selections.filter((_, index) => recipients.includes(index)),
        providerInstanceEntries: entries,
        messageText: text,
      },
      m,
    )) {
      if ("error" in resolved) {
        setError(resolved.error);
        return;
      }
    }
    setBusy(true);
    setError(null);
    for (const image of snapshot.attachments) {
      const upload =
        readAttachmentUpload(image.id)?.status === "failed"
          ? retryAttachmentUpload
          : startAttachmentUpload;
      upload({ environmentId, image, draftTarget: target });
    }
    const uploaded = await awaitAttachmentUploads(snapshot.attachments.map((file) => file.id))
      .then(() =>
        prepareTurnAttachments({
          environmentId,
          attachments: snapshot.attachments,
          usesAttachmentUploads: true,
          draftTarget: target,
        }),
      )
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : gt`Upload failed`);
        return null;
      });
    if (!uploaded) {
      setBusy(false);
      return;
    }
    const attachments = uploaded.filter(
      (attachment): attachment is ChatAttachment => !("dataUrl" in attachment),
    );
    if (
      attachments.length !== uploaded.length ||
      composerDraftContentChanged(
        currentDraft,
        useComposerDraftStore.getState().getComposerDraft(target) ?? currentDraft,
      )
    ) {
      setError(gt`Draft changed while preparing this message. Review it and send again.`);
      setBusy(false);
      return;
    }
    const ids = boundAttachmentIds(attachments, snapshot.attachments);
    const context = buildMessageContext({
      ...snapshot,
      attachments: snapshot.attachments.map((attachment, index) => ({
        attachment,
        attachmentId: ids[index]!,
      })),
    });
    const routing = {
      visibility: mode,
      recipients,
      automatic,
      runtimeMode: compatibleRuntimeMode,
      quotes: [],
      ...(audience ? { audience } : {}),
      ...(shares.length ? { shares } : {}),
      ...(response === "share" ? { shareOnly: true } : {}),
      ...(automatic ? { followUps } : {}),
      ...(mode === "independent" && includeHistory ? { includeHistory: true } : {}),
      ...(context || attachments.length
        ? { materials: { attachments, ...(context ? { context } : {}) } }
        : {}),
    } as const;
    const models = selections.map(({ model, options }) => ({
      model,
      ...(options ? { options } : {}),
    }));
    const message: DiscussionMessage = { ...routing, question: text, models };
    const initial = run
      ? null
      : discussionInput(project, baseRef, text, "chat", selections, names, compatibleRuntimeMode);
    if (!run && !initial) return;
    const payload = JSON.stringify([turn, message, initial]);
    const id = attempt.current?.payload === payload ? attempt.current.id : randomUUID();
    attempt.current = { payload, id };
    setError(null);
    if (!run && initial) {
      setBusy(true);
      const result = await start({
        environmentId,
        input: { idempotencyKey: id, discussion: { ...initial, chat: routing } },
      });
      if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
      else {
        clearSent(currentDraft);
        onRunChange(result.value.runId);
      }
      setBusy(false);
    } else if (run) {
      setBusy(true);
      await deliver({ turn, id, message });
    } else setBusy(false);
  };
  const stop = async () => {
    if (!canStop || !run) return false;
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId,
      input: { runId: run.runId, turn: turn - 1, action: { _tag: "stop" } },
    });
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
    refresh();
    setBusy(false);
    return result._tag === "Success";
  };
  useImperativeHandle(controls, () => ({
    find: () => {
      if (!run) return;
      onFindOpenChange(true);
      setFindFocusRequestId((count) => count + 1);
      if (findQuery.trim().length > 0) setFindNavigationId((count) => count + 1);
    },
    closeFind: () => {
      onFindOpenChange(false);
    },
    editor: () => composerRef.current,
    addPreview: (annotation, image) => {
      const store = useComposerDraftStore.getState();
      if (image && !store.addImage(target, image)) {
        setError(gt`Could not attach the screenshot.`);
        return;
      }
      store.addPreviewAnnotation(target, annotation);
      composerRef.current?.focusAtEnd();
    },
    toggleModelPicker: () => setPicker((open) => (open ? null : "members")),
    stop: () => {
      if (!canStop || picker) return false;
      void stop();
      return true;
    },
  }));
  const traits =
    entry && selected
      ? {
          provider: entry.driverKind,
          instanceId: entry.instanceId,
          models: entry.snapshot.models,
          model: selected.model,
          modelOptions: selected.options,
          allowPromptInjectedEffort: false,
          onModelOptionsChange: (options: ModelSelection["options"]) =>
            setSelections(
              selections.map((selection, i) =>
                i === targetIndex
                  ? {
                      instanceId: selection.instanceId,
                      model: selection.model,
                      ...(options ? { options } : {}),
                    }
                  : selection,
              ),
            ),
        }
      : null;

  const problem = blocked ?? error;
  const controlsBar = (
    <RuntimeModeLimitsTargetContext value={runtimeModeLimitsFor}>
      {members.length > 0 && (input || members.length > 1) ? (
        <DiscussionAudience
          members={members.map(({ name, instanceId }, i) => ({
            name,
            provider: providers.find((item) => item.instanceId === instanceId),
            selection: selections[i]!,
            modelLabel:
              options.get(instanceId)?.find((option) => option.slug === selections[i]?.model)
                ?.name ?? selections[i]!.model,
          }))}
          recipients={recipients}
          disabled={busy}
          mentioned={!!mentioned?.length || response === "share"}
          allowed={eligible}
          onRemove={
            input || audience ? undefined : ({ instanceId, model }) => toggle(instanceId, model)
          }
          onAddress={address}
          onModel={(index) => {
            setActive(index);
            setPicker("model");
          }}
        />
      ) : (
        <Button
          size="xs"
          variant="ghost-muted"
          className="min-w-0 shrink"
          disabled={!entries.length || busy}
          onClick={() => setPicker("members")}
        >
          <span className="truncate">
            <T>Choose at least two models</T>
          </span>
        </Button>
      )}
      <div className="min-w-1 flex-1" />
      <div className="min-w-0 shrink-0 max-sm:[&_[data-composer-control-label]]:sr-only">
        <ComposerFooterModeControls
          runtimeMode={compatibleRuntimeMode}
          runtimeModeOptions={compatibleRuntimeModeOptions}
          size="xs"
          accessDisplay="label"
          emphasized={compatibleRuntimeMode !== "approval-required"}
          onRuntimeModeChange={setRuntimeMode}
        />
      </div>
      {currentId ? (
        <ProviderModelPicker
          isComposerOwned
          environmentId={environmentId}
          activeInstanceId={currentId}
          model={selected?.model ?? ""}
          instanceEntries={
            oneModel
              ? entries.filter((item) => item.instanceId === currentId)
              : input || audience
                ? entries.filter((item) =>
                    members.some((member) => member.instanceId === item.instanceId),
                  )
                : entries
          }
          modelOptionsByInstance={options}
          lockedProvider={null}
          {...(!oneModel && selections.length > 1
            ? {
                selectedModels:
                  audience && audience.length > 1
                    ? selections.filter((_, index) => eligible.includes(index))
                    : selections,
              }
            : {})}
          {...(!editingMember ? { onToggleModel: toggle } : {})}
          {...(input && mode !== "single"
            ? { triggerLabel: gt`${{ count: eligible.length }} models` }
            : {})}
          open={picker !== null}
          onOpenChange={(open) => setPicker(open ? "members" : null)}
          disabled={busy}
          onInstanceModelChange={choose}
          popupAlign="end"
          effortColumn={<ComposerEffortColumn traits={traits} />}
        />
      ) : null}
    </RuntimeModeLimitsTargetContext>
  );
  const chooseShare = (ids: string[], to: Audience, next: ResponseMode) => {
    changeAudience(to, next);
    setShares(ids);
    setSharing(null);
  };
  const scopedTimeline = discussionViewItems(timeline, audience, members.length);
  const findResult =
    findOpen && run
      ? discussionFindResult(timeline, sources, audience, members.length, findQuery)
      : EMPTY_DISCUSSION_FIND_RESULT;
  const findMatchCount = findResult.matches.length;
  const clampedFindActiveIndex =
    findMatchCount > 0 ? Math.min(findActiveIndex, findMatchCount - 1) : 0;
  const activeFindMatch = findResult.matches[clampedFindActiveIndex] ?? null;
  const speakerNames = speakers.map((i) => members[i]?.name).join(", ");
  const statusText =
    response === "share"
      ? gt`No immediate reply`
      : response === "independent"
        ? includeHistory
          ? gt`Replies hidden from each other · Includes prior discussion`
          : gt`Replies hidden from each other`
        : audience?.length === 1
          ? gt`Only you and ${{ name: members[audience[0]!]?.name }} can see this`
          : audience && audience.length > 1
            ? gt`Only selected members can see this`
            : speakers.length && automatic
              ? gt`${{ names: speakerNames }} reply first, others may follow up`
              : speakers.length
                ? gt`Only ${{ names: speakerNames }} will reply`
                : automatic
                  ? gt`Up to ${{ count: followUps }} follow-ups`
                  : gt`All members reply`;
  return (
    <>
      {sharing ? (
        <DiscussionShare
          anchor={sharing}
          sources={sources}
          members={members}
          followUps={followUps}
          onFollowUpsChange={setFollowUps}
          onCancel={() => setSharing(null)}
          onConfirm={chooseShare}
        />
      ) : null}
      {run ? (
        <DiscussionFindBar
          open={findOpen}
          query={findQuery}
          matchCount={findMatchCount}
          activeIndex={clampedFindActiveIndex}
          navigationId={findNavigationId}
          focusRequestId={findFocusRequestId}
          onQueryChange={(nextQuery) => {
            setFindQuery(nextQuery);
            setFindActiveIndex(0);
            setFindNavigationId((count) => count + 1);
          }}
          onNext={() => {
            if (findMatchCount === 0) return;
            setFindActiveIndex(stepThreadFindIndex(clampedFindActiveIndex, findMatchCount, 1));
            setFindNavigationId((count) => count + 1);
          }}
          onPrevious={() => {
            if (findMatchCount === 0) return;
            setFindActiveIndex(stepThreadFindIndex(clampedFindActiveIndex, findMatchCount, -1));
            setFindNavigationId((count) => count + 1);
          }}
          onClose={() => {
            onFindOpenChange(false);
            composerRef.current?.focusAtEnd();
          }}
          otherViews={findResult.otherViews}
          members={members}
          onSelectAudience={(branch) => changeAudience(branch)}
        />
      ) : null}
      {data ? (
        <DiscussionMessages
          environmentId={environmentId}
          detailsThreadRef={detailsHost?.threadRef ?? null}
          jumpToEnd={jumpToEnd}
          data={data}
          timeline={scopedTimeline}
          viewTimeline={scopedTimeline}
          allTimeline={timeline}
          sources={sources}
          onShare={setSharing}
          selectedQuotes={shares}
          labels={labels}
          providers={providers}
          options={options}
          disabled={busy}
          onQuote={(ids) => chooseShare(ids, null, "normal")}
          onReply={(index) => changeAudience([index], "normal")}
          audience={audience}
          onViewAudience={(value) => changeAudience(value)}
          findOpen={findOpen && !!run}
          findQuery={findQuery}
          activeFindMatch={activeFindMatch}
          findNavigationId={findNavigationId}
        />
      ) : null}
      {ended || run?.status === "paused" ? (
        <div className="chat-composer-lane w-full shrink-0">
          <div className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) items-center justify-between py-4 text-sm text-muted-foreground">
            <span role="status">{run?.detail ?? gt`Stopped`}</span>
          </div>
        </div>
      ) : (
        <>
          {/* oxlint-disable-next-line t3code/require-centered-scroll-gutter -- empty composer uses the requested centered, scrollable draft layout */}
          <div
            className={
              input
                ? "chat-composer-lane w-full shrink-0 pb-4 pt-2"
                : "chat-composer-lane flex min-h-0 flex-1 overflow-y-auto"
            }
          >
            <div
              className={
                input
                  ? "mx-auto w-full min-w-0 max-w-(--chat-content-max-width)"
                  : "m-auto w-full min-w-0 max-w-(--chat-content-max-width) py-6"
              }
            >
              {!input ? (
                <h2 className="mb-6 text-center text-2xl font-medium tracking-tight sm:text-3xl">
                  <T>What should everyone discuss?</T>
                </h2>
              ) : null}
              <div className="mb-1.5 flex min-w-0 items-center gap-1.5 px-1">
                <AudiencePicker
                  audience={audience}
                  members={members}
                  onChange={(value) => changeAudience(value)}
                  disabled={busy || members.length < 2 || !!shares.length}
                />
                <ResponsePicker
                  mode={response}
                  disabled={busy}
                  onChange={(value) => {
                    setResponse(value);
                    setError(null);
                  }}
                  single={audience?.length === 1}
                  sharing={shares.length > 0}
                  {...(audience?.length === 1
                    ? {}
                    : { followUps, onFollowUpsChange: setFollowUps })}
                />
                {response === "independent" ? (
                  <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <Checkbox checked={includeHistory} onCheckedChange={setIncludeHistory} />
                    <T>Include prior discussion</T>
                  </label>
                ) : null}
                <span
                  role="status"
                  className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                >
                  {statusText}
                </span>
              </div>
              {shares.length ? (
                <div className="mb-2 max-h-44 overflow-auto rounded-lg border px-3 py-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      <T>Shared messages</T>
                    </span>
                    <div className="flex gap-1">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy || !!blocked}
                        onClick={() => void send()}
                      >
                        {canStop ? gt`Stop and send` : gt`Send`}
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        disabled={busy}
                        aria-label={gt`Cancel`}
                        onClick={() => {
                          setShares([]);
                          if (response === "share") setResponse("normal");
                        }}
                      >
                        <XIcon />
                      </Button>
                    </div>
                  </div>
                  {sharePreview.map((source) => {
                    const summary = discussionPlainSummary(source.text);
                    return (
                      <details key={source.id} className="border-l-2 pl-2">
                        <summary className="cursor-pointer truncate text-xs">
                          {source.author ?? gt`You`} · {summary.slice(0, 60)}
                          {summary.length > 60 ? "…" : null}
                        </summary>
                        <SourcePreview source={source} />
                      </details>
                    );
                  })}
                </div>
              ) : null}
              <ComposerSurface.Shell>
                <ComposerSurface.Host>
                  <div key={draftKey} className="min-w-0">
                    {renderComposer({
                      composerDraftTarget: target,
                      routeThreadRef: target,
                      routeKind: "server",
                      draftId: null,
                      composerRef,
                      promptRef,
                      composerImagesRef,
                      composerFilesRef,
                      composerTerminalContextsRef,
                      activeThread: undefined,
                      activeThreadId: target.threadId,
                      setThreadError: (_, message) => setError(message),
                      activeThreadRuns: [],
                      activePendingApproval: null,
                      pendingApprovals: [],
                      pendingUserInputs: [],
                      activePendingIsResponding: false,
                      respondingRequestIds: [],
                      bannerItems: [],
                      multipleModelSelections: selections.filter((_, i) => recipients.includes(i)),
                      reportedModelSelection: null,
                      activeThreadModelSelection: selected,
                      lockedProvider: null,
                      runtimeMode: compatibleRuntimeMode,
                      handleRuntimeModeChange: setRuntimeMode,
                      supportsMultipleModels: false,
                      phase: canStop ? "running" : "ready",
                      canInterrupt: canStop,
                      canSteer: false,
                      canResume: false,
                      isPreparingWorktree: false,
                      isRevertingCheckpoint: false,
                      resumeCompactionTokens: null,
                      scrollToEndShown: false,
                      compactThreadUnavailable: true,
                      compactDisabled: true,
                      sideChatAvailable: false,
                      onFreshSession: undefined,
                      onUsageLimitsCommand: undefined,
                      editingQueuedAttachments: null,
                      removedEditingQueuedAttachments: [],
                      isSendBusy: busy,
                      sendDisabledReason:
                        blocked ?? (selections.length < 2 ? gt`Choose at least two models` : null),
                      onSend: (event) => {
                        event?.preventDefault();
                        void send();
                      },
                      onInterrupt: () => void stop(),
                      onSteerNextQueuedMessage: () => false,
                      captureDetachedSend: undefined,
                      onProviderModelSelect: choose,
                      readPromptHistory: () => ({
                        earlier: null,
                        entries: timeline
                          .filter(
                            (row) =>
                              discussionScope(row.message, members.length) === scope &&
                              (row.message.visibility === "independent") ===
                                (response === "independent") &&
                              !row.message.materials,
                          )
                          .map(({ turn, message }) => ({
                            id: String(turn),
                            prompt: message.question,
                            mentions: { threadContexts: [], environmentContexts: [] },
                          }))
                          .reverse(),
                      }),
                      discussion: {
                        controls: controlsBar,
                        members: eligible.map((index) => ({
                          index,
                          name: members[index]?.name ?? "",
                        })),
                        skills,
                        onMention: (index) => {
                          setActive(index);
                          setAddressed((previous) => [...new Set([...previous, index])]);
                        },
                        onModel: () => setPicker("members"),
                      },
                    })}
                  </div>
                </ComposerSurface.Host>
              </ComposerSurface.Shell>
              {problem ? (
                <p role="alert" className="mt-2 px-2 text-xs text-destructive">
                  {problem}
                </p>
              ) : null}
              {!input ? (
                <p className="mt-3 px-3 text-center text-xs text-muted-foreground">
                  <T>
                    Each model uses your quota and a separate worktree at commit{" "}
                    <Var>{baseRef?.slice(0, 8) ?? "…"}</Var>. Attach uncommitted changes to share
                    them.
                  </T>
                </p>
              ) : null}
            </div>
          </div>
        </>
      )}
      {detailsHost ? (
        <DiscussionDetailsPanel
          host={detailsHost}
          environmentId={environmentId}
          gitCwd={gitCwd ?? null}
          baseRef={input?.baseRef ?? baseRef}
          members={members}
          selections={selections}
          providers={providers}
          options={options}
          timeline={timeline}
          runActive={!!run && !ended}
          canEditModels={!ended && !busy && run?.status !== "paused"}
          audience={audience}
          onViewAudience={(value) => changeAudience(value)}
          onMemberModel={(index) => {
            setActive(index);
            setPicker("model");
          }}
          onChooseMembers={!input ? () => setPicker("members") : undefined}
        />
      ) : null}
    </>
  );
}

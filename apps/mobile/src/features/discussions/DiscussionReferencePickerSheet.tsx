import {
  matchComposerDiscussionItems,
  matchComposerThreadItems,
  type ComposerDiscussionCandidate,
} from "@t3tools/client-runtime/composerThreadItems";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  discussionContextRecord,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import * as Haptics from "expo-haptics";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { cn } from "../../lib/cn";
import { useThreadSearch } from "../../state/queries";
import { threadOpens } from "../../state/threadOpens";
import {
  MAX_MOBILE_DISCUSSION_CONVERSATION_REFERENCES,
  discussionConversationReferenceKey,
  type DiscussionConversationReference,
} from "./discussionHelpers";

const EMPTY_LINKED_ENVIRONMENTS: ReadonlyMap<EnvironmentId, string> = new Map();

export function DiscussionReferencePickerSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly currentRunId?: string | null | undefined;
  readonly threadShells: ReadonlyArray<EnvironmentThreadShell>;
  readonly discussions: ReadonlyArray<ComposerDiscussionCandidate>;
  readonly selectedReferences: ReadonlyArray<DiscussionConversationReference>;
  readonly onChangeReferences: (next: ReadonlyArray<DiscussionConversationReference>) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [now] = useState(() => Date.now());
  // Mounts older settled threads matching the query on this machine, which shells may omit.
  const threadSearch = useThreadSearch([props.environmentId], query, { titlesOnly: true });

  const selectedKeys = new Set(props.selectedReferences.map(discussionConversationReferenceKey));
  const atLimit = selectedKeys.size >= MAX_MOBILE_DISCUSSION_CONVERSATION_REFERENCES;

  const threadItems = matchComposerThreadItems(
    {
      shells: props.threadShells,
      environmentId: props.environmentId,
      linkedEnvironments: EMPTY_LINKED_ENVIRONMENTS,
      excludeThreadId: null,
      excludeDiscussionMemberThreads: true,
      allowEmptyQuery: true,
      limit: 15,
      query,
      now,
      threadOpens,
    },
    m,
  );
  const discussionItems = matchComposerDiscussionItems(
    {
      discussions: props.discussions,
      environmentId: props.environmentId,
      linkedEnvironments: EMPTY_LINKED_ENVIRONMENTS,
      excludeRunId: props.currentRunId ?? null,
      allowEmptyQuery: true,
      limit: 15,
      query,
      now,
    },
    m,
  );

  const toggleReference = (record: DiscussionConversationReference) => {
    const key = discussionConversationReferenceKey(record);
    if (selectedKeys.has(key)) {
      void Haptics.selectionAsync();
      props.onChangeReferences(
        props.selectedReferences.filter(
          (candidate) => discussionConversationReferenceKey(candidate) !== key,
        ),
      );
      return;
    }
    if (atLimit) return;
    void Haptics.selectionAsync();
    props.onChangeReferences([...props.selectedReferences, record]);
  };

  const hasResults = threadItems.length > 0 || discussionItems.length > 0;

  return (
    <Sheet onClose={props.onClose} title={gt`Reference threads or discussions`}>
      <View className="gap-3 px-4 pt-1 pb-2">
        <View className="flex-row items-center gap-2 rounded-2xl border border-border-subtle bg-grouped-card px-3 py-2">
          <SymbolView name="magnifyingglass" size={15} tintColorClassName="accent-icon-subtle" />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={gt`Search threads and discussions…`}
            className="min-w-0 flex-1 border-0 bg-transparent py-0 text-sm text-foreground"
            autoCapitalize="none"
            autoCorrect={false}
          />
          {query.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Clear search`}
              hitSlop={8}
              onPress={() => setQuery("")}
            >
              <SymbolView
                name="xmark.circle.fill"
                size={15}
                tintColorClassName="accent-icon-subtle"
              />
            </Pressable>
          ) : null}
        </View>
        <View className="flex-row items-center justify-between">
          <Text className="text-xs text-foreground-tertiary">
            {gt`Only threads and discussions on this machine can be referenced.`}
          </Text>
          <Text className="font-t3-medium text-xs text-foreground-secondary">
            {`${selectedKeys.size}/${MAX_MOBILE_DISCUSSION_CONVERSATION_REFERENCES}`}
          </Text>
        </View>
      </View>

      <SheetScrollView className="max-h-96 px-4">
        <View className="gap-4 pb-4">
          {!hasResults ? (
            <View className="items-center py-8">
              <Text
                className={cn(
                  "text-sm",
                  threadSearch.failed ? "text-destructive-foreground" : "text-foreground-tertiary",
                )}
              >
                {threadSearch.isPending
                  ? gt`Searching…`
                  : threadSearch.failed
                    ? gt`Search failed`
                    : gt`No matching threads or discussions.`}
              </Text>
            </View>
          ) : null}

          {threadItems.length > 0 ? (
            <View className="gap-1.5">
              <Text className="px-1 font-t3-semibold text-2xs uppercase text-foreground-tertiary">
                {gt`Threads`}
              </Text>
              <View className="overflow-hidden rounded-2xl border border-border-subtle bg-grouped-card">
                {threadItems.map((item, idx) => {
                  const record = threadContextRecord(item.thread, item.label);
                  const key = discussionConversationReferenceKey(record);
                  const selected = selectedKeys.has(key);
                  const disabled = !selected && atLimit;
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: selected, disabled }}
                      disabled={disabled}
                      onPress={() => toggleReference(record)}
                      className={cn(
                        "flex-row items-center gap-2.5 px-3.5 py-3 active:opacity-70",
                        idx > 0 && "border-t border-border-subtle",
                        disabled && "opacity-45",
                      )}
                    >
                      <SymbolView
                        name="text.bubble"
                        size={15}
                        tintColorClassName={selected ? "accent-primary" : "accent-icon-subtle"}
                      />
                      <Text
                        numberOfLines={1}
                        className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
                      >
                        {item.label}
                      </Text>
                      {selected ? (
                        <SymbolView
                          name="checkmark.circle.fill"
                          size={18}
                          tintColorClassName="accent-primary"
                        />
                      ) : (
                        <SymbolView
                          name="circle"
                          size={18}
                          tintColorClassName="accent-icon-subtle"
                        />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          {discussionItems.length > 0 ? (
            <View className="gap-1.5">
              <Text className="px-1 font-t3-semibold text-2xs uppercase text-foreground-tertiary">
                {gt`Discussions`}
              </Text>
              <View className="overflow-hidden rounded-2xl border border-border-subtle bg-grouped-card">
                {discussionItems.map((item, idx) => {
                  const record = discussionContextRecord(item.discussion, item.label);
                  const key = discussionConversationReferenceKey(record);
                  const selected = selectedKeys.has(key);
                  const disabled = !selected && atLimit;
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: selected, disabled }}
                      disabled={disabled}
                      onPress={() => toggleReference(record)}
                      className={cn(
                        "flex-row items-center gap-2.5 px-3.5 py-3 active:opacity-70",
                        idx > 0 && "border-t border-border-subtle",
                        disabled && "opacity-45",
                      )}
                    >
                      <SymbolView
                        name="bubble.left.and.bubble.right"
                        size={15}
                        tintColorClassName={selected ? "accent-primary" : "accent-icon-subtle"}
                      />
                      <Text
                        numberOfLines={1}
                        className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
                      >
                        {item.label}
                      </Text>
                      {selected ? (
                        <SymbolView
                          name="checkmark.circle.fill"
                          size={18}
                          tintColorClassName="accent-primary"
                        />
                      ) : (
                        <SymbolView
                          name="circle"
                          size={18}
                          tintColorClassName="accent-icon-subtle"
                        />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}
        </View>
      </SheetScrollView>

      <View className="border-t border-border-subtle px-4 pt-3 pb-4">
        <Button label={gt`Done`} onPress={props.onClose} />
      </View>
    </Sheet>
  );
}

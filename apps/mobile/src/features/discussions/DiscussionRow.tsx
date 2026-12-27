import {
  buildSidebarDiscussionMenuItems,
  discussionDisplayTitle,
  discussionLifecycleStatus,
  type SidebarDiscussionItem,
  type SidebarDiscussionMenuId,
} from "@t3tools/client-runtime/discussion";
import { discussionChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { isDiscussionPinned } from "@t3tools/contracts/workflow";
import type { MenuAction } from "@react-native-menu/menu";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyThreadReference } from "../../lib/copyThreadReference";

const MENU_ICON_BY_ID: Readonly<Record<SidebarDiscussionMenuId, Extract<AppSymbolName, string>>> = {
  "open-discussion": "bubble.left.and.bubble.right",
  "open-run": "arrow.up.right",
  "add-to-chat": "plus.bubble",
  "copy-link": "link",
  copy: "doc.on.doc",
  "copy-id": "doc.on.doc",
  "copy-path": "folder",
  pin: "pin",
  unpin: "pin.slash",
  rename: "pencil",
  archive: "archivebox",
  unarchive: "arrow.uturn.backward",
  reopen: "arrow.uturn.backward",
  delete: "trash",
};

export interface DiscussionRowProps {
  readonly item: SidebarDiscussionItem;
  readonly projectTitle: string | null;
  readonly environmentLabel: string | null;
  readonly selected?: boolean;
  readonly canOperate: boolean;
  readonly canReopen?: boolean;
  readonly busy?: boolean;
  readonly fromSearch?: boolean;
  readonly onPress: () => void;
  readonly onTogglePin: () => void;
  readonly onRename: () => void;
  readonly onArchive: () => void;
  readonly onUnarchive: () => void;
  readonly onReopen: () => void;
  readonly onDelete: () => void;
}

export function DiscussionRow(props: DiscussionRowProps) {
  const gt = useGT();
  const m = useMessages();
  const { run } = props.item;
  const status = discussionLifecycleStatus(run);
  const pinned = isDiscussionPinned(run) && status !== "archived" && status !== "ended";
  const isArchivedOrEnded = status === "archived" || status === "ended";
  const title = discussionDisplayTitle(run.title) || gt`Untitled discussion`;
  const timestamp = run.updatedAt || run.startedAt;

  const menuEntries = buildSidebarDiscussionMenuItems(
    {
      status,
      isPinned: pinned,
      canUpdate: props.canOperate,
      canReopen: props.canReopen ?? true,
      confirmsDelete: true,
      fromSearch: props.fromSearch,
      hasPath: false,
    },
    m,
  ).filter((entry) => entry.id !== "open-run");

  const menuActions: MenuAction[] = menuEntries.map((entry) => ({
    id: entry.id,
    title: entry.label,
    image: MENU_ICON_BY_ID[entry.id],
    ...(entry.children?.length
      ? {
          subactions: entry.children.map((child) => ({
            id: child.id,
            title: child.label,
            image: MENU_ICON_BY_ID[child.id],
            attributes: {
              destructive: child.destructive === true,
              disabled: props.busy === true,
            },
          })),
        }
      : {}),
    attributes: {
      destructive: entry.destructive === true,
      disabled: props.busy === true,
    },
  }));

  const handleMenuAction = (actionId: string) => {
    switch (actionId as SidebarDiscussionMenuId) {
      case "open-discussion":
        props.onPress();
        break;
      case "copy-link": {
        const target = discussionChipCopyTarget(
          { environmentId: props.item.environmentId, runId: run.runId },
          run.title,
          undefined,
          m,
        );
        void copyThreadReference(target).then((didCopy) => {
          if (!didCopy) Dialog.alert(target.failureTitle, gt`Try copying this discussion again.`);
        });
        break;
      }
      case "copy-id":
        copyTextWithHaptic(run.runId, { target: "discussion-id" });
        break;
      case "pin":
      case "unpin":
        props.onTogglePin();
        break;
      case "rename":
        props.onRename();
        break;
      case "archive":
        props.onArchive();
        break;
      case "unarchive":
        props.onUnarchive();
        break;
      case "reopen":
        props.onReopen();
        break;
      case "delete":
        props.onDelete();
        break;
      default:
        break;
    }
  };

  const statusLabel =
    status === "running"
      ? gt({ context: "discussion lifecycle status" })`Running`
      : status === "paused"
        ? gt({ context: "discussion lifecycle status" })`Paused`
        : status === "archived"
          ? gt({ context: "discussion lifecycle status" })`Archived`
          : status === "ended"
            ? gt({ context: "discussion lifecycle status" })`Ended`
            : null;

  const metaParts = [props.projectTitle, props.environmentLabel].filter((value): value is string =>
    Boolean(value && value.trim().length > 0),
  );

  return (
    <View
      className={cn(
        "mx-3 my-1 flex-row items-center rounded-2xl border border-transparent",
        props.selected ? "border-border bg-thread-selected" : "bg-card",
      )}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ selected: props.selected }}
        onPress={props.onPress}
        className="min-w-0 flex-1 flex-row items-center gap-3 px-3.5 py-3 active:opacity-75"
      >
        <View className="size-7 items-center justify-center rounded-full bg-subtle">
          {status === "running" ? (
            <View className="size-2.5 rounded-full bg-primary" />
          ) : status === "paused" ? (
            <View className="size-2.5 rounded-full bg-warning-foreground" />
          ) : pinned ? (
            <SymbolView name="pin" size={14} tintColorClassName="accent-primary" />
          ) : isArchivedOrEnded ? (
            <SymbolView name="archivebox" size={14} tintColorClassName="accent-icon-subtle" />
          ) : (
            <SymbolView
              name="bubble.left.and.bubble.right"
              size={14}
              tintColorClassName="accent-icon-muted"
            />
          )}
        </View>
        <View className="min-w-0 flex-1 gap-1">
          <Text
            numberOfLines={2}
            className={cn(
              "text-base leading-snug",
              isArchivedOrEnded
                ? "font-t3-regular text-foreground-muted"
                : "font-t3-medium text-foreground",
            )}
          >
            {title}
          </Text>
          <View className="flex-row flex-wrap items-center gap-1.5">
            {statusLabel ? (
              <View
                className={cn(
                  "rounded-full px-2 py-0.5",
                  status === "running"
                    ? "bg-update"
                    : status === "paused"
                      ? "bg-warning"
                      : "bg-subtle",
                )}
              >
                <Text
                  className={cn(
                    "font-t3-medium text-3xs",
                    status === "running"
                      ? "text-update-foreground"
                      : status === "paused"
                        ? "text-warning-foreground"
                        : "text-foreground-muted",
                  )}
                >
                  {statusLabel}
                </Text>
              </View>
            ) : null}
            {metaParts.length > 0 ? (
              <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
                {metaParts.join(" · ")}
              </Text>
            ) : null}
            {metaParts.length > 0 ? (
              <Text className="text-xs text-foreground-tertiary">·</Text>
            ) : null}
            <Text className="text-xs text-foreground-muted">
              <RelativeTime timestamp={timestamp} />
            </Text>
          </View>
        </View>
      </Pressable>

      <Menu
        actions={menuActions}
        accessibilityLabel={gt`Discussion options`}
        onPressAction={({ nativeEvent }) => handleMenuAction(nativeEvent.event)}
      >
        <View className="mr-1.5 size-10 items-center justify-center rounded-full">
          <SymbolView name="ellipsis" size={18} tintColorClassName="accent-icon-muted" />
        </View>
      </Menu>
    </View>
  );
}

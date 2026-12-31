import type {
  DiscussionHandoffSeed,
  resolveDiscussionHandoffBase,
} from "@t3tools/client-runtime/discussion";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react";
import { MessagesSquareIcon } from "lucide-react";
import type { ComponentProps, ReactNode, RefObject } from "react";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { Button } from "../ui/button";
import { ChatCanvas } from "./ChatCanvas";
import type { ChatComposerHandle, ChatComposerProps } from "./ChatComposer";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import DiscussionChat from "./DiscussionChat";
import type { DiscussionWorkspaceHostProps } from "./DiscussionRoomSidebar";

declare module "@tanstack/react-router" {
  interface HistoryState {
    discussionHandoff?: DiscussionHandoffSeed;
  }
}

export interface DiscussionState {
  readonly threadKey: string;
  readonly open: boolean;
  readonly runId: string | null;
  readonly draft: ReturnType<ChatComposerHandle["getSendContext"]> | null;
  readonly inheritThreadBaseRef?: boolean | undefined;
  readonly handoff?: DiscussionHandoffSeed | undefined;
}

export interface DiscussionHandle {
  find: () => void;
  closeFind: () => void;
  editor: () => ChatComposerHandle | null;
  addPreview: (
    annotation: ReturnType<ChatComposerHandle["getSendContext"]>["previewAnnotations"][number],
    image: ReturnType<ChatComposerHandle["getSendContext"]>["images"][number] | null,
  ) => void;
  toggleModelPicker: () => void;
  stop: () => boolean;
}

export interface DiscussionProps {
  readonly renderComposer: (overrides: Partial<ChatComposerProps>) => ReactNode;
  readonly gitCwd: ChatComposerProps["gitCwd"];
  readonly hostThreadRef?: ScopedThreadRef | null | undefined;
  readonly controls: RefObject<DiscussionHandle | null>;
  readonly environmentId: EnvironmentId;
  readonly project: ProjectId;
  readonly baseRef: string | null;
  readonly handoffBase?:
    | (ReturnType<typeof resolveDiscussionHandoffBase> & { readonly pending: boolean })
    | undefined;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly state: DiscussionState;
  readonly onRunChange: (runId: string | null) => void;
  readonly onHandoff: (seed: DiscussionHandoffSeed) => void;
  readonly workspaceHost: DiscussionWorkspaceHostProps | null;
  readonly findOpen: boolean;
  readonly onFindOpenChange: (open: boolean) => void;
  readonly onOpenProviderSetup: (instanceId: ProviderInstanceId) => void;
  readonly onAddProvider?: (() => void) | undefined;
  readonly onUsageLimitsCommand?: (() => void) | undefined;
  readonly usageLimitsBanner?: ComposerBannerStackItem | null | undefined;
}

export function DiscussionButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  const gt = useGT();
  return (
    <Button
      variant={open ? "secondary" : "ghost-muted"}
      size="xs"
      aria-label={gt`Multi-agent discussion`}
      aria-pressed={open}
      onClick={onClick}
    >
      <MessagesSquareIcon aria-hidden />
      <span className="max-sm:hidden">{gt`Discuss`}</span>
    </Button>
  );
}

export function ChatBody({
  discussion,
  canvas,
  children,
}: {
  discussion: DiscussionProps | null;
  canvas?: Omit<ComponentProps<typeof ChatCanvas>, "children"> | undefined;
  children: ReactNode;
}) {
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      {discussion ? (
        canvas ? (
          <ChatCanvas {...canvas}>
            <DiscussionChat key={discussion.state.threadKey} {...discussion} />
          </ChatCanvas>
        ) : (
          <DiscussionChat key={discussion.state.threadKey} {...discussion} />
        )
      ) : (
        children
      )}
    </div>
  );
}

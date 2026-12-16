import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { MessagesSquareIcon } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { Button } from "../ui/button";
import type { ChatComposerHandle, ChatComposerProps } from "./ChatComposer";
import DiscussionChat from "./DiscussionChat";

export interface DiscussionState {
  readonly threadKey: string;
  readonly open: boolean;
  readonly runId: string | null;
  readonly draft: ReturnType<ChatComposerHandle["getSendContext"]> | null;
}

export interface DiscussionHandle {
  find: () => void;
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
  readonly controls: RefObject<DiscussionHandle | null>;
  readonly environmentId: EnvironmentId;
  readonly project: ProjectId;
  readonly baseRef: string | null;
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly state: DiscussionState;
  readonly onRunChange: (runId: string | null) => void;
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
  children,
}: {
  discussion: DiscussionProps | null;
  children: ReactNode;
}) {
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      {discussion ? <DiscussionChat key={discussion.state.threadKey} {...discussion} /> : children}
    </div>
  );
}

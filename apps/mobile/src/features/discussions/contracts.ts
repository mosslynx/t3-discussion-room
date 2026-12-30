import type { DiscussionHandoffSeed } from "@t3tools/client-runtime/discussion";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ReactNode } from "react";

export type DiscussionRouteParams = {
  readonly environmentId: string;
  readonly runId?: string;
  readonly mode?: "new";
  readonly projectId?: string;
  readonly baseRef?: string;
  readonly sourceThreadId?: string;
  readonly handoff?: DiscussionHandoffSeed;
  readonly invalidLinkReason?: string;
};

export type DiscussionModelPickerRouteParams = { readonly sessionId?: string } | undefined;

export type DiscussionListMode = "threads" | "discussions";

export type DiscussionAudience = readonly number[] | null;

export type DiscussionResponseMode = "normal" | "free" | "independent";

export interface DiscussionModeSwitchProps {
  readonly className?: string;
}

export interface DiscussionListPaneProps {
  readonly searchQuery: string;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly visible: boolean;
}

export interface DiscussionSidebarPaneProps {
  readonly width: number;
  readonly visible: boolean;
  readonly searchQuery: string;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onRequestVisibility: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenEnvironmentSettings: () => void;
  readonly topSlot?: ReactNode;
}

export interface DiscussionRoomViewProps {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}

export interface DiscussionModelPickerSession {
  readonly sessionId: string;
  readonly ownerKey: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly cwd: string | null;
  readonly lockedProviderInstanceId?: ProviderInstanceId | undefined;
  /** When true, only models belonging to `lockedProviderInstanceId` are shown. */
  readonly strictInstanceLock?: boolean | undefined;
  readonly selectedModel: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly onSelectModel: (selection: ModelSelection) => void;
  readonly onUpdateOptionSelections: (options: ReadonlyArray<ProviderOptionSelection>) => void;
  readonly onUpdateRuntimeMode?: ((mode: RuntimeMode) => void) | undefined;
}

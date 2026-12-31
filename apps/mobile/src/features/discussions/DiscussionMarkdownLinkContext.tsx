import { StackActions, useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { createContext, useContext, useState, type ReactNode } from "react";

import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { VideoPreviewModal, type VideoPreviewSource } from "../../components/ui/VideoPreviewModal";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import { resolveMarkdownMediaPreview } from "../../lib/markdownMedia";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { appAtomRegistry } from "../../state/atom-registry";
import { readThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { fileRoutePathSegments, resolveFileLinkPath } from "../files/filePath";

export interface DiscussionMarkdownLinkTarget {
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadId?: ThreadId | string | null | undefined;
  readonly cwd?: string | null | undefined;
  readonly imageEmbed?: boolean | undefined;
}

type DiscussionMarkdownLinkOpener = (href: string, target?: DiscussionMarkdownLinkTarget) => void;

const DiscussionMarkdownLinkContext = createContext<DiscussionMarkdownLinkOpener | null>(null);

export function DiscussionMarkdownLinkProvider(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | null;
  readonly children: ReactNode;
}) {
  const navigation = useNavigation();
  const [expandedFile, setExpandedFile] = useState<FilePreviewSource | null>(null);
  const [expandedVideo, setExpandedVideo] = useState<VideoPreviewSource | null>(null);

  const openLink: DiscussionMarkdownLinkOpener = (href, target) => {
    const stepEnvId = target?.environmentId ?? props.environmentId;
    const rawThreadId = target?.threadId?.trim();
    const stepThreadId = rawThreadId ? ThreadId.make(rawThreadId) : undefined;
    const stepCwd =
      target?.cwd ??
      (stepThreadId
        ? readThreadShell(scopeThreadRef(stepEnvId, stepThreadId))?.worktreePath
        : null) ??
      props.workspaceRoot;

    const media = resolveMarkdownMediaPreview(href, {
      environmentId: stepEnvId,
      threadId: stepThreadId,
      workspaceRoot: stepCwd,
      imageEmbed: target?.imageEmbed,
    });
    if (media && media.kind !== "file") {
      void Haptics.selectionAsync();
      if (media.kind === "video") {
        setExpandedVideo(media.source);
      } else {
        setExpandedFile(media.source);
      }
      return;
    }

    const fileLink = resolveMarkdownLinkPresentation(href);
    if (fileLink.kind === "file") {
      const homeDirectory = appAtomRegistry.get(
        serverEnvironment.configValueAtom(stepEnvId),
      )?.homeDirectory;
      const resolvedPath = resolveFileLinkPath(stepCwd, fileLink.path, homeDirectory);
      if (resolvedPath !== null) {
        const params = {
          environmentId: String(stepEnvId),
          path: fileRoutePathSegments(projectPanelPath(resolvedPath)),
          ...(fileLink.line ? { line: String(fileLink.line) } : {}),
        };
        if (stepThreadId) {
          void Haptics.selectionAsync();
          navigation.navigate("ThreadFile", { ...params, threadId: String(stepThreadId) });
          return;
        }
        if (stepCwd !== null) {
          void Haptics.selectionAsync();
          navigation.dispatch(
            StackActions.push("NewTaskFile", {
              ...params,
              cwd: stepCwd,
            }),
          );
          return;
        }
      }
    }

    void tryOpenWebLink(href);
  };

  return (
    <DiscussionMarkdownLinkContext.Provider value={openLink}>
      {props.children}
      <FilePreviewModal source={expandedFile} onRequestClose={() => setExpandedFile(null)} />
      <VideoPreviewModal source={expandedVideo} onRequestClose={() => setExpandedVideo(null)} />
    </DiscussionMarkdownLinkContext.Provider>
  );
}

export function useDiscussionMarkdownLinkOpener(
  target?: DiscussionMarkdownLinkTarget,
): (href: string) => void {
  const opener = useContext(DiscussionMarkdownLinkContext);
  if (!opener) {
    return (href: string) => {
      void tryOpenWebLink(href);
    };
  }
  return (href: string) => opener(href, target);
}

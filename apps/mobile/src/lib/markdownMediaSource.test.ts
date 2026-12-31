import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { resolveMobileMarkdownMediaSource } from "./markdownMediaSource";

describe("mobile Markdown draft media", () => {
  it("keeps thread authorization when a thread exists", () => {
    const threadId = ThreadId.make("markdown-thread");
    expect(
      resolveMobileMarkdownMediaSource("image.png", { threadId, workspaceRoot: "/project" }),
    ).toMatchObject({ resource: { _tag: "media-file", threadId, path: "/project/image.png" } });
  });

  it("resolves absolute file:// worktree media links via draft-workspace-file when no threadId exists", () => {
    expect(
      resolveMobileMarkdownMediaSource(
        "file:///C:/Users/yz/T3DiscussionRoom/profile/worktrees/game/discussion-1/preview.mp4",
        { threadId: undefined, workspaceRoot: "E:/myproject/game" },
      ),
    ).toMatchObject({
      kind: "video",
      access: "environment",
      resource: {
        _tag: "draft-workspace-file",
        cwd: "E:/myproject/game",
        path: "C:/Users/yz/T3DiscussionRoom/profile/worktrees/game/discussion-1/preview.mp4",
      },
    });
  });
});

import {
  discussionChipCopyTarget,
  threadChipCopyTarget,
} from "@t3tools/client-runtime/thread-reference";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextClipboardFragment } from "@t3tools/contracts/composerContextClipboard";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import {
  discussionContextRecord,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import { describe, expect, it, vi } from "vite-plus/test";

import { serverEnvironment } from "~/state/server";
import { importPastedComposerText, readPastedComposerClipboard } from "./composerInlineTokenPaste";

const thread = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};
const discussion = {
  environmentId: EnvironmentId.make("env-1"),
  runId: "run-1",
};
const clipboard = (data: Record<string, string>) =>
  readPastedComposerClipboard({ getData: (type) => data[type] ?? "" });
const chip = (title: string) =>
  `[${title}](t3-context://v1/thread/${threadContextRecord(thread, title).contextId})`;
const discussionChip = (title: string) =>
  `[${title}](t3-context://v1/discussion/${discussionContextRecord(discussion, title).contextId})`;

/** Imports every record it is offered, as the composer does for a thread its agent can read. */
const importAll =
  (imported: Array<ComposerContextClipboardFragment>) =>
  (fragment: ComposerContextClipboardFragment) => {
    imported.push(fragment);
    return new Map(fragment.records.map((record) => [record.contextId, record.contextId]));
  };

describe("importPastedComposerText", () => {
  it("pastes a copied thread link back as the chip it was copied from", () => {
    const target = threadChipCopyTarget(thread, "Fix the login flow");
    const imported: Array<ComposerContextClipboardFragment> = [];
    const paste = clipboard({
      "text/plain": `See ${target.value}`,
      [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment(target.fragment!)!,
    });
    expect(paste.hasCopiedContext).toBe(true);
    const text = importPastedComposerText(paste, importAll(imported));
    expect(text).toBe(`See ${chip("Fix the login flow")}`);
    expect(imported.map((fragment) => fragment.records)).toEqual([target.fragment!.records]);
  });

  it("only keeps the paste inline when it references the copied thread on its machine", () => {
    const target = threadChipCopyTarget(thread, "Fix the login flow");
    const other = "https://app.t3.codes/threads/env-2/thread-1";
    const paste = (text: string) =>
      clipboard({
        "text/plain": text,
        [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment(target.fragment!)!,
      });
    expect(paste(other).hasCopiedContext).toBe(false);
    expect(paste(`${target.value} ${other}`).hasCopiedContext).toBe(true);
    expect(paste(`${other} ${target.value}`).hasCopiedContext).toBe(true);
  });

  it("makes a chip of a v2 link pasted without T3's clipboard format", () => {
    const text = importPastedComposerText(
      clipboard({ "text/plain": "[Login](t3-thread://v2/env-1/thread-1)" }),
      importAll([]),
    );
    expect(text).toBe(chip("Login"));
    const withBrackets = clipboard({
      "text/plain": String.raw`[Fix \[login\]](https://app.t3.codes/threads/env-1/thread-1)`,
    });
    expect(importPastedComposerText(withBrackets, importAll([]))).toBe(chip("Fix login"));
  });

  it("keeps pasted thread links as plain text when thread context import is declined", () => {
    const target = threadChipCopyTarget(thread, "Fix the login flow");
    const pasted = clipboard({
      "text/plain": `See ${target.value}`,
      [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment(target.fragment!)!,
    });
    expect(importPastedComposerText(pasted, () => new Map())).toBe(`See ${target.value}`);
    const plainLink = clipboard({
      "text/plain": "Check https://app.t3.codes/threads/env-1/thread-1 please",
    });
    expect(importPastedComposerText(plainLink, () => new Map())).toBe(
      "Check https://app.t3.codes/threads/env-1/thread-1 please",
    );
  });

  it("pastes a copied discussion link back as a chip and keeps plain text when declined", () => {
    const target = discussionChipCopyTarget(discussion, "API design debate");
    const imported: Array<ComposerContextClipboardFragment> = [];
    const pasted = clipboard({
      "text/plain": `See ${target.value}`,
      [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment(target.fragment!)!,
    });
    expect(importPastedComposerText(pasted, importAll(imported))).toBe(
      `See ${discussionChip("API design debate")}`,
    );
    expect(imported.map((fragment) => fragment.records)).toEqual([target.fragment!.records]);

    // Declined imports (e.g. inside a discussion composer or unreachable machine) stay plain text.
    expect(importPastedComposerText(pasted, () => new Map())).toBe(`See ${target.value}`);

    const bareDeepLink = clipboard({
      "text/plain": "Check t3code://discussions/env-1/run-1 please",
    });
    expect(importPastedComposerText(bareDeepLink, importAll([]))).toBe(
      `Check ${discussionChip("Discussion")} please`,
    );

    const spy = vi
      .spyOn(serverEnvironment, "readCachedDiscussionTitle")
      .mockReturnValue("Cached architecture review");
    try {
      const bareWithCachedTitle = clipboard({
        "text/plain": "Check t3code://discussions/env-1/run-1 please",
      });
      expect(importPastedComposerText(bareWithCachedTitle, importAll([]))).toBe(
        `Check ${discussionChip("Cached architecture review")} please`,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("imports CRLF and CR clipboard text with LF line breaks", () => {
    expect(
      importPastedComposerText(clipboard({ "text/plain": "x\r\n\r\ny\rz" }), () => new Map()),
    ).toBe("x\n\ny\nz");
  });
});

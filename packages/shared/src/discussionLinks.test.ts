import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  formatHostedDiscussionLink,
  hostedDiscussionLink,
  parseDiscussionLinkHref,
  replaceDiscussionLinks,
} from "./discussionLinks.ts";

const env = EnvironmentId.make("env-1");

describe("discussionLinks", () => {
  it("formats and parses hosted, custom-origin, relative, and desktop scheme links", () => {
    const hosted = hostedDiscussionLink({ environmentId: env, runId: "run.1:abc" });
    expect(hosted).toBe("https://app.t3.codes/discussions/env-1/run%2E1%3Aabc");
    expect(parseDiscussionLinkHref(hosted)).toEqual({
      environmentId: env,
      runId: "run.1:abc",
      hosted: true,
    });

    expect(
      parseDiscussionLinkHref("https://t3.internal/discussions/env-1/run-2", [
        "https://t3.internal",
      ]),
    ).toEqual({
      environmentId: env,
      runId: "run-2",
      hosted: true,
    });
    expect(parseDiscussionLinkHref("https://t3.internal/discussions/env-1/run-2")).toBeNull();

    expect(parseDiscussionLinkHref("/discussions/env-1/run-3")).toEqual({
      environmentId: env,
      runId: "run-3",
      hosted: true,
    });

    expect(parseDiscussionLinkHref("t3code://discussions/env-1/run-4")).toEqual({
      environmentId: env,
      runId: "run-4",
    });
    expect(parseDiscussionLinkHref("t3code-dev://discussions/env-1/run-4")).toEqual({
      environmentId: env,
      runId: "run-4",
    });

    expect(parseDiscussionLinkHref("https://app.t3.codes/discussions/env-1")).toBeNull();
    expect(
      parseDiscussionLinkHref("https://app.t3.codes/discussions/env-1/run-1/extra"),
    ).toBeNull();
    expect(parseDiscussionLinkHref("https://app.t3.codes/discussions/env-1/run-1?a=1")).toBeNull();
    expect(parseDiscussionLinkHref("t3-discussion://v1/env-1/run-1")).toBeNull();
  });

  it("formats markdown links escaping label punctuation", () => {
    expect(
      formatHostedDiscussionLink({ environmentId: env, runId: "run-1" }, "Review [auth] flow"),
    ).toBe(String.raw`[Review \[auth\] flow](https://app.t3.codes/discussions/env-1/run-1)`);
  });

  it("rewrites markdown, autolink, and bare links while skipping inline and fenced code", () => {
    const markdown = [
      "See [Arch](https://app.t3.codes/discussions/env-1/run-1) and https://app.t3.codes/discussions/env-1/run-2.",
      "Deep: t3code://discussions/env-1/run-3? and <https://app.t3.codes/discussions/env-1/run-4>",
      "Keep `https://app.t3.codes/discussions/env-1/run-5` literal.",
      "```",
      "https://app.t3.codes/discussions/env-1/run-6",
      "t3code://discussions/env-1/run-7",
      "```",
    ].join("\n");

    const rewritten = replaceDiscussionLinks(
      markdown,
      (link, label) => `<${link.runId}:${label ?? "bare"}>`,
    );

    expect(rewritten).toBe(
      [
        "See <run-1:Arch> and <run-2:bare>.",
        "Deep: <run-3:bare>? and <run-4:bare>",
        "Keep `https://app.t3.codes/discussions/env-1/run-5` literal.",
        "```",
        "https://app.t3.codes/discussions/env-1/run-6",
        "t3code://discussions/env-1/run-7",
        "```",
      ].join("\n"),
    );
  });
});

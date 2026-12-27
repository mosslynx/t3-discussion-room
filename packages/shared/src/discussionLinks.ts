import { EnvironmentId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { DEFAULT_HOSTED_APP_URL } from "./connectAuth.ts";
import { UNFINISHED_DRIVE_PATH } from "./markdownLinks.ts";
import { remarkKeepWindowsPaths } from "./markdownWindowsPaths.ts";
import { parseUrl } from "./url.ts";

export interface DiscussionLinkRef {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}

export interface DiscussionLink extends DiscussionLinkRef {
  readonly hosted?: boolean;
}

const APP_SCHEME = /^t3code(?:-[a-z]+)?:$/;
const HOSTED_SEGMENT = "[A-Za-z0-9_%-]+(?:\\.+[A-Za-z0-9_%-]+)*";
const HOSTED_PATH = new RegExp(`^(${HOSTED_SEGMENT})/(${HOSTED_SEGMENT})/?$`);
const TRAILING_PUNCTUATION = String.raw`?!.,:;*_~'")`;
const BARE_DISCUSSION_URL = new RegExp(
  String.raw`(?<![A-Za-z0-9%/?#=&@+-])((?:https?:\/\/[^\s<>()]+|t3code(?:-[a-z]+)?:\/\/discussions)\/${HOSTED_SEGMENT}\/${HOSTED_SEGMENT})(?!(?:[${TRAILING_PUNCTUATION}]|&[A-Za-z]+;)*(?:[\w%/#+=@$-]|&(?![A-Za-z]+;)))`,
  "gi",
);
const DISCUSSION_HINT = /\/discussions\/|t3code(?:-[a-z]+)?:\/\/discussions\//i;

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeRunId = Schema.decodeUnknownOption(
  TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
);

// Escapes even URL-safe punctuation, so a sentence's closing period never reads as part of an id.
const hostedSegment = (id: string) =>
  encodeURIComponent(id).replace(
    /[.!~*'()]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** Opens the discussion from anywhere: hosted app, desktop app, or mobile app. */
export function hostedDiscussionLink(
  ref: DiscussionLinkRef,
  origin = DEFAULT_HOSTED_APP_URL,
): string {
  const path = `/discussions/${hostedSegment(ref.environmentId)}/${hostedSegment(ref.runId)}`;
  return new URL(path, origin).toString();
}

const linkLabel = (label: string | undefined) =>
  label
    ?.replace(/\s+/g, " ")
    .trim()
    .replace(/[[\]\\*_`~<&|$]/g, (character, index: number, text: string) =>
      UNFINISHED_DRIVE_PATH.test(text.slice(text.lastIndexOf(" ", index) + 1, index))
        ? `&#${character.charCodeAt(0)};`
        : `\\${character}`,
    );

/** What a person copies out of T3 Code: a Markdown link that opens the discussion anywhere. */
export function formatHostedDiscussionLink(
  ref: DiscussionLinkRef,
  label: string,
  origin?: string,
): string {
  const href = hostedDiscussionLink(ref, origin);
  const cleaned = linkLabel(label);
  return cleaned ? `[${cleaned}](${href})` : href;
}

function parseDiscussionPath(path: string, hosted: boolean): DiscussionLink | null {
  const match = HOSTED_PATH.exec(path);
  if (!match) return null;
  try {
    const environmentId = Option.getOrNull(decodeEnvironmentId(decodeURIComponent(match[1]!)));
    const runId = Option.getOrNull(decodeRunId(decodeURIComponent(match[2]!)));
    if (environmentId === null || runId === null || runId.includes("/")) return null;
    return hosted ? { environmentId, runId, hosted: true } : { environmentId, runId };
  } catch {
    return null;
  }
}

export function parseDiscussionLinkHref(
  href: string,
  extraOrigins: ReadonlyArray<string> = [],
): DiscussionLink | null {
  const trimmed = href.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/discussions/")) {
    if (trimmed.includes("?") || trimmed.includes("#")) return null;
    return parseDiscussionPath(trimmed.slice("/discussions/".length), true);
  }
  const url = parseUrl(trimmed);
  if (!url || url.search || url.hash) return null;
  if (APP_SCHEME.test(url.protocol)) {
    if (url.host !== "discussions" || !url.pathname.startsWith("/")) return null;
    return parseDiscussionPath(url.pathname.slice(1), false);
  }
  if (url.origin === "null" || !url.pathname.startsWith("/discussions/")) return null;
  const allowedOrigins = [DEFAULT_HOSTED_APP_URL, ...extraOrigins];
  if (!allowedOrigins.some((origin) => parseUrl(origin)?.origin === url.origin)) return null;
  return parseDiscussionPath(url.pathname.slice("/discussions/".length), true);
}

const markdownParser = unified().use(remarkParse).use(remarkGfm).use(remarkKeepWindowsPaths);

const plainText = (node: Nodes): string =>
  node.type === "break"
    ? " "
    : "value" in node
      ? node.value
      : "children" in node
        ? node.children.map(plainText).join("")
        : "alt" in node
          ? (node.alt ?? "")
          : "";

const SKIPPED_NODES = new Set(["code", "inlineCode", "html", "definition", "yaml", "toml"]);

/** Rewrites each discussion link outside code spans and fenced code blocks. */
export function replaceDiscussionLinks(
  markdown: string,
  replace: (link: DiscussionLink, label: string | undefined) => string | undefined,
  extraOrigins: ReadonlyArray<string> = [],
): string {
  if (!DISCUSSION_HINT.test(markdown)) return markdown;
  if (markdown.startsWith("\uFEFF")) {
    return `\uFEFF${replaceDiscussionLinks(markdown.slice(1), replace, extraOrigins)}`;
  }

  const tree = markdownParser.parse(markdown);
  const edits: Array<{ start: number; end: number; replacement: string }> = [];

  const visit = (node: Nodes) => {
    if (SKIPPED_NODES.has(node.type)) return;
    if (node.type === "link") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) {
        const link = parseDiscussionLinkHref(node.url, extraOrigins);
        if (link !== null) {
          const source = markdown.slice(start, end);
          const label = source.startsWith("[") ? plainText(node) : undefined;
          const rewritten = replace(link, label);
          if (rewritten !== undefined) {
            edits.push({ start, end, replacement: rewritten });
          }
        }
      }
      return;
    }
    if (node.type === "text") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) {
        const source = markdown.slice(start, end);
        BARE_DISCUSSION_URL.lastIndex = 0;
        for (
          let match = BARE_DISCUSSION_URL.exec(source);
          match !== null;
          match = BARE_DISCUSSION_URL.exec(source)
        ) {
          const rawUrl = match[1]!;
          const link = parseDiscussionLinkHref(rawUrl, extraOrigins);
          if (link === null) continue;
          const rewritten = replace(link, undefined);
          if (rewritten === undefined) continue;
          edits.push({
            start: start + match.index,
            end: start + match.index + rawUrl.length,
            replacement: rewritten,
          });
        }
      }
      return;
    }
    if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };

  visit(tree);
  if (edits.length === 0) return markdown;
  edits.sort((a, b) => a.start - b.start);

  let result = "";
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    result += markdown.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  return result + markdown.slice(cursor);
}

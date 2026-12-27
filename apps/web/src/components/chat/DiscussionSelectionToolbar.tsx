import { useAtomValue } from "@effect/atom-react";
import { ASSISTANT_CITATION_MAX_TEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import { useGT } from "gt-react";
import { QuoteIcon, ReplyIcon } from "lucide-react";
import { use, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { resolveShortcutCommand } from "~/keybindings";
import { isEditableFocused } from "~/lib/editableFocus";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
} from "~/lib/selectionActions";
import { MARKDOWN_CHROME_SELECTOR, mathWrapperOf } from "@t3tools/shared/markdownClipboard";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { Button } from "../ui/button";
import { usePortalContainer } from "../ui/portal-container";
import { BackgroundThreadContext, HiddenThreadContext } from "./backgroundThread";
import { createDiscussionDraftQuote, type DiscussionDraftQuote } from "./discussion.logic";

const CONTEXT_CHIP_SELECTOR = "[data-context-chip]";
const CONTROL_SELECTOR = `button:not(${CONTEXT_CHIP_SELECTOR}), input, textarea, select, [role=button]:not(${CONTEXT_CHIP_SELECTOR}), [contenteditable]`;
const EXCLUDED_SELECTOR = `${CONTROL_SELECTOR}, ${MARKDOWN_CHROME_SELECTOR}, [hidden], [aria-hidden=true], script, style, template, noscript, svg`;
const BLOCK_SELECTOR =
  "address, article, aside, blockquote, dd, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, table, tr, ul";
const TABLE_CELL_SELECTOR = "td, th";

export interface CapturedDiscussionSelection {
  readonly quotes: readonly DiscussionDraftQuote[];
  readonly singleMember: number | null;
  readonly placement: Pick<
    Parameters<typeof resolveSelectionToolbarPosition>[0],
    "bounds" | "selection" | "anchorLeft"
  >;
}

function isExcludedText(node: Text): boolean {
  const element = mathWrapperOf(node.parentElement) ?? node.parentElement;
  if (!element) return true;
  if (element.closest(EXCLUDED_SELECTOR)) return true;
  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  const chip = element.closest(CONTEXT_CHIP_SELECTOR);
  // Interactive context chips use <button>, whose UA stylesheet sets user-select: none.
  const styleTarget = chip ? chip.parentElement : element;
  return !!styleTarget && view.getComputedStyle(styleTarget).userSelect === "none";
}

function extractRangeTextWithinSource(source: HTMLElement, range: Range): string {
  const doc = source.ownerDocument;
  const clipped = doc.createRange();
  clipped.selectNodeContents(source);
  if (range.compareBoundaryPoints(Range.START_TO_START, clipped) > 0) {
    clipped.setStart(range.startContainer, range.startOffset);
  }
  if (range.compareBoundaryPoints(Range.END_TO_END, clipped) < 0) {
    clipped.setEnd(range.endContainer, range.endOffset);
  }
  if (clipped.collapsed) return "";

  const parts: string[] = [];
  let separator: "" | "\n" | "\t" = "";
  const setSeparator = (next: "\n" | "\t") => {
    if (next === "\n" || separator === "") separator = next;
  };
  const append = (text: string) => {
    if (!text) return;
    if (separator && parts.length > 0) parts.push(separator);
    separator = "";
    parts.push(text);
  };
  const visit = (node: Node) => {
    if (!clipped.intersectsNode(node)) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      if (isExcludedText(textNode)) return;
      const start = textNode === clipped.startContainer ? clipped.startOffset : 0;
      const end = textNode === clipped.endContainer ? clipped.endOffset : textNode.length;
      if (end > start) append(textNode.data.slice(start, end));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (element.matches(EXCLUDED_SELECTOR)) return;
    const block = element.matches(BLOCK_SELECTOR);
    const cell = !block && element.matches(TABLE_CELL_SELECTOR);
    if (block || element.tagName === "BR") setSeparator("\n");
    else if (cell) setSeparator("\t");
    if (element.matches("[data-markdown-math]")) {
      append(element.getAttribute("data-markdown-copy")?.trim() ?? "");
    } else {
      for (const child of element.childNodes) visit(child);
    }
    if (block) setSeparator("\n");
    else if (cell) setSeparator("\t");
  };
  visit(source);
  return parts.join("");
}

export function captureDiscussionTextSelection(
  viewport: HTMLElement,
  selection: Selection | null,
): CapturedDiscussionSelection | null {
  if (selection === null || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  if (!viewport.contains(range.startContainer) && !viewport.contains(range.endContainer)) {
    return null;
  }
  const viewportRect = viewport.getBoundingClientRect();
  const rect = range.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return null;
  if (!isSelectionRectVisible(rect, [viewportRect])) return null;

  const sources = viewport.querySelectorAll<HTMLElement>("[data-discussion-quote-source]");
  const quotes: DiscussionDraftQuote[] = [];
  const memberSet = new Set<number>();
  let hasNonMemberSource = false;
  let anchorLeft: number | null = null;

  for (const source of sources) {
    if (!range.intersectsNode(source)) continue;
    const sourceId = source.dataset.discussionQuoteSource?.trim();
    if (!sourceId) continue;
    const selectedText = extractRangeTextWithinSource(source, range);
    const quote = createDiscussionDraftQuote({
      sourceId,
      author: source.dataset.discussionQuoteAuthor?.trim() || null,
      text: selectedText,
    });
    if (!quote) continue;
    if (anchorLeft === null) anchorLeft = source.getBoundingClientRect().left;
    quotes.push(quote);
    const rawMember = source.dataset.discussionQuoteMember;
    if (rawMember !== undefined && /^\d+$/.test(rawMember)) {
      memberSet.add(Number(rawMember));
    } else {
      hasNonMemberSource = true;
    }
  }

  if (quotes.length === 0 || anchorLeft === null) return null;
  const singleMember =
    !hasNonMemberSource && memberSet.size === 1 ? ([...memberSet][0] ?? null) : null;
  return {
    quotes,
    singleMember,
    placement: {
      bounds: viewportRect,
      selection: rect,
      anchorLeft,
    },
  };
}

export function DiscussionSelectionToolbar({
  viewport,
  privateLabel,
  currentPrivateMember,
  removedMembers,
  onCite,
  onCiteInPrivate,
}: {
  readonly viewport: HTMLElement | null;
  readonly privateLabel: string;
  readonly currentPrivateMember: number | null;
  readonly removedMembers?: ReadonlySet<number> | undefined;
  readonly onCite?: ((quotes: readonly DiscussionDraftQuote[]) => void) | undefined;
  readonly onCiteInPrivate?:
    | ((member: number, quotes: readonly DiscussionDraftQuote[]) => void)
    | undefined;
}) {
  const [selection, setSelection] = useState<CapturedDiscussionSelection | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const citeButtonRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const backgroundThread = use(BackgroundThreadContext);
  const hiddenThread = use(HiddenThreadContext);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const gt = useGT();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const toolbar = toolbarRef.current;
    if (!toolbar || event.isComposing || event.defaultPrevented) return;
    const citeButton = citeButtonRef.current;
    if (citeButton && !citeButton.disabled) {
      const context = { editableFocus: isEditableFocused(event.target) };
      if (
        resolveShortcutCommand(event, keybindings, { context }) === "chat.citeSelection" &&
        (!context.editableFocus ||
          (viewport !== null && captureDiscussionTextSelection(viewport, view.getSelection())))
      ) {
        event.preventDefault();
        event.stopPropagation();
        citeButton.click();
        return;
      }
    }
    if (
      backgroundThread ||
      toolbar.contains(event.target as Node) ||
      event.key !== "Tab" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }
    const action = toolbar.querySelector<HTMLButtonElement>("button:enabled");
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action.focus({ preventScroll: true });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and places it beside the selection before paint
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection) return;
    const viewportSize = { width: view.innerWidth, height: view.innerHeight };
    toolbar.style.left = "0px";
    toolbar.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: selection.placement.bounds, viewport: viewportSize })}px`;
    const position = resolveSelectionToolbarPosition({
      ...selection.placement,
      size: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
      viewport: viewportSize,
    });
    toolbar.style.left = `${position.x}px`;
    toolbar.style.top = `${position.y}px`;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange and keydown to track text selections in the discussion viewport
  useEffect(() => {
    if (!viewport) return;
    const clear = () => setSelection(null);
    const update = () => {
      const captured = captureDiscussionTextSelection(viewport, view.getSelection());
      if (!captured) {
        clear();
        return;
      }
      setSelection(captured);
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      allowInteractiveSelector: "[data-discussion-quote-source] [data-context-chip]",
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    if (!hiddenThread) view.document.addEventListener("keydown", handleKeyDown, true);
    view.document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      view.document.removeEventListener("keydown", handleKeyDown, true);
      view.document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [hiddenThread, view, viewport]);

  if (!selection) return null;
  const totalChars = selection.quotes.reduce((sum, item) => sum + item.text.length, 0);
  const tooLong = totalChars > ASSISTANT_CITATION_MAX_TEXT_LENGTH * 3;
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  const canCiteInPrivate =
    onCiteInPrivate !== undefined &&
    selection.singleMember !== null &&
    selection.singleMember !== currentPrivateMember &&
    !(removedMembers?.has(selection.singleMember) ?? false);
  if (!onCite && !canCiteInPrivate) return null;

  const cite = () => {
    if (tooLong || !onCite) return;
    onCite(selection.quotes);
    view.getSelection()?.removeAllRanges();
    dismiss();
  };
  const citeInPrivate = () => {
    if (tooLong || !canCiteInPrivate || selection.singleMember === null) return;
    onCiteInPrivate?.(selection.singleMember, selection.quotes);
    view.getSelection()?.removeAllRanges();
    dismiss();
  };

  return createPortal(
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={gt`Selection actions`}
      className="fixed z-50 flex flex-wrap gap-0.5 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      {onCite ? (
        <Button
          ref={citeButtonRef}
          type="button"
          size="sm"
          variant="ghost"
          disabled={tooLong}
          data-discussion-cite-action={tooLong ? "disabled" : "enabled"}
          aria-label={tooLong ? gt`Selection is too long to cite` : gt`Cite selection in composer`}
          onClick={cite}
        >
          <QuoteIcon aria-hidden="true" />
          {tooLong
            ? gt`Shorten selection`
            : selection.quotes.length > 1
              ? gt({
                  context: "verb, button that quotes multiple selected discussion excerpts",
                })`Cite (${{ count: selection.quotes.length }})`
              : gt({ context: "verb, button that quotes the selected text" })`Cite`}
        </Button>
      ) : null}
      {canCiteInPrivate ? (
        <Button type="button" size="sm" variant="ghost" disabled={tooLong} onClick={citeInPrivate}>
          <ReplyIcon aria-hidden="true" />
          {privateLabel}
        </Button>
      ) : null}
    </div>,
    portalContainer ?? document.body,
  );
}

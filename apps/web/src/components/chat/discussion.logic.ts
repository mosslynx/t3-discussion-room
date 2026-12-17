import { DETAILS_CARD_CLEARANCE } from "./chatCanvasLayout";

export * from "@t3tools/client-runtime/discussion";

export const DISCUSSION_COMPARE_MAX_WIDTH = 1152;

export function resolveDiscussionCompareLayout(input: {
  readonly containerWidth: number;
  readonly lanePadding: number;
  readonly chatLeft: number;
  readonly chatWidth: number;
  readonly chatInsetStart: number;
  readonly inlineDetailsCardX: number | null;
  readonly maxCompareWidth?: number;
}): { readonly marginInlineStart: number; readonly maxWidth: number } | null {
  if (input.containerWidth <= 0) return null;
  const maxCompareWidth = input.maxCompareWidth ?? DISCUSSION_COMPARE_MAX_WIDTH;
  const laneStart = input.lanePadding + input.chatInsetStart;
  const laneEnd =
    input.inlineDetailsCardX !== null
      ? input.inlineDetailsCardX - DETAILS_CARD_CLEARANCE
      : input.containerWidth - input.lanePadding;
  const availableWidth = Math.max(0, laneEnd - laneStart);
  if (availableWidth <= 0) return null;
  const width = Math.min(maxCompareWidth, availableWidth);
  const idealLeft = input.chatLeft + (input.chatWidth - width) / 2;
  const left = Math.max(laneStart, Math.min(idealLeft, laneEnd - width));
  return {
    marginInlineStart: Math.max(0, Math.round(left - laneStart)),
    maxWidth: Math.round(width),
  };
}

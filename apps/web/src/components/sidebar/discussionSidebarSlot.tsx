import { createContext, use, useState, type ReactNode } from "react";

export interface DiscussionSidebarSlotContextValue {
  readonly slotElement: HTMLDivElement | null;
  readonly setSlotElement: (element: HTMLDivElement | null) => void;
  readonly peekedDiscussionKey: string | null;
  readonly setPeekedDiscussionKey: (key: string | null) => void;
}

const DiscussionSidebarSlotContext = createContext<DiscussionSidebarSlotContextValue | null>(null);

export function formatDiscussionSidebarKey(
  environmentId: string | null | undefined,
  discussionParam: string | null | undefined,
): string {
  return `${environmentId ?? ""}:${discussionParam ?? ""}`;
}

export function DiscussionSidebarSlotProvider({
  children,
  resetKey,
}: {
  readonly children: ReactNode;
  readonly resetKey?: string | null | undefined;
}) {
  const [slotElement, setSlotElement] = useState<HTMLDivElement | null>(null);
  const [peekedDiscussionKey, setPeekedDiscussionKey] = useState<string | null>(null);
  const [lastResetKey, setLastResetKey] = useState(resetKey);

  if (resetKey !== lastResetKey) {
    setLastResetKey(resetKey);
    if (peekedDiscussionKey !== null) {
      setPeekedDiscussionKey(null);
    }
  }

  return (
    <DiscussionSidebarSlotContext
      value={{
        slotElement,
        setSlotElement,
        peekedDiscussionKey,
        setPeekedDiscussionKey,
      }}
    >
      {children}
    </DiscussionSidebarSlotContext>
  );
}

export function useDiscussionSidebarSlot(): DiscussionSidebarSlotContextValue | null {
  return use(DiscussionSidebarSlotContext);
}

import { createContext, use, useLayoutEffect, useState, type ReactNode } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";

export interface DiscussionSidebarSlotContextValue {
  readonly slotElement: HTMLDivElement | null;
  readonly setSlotElement: (element: HTMLDivElement | null) => void;
  readonly activeOwnerKey: string | null;
  readonly registerOwner: (discussionKey: string) => () => void;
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
  const [owners, setOwners] = useState<
    ReadonlyArray<{ readonly token: symbol; readonly key: string }>
  >([]);
  const [peekedDiscussionKey, setPeekedDiscussionKey] = useState<string | null>(null);
  const [lastResetKey, setLastResetKey] = useState(resetKey);

  if (resetKey !== lastResetKey) {
    setLastResetKey(resetKey);
    if (peekedDiscussionKey !== null) {
      setPeekedDiscussionKey(null);
    }
  }

  const registerOwner = useStableCallback((discussionKey: string) => {
    const token = Symbol();
    setOwners((current) => [...current, { token, key: discussionKey }]);
    return () => {
      setOwners((current) => {
        const next = current.filter((entry) => entry.token !== token);
        return next.length === current.length ? current : next;
      });
    };
  });
  const activeOwnerKey = owners.at(-1)?.key ?? null;

  return (
    <DiscussionSidebarSlotContext
      value={{
        slotElement,
        setSlotElement,
        activeOwnerKey,
        registerOwner,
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

export function useClaimDiscussionSidebarSlot(discussionKey: string | null): void {
  const slot = useDiscussionSidebarSlot();
  const registerOwner = slot?.registerOwner;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a mounted discussion room so the left sidebar only swaps to the portal slot while a room owns it
  useLayoutEffect(() => {
    if (!registerOwner || discussionKey === null) return;
    return registerOwner(discussionKey);
  }, [discussionKey, registerOwner]);
}

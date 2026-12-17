import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";

import { SegmentedControl } from "../../components/ui/SegmentedControl";
import type { DiscussionListMode, DiscussionModeSwitchProps } from "./contracts";
import { useDiscussionListMode, useSetDiscussionListMode } from "./discussionState";

export function DiscussionModeSwitch(props: DiscussionModeSwitchProps) {
  const gt = useGT();
  const { enabled, mode } = useDiscussionListMode();
  const setMode = useSetDiscussionListMode();

  if (!enabled) return null;

  const options: readonly { readonly value: DiscussionListMode; readonly label: string }[] = [
    { value: "threads", label: gt`Sessions` },
    { value: "discussions", label: gt`Discussions` },
  ];

  return (
    <SegmentedControl
      options={options}
      selected={mode}
      onSelect={(next) => {
        if (next === mode) return;
        void Haptics.selectionAsync();
        setMode(next);
      }}
      size="compact"
      role="tab"
      className={props.className}
    />
  );
}

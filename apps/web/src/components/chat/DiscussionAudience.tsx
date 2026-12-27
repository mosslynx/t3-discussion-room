import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { T, useGT } from "gt-react";
import { AtSignIcon, CheckIcon, ChevronDownIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerControl } from "./ComposerControl";
import {
  discussionMemberDotClass,
  discussionMemberMentionTextClass,
} from "./DiscussionMemberMention";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

export function DiscussionAudience({
  members,
  recipients,
  allowed,
  disabled,
  mentioned,
  onRemove,
  onAddress,
  onModel,
}: {
  members: ReadonlyArray<{
    name: string;
    accountTag?: string | null | undefined;
    accountFullLabel?: string | undefined;
    showIconBadge?: boolean | undefined;
    iconBadgeText?: string | undefined;
    provider: ProviderInstanceEntry | undefined;
    selection: ModelSelection;
    modelLabel: string;
  }>;
  recipients: ReadonlyArray<number>;
  allowed: ReadonlyArray<number>;
  disabled: boolean;
  mentioned: boolean;
  onRemove: ((index: number) => void) | undefined;
  onAddress: (index: number) => void;
  onModel: (index: number) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const visibleIndices = allowed.filter((index) => members[index] !== undefined);
  const selectedRecipients = recipients.filter((index) => members[index] !== undefined);
  const isSpecificRecipients =
    selectedRecipients.length > 0 && selectedRecipients.length < visibleIndices.length;
  const names = selectedRecipients.map((index) => members[index]!.name).join(", ");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <ComposerControl
            size="xs"
            disabled={disabled}
            aria-label={gt`Who should respond?`}
            className="min-w-0 shrink"
            title={names}
          />
        }
      >
        <AtSignIcon
          className={cn(
            "size-3.5",
            isSpecificRecipients &&
              selectedRecipients.length === 1 &&
              discussionMemberMentionTextClass(selectedRecipients[0]!),
          )}
          aria-hidden
        />
        <span className="max-w-28 truncate @md/composer-surface:max-w-36 @lg/composer-surface:max-w-44">
          {isSpecificRecipients
            ? selectedRecipients.map((index, idx) => (
                <span key={`${index}:${members[index]!.name}`}>
                  {idx > 0 ? ", " : null}
                  <span className={cn("font-medium", discussionMemberMentionTextClass(index))}>
                    {members[index]!.name}
                  </span>
                </span>
              ))
            : recipients.length === visibleIndices.length && names.length > 28
              ? gt`Everyone`
              : names || gt`Who should respond?`}
        </span>
        <ChevronDownIcon className="@max-[480px]/composer-surface:hidden" aria-hidden />
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" padding="compact">
        <div className="flex min-w-60 flex-col gap-1">
          <span className="px-2 py-1 text-xs text-muted-foreground">
            <T>Who should respond?</T>
          </span>
          {visibleIndices.map((index) => {
            const {
              name,
              accountTag,
              accountFullLabel,
              showIconBadge,
              iconBadgeText,
              selection,
              provider,
              modelLabel,
            } = members[index]!;
            return (
              <div key={`${index}:${name}`} className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={mentioned || !allowed.includes(index)}
                  aria-pressed={recipients.includes(index)}
                  title={accountFullLabel ? `${name} · ${accountFullLabel}` : name}
                  onClick={() => onAddress(index)}
                >
                  <span className="size-4">
                    {recipients.includes(index) ? <CheckIcon className="size-4" /> : null}
                  </span>
                  {provider ? (
                    <ProviderInstanceIcon
                      {...provider}
                      size="compact"
                      showBadge={showIconBadge === true}
                      badgeText={iconBadgeText}
                      className="shrink-0"
                      iconClassName="size-4"
                    />
                  ) : null}
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      discussionMemberDotClass(index),
                    )}
                  />
                  <span
                    className={cn(
                      "max-w-32 truncate font-medium",
                      discussionMemberMentionTextClass(index),
                    )}
                  >
                    {name}
                  </span>
                  {accountTag ? (
                    <span className="max-w-24 shrink-0 truncate rounded bg-muted/70 px-1 py-px text-3xs font-normal text-muted-foreground">
                      {accountTag}
                    </span>
                  ) : null}
                </Button>
                <div className="flex-1" />
                <Button
                  size="xs"
                  variant="ghost-muted"
                  aria-label={gt`Change model for ${{ name }}`}
                  onClick={() => {
                    setOpen(false);
                    onModel(index);
                  }}
                >
                  <span className="max-w-32 truncate">{modelLabel}</span>
                  <ChevronDownIcon />
                </Button>
                {onRemove ? (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Remove ${{ model: selection.model }}`}
                    onClick={() => onRemove(index)}
                  >
                    <XIcon />
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

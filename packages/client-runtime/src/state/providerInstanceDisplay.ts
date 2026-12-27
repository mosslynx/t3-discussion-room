import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import {
  defaultInstanceIdForDriver,
  type ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import { graphemeCutIndex } from "@t3tools/shared/String";

function humanizeSlug(slug: string): string {
  return slug
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function resolveProviderInstanceDisplayName(
  snapshot: Pick<ServerProvider, "instanceId" | "driver" | "displayName">,
): string {
  const trimmedSnapshotName = snapshot.displayName?.trim();
  const kindLabel = PROVIDER_DISPLAY_NAMES[snapshot.driver] ?? humanizeSlug(snapshot.driver);
  if (trimmedSnapshotName && trimmedSnapshotName !== kindLabel) return trimmedSnapshotName;
  if (snapshot.instanceId !== defaultInstanceIdForDriver(snapshot.driver)) {
    const humanized = humanizeSlug(snapshot.instanceId);
    if (humanized.length > 0) return humanized;
  }
  return trimmedSnapshotName || kindLabel;
}

// Stripping punctuation from "#️⃣ Work" leaves marks that cannot supply an initial.
const hasVisibleGlyph = (text: string) => /[^\p{M}\u200d]/u.test(text);

/** Whole user-perceived characters: a flag, a joined or skin-toned emoji, or a letter with its marks. */
export function providerInstanceGlyphs(text: string): string[] {
  const characters = Array.from(text);
  const ends = [...characters.keys(), characters.length].filter(
    (end) => end > 0 && (end === characters.length || graphemeCutIndex(characters, end) === end),
  );
  return ends
    .map((end, index) => characters.slice(ends[index - 1] ?? 0, end).join(""))
    .filter(hasVisibleGlyph);
}

function providerInstanceWords(label: string): string[] {
  // Punctuation separates words so "Codex (hub)" reads CH, not C(. An apostrophe
  // inside a word stays ("Theo's Codex" is TC); a quoting one does not
  // ("Codex 'hub'" is CH). A single camel-case word splits at its humps, so
  // "ClaudeProx" is CP, but "ClaudeProx Work" keeps its own words and is CW.
  const toWords = (text: string) =>
    text
      .split(/\s+/u)
      .map((word) => word.replace(/^['’]+|['’]+$/gu, ""))
      .filter(hasVisibleGlyph);
  let words = toWords(label.normalize("NFC").replace(/[^\P{P}'’]+/gu, " "));
  if (words.length === 1) words = toWords(words[0]!.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"));
  return words;
}

export function providerInstanceInitials(label: string): string {
  const words = providerInstanceWords(label);
  if (words.length === 0) return "";
  if (words.length === 1)
    return providerInstanceGlyphs(words[0]!).slice(0, 2).join("").toUpperCase();
  return words
    .slice(0, 2)
    .map((word) => providerInstanceGlyphs(word)[0]?.toUpperCase() ?? "")
    .join("");
}

type ProviderInstanceInitialsEntry = ProviderInstanceBadgeEntry & {
  readonly instanceId: string;
  readonly displayName: string;
};

/** Pairs that tell one of several same-initials siblings apart, best first. */
function distinguishingInitials(
  entry: ProviderInstanceInitialsEntry,
  group: ReadonlyArray<ProviderInstanceInitialsEntry>,
): string[] {
  const [first = [], ...rest] = group.map((candidate) =>
    providerInstanceWords(candidate.displayName).map((word) => word.toLowerCase()),
  );
  let shared = 0;
  while (shared < first.length && rest.every((words) => words[shared] === first[shared])) shared++;
  const words = providerInstanceWords(entry.displayName);
  const ownWords = words.slice(shared);
  if (shared === 0 || ownWords.length === 0) return [];
  const firstGlyph = (word: string) => providerInstanceGlyphs(word)[0]?.toUpperCase() ?? "";
  return [
    providerInstanceInitials(ownWords.join(" ")),
    firstGlyph(words[0]!) + firstGlyph(ownWords[0]!),
    firstGlyph(words[shared - 1]!) + firstGlyph(ownWords[0]!),
  ];
}

/**
 * Siblings sharing a logo can share initials too ("Job Harness · Owen" and "Job Harness · Angel"
 * are both JH), so their badges drop the words they all start with and read OW and AN. Every
 * sibling is assigned at once, reserving each pick, so no two badges end up on the same pair.
 */
export function resolveProviderInstanceInitials(
  entry: ProviderInstanceInitialsEntry,
  entries: Iterable<ProviderInstanceInitialsEntry>,
): string {
  const initials = providerInstanceInitials(entry.displayName);
  const siblings = Array.from(entries).filter((candidate) => isBadgeSibling(entry, candidate));
  const siblingInitials = siblings.map((sibling) => providerInstanceInitials(sibling.displayName));
  const taken = new Set(siblingInitials);
  for (const [index, sibling] of siblings.entries()) {
    const own = siblingInitials[index]!;
    const group = siblings.filter((_, other) => siblingInitials[other] === own);
    const resolved =
      group.length > 1
        ? (distinguishingInitials(sibling, group).find(
            (candidate) => candidate && !taken.has(candidate),
          ) ?? own)
        : own;
    taken.add(resolved);
    if (sibling.instanceId === entry.instanceId) return resolved;
  }
  return initials;
}

export function normalizeProviderAccentColor(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return /^#[0-9a-fA-F]{6}$/u.test(trimmed) ? trimmed : undefined;
}

export function providerAccentForegroundColor(accentColor: string) {
  const linearChannel = (offset: number) => {
    const value = Number.parseInt(accentColor.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * linearChannel(1) + 0.7152 * linearChannel(3) + 0.0722 * linearChannel(5);
  const blackContrast = (luminance + 0.05) / 0.05;
  const whiteContrast = 1.05 / (luminance + 0.05);
  return blackContrast >= whiteContrast ? "#000000" : "#ffffff";
}

/**
 * Size of the initials tab beside a provider logo, in px. Web and mobile both read it so the
 * tab looks the same. The letters stay at 9px or more; smaller text is not readable.
 */
export function providerInstanceTabMetrics(iconSize: number) {
  const large = iconSize >= 18;
  return {
    height: large ? 13 : 12,
    fontSize: large ? 10 : 9,
    paddingHorizontal: 3,
    /** Fixed width in a "corner" slot, so the space kept beside the slot fits any initials. */
    cornerWidth: 22,
    borderRadius: 4,
    /** How far the tab sits over the logo's right edge. */
    overlap: 4,
    /** How far the tab hangs below the logo. */
    drop: 3,
    /** Width of the surface-colored ring that separates the tab from the logo. */
    ring: 1.5,
  } as const;
}

interface ProviderInstanceBadgeEntry {
  readonly driverKind: ProviderDriverKind;
  readonly acpRegistryAgentId?: string | undefined;
  readonly enabled: boolean;
}

/** Instances whose logos look alike, so only their badges tell them apart. */
function isBadgeSibling(entry: ProviderInstanceBadgeEntry, candidate: ProviderInstanceBadgeEntry) {
  if (candidate.driverKind !== entry.driverKind) return false;
  // Historical threads still need to distinguish accounts that are all disabled.
  if (entry.enabled && !candidate.enabled) return false;
  return (
    entry.driverKind !== "acpRegistry" || candidate.acpRegistryAgentId === entry.acpRegistryAgentId
  );
}

export function shouldShowInstanceBadge(
  entry: ProviderInstanceBadgeEntry & { readonly accentColor?: string | undefined },
  entries: Iterable<ProviderInstanceBadgeEntry>,
): boolean {
  if (normalizeProviderAccentColor(entry.accentColor)) return true;
  let sharedProviderCount = 0;
  for (const candidate of entries) {
    if (isBadgeSibling(entry, candidate) && ++sharedProviderCount > 1) return true;
  }
  return false;
}

export interface DiscussionAccountProviderEntry {
  readonly instanceId: string;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly enabled: boolean;
}

export interface DiscussionAccountDisplay {
  /** Compact local-only account tag for multi-instance disambiguation (null when unambiguous). */
  readonly tag: string | null;
  /** Full local account/instance label for tooltips and confirmation previews. */
  readonly fullLabel: string;
  /** Whether the provider icon should render its disambiguation badge. */
  readonly showIconBadge: boolean;
  /** Initials text for the provider icon badge when shown. */
  readonly iconBadgeText: string | undefined;
}

function stripNumberedParticipantSuffix(name: string): string {
  return name.trim().replace(/\s+\(\d+\)$/u, "");
}

function emailLocalPart(label: string): string | null {
  const atIndex = label.indexOf("@");
  if (atIndex <= 0 || atIndex === label.length - 1) return null;
  const local = label.slice(0, atIndex).trim();
  return local.length > 0 ? local : null;
}

function fallbackAccountTagFromInstanceId(
  instanceId: string,
  protocolName?: string | undefined,
): string | null {
  const trimmedId = instanceId.trim();
  if (!trimmedId) return null;
  const baseProtocol = protocolName ? stripNumberedParticipantSuffix(protocolName) : "";
  const separatorMatch =
    /^([a-z0-9-]+?)[_:](.+)$/iu.exec(trimmedId) ?? /^([a-z0-9]+)-(.+)$/iu.exec(trimmedId);
  const candidate =
    separatorMatch && separatorMatch[2]
      ? separatorMatch[2].trim()
      : humanizeSlug(trimmedId) || trimmedId;
  if (!candidate) return null;
  if (baseProtocol && candidate.toLowerCase() === baseProtocol.toLowerCase()) return null;
  if (baseProtocol && humanizeSlug(trimmedId).toLowerCase() === baseProtocol.toLowerCase()) {
    return null;
  }
  return candidate;
}

function resolveDisambiguatedFullLabels(
  sameDriverProviders: ReadonlyArray<DiscussionAccountProviderEntry>,
  kindLabel: string,
): ReadonlyMap<string, string> {
  const uniqueEntries = [
    ...new Map(sameDriverProviders.map((entry) => [entry.instanceId, entry])).values(),
  ];
  const rawLabelFor = (entry: DiscussionAccountProviderEntry) =>
    entry.displayName.trim() ||
    (PROVIDER_DISPLAY_NAMES[entry.driverKind] ?? humanizeSlug(entry.driverKind));
  const suffixFor = (entry: DiscussionAccountProviderEntry) =>
    fallbackAccountTagFromInstanceId(entry.instanceId, kindLabel) ?? entry.instanceId;

  const resolved = new Map<string, string>();
  for (const entry of uniqueEntries) {
    const rawLabel = rawLabelFor(entry);
    const lowerRaw = rawLabel.toLowerCase();
    const sameLabelSiblings = uniqueEntries.filter(
      (sibling) =>
        sibling.instanceId !== entry.instanceId && rawLabelFor(sibling).toLowerCase() === lowerRaw,
    );
    if (sameLabelSiblings.length === 0) {
      resolved.set(entry.instanceId, rawLabel);
      continue;
    }
    const shortSuffix = suffixFor(entry);
    const shortCandidate = `${rawLabel} (${shortSuffix})`;
    const lowerShortSuffix = shortSuffix.toLowerCase();
    const lowerShortCandidate = shortCandidate.toLowerCase();
    const shortSuffixCollides =
      sameLabelSiblings.some((sibling) => suffixFor(sibling).toLowerCase() === lowerShortSuffix) ||
      uniqueEntries.some(
        (sibling) =>
          sibling.instanceId !== entry.instanceId &&
          rawLabelFor(sibling).toLowerCase() === lowerShortCandidate,
      );
    resolved.set(
      entry.instanceId,
      shortSuffixCollides ? `${rawLabel} (${entry.instanceId})` : shortCandidate,
    );
  }

  // Close any transitive collision (e.g. a sibling literally named `Work (codex-work)`).
  for (let pass = 0; pass < uniqueEntries.length; pass += 1) {
    const counts = new Map<string, number>();
    for (const label of resolved.values()) {
      const key = label.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let changed = false;
    for (const entry of uniqueEntries) {
      const current = resolved.get(entry.instanceId)!;
      if ((counts.get(current.toLowerCase()) ?? 0) <= 1) continue;
      const withInstanceId = `${rawLabelFor(entry)} (${entry.instanceId})`;
      if (current !== withInstanceId) {
        resolved.set(entry.instanceId, withInstanceId);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const remainingByLower = new Map<string, Array<DiscussionAccountProviderEntry>>();
  for (const entry of uniqueEntries) {
    const key = resolved.get(entry.instanceId)!.toLowerCase();
    const bucket = remainingByLower.get(key);
    if (bucket) bucket.push(entry);
    else remainingByLower.set(key, [entry]);
  }
  const usedLower = new Set<string>(remainingByLower.keys());
  for (const bucket of remainingByLower.values()) {
    if (bucket.length <= 1) continue;
    const sorted = [...bucket].sort((left, right) =>
      left.instanceId.localeCompare(right.instanceId),
    );
    for (const entry of sorted) {
      const base = resolved.get(entry.instanceId)!;
      let candidate = `${base} [${entry.instanceId}]`;
      let counter = 2;
      while (usedLower.has(candidate.toLowerCase())) {
        candidate = `${base} [${entry.instanceId} #${counter}]`;
        counter += 1;
      }
      resolved.set(entry.instanceId, candidate);
      usedLower.add(candidate.toLowerCase());
    }
  }

  return resolved;
}

/**
 * Resolves local-only account disambiguation for discussion UI without leaking emails into
 * persisted participant names or cross-provider prompts.
 */
export function resolveDiscussionAccountDisplay(input: {
  readonly instanceId: string;
  readonly providers: ReadonlyArray<DiscussionAccountProviderEntry>;
  readonly protocolName?: string | undefined;
  readonly peerInstanceIds?: ReadonlyArray<string> | undefined;
}): DiscussionAccountDisplay {
  const provider = input.providers.find((item) => item.instanceId === input.instanceId);
  if (!provider) {
    const fallbackTag = fallbackAccountTagFromInstanceId(input.instanceId, input.protocolName);
    const fullLabel = fallbackTag ?? (humanizeSlug(input.instanceId) || input.instanceId);
    return {
      tag: fallbackTag,
      fullLabel,
      showIconBadge: false,
      iconBadgeText: undefined,
    };
  }

  const kindLabel =
    PROVIDER_DISPLAY_NAMES[provider.driverKind] ?? humanizeSlug(provider.driverKind);
  const fullLabel = provider.displayName.trim() || kindLabel;
  const sameDriverProviders = input.providers.filter(
    (candidate) =>
      candidate.driverKind === provider.driverKind &&
      (provider.driverKind !== "acpRegistry" ||
        candidate.acpRegistryAgentId === provider.acpRegistryAgentId),
  );
  const hasMultipleSameDriver =
    sameDriverProviders.length > 1 ||
    (input.peerInstanceIds !== undefined &&
      input.peerInstanceIds.some((peerId) => {
        if (peerId === input.instanceId) return false;
        const peer = input.providers.find((item) => item.instanceId === peerId);
        return (
          peer !== undefined &&
          peer.driverKind === provider.driverKind &&
          (provider.driverKind !== "acpRegistry" ||
            peer.acpRegistryAgentId === provider.acpRegistryAgentId)
        );
      }));

  const isDefaultWithGenericName =
    provider.instanceId === defaultInstanceIdForDriver(provider.driverKind) &&
    fullLabel.toLowerCase() === kindLabel.toLowerCase();

  const labelFor = (entry: DiscussionAccountProviderEntry) =>
    entry.displayName.trim() ||
    (PROVIDER_DISPLAY_NAMES[entry.driverKind] ?? humanizeSlug(entry.driverKind));
  const compactTagFor = (entry: DiscussionAccountProviderEntry) => {
    const label = labelFor(entry);
    return emailLocalPart(label) ?? label;
  };
  const resolvedFullLabels = resolveDisambiguatedFullLabels(sameDriverProviders, kindLabel);
  const resolvedFullLabel = resolvedFullLabels.get(provider.instanceId) ?? fullLabel;
  const compactCandidate = emailLocalPart(fullLabel) ?? fullLabel;

  let tag: string | null = null;
  if (!isDefaultWithGenericName && hasMultipleSameDriver) {
    const lowerCandidate = compactCandidate.toLowerCase();
    const compactCollides = sameDriverProviders.some(
      (sibling) =>
        sibling.instanceId !== provider.instanceId &&
        (compactTagFor(sibling).toLowerCase() === lowerCandidate ||
          (resolvedFullLabels.get(sibling.instanceId) ?? labelFor(sibling)).toLowerCase() ===
            lowerCandidate),
    );
    tag = compactCollides ? resolvedFullLabel : compactCandidate;
  }

  const showIconBadge = shouldShowInstanceBadge(provider, input.providers);
  const iconBadgeText = showIconBadge
    ? resolveProviderInstanceInitials(provider, input.providers)
    : undefined;

  return {
    tag,
    fullLabel: resolvedFullLabel,
    showIconBadge,
    iconBadgeText,
  };
}

function resolveAcpRegistryAgentId(
  snapshot: ServerProvider & { readonly acpRegistryAgentId?: string | undefined },
  providerInstancesConfig?: ServerConfig["settings"]["providerInstances"] | undefined,
): string | undefined {
  if (typeof snapshot.acpRegistryAgentId === "string" && snapshot.acpRegistryAgentId.trim()) {
    return snapshot.acpRegistryAgentId.trim();
  }
  if (snapshot.driver !== "acpRegistry") return undefined;
  const instanceConfig = providerInstancesConfig?.[snapshot.instanceId]?.config;
  if (instanceConfig === null || typeof instanceConfig !== "object") return undefined;
  if ("source" in instanceConfig && instanceConfig.source === "local") return undefined;
  const agentId = "agentId" in instanceConfig ? instanceConfig.agentId : undefined;
  return typeof agentId === "string" ? agentId.trim() || undefined : undefined;
}

export function serverProvidersToDiscussionAccountEntries(
  providers: ReadonlyArray<ServerProvider & { readonly acpRegistryAgentId?: string | undefined }>,
  providerInstancesConfig?: ServerConfig["settings"]["providerInstances"] | undefined,
): ReadonlyArray<DiscussionAccountProviderEntry> {
  return providers.map((snapshot) => ({
    instanceId: snapshot.instanceId,
    driverKind: snapshot.driver,
    displayName: resolveProviderInstanceDisplayName(snapshot),
    accentColor: normalizeProviderAccentColor(snapshot.accentColor),
    acpRegistryAgentId: resolveAcpRegistryAgentId(snapshot, providerInstancesConfig),
    enabled: snapshot.enabled,
  }));
}

type ProviderReadinessSnapshot = Pick<
  ServerProvider,
  "status" | "installed" | "auth" | "models" | "subProviders" | "modelsRetained"
>;

/**
 * Whether this is the placeholder a provider reports until its first check finishes, which also
 * follows a settings change. It reads as not installed, but nothing is known yet. An ACP Registry
 * agent that is not prepared reports the same fields for good.
 */
export function isProviderCheckPending(
  snapshot: Pick<ServerProvider, "installed" | "status" | "auth">,
): boolean {
  return !snapshot.installed && snapshot.status === "warning" && snapshot.auth.status === "unknown";
}

/** A warning still offers the models of sub-providers that report no problem of their own. */
export function isProviderSnapshotHealthy(snapshot: ProviderReadinessSnapshot): boolean {
  if (snapshot.status === "ready") return true;
  if (snapshot.status !== "warning") return false;
  const usable = new Set(
    snapshot.subProviders?.flatMap((subProvider) =>
      subProvider.unavailableReason === undefined ? [subProvider.name] : [],
    ),
  );
  return snapshot.models.some(
    (model) => model.subProvider !== undefined && usable.has(model.subProvider),
  );
}

/**
 * Whether pickers offer the models of an enabled, available provider. Also true after a check that
 * only failed or ran late: an earlier check's models stay offered.
 */
export function isProviderSnapshotPickerReady(snapshot: ProviderReadinessSnapshot): boolean {
  if (isProviderSnapshotHealthy(snapshot)) return true;
  if (snapshot.subProviders !== undefined) return false;
  if (snapshot.modelsRetained === true) return true;
  // The sign-in was confirmed, so the warning is about something else, such as a late catalog.
  return (
    snapshot.status === "warning" &&
    snapshot.installed &&
    snapshot.auth.status === "authenticated" &&
    snapshot.models.length > 0
  );
}

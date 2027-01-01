import { VoiceTranscriptionDestination } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";

/** Where this device's microphone audio may go: the consent grant every web client stores. */
export const VOICE_AUDIO_GRANT_STORAGE_KEY = "t3code:voice-audio-grant:v1";

/** A pending cloud choice counts once this key, for its grant id, holds `true`. */
export const voiceAudioGrantSavedKey = (id: string) =>
  `${VOICE_AUDIO_GRANT_STORAGE_KEY}:saved:${id}`;

// "device" is Apple Speech in the macOS desktop app. Audio stays on this device, so it stays out of the shared contract.
export const AudioDestination = Schema.Union([
  VoiceTranscriptionDestination,
  Schema.Struct({ kind: Schema.Literal("device") }),
]);
export type AudioDestination = typeof AudioDestination.Type;

export const AudioGrant = Schema.Struct({ id: Schema.String, destination: AudioDestination });
export type AudioGrant = typeof AudioGrant.Type;

/** Null until a destination is chosen; "off" once voice input was switched off. */
export const SavedAudioChoice = Schema.Union([Schema.NullOr(AudioGrant), Schema.Literal("off")]);
export type SavedAudioChoice = typeof SavedAudioChoice.Type;

/** A cloud choice waits as `pending` until its key is saved; `previous` applies meanwhile. */
export const AudioChoice = Schema.Union([
  SavedAudioChoice,
  Schema.Struct({ pending: AudioGrant, previous: SavedAudioChoice }),
]);
export type AudioChoice = typeof AudioChoice.Type;

export const pendingAudioGrant = (choice: AudioChoice): AudioGrant | null =>
  choice && choice !== "off" && "pending" in choice ? choice.pending : null;

/**
 * The choice in effect, given the pending grant's saved marker: `null` when it is confirmed
 * missing, `undefined` when it could not be read.
 */
export function activeAudioChoice(
  choice: AudioChoice,
  marker: string | null | undefined,
): SavedAudioChoice {
  if (!choice || choice === "off" || !("pending" in choice)) return choice;
  // Only a confirmed missing marker means the previous grant still applies.
  if (marker === null) return choice.previous;
  return marker === "true" ? choice.pending : "off";
}

export function modelSelectionsAcceptAudio(input: {
  readonly multipleModelSelections: ReadonlyArray<{
    readonly instanceId: string;
    readonly model: string;
  }> | null;
  readonly selectedProviderModels:
    | ReadonlyArray<{ readonly slug: string; readonly supportsAudioInput?: boolean | undefined }>
    | null
    | undefined;
  readonly selectedModel: string | null | undefined;
  readonly providerInstances?:
    | ReadonlyArray<{
        readonly instanceId: string;
        readonly models: ReadonlyArray<{
          readonly slug: string;
          readonly supportsAudioInput?: boolean | undefined;
        }>;
      }>
    | undefined;
}): boolean {
  if (input.multipleModelSelections === null) {
    if (!input.selectedProviderModels || !input.selectedModel) return false;
    return input.selectedProviderModels.some(
      (model) => model.slug === input.selectedModel && model.supportsAudioInput === true,
    );
  }
  const { providerInstances } = input;
  if (input.multipleModelSelections.length === 0 || !providerInstances) return false;
  return input.multipleModelSelections.every((selection) => {
    const provider = providerInstances.find((entry) => entry.instanceId === selection.instanceId);
    return (
      provider?.models.some(
        (model) => model.slug === selection.model && model.supportsAudioInput === true,
      ) === true
    );
  });
}

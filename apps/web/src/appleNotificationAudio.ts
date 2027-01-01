import { getClientSettings } from "./hooks/useSettings";

export type NotificationCueKind = "completion" | "attention" | "error";

export type AppleChimePlaybackResult = "played" | "coalesced" | "not-running" | "unsupported";

interface AcousticNoteSpec {
  readonly offsetSeconds: number;
  readonly frequencyHz: number;
  readonly peakGain: number;
  readonly decaySeconds: number;
  readonly overtoneRatio: number;
  readonly overtoneGainRatio: number;
  readonly overtoneDecaySeconds: number;
  readonly strikeRatio?: number;
  readonly strikeGainRatio?: number;
  readonly strikeDecaySeconds?: number;
  readonly pan?: number;
}

interface AcousticCueSpec {
  readonly lowpassHz: number;
  readonly notes: ReadonlyArray<AcousticNoteSpec>;
}

const CUE_COOLDOWN_SECONDS = 0.28;
const ATTACK_SECONDS = 0.006;
const PITCH_SETTLE_SECONDS = 0.014;
const PITCH_ATTACK_RATIO = 1.0055;
const ROOM_DELAY_SECONDS = 0.034;
const ROOM_FEEDBACK_GAIN = 0.15;
const ROOM_WET_GAIN = 0.085;
const MIN_EXP_GAIN = 0.0001;

export const APPLE_NOTIFICATION_CUE_SPECS: Readonly<Record<NotificationCueKind, AcousticCueSpec>> =
  {
    // Apple stacked-fifths crystal marimba (C5 -> G5 -> D6 open fifths add9 shimmer).
    completion: {
      lowpassHz: 3400,
      notes: [
        {
          offsetSeconds: 0,
          frequencyHz: 523.25,
          peakGain: 0.17,
          decaySeconds: 0.36,
          overtoneRatio: 2,
          overtoneGainRatio: 0.18,
          overtoneDecaySeconds: 0.18,
          strikeRatio: 3.98,
          strikeGainRatio: 0.08,
          strikeDecaySeconds: 0.045,
          pan: -0.14,
        },
        {
          offsetSeconds: 0.088,
          frequencyHz: 783.99,
          peakGain: 0.19,
          decaySeconds: 0.4,
          overtoneRatio: 2,
          overtoneGainRatio: 0.16,
          overtoneDecaySeconds: 0.21,
          strikeRatio: 3.98,
          strikeGainRatio: 0.075,
          strikeDecaySeconds: 0.045,
          pan: 0.04,
        },
        {
          offsetSeconds: 0.182,
          frequencyHz: 1174.66,
          peakGain: 0.165,
          decaySeconds: 0.5,
          overtoneRatio: 2,
          overtoneGainRatio: 0.13,
          overtoneDecaySeconds: 0.24,
          strikeRatio: 3,
          strikeGainRatio: 0.06,
          strikeDecaySeconds: 0.05,
          pan: 0.14,
        },
      ],
    },
    // Apple tactile woody double-knock prompt (G5 -> D5 -> A5 gentle upward question).
    attention: {
      lowpassHz: 2950,
      notes: [
        {
          offsetSeconds: 0,
          frequencyHz: 783.99,
          peakGain: 0.18,
          decaySeconds: 0.17,
          overtoneRatio: 2,
          overtoneGainRatio: 0.2,
          overtoneDecaySeconds: 0.095,
          strikeRatio: 3.98,
          strikeGainRatio: 0.095,
          strikeDecaySeconds: 0.038,
          pan: -0.1,
        },
        {
          offsetSeconds: 0.11,
          frequencyHz: 587.33,
          peakGain: 0.165,
          decaySeconds: 0.18,
          overtoneRatio: 2,
          overtoneGainRatio: 0.19,
          overtoneDecaySeconds: 0.1,
          strikeRatio: 3.98,
          strikeGainRatio: 0.085,
          strikeDecaySeconds: 0.038,
          pan: 0.02,
        },
        {
          offsetSeconds: 0.225,
          frequencyHz: 880,
          peakGain: 0.195,
          decaySeconds: 0.38,
          overtoneRatio: 2,
          overtoneGainRatio: 0.18,
          overtoneDecaySeconds: 0.16,
          strikeRatio: 3,
          strikeGainRatio: 0.075,
          strikeDecaySeconds: 0.042,
          pan: 0.12,
        },
      ],
    },
    // Apple muted warm low wood (D5 -> A4 calm descending fourth).
    error: {
      lowpassHz: 1650,
      notes: [
        {
          offsetSeconds: 0,
          frequencyHz: 587.33,
          peakGain: 0.17,
          decaySeconds: 0.24,
          overtoneRatio: 2,
          overtoneGainRatio: 0.11,
          overtoneDecaySeconds: 0.11,
          strikeRatio: 3,
          strikeGainRatio: 0.055,
          strikeDecaySeconds: 0.035,
          pan: -0.06,
        },
        {
          offsetSeconds: 0.125,
          frequencyHz: 440,
          peakGain: 0.165,
          decaySeconds: 0.38,
          overtoneRatio: 2,
          overtoneGainRatio: 0.09,
          overtoneDecaySeconds: 0.15,
          strikeRatio: 3,
          strikeGainRatio: 0.045,
          strikeDecaySeconds: 0.035,
          pan: 0.06,
        },
      ],
    },
  };

type ClassicPlaybackFallback = (
  kind: "completion" | "input",
  options?: { readonly force?: boolean },
) => Promise<void>;

let sharedAudioContext: AudioContext | undefined;
const lastPlayedAtByKind = new Map<NotificationCueKind, number>();
let classicFallback: ClassicPlaybackFallback | null = null;

function isDesktopHost(): boolean {
  return typeof window !== "undefined" && window.desktopBridge !== undefined;
}

export function registerClassicNotificationPlayback(fallback: ClassicPlaybackFallback): void {
  classicFallback = fallback;
}

export function getSharedNotificationAudioContext(): AudioContext | undefined {
  return sharedAudioContext;
}

export function ensureNotificationAudioContext(options?: { readonly allowCreate?: boolean }): {
  readonly context: AudioContext | undefined;
  readonly created: boolean;
} {
  if (typeof AudioContext === "undefined") {
    return { context: undefined, created: false };
  }
  const allowCreate = options?.allowCreate === true || isDesktopHost();
  if (sharedAudioContext === undefined) {
    if (!allowCreate) {
      return { context: undefined, created: false };
    }
    sharedAudioContext = new AudioContext();
    void sharedAudioContext.resume().catch(() => undefined);
    return { context: sharedAudioContext, created: true };
  }
  if (sharedAudioContext.state === "suspended") {
    void sharedAudioContext.resume().catch(() => undefined);
  }
  return { context: sharedAudioContext, created: false };
}

function supportsAppleSynthesis(context: AudioContext): boolean {
  return (
    typeof context.createOscillator === "function" &&
    typeof context.createGain === "function" &&
    typeof context.createBiquadFilter === "function"
  );
}

function scheduleAppleCueGraph(context: AudioContext, spec: AcousticCueSpec, startBase: number) {
  const masterGain = context.createGain();
  masterGain.gain.setValueAtTime(1, startBase);
  masterGain.connect(context.destination);

  const filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(spec.lowpassHz, startBase);
  filter.Q.setValueAtTime(0.7, startBase);
  filter.connect(masterGain);

  const nodesToDisconnect: Array<AudioNode> = [masterGain, filter];

  if (typeof context.createDelay === "function") {
    const delay = context.createDelay(0.2);
    delay.delayTime.setValueAtTime(ROOM_DELAY_SECONDS, startBase);
    const feedback = context.createGain();
    feedback.gain.setValueAtTime(ROOM_FEEDBACK_GAIN, startBase);
    const wetGain = context.createGain();
    wetGain.gain.setValueAtTime(ROOM_WET_GAIN, startBase);

    filter.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(wetGain);
    wetGain.connect(masterGain);
    nodesToDisconnect.push(delay, feedback, wetGain);
  }

  let lastOscillator: OscillatorNode | null = null;
  let lastStopTime = startBase;

  for (const note of spec.notes) {
    const noteStart = startBase + note.offsetSeconds;
    const attackEnd = noteStart + ATTACK_SECONDS;
    const pitchSettleEnd = noteStart + PITCH_SETTLE_SECONDS;
    const decayEnd = attackEnd + note.decaySeconds;
    const stopTime = decayEnd + 0.04;

    let noteTarget: AudioNode = filter;
    if (
      note.pan !== undefined &&
      note.pan !== 0 &&
      typeof context.createStereoPanner === "function"
    ) {
      const panner = context.createStereoPanner();
      panner.pan.setValueAtTime(note.pan, noteStart);
      panner.connect(filter);
      noteTarget = panner;
      nodesToDisconnect.push(panner);
    }

    const noteGain = context.createGain();
    noteGain.gain.setValueAtTime(MIN_EXP_GAIN, noteStart);
    noteGain.gain.linearRampToValueAtTime(note.peakGain, attackEnd);
    noteGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, decayEnd);
    noteGain.connect(noteTarget);

    const fundamental = context.createOscillator();
    fundamental.type = "sine";
    fundamental.frequency.setValueAtTime(note.frequencyHz * PITCH_ATTACK_RATIO, noteStart);
    if (typeof fundamental.frequency.exponentialRampToValueAtTime === "function") {
      fundamental.frequency.exponentialRampToValueAtTime(note.frequencyHz, pitchSettleEnd);
    }
    fundamental.connect(noteGain);
    fundamental.start(noteStart);
    fundamental.stop(stopTime);

    const overtoneGain = context.createGain();
    const overtonePeak = Math.max(MIN_EXP_GAIN, note.peakGain * note.overtoneGainRatio);
    const overtoneDecayEnd = attackEnd + note.overtoneDecaySeconds;
    overtoneGain.gain.setValueAtTime(MIN_EXP_GAIN, noteStart);
    overtoneGain.gain.linearRampToValueAtTime(overtonePeak, attackEnd);
    overtoneGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, overtoneDecayEnd);
    overtoneGain.connect(noteTarget);

    const overtone = context.createOscillator();
    overtone.type = "triangle";
    overtone.frequency.setValueAtTime(note.frequencyHz * note.overtoneRatio, noteStart);
    overtone.connect(overtoneGain);
    overtone.start(noteStart);
    overtone.stop(Math.max(stopTime, overtoneDecayEnd + 0.04));

    nodesToDisconnect.push(noteGain, fundamental, overtoneGain, overtone);

    if (
      note.strikeRatio !== undefined &&
      note.strikeGainRatio !== undefined &&
      note.strikeDecaySeconds !== undefined
    ) {
      const strikeGain = context.createGain();
      const strikePeak = Math.max(MIN_EXP_GAIN, note.peakGain * note.strikeGainRatio);
      const strikeDecayEnd = attackEnd + note.strikeDecaySeconds;
      strikeGain.gain.setValueAtTime(MIN_EXP_GAIN, noteStart);
      strikeGain.gain.linearRampToValueAtTime(strikePeak, attackEnd);
      strikeGain.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, strikeDecayEnd);
      strikeGain.connect(noteTarget);

      const strike = context.createOscillator();
      strike.type = "sine";
      strike.frequency.setValueAtTime(note.frequencyHz * note.strikeRatio, noteStart);
      strike.connect(strikeGain);
      strike.start(noteStart);
      strike.stop(strikeDecayEnd + 0.02);
      nodesToDisconnect.push(strikeGain, strike);
    }

    if (stopTime >= lastStopTime) {
      lastStopTime = stopTime;
      lastOscillator = fundamental;
    }
  }

  if (lastOscillator) {
    lastOscillator.onended = () => {
      for (const node of nodesToDisconnect) {
        if (typeof node.disconnect === "function") {
          try {
            node.disconnect();
          } catch {}
        }
      }
    };
  }
}

export async function playAppleNotificationChime(
  kind: NotificationCueKind,
  options?: {
    readonly context?: AudioContext | undefined;
    readonly allowCreate?: boolean;
    readonly force?: boolean;
    readonly shouldPlay?: () => boolean;
  },
): Promise<AppleChimePlaybackResult> {
  const context =
    options?.context ??
    ensureNotificationAudioContext({ allowCreate: options?.allowCreate === true }).context;
  if (!context) return "not-running";
  if (!supportsAppleSynthesis(context)) return "unsupported";

  if (context.state === "suspended") {
    try {
      await context.resume();
    } catch {
      return "not-running";
    }
  }
  if (context.state !== "running") return "not-running";
  if (options?.shouldPlay && !options.shouldPlay()) return "not-running";

  const now = context.currentTime;
  const previous = lastPlayedAtByKind.get(kind);
  if (!options?.force && previous !== undefined && now - previous < CUE_COOLDOWN_SECONDS) {
    return "coalesced";
  }

  lastPlayedAtByKind.set(kind, now);
  scheduleAppleCueGraph(context, APPLE_NOTIFICATION_CUE_SPECS[kind], now);
  return "played";
}

export async function playConfiguredNotificationCue(
  kind: NotificationCueKind,
  options?: { readonly force?: boolean },
): Promise<boolean> {
  const force = options?.force === true;
  const settings = getClientSettings();
  if (!force && settings.desktopIslandSoundMuted) {
    return false;
  }
  if (settings.notificationSoundStyle === "classic") {
    if (!classicFallback) {
      await import("./threadNotifications");
    }
    if (classicFallback) {
      await classicFallback(kind === "completion" ? "completion" : "input", { force });
      return true;
    }
    return false;
  }
  const result = await playAppleNotificationChime(kind, {
    allowCreate: force || isDesktopHost(),
    force,
  });
  return result === "played";
}

export function __resetAppleNotificationAudioForTests(): void {
  sharedAudioContext = undefined;
  lastPlayedAtByKind.clear();
}

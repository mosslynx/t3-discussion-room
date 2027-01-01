import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0 };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createBufferSource() {
    return {
      buffer: null,
      connect() {},
      start() {
        audio.started += 1;
      },
    };
  }
}

interface RecordedOscillator {
  type: OscillatorType;
  frequencies: number[];
  startedAt: number | null;
  stoppedAt: number | null;
}

class FullSynthAudioContext extends FakeAudioContext {
  static oscillators: RecordedOscillator[] = [];
  static filters: Array<{ type: BiquadFilterType; frequency: number }> = [];
  static delays: number[] = [];

  createGain() {
    return {
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
  }

  createBiquadFilter() {
    const entry: { type: BiquadFilterType; frequency: number } = {
      type: "lowpass",
      frequency: 0,
    };
    FullSynthAudioContext.filters.push(entry);
    return {
      get type() {
        return entry.type;
      },
      set type(next: BiquadFilterType) {
        entry.type = next;
      },
      frequency: {
        setValueAtTime(value: number) {
          entry.frequency = value;
        },
      },
      Q: {
        setValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
  }

  createDelay() {
    return {
      delayTime: {
        setValueAtTime(value: number) {
          FullSynthAudioContext.delays.push(value);
        },
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
  }

  createStereoPanner() {
    return {
      pan: {
        setValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
  }

  createOscillator() {
    const record: RecordedOscillator = {
      type: "sine",
      frequencies: [],
      startedAt: null,
      stoppedAt: null,
    };
    FullSynthAudioContext.oscillators.push(record);
    return {
      get type() {
        return record.type;
      },
      set type(next: OscillatorType) {
        record.type = next;
      },
      frequency: {
        setValueAtTime(value: number) {
          record.frequencies.push(value);
        },
        exponentialRampToValueAtTime(value: number) {
          record.frequencies.push(value);
        },
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
      start(when?: number) {
        record.startedAt = when ?? 0;
      },
      stop(when?: number) {
        record.stoppedAt = when ?? 0;
      },
      onended: null as (() => void) | null,
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio();
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  FullSynthAudioContext.oscillators = [];
  FullSynthAudioContext.filters = [];
  FullSynthAudioContext.delays = [];
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("preloads both sounds on unlock and reuses them for playback", async () => {
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    expect(fetch).toHaveBeenCalledTimes(2);
    unlockNotificationAudio();
    await playNotificationSound("completion", () => true);
    await playNotificationSound("input", () => true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(audio.started).toBe(2);
  });

  it("routes apple style to synthesized chimes and respects mute", async () => {
    vi.stubGlobal("AudioContext", FullSynthAudioContext);
    const { __setClientSettingsForTests } = await import("./hooks/useSettings");
    const { unlockNotificationAudio, playNotificationSound } =
      await import("./threadNotifications");

    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      notificationSoundStyle: "apple",
      desktopIslandSoundMuted: false,
    });
    unlockNotificationAudio();

    await playNotificationSound("completion", () => true);
    expect(audio.started).toBe(0);
    // 3 notes * (fundamental sine + triangle overtone + mallet strike partial) = 9 oscillators.
    expect(FullSynthAudioContext.oscillators).toHaveLength(9);
    expect(FullSynthAudioContext.filters[0]?.frequency).toBe(3400);
    expect(FullSynthAudioContext.delays).toEqual([0.034]);

    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      notificationSoundStyle: "apple",
      desktopIslandSoundMuted: true,
    });
    audio.currentTime = 1;
    await playNotificationSound("input", () => true);
    expect(FullSynthAudioContext.oscillators).toHaveLength(9);
  });

  it("falls back to classic buffer playback when notificationSoundStyle is classic", async () => {
    vi.stubGlobal("AudioContext", FullSynthAudioContext);
    const { __setClientSettingsForTests } = await import("./hooks/useSettings");
    const { unlockNotificationAudio, playNotificationSound } =
      await import("./threadNotifications");

    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      notificationSoundStyle: "classic",
      desktopIslandSoundMuted: false,
    });
    unlockNotificationAudio();

    await playNotificationSound("completion", () => true);
    expect(FullSynthAudioContext.oscillators).toHaveLength(0);
    expect(audio.started).toBe(1);
  });
});

describe("appleNotificationAudio", () => {
  it("synthesizes distinct cues, coalesces bursts within 280ms per kind, and supports forced preview while muted", async () => {
    vi.stubGlobal("AudioContext", FullSynthAudioContext);
    const { __setClientSettingsForTests } = await import("./hooks/useSettings");
    const { playConfiguredNotificationCue } = await import("./appleNotificationAudio");
    vi.stubGlobal("window", { desktopBridge: {} });

    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      notificationSoundStyle: "apple",
      desktopIslandSoundMuted: false,
    });

    // Electron auto-creates AudioContext without a prior user gesture.
    expect(await playConfiguredNotificationCue("completion")).toBe(true);
    expect(FullSynthAudioContext.oscillators).toHaveLength(9);

    // Within 280ms cooldown for the same cue kind -> coalesced.
    audio.currentTime = 0.15;
    expect(await playConfiguredNotificationCue("completion")).toBe(false);
    expect(FullSynthAudioContext.oscillators).toHaveLength(9);

    // Different cue kind plays immediately without being blocked by completion cooldown.
    expect(await playConfiguredNotificationCue("attention")).toBe(true);
    expect(FullSynthAudioContext.oscillators).toHaveLength(18);
    expect(FullSynthAudioContext.filters[1]?.frequency).toBe(2950);

    // Error cue uses calm low-passed descending fourth (2 notes * 3 partials = 6 oscillators).
    expect(await playConfiguredNotificationCue("error")).toBe(true);
    expect(FullSynthAudioContext.oscillators).toHaveLength(24);
    expect(FullSynthAudioContext.filters[2]?.frequency).toBe(1650);

    // After 280ms, completion can chime again.
    audio.currentTime = 0.35;
    expect(await playConfiguredNotificationCue("completion")).toBe(true);
    expect(FullSynthAudioContext.oscillators).toHaveLength(33);

    // When muted, regular cue is suppressed, but force preview still plays.
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      notificationSoundStyle: "apple",
      desktopIslandSoundMuted: true,
    });
    audio.currentTime = 1.0;
    expect(await playConfiguredNotificationCue("completion")).toBe(false);
    expect(FullSynthAudioContext.oscillators).toHaveLength(33);

    expect(await playConfiguredNotificationCue("completion", { force: true })).toBe(true);
    expect(FullSynthAudioContext.oscillators).toHaveLength(42);
  });

  it("routes playConfiguredNotificationCue to classic buffers when classic style is selected", async () => {
    vi.stubGlobal("AudioContext", FullSynthAudioContext);
    const { __setClientSettingsForTests } = await import("./hooks/useSettings");
    const { playConfiguredNotificationCue } = await import("./appleNotificationAudio");
    vi.stubGlobal("window", { desktopBridge: {} });

    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      notificationSoundStyle: "classic",
      desktopIslandSoundMuted: true,
    });

    expect(await playConfiguredNotificationCue("completion")).toBe(false);
    expect(audio.started).toBe(0);

    expect(await playConfiguredNotificationCue("completion", { force: true })).toBe(true);
    expect(FullSynthAudioContext.oscillators).toHaveLength(0);
    expect(audio.started).toBe(1);
  });
});

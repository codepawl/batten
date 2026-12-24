import type { AgentSoundPreset } from "@batten/protocol";

export interface AgentSoundOption {
  value: AgentSoundPreset;
  label: string;
  description: string;
}

export const MAX_CUSTOM_SOUND_BYTES = 250 * 1024;

export const AGENT_SOUND_PRESETS: readonly AgentSoundOption[] = [
  {
    value: "chime",
    label: "Subtle chime",
    description: "Warm ascending triad with a soft top end.",
  },
  {
    value: "marimba",
    label: "Warm marimba",
    description: "Two-note woody mallet tap.",
  },
  {
    value: "glass",
    label: "Crisp glass",
    description: "Airy harmonic pair.",
  },
  {
    value: "bell",
    label: "Soft bell",
    description: "Gentle single resonant tone.",
  },
  {
    value: "ping",
    label: "Two-tone ping",
    description: "Minimal studio double-blip.",
  },
  {
    value: "custom",
    label: "Custom audio",
    description: "Use your own short audio file (max 250 KB).",
  },
];

export function validateCustomAudioFile(file: { type: string; size: number }): {
  ok: boolean;
  error?: string;
} {
  if (!file.type || !file.type.startsWith("audio/")) {
    return { ok: false, error: "Choose an audio file (WAV, MP3, OGG, or M4A)." };
  }
  if (file.size <= 0) {
    return { ok: false, error: "Audio file is empty." };
  }
  if (file.size > MAX_CUSTOM_SOUND_BYTES) {
    return { ok: false, error: "Custom sound must be 250 KB or smaller." };
  }
  return { ok: true };
}

function scheduleTone(
  context: AudioContext,
  destination: AudioNode,
  options: {
    type: OscillatorType;
    frequency: number;
    endFrequency?: number;
    startOffset: number;
    duration: number;
    gain: number;
  },
): void {
  const startTime = context.currentTime + options.startOffset;
  const oscillator = context.createOscillator();
  const envelope = context.createGain();
  oscillator.type = options.type;
  oscillator.frequency.setValueAtTime(options.frequency, startTime);
  if (options.endFrequency !== undefined) {
    oscillator.frequency.exponentialRampToValueAtTime(
      Math.max(40, options.endFrequency),
      startTime + options.duration,
    );
  }
  envelope.gain.setValueAtTime(0.0001, startTime);
  // Crisp <= 2ms onset without click artifacts.
  envelope.gain.linearRampToValueAtTime(options.gain, startTime + 0.002);
  envelope.gain.exponentialRampToValueAtTime(0.0001, startTime + options.duration);
  oscillator.connect(envelope);
  envelope.connect(destination);
  oscillator.start(startTime);
  oscillator.stop(startTime + options.duration + 0.02);
}

function playSynthPreset(
  preset: Exclude<AgentSoundPreset, "custom">,
  context: AudioContext,
): number {
  const lowpass = context.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.frequency.setValueAtTime(preset === "glass" ? 4200 : preset === "marimba" ? 2600 : 3400, context.currentTime);
  lowpass.Q.setValueAtTime(0.7, context.currentTime);
  lowpass.connect(context.destination);

  switch (preset) {
    case "marimba":
      scheduleTone(context, lowpass, { type: "triangle", frequency: 587.33, endFrequency: 560, startOffset: 0, duration: 0.14, gain: 0.12 });
      scheduleTone(context, lowpass, { type: "triangle", frequency: 880, endFrequency: 855, startOffset: 0.075, duration: 0.18, gain: 0.11 });
      return 320;
    case "glass":
      scheduleTone(context, lowpass, { type: "sine", frequency: 659.25, startOffset: 0, duration: 0.28, gain: 0.09 });
      scheduleTone(context, lowpass, { type: "sine", frequency: 1318.5, startOffset: 0.012, duration: 0.24, gain: 0.04 });
      scheduleTone(context, lowpass, { type: "sine", frequency: 987.77, startOffset: 0.07, duration: 0.26, gain: 0.075 });
      return 380;
    case "bell":
      scheduleTone(context, lowpass, { type: "sine", frequency: 783.99, startOffset: 0, duration: 0.36, gain: 0.1 });
      scheduleTone(context, lowpass, { type: "sine", frequency: 1567.98, startOffset: 0, duration: 0.22, gain: 0.03 });
      return 420;
    case "ping":
      scheduleTone(context, lowpass, { type: "sine", frequency: 440, startOffset: 0, duration: 0.085, gain: 0.08 });
      scheduleTone(context, lowpass, { type: "sine", frequency: 659.25, startOffset: 0.08, duration: 0.12, gain: 0.085 });
      return 260;
    case "chime":
    default:
      scheduleTone(context, lowpass, { type: "sine", frequency: 523.25, startOffset: 0, duration: 0.2, gain: 0.085 });
      scheduleTone(context, lowpass, { type: "triangle", frequency: 659.25, startOffset: 0.06, duration: 0.21, gain: 0.06 });
      scheduleTone(context, lowpass, { type: "sine", frequency: 783.99, startOffset: 0.12, duration: 0.22, gain: 0.075 });
      return 400;
  }
}

export function playAgentSound(
  preset: AgentSoundPreset = "chime",
  customDataUrl?: string | null,
): void {
  if (typeof window === "undefined") {
    return;
  }

  if (preset === "custom" && customDataUrl && customDataUrl.startsWith("data:audio/")) {
    try {
      const audio = new Audio(customDataUrl);
      audio.volume = 0.6;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {
          playAgentSound("chime");
        });
      }
      return;
    } catch {
      // Fall back to default synth chime.
    }
  }

  try {
    const AudioContextConstructor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextConstructor) {
      return;
    }
    const context = new AudioContextConstructor();
    const synthPreset = preset === "custom" ? "chime" : preset;
    const totalMs = playSynthPreset(synthPreset, context);
    window.setTimeout(() => {
      void context.close().catch(() => {});
    }, totalMs + 80);
  } catch {
    // Ignore audio errors when autoplay is blocked.
  }
}

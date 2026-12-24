import { describe, expect, test } from "bun:test";
import {
  AGENT_SOUND_PRESETS,
  MAX_CUSTOM_SOUND_BYTES,
  playAgentSound,
  validateCustomAudioFile,
} from "./agent-sounds";

describe("agent-sounds", () => {
  test("exposes curated presets plus custom audio option", () => {
    const values = AGENT_SOUND_PRESETS.map((option) => option.value);
    expect(values).toEqual(["chime", "marimba", "glass", "bell", "ping", "custom"]);
  });

  test("validates custom audio MIME type and size cap", () => {
    expect(validateCustomAudioFile({ type: "audio/wav", size: 12_000 }).ok).toBe(true);
    expect(validateCustomAudioFile({ type: "text/plain", size: 100 }).ok).toBe(false);
    expect(validateCustomAudioFile({ type: "audio/mpeg", size: 0 }).ok).toBe(false);
    expect(validateCustomAudioFile({ type: "audio/mpeg", size: MAX_CUSTOM_SOUND_BYTES + 1 }).ok).toBe(false);
  });

  test("playAgentSound fails safely when window is unavailable", () => {
    expect(() => playAgentSound("chime")).not.toThrow();
    expect(() => playAgentSound("marimba")).not.toThrow();
    expect(() => playAgentSound("custom", null)).not.toThrow();
  });
});

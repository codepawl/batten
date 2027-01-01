import { describe, expect, test } from "bun:test";
import {
  inferVendorFamily,
  resolveBackupModel,
  resolveCrossCheckModel,
  resolveExploreModel,
  scoreModelCapability,
} from "./model-routing";
import type { RuntimeProfile } from "./runtime";

function makeProfile(overrides: Partial<RuntimeProfile> & { id: string; driver: RuntimeProfile["driver"] }): RuntimeProfile {
  return {
    id: overrides.id,
    label: overrides.label ?? overrides.id,
    driver: overrides.driver,
    baseUrl: overrides.baseUrl,
    apiFormat: overrides.apiFormat,
    command: overrides.command,
    envKeys: [],
    defaultModel: overrides.defaultModel ?? overrides.models?.[0] ?? "",
    models: overrides.models ?? [],
    supportedEfforts: overrides.supportedEfforts ?? ["low", "medium", "high"],
    defaultMode: "auto",
    enabled: overrides.enabled ?? true,
    capabilities: {
      streaming: true,
      fork: false,
      hooks: false,
      mcpHttp: false,
      images: false,
      reasoningEffort: overrides.capabilities?.reasoningEffort ?? true,
      resume: true,
    },
  };
}

describe("model-routing", () => {
  const codex = makeProfile({
    id: "codex-main",
    driver: "codex-rpc",
    command: ["codex"],
    defaultModel: "gpt-6.3-astra",
    models: ["gpt-6.3-astra", "gpt-6-luna"],
    supportedEfforts: ["low", "medium", "high", "xhigh"],
  });
  const openMath = makeProfile({
    id: "openmath",
    driver: "native-llm",
    apiFormat: "openai",
    baseUrl: "https://example.invalid/v1",
    defaultModel: "deepseek/deepseek-v4.1-flash",
    models: [
      "deepseek/deepseek-v4.1-flash",
      "moonshotai/kimi-k3.1-pro",
      "mistralai/mistral-5-nano",
    ],
  });

  test("infers vendor family from model id before aggregator profile", () => {
    expect(inferVendorFamily("openmath", "deepseek/deepseek-v4.1-flash")).toBe("deepseek");
    expect(inferVendorFamily("openmath", "moonshotai/kimi-k3.1-pro")).toBe("moonshot");
    expect(inferVendorFamily("codex-main", "gpt-6.3-astra")).toBe("openai");
    expect(inferVendorFamily("agy-main", "gemini-helium")).toBe("google");
    expect(inferVendorFamily("claude-sub", "claude-sonnet-5")).toBe("anthropic");
    expect(inferVendorFamily("local", "qwen3-coder:latest")).toBe("qwen");
    expect(inferVendorFamily("local", "qwen2.5-14b-instruct")).toBe("qwen");
    expect(inferVendorFamily("local", "llama3:8b")).toBe("meta");
    expect(inferVendorFamily("local", "llama4")).toBe("meta");
    expect(inferVendorFamily("proxy", "deepseekv3")).toBe("deepseek");
    expect(inferVendorFamily("proxy", "deepseekr1")).toBe("deepseek");
    expect(inferVendorFamily("proxy", "gpt4o")).toBe("openai");
    expect(inferVendorFamily("proxy", "gpt5")).toBe("openai");
    expect(inferVendorFamily("proxy", "openai/o3:latest")).toBe("openai");
    expect(inferVendorFamily("proxy", "claude3")).toBe("anthropic");
    expect(inferVendorFamily("proxy", "gemini2")).toBe("google");
    expect(inferVendorFamily("proxy", "grok3")).toBe("xai");
    expect(inferVendorFamily("proxy", "glm4")).toBe("zhipu");
    expect(inferVendorFamily("proxy", "mistral7b")).toBe("mistral");
    expect(inferVendorFamily("proxy", "mistralai/foo")).toBe("mistral");
    expect(inferVendorFamily("proxy", "moonshotai/bar")).toBe("moonshot");
    expect(inferVendorFamily("custom-x", "pedagogy-1")).toBe("custom-x");
    expect(inferVendorFamily("custom-y", "o30-model")).toBe("custom-y");
  });

  test("ranks frontier models above fast/nano models", () => {
    expect(scoreModelCapability("gpt-6.3-astra", codex)).toBeGreaterThan(
      scoreModelCapability("deepseek/deepseek-v4.1-flash", openMath),
    );
    expect(scoreModelCapability("moonshotai/kimi-k3.1-pro", openMath)).toBeGreaterThan(
      scoreModelCapability("mistralai/mistral-5-nano", openMath),
    );
  });

  test("does not apply frontier bonus to mini/flash/nano variants of frontier families", () => {
    const neutral = scoreModelCapability("custom-standard-model", openMath);
    expect(scoreModelCapability("gpt-5-mini", openMath)).toBeLessThan(neutral);
    expect(scoreModelCapability("o3-mini", openMath)).toBeLessThan(neutral);
    expect(scoreModelCapability("o4-mini", openMath)).toBeLessThan(neutral);
    expect(scoreModelCapability("gemini-4-flash", openMath)).toBeLessThan(neutral);
    expect(scoreModelCapability("gpt-5-nano", openMath)).toBeLessThan(neutral);
    expect(scoreModelCapability("gpt-5-mini", openMath)).toBe(scoreModelCapability("custom-mini", openMath));
    expect(scoreModelCapability("gpt-5-nano", openMath)).toBe(scoreModelCapability("custom-nano", openMath));
  });

  test("trims candidate model ids and skips profiles with no configured models", () => {
    const emptyProfile = makeProfile({
      id: "empty-profile",
      driver: "native-llm",
      defaultModel: "   ",
      models: ["", "   "],
    });
    const paddedProfile = makeProfile({
      id: "padded-profile",
      driver: "native-llm",
      defaultModel: "  qwen-max  ",
      models: [" qwen-max ", "  qwen-flash  "],
    });

    const backup = resolveBackupModel({
      primaryProfileId: "codex-main",
      primaryModel: "gpt-6.3-astra",
      readyProfiles: [codex, emptyProfile, paddedProfile],
    });
    expect(backup?.profile.id).toBe("padded-profile");
    expect(backup?.model).toBe("qwen-max");

    const explore = resolveExploreModel({
      currentProfile: codex,
      currentModel: "gpt-6.3-astra",
      readyProfiles: [codex, emptyProfile],
      preferFast: true,
    });
    expect(explore?.profile.id).toBe("codex-main");
    expect(explore?.model).toBe("gpt-6.3-astra");
  });

  test("resolveBackupModel honors explicit user pick and auto-picks strongest cross-vendor", () => {
    const autoPicked = resolveBackupModel({
      primaryProfileId: "openmath",
      primaryModel: "deepseek/deepseek-v4.1-flash",
      readyProfiles: [openMath, codex],
    });
    expect(autoPicked?.autoPicked).toBe(true);
    expect(autoPicked?.profile.id).toBe("codex-main");
    expect(autoPicked?.model).toBe("gpt-6.3-astra");

    const pinned = resolveBackupModel({
      primaryProfileId: "openmath",
      primaryModel: "deepseek/deepseek-v4.1-flash",
      configuredProfileId: "openmath",
      configuredModel: "moonshotai/kimi-k3.1-pro",
      readyProfiles: [openMath, codex],
    });
    expect(pinned?.autoPicked).toBe(false);
    expect(pinned?.profile.id).toBe("openmath");
    expect(pinned?.model).toBe("moonshotai/kimi-k3.1-pro");
  });

  test("resolveCrossCheckModel flags same-vendor explicit selection and auto-picks cross-vendor", () => {
    const autoChecker = resolveCrossCheckModel({
      builderProfileId: "openmath",
      builderModel: "deepseek/deepseek-v4.1-flash",
      readyProfiles: [openMath, codex],
    });
    expect(autoChecker?.autoPicked).toBe(true);
    expect(autoChecker?.sameVendorWarning).toBe(false);
    expect(autoChecker?.profile.id).toBe("codex-main");

    const sameVendor = resolveCrossCheckModel({
      builderProfileId: "codex-main",
      builderModel: "gpt-6.3-astra",
      configuredProfileId: "codex-main",
      configuredModel: "gpt-6-luna",
      readyProfiles: [openMath, codex],
    });
    expect(sameVendor?.autoPicked).toBe(false);
    expect(sameVendor?.sameVendorWarning).toBe(true);
  });

  test("resolveExploreModel picks cheapest native-llm model when preferFast is true", () => {
    const fast = resolveExploreModel({
      currentProfile: codex,
      currentModel: "gpt-6.3-astra",
      readyProfiles: [codex, openMath],
      preferFast: true,
    });
    expect(fast?.profile.id).toBe("openmath");
    expect(fast?.model).toBe("mistralai/mistral-5-nano");

    const same = resolveExploreModel({
      currentProfile: codex,
      currentModel: "gpt-6.3-astra",
      readyProfiles: [codex, openMath],
      preferFast: false,
    });
    expect(same?.profile.id).toBe("codex-main");
    expect(same?.model).toBe("gpt-6.3-astra");
  });
});

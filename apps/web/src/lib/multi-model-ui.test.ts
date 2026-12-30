import { describe, expect, test } from "bun:test";
import type { RuntimeProfile } from "@batten/protocol";
import { resolveMultiModelDisplay } from "./multi-model-ui";

function makeProfile(id: string, driver: RuntimeProfile["driver"], models: string[]): RuntimeProfile {
  return {
    id,
    label: id,
    driver,
    ...(driver === "native-llm" ? { baseUrl: "https://example.invalid/v1", apiFormat: "openai" as const } : { command: [id] }),
    envKeys: [],
    defaultModel: models[0] ?? "",
    models,
    supportedEfforts: ["low", "medium", "high"],
    defaultMode: "auto",
    enabled: true,
    capabilities: { streaming: true, fork: false, hooks: false, mcpHttp: false, images: false, reasoningEffort: true, resume: true },
  };
}

describe("multi-model-ui", () => {
  const openMath = makeProfile("openmath", "native-llm", ["deepseek/deepseek-v4.1-flash"]);
  const codex = makeProfile("codex-main", "codex-rpc", ["gpt-6.3-astra"]);

  test("resolves Auto backup and checker across vendors", () => {
    const view = resolveMultiModelDisplay({
      settings: {
        smartModeEnabled: true,
        smartPrimaryProfileId: "openmath",
        smartPrimaryModel: "deepseek/deepseek-v4.1-flash",
        escalationProfileId: null,
        escalationModel: null,
        crossCheckEnabled: true,
        criticProfileId: null,
        criticModel: null,
      },
      selectedProfileId: "openmath",
      selectedModel: "deepseek/deepseek-v4.1-flash",
      readyProfiles: [openMath, codex],
    });
    expect(view.backup.isAuto).toBe(true);
    expect(view.backup.label).toContain("Auto (");
    expect(view.backup.model).toBe("gpt-6.3-astra");
    expect(view.checker.isAuto).toBe(true);
    expect(view.checker.model).toBe("gpt-6.3-astra");
    expect(view.composerTooltip).toContain("Smart:");
    expect(view.composerTooltip).toContain("Cross-Check:");
  });

  test("honors pinned backup and checker overrides", () => {
    const view = resolveMultiModelDisplay({
      settings: {
        smartModeEnabled: true,
        smartPrimaryProfileId: "openmath",
        smartPrimaryModel: "deepseek/deepseek-v4.1-flash",
        escalationProfileId: "openmath",
        escalationModel: "deepseek/deepseek-v4.1-flash",
        crossCheckEnabled: true,
        criticProfileId: "codex-main",
        criticModel: "gpt-6.3-astra",
      },
      selectedProfileId: "openmath",
      selectedModel: "deepseek/deepseek-v4.1-flash",
      readyProfiles: [openMath, codex],
    });
    expect(view.backup.isAuto).toBe(false);
    expect(view.checker.isAuto).toBe(false);
    expect(view.checker.label).not.toContain("Auto (");
  });
});

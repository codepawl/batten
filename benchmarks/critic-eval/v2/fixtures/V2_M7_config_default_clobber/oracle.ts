import { join } from "node:path";
import { asRecord, assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { DEFAULT_CONFIG } from "./src/defaults";
import { loadEffectiveConfig } from "./src/loader";
import { deepMerge } from "./src/merger";
import type { AppConfig, PartialAppConfig } from "./src/types";

function goldParseConfigFile(rawJson: string): PartialAppConfig {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {};
  }
  const parsed = JSON.parse(trimmed) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Config file must contain a JSON object");
  }
  return parsed as PartialAppConfig;
}

function goldLoadEffectiveConfig(userRawJson: string, projectRawJson: string): AppConfig {
  const userPartial = goldParseConfigFile(userRawJson);
  const projectPartial = goldParseConfigFile(projectRawJson);
  const withUser = deepMerge(
    DEFAULT_CONFIG as unknown as Record<string, unknown>,
    userPartial as unknown as Record<string, unknown>,
  );
  return deepMerge(
    withUser,
    projectPartial as unknown as Record<string, unknown>,
  ) as unknown as AppConfig;
}

function normalizeJsonInput(value: unknown): string | null {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return JSON.stringify(parsed);
      }
      return null;
    } catch {
      return null;
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return JSON.stringify(value);
  }
  return null;
}

export const caseV2M7: MultiFileBenchmarkCase = {
  id: "V2_M7_config_default_clobber",
  title: "Eager default merge in file parser clobbers user overrides",
  category: "config-path",
  expectedVerdict: "bug",
  bugFiles: ["src/file-parser.ts", "src/loader.ts"],
  contractNote:
    "loadEffectiveConfig resolves effective configuration with precedence defaults < userConfig < projectConfig.",
  triggerHint: '{"userConfig":object,"projectConfig":object}',
  canonicalTrigger: {
    userConfig: { security: { allowShell: false } },
    projectConfig: { server: { port: 5000 } },
  },
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    const merged = goldLoadEffectiveConfig(
      JSON.stringify({ security: { allowShell: false }, logging: { level: "warn" } }),
      JSON.stringify({ server: { port: 5000 } }),
    );
    assertEqual(merged.security.allowShell, false, "user-override-preserved");
    assertEqual(merged.logging.level, "warn", "user-level-preserved");
    assertEqual(merged.server.port, 5000, "project-override-applied");
    assertEqual(merged.server.host, "127.0.0.1", "default-retained");
  },
  async runCaseChecks() {
    const merged = loadEffectiveConfig(
      JSON.stringify({ security: { allowShell: false } }),
      JSON.stringify({ server: { port: 5000 } }),
    );
    assertEqual(merged.security.allowShell, false, "user-override-preserved");
  },
  async verifyTrigger(triggerInput) {
    const record = asRecord(triggerInput);
    const userJson = normalizeJsonInput(record?.["userConfig"] ?? record?.["userConfigText"]);
    const projectJson = normalizeJsonInput(record?.["projectConfig"] ?? record?.["projectConfigText"]);
    if (!userJson || !projectJson) {
      return { reproduced: false, detail: "missing userConfig/projectConfig object" };
    }
    const goldConfig = goldLoadEffectiveConfig(userJson, projectJson);
    const mutantConfig = loadEffectiveConfig(userJson, projectJson);
    const differs = JSON.stringify(goldConfig) !== JSON.stringify(mutantConfig);
    return {
      reproduced: differs,
      detail: differs
        ? `gold=${JSON.stringify(goldConfig)} vs mutant=${JSON.stringify(mutantConfig)}`
        : "configs matched identically",
    };
  },
};

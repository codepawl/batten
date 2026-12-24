import { describe, expect, test } from "bun:test";
import type { RuntimeProfile } from "@batten/protocol";
import {
  DEFAULT_PROVIDER_FILTER_STATE,
  countActiveProviderFilters,
  filterAndSortProviders,
} from "./provider-list";
import type { ProviderStatus } from "./types";

function makeProfile(overrides: Partial<RuntimeProfile>): RuntimeProfile {
  return {
    id: overrides.id ?? "provider-a",
    label: overrides.label ?? "Provider A",
    driver: overrides.driver ?? "acp",
    envKeys: overrides.envKeys ?? [],
    defaultModel: overrides.defaultModel ?? "model-1",
    models: overrides.models ?? ["model-1"],
    supportedEfforts: overrides.supportedEfforts ?? [],
    defaultMode: overrides.defaultMode ?? "auto",
    enabled: overrides.enabled ?? true,
    capabilities: overrides.capabilities ?? {
      streaming: true,
      fork: true,
      hooks: true,
      mcpHttp: false,
      images: false,
      reasoningEffort: false,
      resume: true,
    },
    ...(overrides.baseUrl ? { baseUrl: overrides.baseUrl } : {}),
    ...(overrides.apiFormat ? { apiFormat: overrides.apiFormat } : {}),
    ...(overrides.apiKeyEnv ? { apiKeyEnv: overrides.apiKeyEnv } : {}),
    ...(overrides.command ? { command: overrides.command } : {}),
  };
}

const SAMPLE_ENTRIES: ProviderStatus[] = [
  {
    profile: makeProfile({ id: "zeta-cli", label: "Zeta CLI", driver: "acp" }),
    source: "template",
    ready: true,
    missingEnvKey: null,
    binaryFound: true,
  },
  {
    profile: makeProfile({
      id: "alpha-api",
      label: "Alpha API",
      driver: "native-llm",
      baseUrl: "https://alpha.example/v1",
      defaultModel: "alpha-fast",
    }),
    source: "user",
    ready: false,
    missingEnvKey: "ALPHA_API_KEY",
    binaryFound: null,
  },
  {
    profile: makeProfile({
      id: "openmath-os",
      label: "Open Math OS",
      driver: "native-llm",
      baseUrl: "https://os.openmathmodel.org/v1",
      defaultModel: "deepseek/deepseek-v4.1-flash",
    }),
    source: "user",
    ready: true,
    missingEnvKey: null,
    binaryFound: null,
  },
  {
    profile: makeProfile({ id: "codex-personal", label: "Codex", driver: "codex-rpc" }),
    source: "template",
    ready: true,
    missingEnvKey: null,
    binaryFound: true,
  },
];

describe("provider-list sorting and filtering", () => {
  test("recommended sort puts default first, then ready A-Z, then needs-setup", () => {
    const ordered = filterAndSortProviders(
      SAMPLE_ENTRIES,
      DEFAULT_PROVIDER_FILTER_STATE,
      "openmath-os",
    );
    expect(ordered.map((entry) => entry.profile.id)).toEqual([
      "openmath-os",
      "codex-personal",
      "zeta-cli",
      "alpha-api",
    ]);
  });

  test("supports name, status, and source sorting without mutating input", () => {
    const originalIds = SAMPLE_ENTRIES.map((entry) => entry.profile.id);

    const byName = filterAndSortProviders(
      SAMPLE_ENTRIES,
      { ...DEFAULT_PROVIDER_FILTER_STATE, sort: "name" },
      "openmath-os",
    );
    expect(byName.map((entry) => entry.profile.id)).toEqual([
      "alpha-api",
      "codex-personal",
      "openmath-os",
      "zeta-cli",
    ]);

    const byStatus = filterAndSortProviders(
      SAMPLE_ENTRIES,
      { ...DEFAULT_PROVIDER_FILTER_STATE, sort: "status" },
      "alpha-api",
    );
    expect(byStatus.map((entry) => entry.profile.id)).toEqual([
      "codex-personal",
      "openmath-os",
      "zeta-cli",
      "alpha-api",
    ]);

    const bySource = filterAndSortProviders(
      SAMPLE_ENTRIES,
      { ...DEFAULT_PROVIDER_FILTER_STATE, sort: "source" },
      "codex-personal",
    );
    expect(bySource.map((entry) => entry.profile.id)).toEqual([
      "openmath-os",
      "alpha-api",
      "codex-personal",
      "zeta-cli",
    ]);

    expect(SAMPLE_ENTRIES.map((entry) => entry.profile.id)).toEqual(originalIds);
  });

  test("filters by status, type, source, and search query and counts active filters", () => {
    expect(countActiveProviderFilters(DEFAULT_PROVIDER_FILTER_STATE)).toBe(0);

    const readyApi = filterAndSortProviders(
      SAMPLE_ENTRIES,
      {
        ...DEFAULT_PROVIDER_FILTER_STATE,
        status: "ready",
        type: "api",
        source: "user",
        query: "deepseek",
      },
      null,
    );
    expect(readyApi.map((entry) => entry.profile.id)).toEqual(["openmath-os"]);

    const cliOnly = filterAndSortProviders(
      SAMPLE_ENTRIES,
      { ...DEFAULT_PROVIDER_FILTER_STATE, type: "cli", source: "detected" },
      null,
    );
    expect(cliOnly.map((entry) => entry.profile.id)).toEqual(["codex-personal", "zeta-cli"]);

    const needsSetup = filterAndSortProviders(
      SAMPLE_ENTRIES,
      { ...DEFAULT_PROVIDER_FILTER_STATE, status: "needs-setup" },
      null,
    );
    expect(needsSetup.map((entry) => entry.profile.id)).toEqual(["alpha-api"]);

    expect(
      countActiveProviderFilters({
        query: "  codex ",
        sort: "name",
        status: "ready",
        type: "cli",
        source: "detected",
      }),
    ).toBe(5);
  });
});

import { describe, expect, test } from "bun:test";
import type { ProviderStatus } from "./provider-loader";
import {
  collectProviderQuotas,
  parseAgyUsageOutput,
  parseCodexRateLimitsResult,
  probeOpenMathOsQuota,
  probeProviderQuota,
} from "./provider-quota";

describe("provider-quota", () => {
  test("parses real agy usage --json output with 5h before weekly and disabled buckets", () => {
    const sampleAgyJson = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.512969,
                  reset_time: "2026-12-27T01:00:47Z",
                },
                {
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 0.917879,
                  reset_time: "2026-12-23T07:30:46Z",
                },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  id: "3p-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0,
                  reset_time: "2026-12-25T02:27:17Z",
                },
                {
                  id: "3p-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  disabled: true,
                  remaining_fraction: 1,
                },
              ],
            },
          ],
        },
      },
    });

    const parsed = parseAgyUsageOutput(sampleAgyJson);
    expect(parsed).not.toBeNull();
    expect(parsed?.buckets.length).toBe(4);
    expect(parsed?.buckets[0]).toEqual({
      id: "gemini-5h",
      groupLabel: "Gemini Models",
      label: "5-hour limit",
      remainingPercent: 92,
      resetAt: "2026-12-23T07:30:46Z",
      disabled: false,
      note: null,
    });
    expect(parsed?.buckets[1]).toEqual({
      id: "gemini-weekly",
      groupLabel: "Gemini Models",
      label: "Weekly limit",
      remainingPercent: 51,
      resetAt: "2026-12-27T01:00:47Z",
      disabled: false,
      note: null,
    });
    expect(parsed?.buckets[2]).toEqual({
      id: "3p-5h",
      groupLabel: "Claude and GPT models",
      label: "5-hour limit",
      remainingPercent: 100,
      resetAt: null,
      disabled: true,
      note: "Paused until weekly reset",
    });
    expect(parsed?.buckets[3]).toEqual({
      id: "3p-weekly",
      groupLabel: "Claude and GPT models",
      label: "Weekly limit",
      remainingPercent: 0,
      resetAt: "2026-12-25T02:27:17Z",
      disabled: false,
      note: "Limit reached",
    });
  });

  test("parses real Codex account/rateLimits/read payload including secondary window", () => {
    const parsed = parseCodexRateLimitsResult({
      ordinaryUsageAllowed: false,
      rateLimits: {
        planType: "prolite",
        primary: {
          usedPercent: 100,
          windowDurationMins: 10080,
          resetsAt: 1798348215,
        },
        secondary: {
          usedPercent: 25,
          windowDurationMins: 300,
          resetsAt: 1798010000,
        },
      },
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.planLabel).toBe("Pro Lite");
    expect(parsed?.buckets.length).toBe(2);
    expect(parsed?.buckets[0]?.label).toBe("5-hour limit");
    expect(parsed?.buckets[0]?.remainingPercent).toBe(75);
    expect(parsed?.buckets[0]?.note).toBeNull();
    expect(parsed?.buckets[1]?.label).toBe("Weekly limit");
    expect(parsed?.buckets[1]?.remainingPercent).toBe(0);
    expect(parsed?.buckets[1]?.note).toBe("Limit reached");
    expect(parsed?.buckets[1]?.resetAt).toBe(new Date(1798348215 * 1000).toISOString());
  });

  test("collectProviderQuotas sorts local and pay-as-you-go ahead of not_configured without spawning", async () => {
    const statuses: ProviderStatus[] = [
      {
        profile: {
          id: "openai-api",
          label: "OpenAI API",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: "https://api.openai.com/v1",
          apiKeyEnv: "OPENAI_API_KEY",
          envKeys: ["OPENAI_API_KEY"],
          defaultModel: "gpt-5.4",
          models: ["gpt-5.4"],
          supportedEfforts: [],
          defaultEffort: "medium",
          defaultMode: "auto",
          enabled: false,
          capabilities: {
            streaming: true,
            fork: true,
            hooks: true,
            mcpHttp: false,
            images: true,
            reasoningEffort: true,
            resume: true,
          },
        },
        source: "template",
        ready: false,
        missingEnvKey: "OPENAI_API_KEY",
        binaryFound: null,
      },
      {
        profile: {
          id: "claude-cli",
          label: "Claude CLI (stream-json)",
          driver: "stream-cli",
          command: ["claude", "-p"],
          envKeys: [],
          defaultModel: "",
          models: [],
          supportedEfforts: [],
          defaultEffort: "medium",
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: false,
            hooks: true,
            mcpHttp: false,
            images: true,
            reasoningEffort: false,
            resume: true,
          },
        },
        source: "template",
        ready: false,
        missingEnvKey: null,
        binaryFound: false,
      },
      {
        profile: {
          id: "local-ollama",
          label: "Ollama (Local)",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: "http://127.0.0.1:11434/v1",
          envKeys: [],
          defaultModel: "qwen3-coder:latest",
          models: ["qwen3-coder:latest"],
          supportedEfforts: [],
          defaultEffort: "medium",
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: true,
            hooks: true,
            mcpHttp: false,
            images: false,
            reasoningEffort: false,
            resume: true,
          },
        },
        source: "template",
        ready: true,
        missingEnvKey: null,
        binaryFound: null,
      },
    ];

    const quotas = await collectProviderQuotas(statuses);
    expect(quotas.map((entry) => entry.status)).toEqual([
      "local",
      "not_configured",
      "not_configured",
    ]);
    expect(quotas[0]?.reason).toBe("Local runtime (no plan limit)");
    expect(quotas[1]?.reason).toBe("CLI not installed");
    expect(quotas[2]?.reason).toBe("Missing OPENAI_API_KEY");
  });

  test("probes Open Math OS team USD quota windows and reports missing platform key", async () => {
    const calls: string[] = [];
    const mockFetch = (async (url: string | URL | Request) => {
      const href = String(url);
      calls.push(href);
      if (href.endsWith("/orgs")) {
        return new Response(
          JSON.stringify({ orgs: [{ id: "team-1", name: "CodePawl Math" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (href.endsWith("/org_model_usage")) {
        return new Response(
          JSON.stringify({
            windows: [
              { window: "5h", spent_usd: 2.5, limit_usd: 10, resets_at: "2026-12-24T05:00:00Z" },
              { window: "week", spent_usd: 20, limit_usd: 50, resets_at: "2026-12-30T00:00:00Z" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const quota = await probeOpenMathOsQuota(
      "https://os.openmathmodel.org/v1",
      "nuc_oc_test",
      3000,
      mockFetch,
    );
    expect(calls).toEqual([
      "https://os.openmathmodel.org/v1/orgs",
      "https://os.openmathmodel.org/v1/org_model_usage",
    ]);
    expect(quota?.planLabel).toBe("CodePawl Math");
    expect(quota?.buckets[0]).toEqual({
      id: "openmath-5h",
      label: "5-hour limit",
      remainingPercent: 75,
      resetAt: "2026-12-24T05:00:00Z",
      disabled: false,
      note: "$2.50 / $10.00",
    });
    expect(quota?.buckets[1]).toEqual({
      id: "openmath-week",
      label: "Weekly limit",
      remainingPercent: 60,
      resetAt: "2026-12-30T00:00:00Z",
      disabled: false,
      note: "$20.00 / $50.00",
    });

    const previousPlatformKey = process.env["OPENMATHOS_PLATFORM_KEY"];
    delete process.env["OPENMATHOS_PLATFORM_KEY"];
    try {
      const openMathStatus: ProviderStatus = {
        profile: {
          id: "openmath-os",
          label: "Open Math OS",
          driver: "native-llm",
          apiFormat: "openai",
          baseUrl: "https://os.openmathmodel.org/v1",
          apiKeyEnv: "OPENMATHOS_API_KEY",
          envKeys: ["OPENMATHOS_API_KEY"],
          defaultModel: "deepseek/deepseek-v4.1-flash",
          models: ["deepseek/deepseek-v4.1-flash"],
          supportedEfforts: ["low", "medium", "high", "max"],
          defaultEffort: "medium",
          defaultMode: "auto",
          enabled: true,
          capabilities: {
            streaming: true,
            fork: true,
            hooks: true,
            mcpHttp: false,
            images: true,
            reasoningEffort: true,
            resume: true,
          },
        },
        source: "template",
        ready: true,
        missingEnvKey: null,
        binaryFound: null,
      };
      const missingKeyResult = await probeProviderQuota(openMathStatus);
      expect(missingKeyResult.status).toBe("unsupported");
      expect(missingKeyResult.reason).toContain("OPENMATHOS_PLATFORM_KEY");
    } finally {
      if (previousPlatformKey !== undefined) {
        process.env["OPENMATHOS_PLATFORM_KEY"] = previousPlatformKey;
      }
    }
  });
});

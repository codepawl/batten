import { describe, expect, it } from "bun:test";
import {
  formatQuotaResetLabel,
  readCachedUsageReport,
  resolveLowQuotaIndicator,
  resolveModelRowQuota,
  resolveProviderQuotaSummary,
  resolveQuotaTone,
  USAGE_CACHE_STORAGE_KEY,
  writeCachedUsageReport,
} from "./quota-indicator";
import type { ProviderQuotaSnapshot, UsageReport } from "./types";

const NOW_MS = Date.parse("2026-12-24T10:00:00.000Z");

function makeReport(quotas: ProviderQuotaSnapshot[]): UsageReport {
  return {
    window: "30d",
    sinceIso: null,
    totals: {
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      threadsCount: 0,
    },
    quotas,
    providers: [],
    recent: [],
  };
}

function makeSnapshot(overrides: Partial<ProviderQuotaSnapshot>): ProviderQuotaSnapshot {
  return {
    profileId: "agy",
    displayName: "Antigravity",
    driver: "acp",
    ready: true,
    status: "available",
    planLabel: "Google AI Ultra",
    reason: null,
    buckets: [],
    fetchedAt: "2026-12-24T10:00:00.000Z",
    ...overrides,
  };
}

describe("resolveLowQuotaIndicator", () => {
  it("returns null when report is missing, local, error, or healthy", () => {
    expect(resolveLowQuotaIndicator(null, "agy", "gemini-4-neon", NOW_MS)).toBeNull();
    expect(
      resolveLowQuotaIndicator(
        makeReport([makeSnapshot({ status: "local", buckets: [{ id: "b1", label: "Local", remainingPercent: 0, resetAt: null }] })]),
        "agy",
        "gemini-4-neon",
        NOW_MS,
      ),
    ).toBeNull();
    expect(
      resolveLowQuotaIndicator(
        makeReport([makeSnapshot({ status: "error" })]),
        "agy",
        "gemini-4-neon",
        NOW_MS,
      ),
    ).toBeNull();
    expect(
      resolveLowQuotaIndicator(
        makeReport([
          makeSnapshot({
            buckets: [{ id: "b1", label: "Weekly", remainingPercent: 26, resetAt: null }],
          }),
        ]),
        "agy",
        "gemini-4-neon",
        NOW_MS,
      ),
    ).toBeNull();
  });

  it("returns warn for <= 25% and critical for <= 5% or 0%", () => {
    const warnReport = makeReport([
      makeSnapshot({
        buckets: [
          {
            id: "weekly",
            groupLabel: "Gemini Models",
            label: "Weekly Limit Remaining",
            remainingPercent: 17,
            resetAt: "2026-12-27T03:00:00.000Z",
          },
          {
            id: "5h",
            groupLabel: "Gemini Models",
            label: "Five Hour Limit Remaining",
            remainingPercent: 88,
            resetAt: "2026-12-24T12:31:00.000Z",
          },
        ],
      }),
    ]);

    const warn = resolveLowQuotaIndicator(warnReport, "agy", "gemini-4-neon", NOW_MS);
    expect(warn).not.toBeNull();
    expect(warn?.level).toBe("warn");
    expect(warn?.remainingPercent).toBe(17);
    expect(warn?.tooltip).toContain("Quota low: 17% remaining");
    expect(warn?.tooltip).toContain("resets in 2d 17h");

    const criticalReport = makeReport([
      makeSnapshot({
        buckets: [
          {
            id: "weekly",
            label: "Weekly Limit Remaining",
            remainingPercent: 0,
            resetAt: "2026-12-25T04:48:00.000Z",
          },
        ],
      }),
    ]);
    const critical = resolveLowQuotaIndicator(criticalReport, "agy", "claude-opus-5-6", NOW_MS);
    expect(critical?.level).toBe("critical");
    expect(critical?.remainingPercent).toBe(0);
    expect(critical?.tooltip).toContain("Quota exhausted: 0% remaining");
  });

  it("filters quota buckets by model family and ignores disabled buckets", () => {
    const report = makeReport([
      makeSnapshot({
        buckets: [
          {
            id: "gem-weekly",
            groupLabel: "Gemini Models",
            label: "Weekly Limit Remaining",
            remainingPercent: 60,
            resetAt: null,
          },
          {
            id: "claude-weekly",
            groupLabel: "Claude and GPT models",
            label: "Weekly Limit Remaining",
            remainingPercent: 0,
            resetAt: null,
          },
          {
            id: "gem-disabled",
            groupLabel: "Gemini Models",
            label: "Bonus Pool",
            remainingPercent: 0,
            resetAt: null,
            disabled: true,
          },
        ],
      }),
    ]);

    expect(resolveLowQuotaIndicator(report, "agy", "gemini-4-neon", NOW_MS)).toBeNull();
    const claude = resolveLowQuotaIndicator(report, "agy", "claude-sonnet-5-6", NOW_MS);
    expect(claude?.level).toBe("critical");
    expect(claude?.groupLabel).toBe("Claude and GPT models");
    const gpt = resolveLowQuotaIndicator(report, "agy", "gpt-6-luna", NOW_MS);
    expect(gpt?.level).toBe("critical");
  });
});

describe("quota summary and model row helpers", () => {
  it("maps quota tones and formats reset labels cleanly", () => {
    expect(resolveQuotaTone(0)).toBe("bad");
    expect(resolveQuotaTone(5)).toBe("bad");
    expect(resolveQuotaTone(8)).toBe("warn");
    expect(resolveQuotaTone(25)).toBe("warn");
    expect(resolveQuotaTone(26)).toBe("ok");
    expect(formatQuotaResetLabel("2026-12-26T18:00:00.000Z", NOW_MS)).toBe("Resets in 2d 8h");
    expect(formatQuotaResetLabel("2026-12-24T13:42:00.000Z", NOW_MS)).toBe("Resets in 3h 42m");
    expect(formatQuotaResetLabel("2026-12-24T09:55:00.000Z", NOW_MS)).toBe("Resetting soon");
    expect(formatQuotaResetLabel(null, NOW_MS)).toBeNull();
  });

  it("groups provider quota buckets and resolves per-model row quotas", () => {
    const report = makeReport([
      makeSnapshot({
        buckets: [
          {
            id: "gem-weekly",
            groupLabel: "Gemini Models",
            label: "Weekly limit",
            remainingPercent: 8,
            resetAt: "2026-12-26T18:00:00.000Z",
          },
          {
            id: "gem-5h",
            groupLabel: "Gemini Models",
            label: "5h limit",
            remainingPercent: 90,
            resetAt: "2026-12-24T13:42:00.000Z",
          },
          {
            id: "claude-weekly",
            groupLabel: "Claude and GPT models",
            label: "Weekly limit",
            remainingPercent: 0,
            resetAt: "2026-12-24T19:59:00.000Z",
          },
          {
            id: "claude-5h",
            groupLabel: "Claude and GPT models",
            label: "5h limit",
            remainingPercent: 100,
            resetAt: null,
          },
        ],
      }),
    ]);

    const summary = resolveProviderQuotaSummary(report, "agy", NOW_MS);
    expect(summary?.status).toBe("available");
    expect(summary?.lowestPercent).toBe(0);
    expect(summary?.tone).toBe("bad");
    expect(summary?.hasDistinctGroups).toBe(true);
    expect(summary?.groups).toHaveLength(2);
    expect(summary?.groups[0]?.buckets[0]?.resetText).toBe("Resets in 2d 8h");

    const geminiRow = resolveModelRowQuota(report, "agy", "gemini-4-neon", NOW_MS);
    expect(geminiRow?.remainingPercent).toBe(8);
    expect(geminiRow?.tone).toBe("warn");
    expect(geminiRow?.hasDistinctGroups).toBe(true);

    const claudeRow = resolveModelRowQuota(report, "agy", "claude-opus-5-5", NOW_MS);
    expect(claudeRow?.remainingPercent).toBe(0);
    expect(claudeRow?.tone).toBe("bad");
  });

  it("populates local usage stats and top 3 models for non-quota providers", () => {
    const report: UsageReport = {
      ...makeReport([
        makeSnapshot({
          profileId: "openmath-os",
          displayName: "Open Math OS",
          driver: "native-llm",
          status: "unsupported",
          planLabel: null,
          buckets: [],
        }),
      ]),
      providers: [
        {
          profileId: "openmath-os",
          displayName: "Open Math OS",
          driver: "native-llm",
          ready: true,
          turns: 6,
          inputTokens: 4200,
          outputTokens: 1800,
          cachedTokens: 0,
          totalTokens: 6000,
          sharePercent: 19.7,
          avgDurationMs: 2450,
          lastUsedAt: "2026-12-24T10:00:00.000Z",
          models: [
            { model: "model-tiny", turns: 1, inputTokens: 100, outputTokens: 100, cachedTokens: 0, totalTokens: 200 },
            { model: "model-b", turns: 2, inputTokens: 1000, outputTokens: 500, cachedTokens: 0, totalTokens: 1500 },
            { model: "model-a", turns: 2, inputTokens: 2500, outputTokens: 1000, cachedTokens: 0, totalTokens: 3500 },
            { model: "model-c", turns: 1, inputTokens: 600, outputTokens: 200, cachedTokens: 0, totalTokens: 800 },
          ],
        },
      ],
    };

    const summary = resolveProviderQuotaSummary(report, "openmath-os", NOW_MS);
    expect(summary?.status).toBe("unsupported");
    expect(summary?.turns).toBe(6);
    expect(summary?.totalTokens).toBe(6000);
    expect(summary?.inputTokens).toBe(4200);
    expect(summary?.outputTokens).toBe(1800);
    expect(summary?.avgDurationMs).toBe(2450);
    expect(summary?.sharePercent).toBe(19.7);
    expect(summary?.topModels.map((entry) => entry.model)).toEqual([
      "model-a",
      "model-b",
      "model-c",
    ]);
  });
});

describe("usage report cache", () => {
  it("persists and restores valid reports and ignores corrupt payloads", () => {
    const map = new Map<string, string>();
    const memoryStorage = {
      get length() {
        return map.size;
      },
      clear() {
        map.clear();
      },
      getItem(key: string) {
        return map.get(key) ?? null;
      },
      key(index: number) {
        return Array.from(map.keys())[index] ?? null;
      },
      removeItem(key: string) {
        map.delete(key);
      },
      setItem(key: string, value: string) {
        map.set(key, value);
      },
    } satisfies Storage;

    expect(readCachedUsageReport(memoryStorage)).toBeNull();
    const sample = makeReport([makeSnapshot({ profileId: "agy-main" })]);
    writeCachedUsageReport(sample, memoryStorage);
    const restored = readCachedUsageReport(memoryStorage);
    expect(restored?.window).toBe("30d");
    expect(restored?.quotas?.[0]?.profileId).toBe("agy-main");

    memoryStorage.setItem(USAGE_CACHE_STORAGE_KEY, "{broken-json");
    expect(readCachedUsageReport(memoryStorage)).toBeNull();

    memoryStorage.setItem(USAGE_CACHE_STORAGE_KEY, JSON.stringify({ report: { bad: true } }));
    expect(readCachedUsageReport(memoryStorage)).toBeNull();
  });
});

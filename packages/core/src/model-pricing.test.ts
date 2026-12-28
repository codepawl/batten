import { describe, expect, test } from "bun:test";
import { estimateTokenCostUsd, resolveModelPriceRates } from "./model-pricing";

describe("model-pricing", () => {
  test("detects local and offline models as zero cost", () => {
    const resolvedByProfile = resolveModelPriceRates("qwen3-8b", {
      profileId: "local-swage",
    });
    expect(resolvedByProfile.isLocal).toBe(true);
    expect(resolvedByProfile.rates?.inputPerMillion).toBe(0);

    const ggufEstimate = estimateTokenCostUsd({
      model: "Qwen3-0.6B-Q4_K_M.gguf",
      inputTokens: 1_000_000,
      outputTokens: 200_000,
    });
    expect(ggufEstimate.matched).toBe(true);
    expect(ggufEstimate.isLocal).toBe(true);
    expect(ggufEstimate.costUsd).toBe(0);
    expect(ggufEstimate.savingsFromCacheUsd).toBe(0);
  });

  test("estimates DeepSeek, OpenAI, Anthropic, and Gemini costs with cache savings", () => {
    const deepseek = estimateTokenCostUsd({
      model: "deepseek/deepseek-v4.1-flash",
      inputTokens: 1_000_000,
      cachedTokens: 600_000,
      outputTokens: 500_000,
    });
    expect(deepseek.matched).toBe(true);
    // 400k uncached * 0.27 + 600k cached * 0.07 + 500k output * 1.10 = 0.108 + 0.042 + 0.55 = 0.70
    expect(deepseek.costUsd).toBeCloseTo(0.7, 6);
    // 600k * (0.27 - 0.07) = 0.12
    expect(deepseek.savingsFromCacheUsd).toBeCloseTo(0.12, 6);

    const gptMini = estimateTokenCostUsd({
      model: "gpt-4o-mini",
      inputTokens: 1_000_000,
      cachedTokens: 500_000,
      outputTokens: 1_000_000,
    });
    expect(gptMini.family).toBe("gpt-4o-mini");
    expect(gptMini.costUsd).toBeCloseTo(0.7125, 6);

    const sonnet = estimateTokenCostUsd({
      model: "claude-sonnet-5-5",
      inputTokens: 200_000,
      cachedTokens: 100_000,
      outputTokens: 50_000,
    });
    // 100k * 3 + 100k * 0.3 + 50k * 15 = 0.3 + 0.03 + 0.75 = 1.08
    expect(sonnet.costUsd).toBeCloseTo(1.08, 6);

    const geminiLite = estimateTokenCostUsd({
      model: "gemini-2.5-flash-lite",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    expect(geminiLite.family).toBe("gemini-flash-lite");
    expect(geminiLite.costUsd).toBeCloseTo(0.5, 6);
  });

  test("clamps cachedTokens to inputTokens and handles unknown models safely", () => {
    const clamped = estimateTokenCostUsd({
      model: "deepseek-chat",
      inputTokens: 100_000,
      cachedTokens: 999_999,
      outputTokens: 0,
    });
    expect(clamped.costUsd).toBeCloseTo(0.007, 6);
    expect(clamped.savingsFromCacheUsd).toBeCloseTo(0.02, 6);

    const unknown = estimateTokenCostUsd({
      model: "mystery/proprietary-x99",
      inputTokens: 10_000,
      outputTokens: 5_000,
    });
    expect(unknown).toEqual({
      costUsd: null,
      matched: false,
      isLocal: false,
      savingsFromCacheUsd: 0,
      family: null,
    });
  });
});

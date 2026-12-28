export interface ModelPriceRates {
  inputPerMillion: number;
  cachedInputPerMillion: number;
  outputPerMillion: number;
  family: string;
}

export interface TokenCostEstimate {
  costUsd: number | null;
  matched: boolean;
  isLocal: boolean;
  savingsFromCacheUsd: number;
  family: string | null;
}

interface PricingRule extends ModelPriceRates {
  pattern: RegExp;
}

const LOCAL_MODEL_PATTERN =
  /(?:^|[\s:/._-])(?:local|ollama|lmstudio|vllm|swage|llama\.?cpp)(?:$|[\s:/._-])|\.gguf$/i;

// Ordered most-specific first so e.g. `gpt-4o-mini` matches before `gpt-4o`.
const MODEL_PRICING_RULES: readonly PricingRule[] = [
  {
    family: "deepseek-r1",
    pattern: /deepseek[-_.]?(?:r1|reasoner)/i,
    inputPerMillion: 0.55,
    cachedInputPerMillion: 0.14,
    outputPerMillion: 2.19,
  },
  {
    family: "deepseek-chat",
    pattern: /deepseek[-_.]?(?:v4\.1[-_.]?flash|chat|v3)/i,
    inputPerMillion: 0.27,
    cachedInputPerMillion: 0.07,
    outputPerMillion: 1.1,
  },
  {
    family: "gpt-nano",
    pattern: /gpt[-_.]?(?:5\.4|4\.1)[-_.]?nano/i,
    inputPerMillion: 0.1,
    cachedInputPerMillion: 0.025,
    outputPerMillion: 0.4,
  },
  {
    family: "gpt-mini",
    pattern: /gpt[-_.]?(?:5\.4|5|4\.1)[-_.]?mini/i,
    inputPerMillion: 0.4,
    cachedInputPerMillion: 0.1,
    outputPerMillion: 1.6,
  },
  {
    family: "gpt-4o-mini",
    pattern: /gpt[-_.]?4o[-_.]?mini/i,
    inputPerMillion: 0.15,
    cachedInputPerMillion: 0.075,
    outputPerMillion: 0.6,
  },
  {
    family: "gpt-4o",
    pattern: /gpt[-_.]?4o/i,
    inputPerMillion: 2.5,
    cachedInputPerMillion: 1.25,
    outputPerMillion: 10.0,
  },
  {
    family: "gpt-flagship",
    pattern: /gpt[-_.]?(?:5\.4|5|4\.1)(?:$|[^a-z0-9])/i,
    inputPerMillion: 2.0,
    cachedInputPerMillion: 0.5,
    outputPerMillion: 8.0,
  },
  {
    family: "o-mini",
    pattern: /(?:^|[/._-])o[34][-_.]?mini/i,
    inputPerMillion: 1.1,
    cachedInputPerMillion: 0.275,
    outputPerMillion: 4.4,
  },
  {
    family: "o3",
    pattern: /(?:^|[/._-])o3(?:$|[^a-z0-9])/i,
    inputPerMillion: 2.0,
    cachedInputPerMillion: 0.5,
    outputPerMillion: 8.0,
  },
  {
    family: "claude-opus",
    pattern: /claude[-_.]?(?:opus[-_.]?[45]|(?:[45][-_.]?opus))/i,
    inputPerMillion: 15.0,
    cachedInputPerMillion: 1.5,
    outputPerMillion: 75.0,
  },
  {
    family: "claude-sonnet",
    pattern: /claude[-_.]?(?:sonnet[-_.]?[45]|3[.-]7[-_.]?sonnet|3[.-]5[-_.]?sonnet)/i,
    inputPerMillion: 3.0,
    cachedInputPerMillion: 0.3,
    outputPerMillion: 15.0,
  },
  {
    family: "claude-haiku",
    pattern: /claude[-_.]?(?:haiku[-_.]?[45]|3[.-]5[-_.]?haiku)/i,
    inputPerMillion: 0.8,
    cachedInputPerMillion: 0.08,
    outputPerMillion: 4.0,
  },
  {
    family: "gemini-flash-lite",
    pattern: /gemini[-_.]?2\.[05][-_.]?flash[-_.]?lite/i,
    inputPerMillion: 0.1,
    cachedInputPerMillion: 0.025,
    outputPerMillion: 0.4,
  },
  {
    family: "gemini-flash",
    pattern: /gemini[-_.]?2\.[05][-_.]?flash/i,
    inputPerMillion: 0.3,
    cachedInputPerMillion: 0.075,
    outputPerMillion: 2.5,
  },
  {
    family: "gemini-pro",
    pattern: /gemini[-_.]?2\.5[-_.]?pro/i,
    inputPerMillion: 1.25,
    cachedInputPerMillion: 0.31,
    outputPerMillion: 10.0,
  },
  {
    family: "kimi-k2",
    pattern: /kimi[-_.]?k2/i,
    inputPerMillion: 0.6,
    cachedInputPerMillion: 0.15,
    outputPerMillion: 2.5,
  },
  {
    family: "qwen",
    pattern: /qwen[-_.]?(?:3|2\.5)/i,
    inputPerMillion: 0.2,
    cachedInputPerMillion: 0.05,
    outputPerMillion: 0.6,
  },
];

const ZERO_LOCAL_RATES: ModelPriceRates = {
  family: "local",
  inputPerMillion: 0,
  cachedInputPerMillion: 0,
  outputPerMillion: 0,
};

export function resolveModelPriceRates(
  model: string,
  options?: { driver?: string; profileId?: string },
): { rates: ModelPriceRates | null; isLocal: boolean } {
  const driverText = options?.driver?.trim().toLowerCase() ?? "";
  const profileIdText = options?.profileId?.trim().toLowerCase() ?? "";
  const modelText = model.trim().toLowerCase();

  if (
    driverText === "local" ||
    profileIdText.startsWith("local-") ||
    LOCAL_MODEL_PATTERN.test(profileIdText) ||
    LOCAL_MODEL_PATTERN.test(modelText)
  ) {
    return { rates: ZERO_LOCAL_RATES, isLocal: true };
  }

  for (const rule of MODEL_PRICING_RULES) {
    if (rule.pattern.test(modelText)) {
      return {
        rates: {
          family: rule.family,
          inputPerMillion: rule.inputPerMillion,
          cachedInputPerMillion: rule.cachedInputPerMillion,
          outputPerMillion: rule.outputPerMillion,
        },
        isLocal: false,
      };
    }
  }

  return { rates: null, isLocal: false };
}

export function estimateTokenCostUsd(options: {
  model: string;
  driver?: string;
  profileId?: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
}): TokenCostEstimate {
  const inputTokens =
    Number.isFinite(options.inputTokens) && options.inputTokens > 0 ? options.inputTokens : 0;
  const outputTokens =
    Number.isFinite(options.outputTokens) && options.outputTokens > 0 ? options.outputTokens : 0;
  const rawCached =
    options.cachedTokens !== undefined &&
    Number.isFinite(options.cachedTokens) &&
    options.cachedTokens > 0
      ? options.cachedTokens
      : 0;
  const clampedCached = Math.min(inputTokens, rawCached);
  const uncachedInput = Math.max(0, inputTokens - clampedCached);

  const resolved = resolveModelPriceRates(options.model, {
    driver: options.driver,
    profileId: options.profileId,
  });
  if (!resolved.rates) {
    return {
      costUsd: null,
      matched: false,
      isLocal: false,
      savingsFromCacheUsd: 0,
      family: null,
    };
  }

  const { inputPerMillion, cachedInputPerMillion, outputPerMillion, family } = resolved.rates;
  const costUsd =
    (uncachedInput * inputPerMillion +
      clampedCached * cachedInputPerMillion +
      outputTokens * outputPerMillion) /
    1_000_000;
  const savingsFromCacheUsd =
    (clampedCached * Math.max(0, inputPerMillion - cachedInputPerMillion)) / 1_000_000;

  return {
    costUsd,
    matched: true,
    isLocal: resolved.isLocal,
    savingsFromCacheUsd,
    family,
  };
}

import {
  buildJudgeSystemPrompt,
  buildJudgeUserPrompt,
  parseJudgeVerdictJson,
  type AutoApprovalInput,
  type JudgeVerdictResult,
} from "@batten/core";
import {
  isFastJudgeModelName,
  type AutoApprovalStrictness,
  type AutoJudgeBackend,
  type RuntimeProfile,
} from "@batten/protocol";
import {
  extractAnthropicMessageText,
  extractOpenAiMessageText,
  parseCompactionModelSpec,
  type ResolvedCompactionTarget,
} from "./compaction-runner";

export { isFastJudgeModelName };

export interface ResolvedApiJudgeTarget extends ResolvedCompactionTarget {
  source: "configured" | "auto";
}

export interface JudgeCacheEntry {
  outcome: "allow";
  reason: string;
  cachedAt: number;
}

const DEFAULT_API_JUDGE_TIMEOUT_MS = 6_000;
const DEFAULT_API_JUDGE_MAX_TOKENS = 1_024;
const DEFAULT_REASONING_JUDGE_MAX_TOKENS = 1_024;
const DEFAULT_TRUNCATION_RETRY_MAX_TOKENS = 2_048;
const DEFAULT_CACHE_MAX_ENTRIES = 500;
const DEFAULT_CACHE_TTL_MS = 30 * 60 * 1000;

const ULTRA_FAST_MODEL_PATTERN =
  /(?:^|[-_/:.])(flash-lite|nano|micro|0\.5b|0\.6b|1b|1\.5b|2b|3b|4b)(?:$|[-_/:.])/i;
const FAST_MODEL_PATTERN =
  /(?:^|[-_/:.])(flash|mini|haiku|lite|small|fast|turbo|7b|8b|9b)(?:$|[-_/:.])/i;
const HEAVY_MODEL_PATTERN =
  /(?:^|[-_/:.])(opus|o1|o3|o4|o5|pro|ultra|max|thinking|reasoner|r1|70b|72b|120b|405b|671b)(?:$|[-_/:.])/i;
const MID_HEAVY_MODEL_PATTERN =
  /(?:^|[-_/:.])(sonnet|codex|astra|sol|14b|20b|24b|27b|30b|32b|34b)(?:$|[-_/:.])/i;
const LOCAL_BASE_URL_PATTERN = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[\:\:1\])(?::|\/|$)/i;
const MAX_COMPLETION_TOKENS_MODEL_PATTERN = /(?:^|\/)(?:gpt-5|o[1345])(?:$|[-_/:.])/i;
const GEMINI_25_FLASH_PATTERN = /(?:^|\/)gemini-2\.5-flash(?!-lite|-thinking)(?:$|[-_/:.])/i;

function joinBaseUrl(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${suffix}`;
}

function hasUsableCredentials(
  profile: RuntimeProfile,
  env: Record<string, string | undefined>,
): boolean {
  if (!profile.baseUrl?.trim()) {
    return false;
  }
  if (!profile.apiKeyEnv?.trim()) {
    return true;
  }
  const value = env[profile.apiKeyEnv.trim()];
  return typeof value === "string" && value.trim().length > 0;
}

function scoreJudgeCandidate(profile: RuntimeProfile, model: string): number {
  const normalized = model.trim().toLowerCase();
  let score = 0;

  if (ULTRA_FAST_MODEL_PATTERN.test(normalized)) {
    score += 80;
  } else if (FAST_MODEL_PATTERN.test(normalized)) {
    score += 60;
  }

  if (HEAVY_MODEL_PATTERN.test(normalized)) {
    score -= 55;
  } else if (MID_HEAVY_MODEL_PATTERN.test(normalized)) {
    score -= 22;
  }

  const isLocal = LOCAL_BASE_URL_PATTERN.test(profile.baseUrl ?? "");
  if (isLocal) {
    if (/(?:^|[-_/:.])(14b|27b|32b|70b|72b|120b)(?:$|[-_/:.])/i.test(normalized)) {
      score -= 25;
    } else if (ULTRA_FAST_MODEL_PATTERN.test(normalized) || FAST_MODEL_PATTERN.test(normalized)) {
      score += 20;
    } else {
      score += 5;
    }
  }

  return score;
}

export function pickBestFastJudgeTarget(
  readyProfiles: readonly RuntimeProfile[],
  env: Record<string, string | undefined>,
): ResolvedApiJudgeTarget | null {
  const candidates: Array<{ profile: RuntimeProfile; model: string; score: number }> = [];
  for (const profile of readyProfiles) {
    if (profile.driver !== "native-llm" || !hasUsableCredentials(profile, env)) {
      continue;
    }
    const modelIds = Array.from(
      new Set([
        ...(profile.defaultModel ? [profile.defaultModel] : []),
        ...profile.models,
      ]),
    )
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    for (const model of modelIds) {
      candidates.push({
        profile,
        model,
        score: scoreJudgeCandidate(profile, model),
      });
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score;
    }
    const profileCmp = left.profile.id.localeCompare(right.profile.id);
    if (profileCmp !== 0) {
      return profileCmp;
    }
    return left.model.localeCompare(right.model);
  });

  const best = candidates[0]!;
  return {
    profile: best.profile,
    model: best.model,
    source: "auto",
  };
}

export function resolveActiveApiJudgeTarget(options: {
  backend: AutoJudgeBackend;
  apiModel: string | null;
  readyProfiles: readonly RuntimeProfile[];
  env: Record<string, string | undefined>;
  fallbackProfileId?: string | null;
}): ResolvedApiJudgeTarget | null {
  if (options.backend === "local") {
    return null;
  }
  const configured = options.apiModel?.trim() ?? "";
  if (configured.length > 0) {
    const resolved = parseCompactionModelSpec(
      configured,
      options.readyProfiles,
      options.fallbackProfileId,
    );
    if (resolved && hasUsableCredentials(resolved.profile, options.env)) {
      return { ...resolved, source: "configured" };
    }
    if (options.backend === "api") {
      return null;
    }
  }
  return pickBestFastJudgeTarget(options.readyProfiles, options.env);
}

export function buildJudgeCacheKey(
  input: Pick<AutoApprovalInput, "toolName" | "command" | "workingDirectory" | "targetPaths">,
  strictness: AutoApprovalStrictness,
): string {
  const normalizedCommand = (input.command ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const normalizedPaths = (input.targetPaths ?? [])
    .map((entry) => entry.trim().toLowerCase())
    .sort()
    .join(",");
  const normalizedCwd = input.workingDirectory.trim().toLowerCase();
  return `${strictness}\0${normalizedCwd}\0${input.toolName.trim().toLowerCase()}\0${normalizedCommand}\0${normalizedPaths}`;
}

export class JudgeVerdictCache {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly entries = new Map<string, JudgeCacheEntry>();

  constructor(options?: { maxEntries?: number; ttlMs?: number }) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES);
    this.ttlMs = Math.max(1_000, options?.ttlMs ?? DEFAULT_CACHE_TTL_MS);
  }

  get(key: string, nowMs = Date.now()): JudgeCacheEntry | null {
    const entry = this.entries.get(key);
    if (!entry) {
      return null;
    }
    if (nowMs - entry.cachedAt >= this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    // Refresh LRU order.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  setAllow(key: string, reason: string, nowMs = Date.now()): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, {
      outcome: "allow",
      reason,
      cachedAt: nowMs,
    });
  }

  clear(): number {
    const count = this.entries.size;
    this.entries.clear();
    return count;
  }

  size(): number {
    return this.entries.size;
  }
}

function extractJudgeUsage(
  payload: unknown,
  isAnthropic: boolean,
): { inputTokens: number; outputTokens: number; cachedTokens: number } {
  if (!payload || typeof payload !== "object") {
    return { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  }
  const usage = (payload as { usage?: Record<string, unknown> }).usage;
  if (!usage || typeof usage !== "object") {
    return { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  }
  const readNonNegative = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

  if (isAnthropic) {
    return {
      inputTokens: readNonNegative(usage["input_tokens"]),
      outputTokens: readNonNegative(usage["output_tokens"]),
      cachedTokens: readNonNegative(usage["cache_read_input_tokens"]),
    };
  }
  const promptDetails = usage["prompt_tokens_details"];
  const cachedTokens =
    promptDetails && typeof promptDetails === "object"
      ? readNonNegative((promptDetails as Record<string, unknown>)["cached_tokens"])
      : 0;
  return {
    inputTokens: readNonNegative(usage["prompt_tokens"]),
    outputTokens: readNonNegative(usage["completion_tokens"]),
    cachedTokens,
  };
}

export async function classifyWithApiJudge(options: {
  target: ResolvedApiJudgeTarget;
  input: Pick<AutoApprovalInput, "toolName" | "command" | "workingDirectory" | "targetPaths">;
  strictness: AutoApprovalStrictness;
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<JudgeVerdictResult> {
  const startedAt = performance.now();
  const baseUrl = options.target.profile.baseUrl?.trim();
  if (!baseUrl) {
    throw new Error(`Judge provider '${options.target.profile.id}' has no baseUrl.`);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_JUDGE_TIMEOUT_MS;
  const isAnthropic = options.target.profile.apiFormat === "anthropic";
  const apiKey = options.target.profile.apiKeyEnv
    ? options.env[options.target.profile.apiKeyEnv]?.trim()
    : undefined;
  const endpoint = joinBaseUrl(baseUrl, isAnthropic ? "/messages" : "/chat/completions");

  const systemPrompt = buildJudgeSystemPrompt(options.strictness);
  const disableThinkingPrefix = /^qwen-?3/i.test(options.target.model.trim())
    ? "/no_think\n"
    : undefined;
  const userPrompt = buildJudgeUserPrompt(options.input, { disableThinkingPrefix });

  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (isAnthropic) {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) {
      headers["x-api-key"] = apiKey;
    }
  } else if (apiKey) {
    headers["authorization"] = `Bearer ${apiKey}`;
  }

  const bodyObject: Record<string, unknown> = isAnthropic
    ? {
        model: options.target.model,
        system: systemPrompt,
        max_tokens: DEFAULT_API_JUDGE_MAX_TOKENS,
        temperature: 0,
        messages: [{ role: "user", content: userPrompt }],
      }
    : (() => {
        const payload: Record<string, unknown> = {
          model: options.target.model,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        };
        if (MAX_COMPLETION_TOKENS_MODEL_PATTERN.test(options.target.model.trim())) {
          payload["max_completion_tokens"] = DEFAULT_REASONING_JUDGE_MAX_TOKENS;
        } else {
          payload["temperature"] = 0;
          payload["max_tokens"] = DEFAULT_API_JUDGE_MAX_TOKENS;
        }
        if (GEMINI_25_FLASH_PATTERN.test(options.target.model.trim())) {
          payload["reasoning_effort"] = "none";
        }
        return payload;
      })();

  let response = await fetchImpl(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(bodyObject),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok && response.status === 400 && !isAnthropic) {
    const rawErrorText = await response.text().catch(() => "");
    const errorText = rawErrorText.toLowerCase();
    let adjusted = false;
    if ("reasoning_effort" in bodyObject && errorText.includes("reasoning_effort")) {
      delete bodyObject["reasoning_effort"];
      adjusted = true;
    }
    if ("temperature" in bodyObject && errorText.includes("temperature")) {
      delete bodyObject["temperature"];
      adjusted = true;
    }
    if ("max_tokens" in bodyObject && errorText.includes("max_tokens")) {
      delete bodyObject["max_tokens"];
      bodyObject["max_completion_tokens"] = DEFAULT_REASONING_JUDGE_MAX_TOKENS;
      adjusted = true;
    } else if (
      "max_completion_tokens" in bodyObject &&
      errorText.includes("max_completion_tokens")
    ) {
      delete bodyObject["max_completion_tokens"];
      bodyObject["max_tokens"] = DEFAULT_API_JUDGE_MAX_TOKENS;
      adjusted = true;
    }
    if (
      !adjusted &&
      ("temperature" in bodyObject || "reasoning_effort" in bodyObject)
    ) {
      delete bodyObject["temperature"];
      delete bodyObject["reasoning_effort"];
      adjusted = true;
    }
    if (adjusted) {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(bodyObject),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } else {
      const compactDetail = rawErrorText.replace(/\s+/g, " ").trim().slice(0, 160);
      throw new Error(
        compactDetail
          ? `Safety judge API request failed (${response.status}): ${compactDetail}`
          : `Safety judge API request failed (${response.status}).`,
      );
    }
  }
  if (!response.ok) {
    const retryErrorText = (await response.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 160);
    throw new Error(
      retryErrorText
        ? `Safety judge API request failed (${response.status}): ${retryErrorText}`
        : `Safety judge API request failed (${response.status}).`,
    );
  }

  let payload = await response.json();
  const initialUsage = extractJudgeUsage(payload, isAnthropic);
  let totalInputTokens = initialUsage.inputTokens;
  let totalOutputTokens = initialUsage.outputTokens;
  let totalCachedTokens = initialUsage.cachedTokens;
  let rawText = isAnthropic
    ? extractAnthropicMessageText(payload)
    : extractOpenAiMessageText(payload);
  let finishReason =
    !isAnthropic && payload && typeof payload === "object"
      ? (payload as { choices?: Array<{ finish_reason?: unknown }> }).choices?.[0]?.finish_reason
      : undefined;
  let parsed = parseJudgeVerdictJson(rawText, "Safety judge");

  // Retry once with a larger token ceiling when reasoning tokens consume the initial budget.
  if (
    !isAnthropic &&
    parsed.outcome === "ask_user" &&
    finishReason === "length" &&
    parsed.reason.includes("non-JSON")
  ) {
    if ("max_completion_tokens" in bodyObject) {
      bodyObject["max_completion_tokens"] = DEFAULT_TRUNCATION_RETRY_MAX_TOKENS;
    } else {
      bodyObject["max_tokens"] = DEFAULT_TRUNCATION_RETRY_MAX_TOKENS;
    }
    const retryResponse = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(bodyObject),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (retryResponse.ok) {
      payload = await retryResponse.json();
      const retryUsage = extractJudgeUsage(payload, isAnthropic);
      totalInputTokens += retryUsage.inputTokens;
      totalOutputTokens += retryUsage.outputTokens;
      totalCachedTokens += retryUsage.cachedTokens;
      rawText = extractOpenAiMessageText(payload);
      finishReason =
        payload && typeof payload === "object"
          ? (payload as { choices?: Array<{ finish_reason?: unknown }> }).choices?.[0]?.finish_reason
          : undefined;
      parsed = parseJudgeVerdictJson(rawText, "Safety judge");
    }
  }

  const finalReason =
    parsed.outcome === "ask_user" &&
    finishReason === "length" &&
    parsed.reason.includes("non-JSON")
      ? "Safety judge response was truncated; failing closed."
      : parsed.reason;
  return {
    outcome: parsed.outcome,
    reason: finalReason,
    latencyMs: Math.round(performance.now() - startedAt),
    modelId: `${options.target.profile.id}:${options.target.model}`,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    cachedTokens: totalCachedTokens,
  };
}

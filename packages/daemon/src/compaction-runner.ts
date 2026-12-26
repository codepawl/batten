import {
  buildCompactionSummaryPrompt,
  buildDeterministicCompactionCheckpoint,
  estimateTokenCount,
  type CompactionCheckpointPayload,
} from "@batten/core";
import type { RuntimeProfile, SessionNode } from "@batten/protocol";

export interface ResolvedCompactionTarget {
  profile: RuntimeProfile;
  model: string;
}

export interface RunCompactionCheckpointOptions {
  olderNodes: readonly SessionNode[];
  tokensBefore: number;
  compactionModel: string | null;
  readyProfiles: readonly RuntimeProfile[];
  env: Record<string, string | undefined>;
  fallbackProfileId?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_COMPACTION_TIMEOUT_MS = 20_000;

function joinBaseUrl(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${suffix}`;
}

function extractGoalLine(summary: string): string | null {
  const match = /(?:^|\n)\s*(?:#+\s*)?\*{0,2}Goal\*{0,2}\s*:\s*(.+)/i.exec(summary);
  const candidate = match?.[1]?.replace(/\s+/g, " ").trim();
  return candidate ? candidate.slice(0, 220) : null;
}

export function extractOpenAiMessageText(payload: unknown): string {
  if (!payload || typeof payload !== "object") {
    return "";
  }
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return "";
  }
  const firstChoice = choices[0] as { message?: { content?: unknown } };
  const content = firstChoice?.message?.content;
  if (typeof content === "string") {
    return content.trim();
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text;
        }
        return "";
      })
      .join("")
      .trim();
  }
  return "";
}

export function extractAnthropicMessageText(payload: unknown): string {
  if (!payload || typeof payload !== "object") {
    return "";
  }
  const content = (payload as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block) => {
      if (
        block &&
        typeof block === "object" &&
        (block as { type?: unknown }).type === "text" &&
        typeof (block as { text?: unknown }).text === "string"
      ) {
        return (block as { text: string }).text;
      }
      return "";
    })
    .join("")
    .trim();
}

export function parseCompactionModelSpec(
  spec: string | null | undefined,
  readyProfiles: readonly RuntimeProfile[],
  fallbackProfileId?: string | null,
): ResolvedCompactionTarget | null {
  const trimmed = spec?.trim() ?? "";
  if (!trimmed) {
    return null;
  }

  const nativeProfiles = readyProfiles.filter(
    (profile) => profile.driver === "native-llm" && Boolean(profile.baseUrl?.trim()),
  );
  if (nativeProfiles.length === 0) {
    return null;
  }

  // Match explicit "<profileId>:<model>" prefix first so colons inside local model IDs
  // (e.g. "ollama:qwen2.5-coder:14b") stay intact.
  const orderedProfiles = [...nativeProfiles].sort((left, right) => right.id.length - left.id.length);
  for (const profile of orderedProfiles) {
    const prefix = `${profile.id}:`;
    if (trimmed.startsWith(prefix)) {
      const model = trimmed.slice(prefix.length).trim();
      if (model.length > 0) {
        return { profile, model };
      }
    }
  }

  // Legacy fallback: bare model ID matching a ready profile's model list.
  for (const profile of nativeProfiles) {
    if (profile.defaultModel === trimmed || profile.models.includes(trimmed)) {
      return { profile, model: trimmed };
    }
  }

  if (fallbackProfileId) {
    const fallbackProfile = nativeProfiles.find((profile) => profile.id === fallbackProfileId);
    if (fallbackProfile) {
      return { profile: fallbackProfile, model: trimmed };
    }
  }

  return null;
}

export async function runCompactionCheckpoint(
  options: RunCompactionCheckpointOptions,
): Promise<CompactionCheckpointPayload> {
  const baseline = buildDeterministicCompactionCheckpoint(options.olderNodes, {
    tokensBefore: options.tokensBefore,
    modelUsed: null,
  });

  const target = parseCompactionModelSpec(
    options.compactionModel,
    options.readyProfiles,
    options.fallbackProfileId,
  );
  if (!target || !target.profile.baseUrl) {
    return baseline;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMPACTION_TIMEOUT_MS;
  const prompt = buildCompactionSummaryPrompt(options.olderNodes);
  const apiKey = target.profile.apiKeyEnv ? options.env[target.profile.apiKeyEnv]?.trim() : undefined;
  const isAnthropic = target.profile.apiFormat === "anthropic";
  const endpoint = joinBaseUrl(
    target.profile.baseUrl,
    isAnthropic ? "/messages" : "/chat/completions",
  );

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (isAnthropic) {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) {
      headers["x-api-key"] = apiKey;
    }
  } else if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  const body = isAnthropic
    ? JSON.stringify({
        model: target.model,
        max_tokens: 700,
        messages: [{ role: "user", content: prompt }],
      })
    : JSON.stringify({
        model: target.model,
        messages: [{ role: "user", content: prompt }],
        max_tokens: 700,
        temperature: 0.2,
      });

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return baseline;
    }
    const json = await response.json();
    const summary = isAnthropic
      ? extractAnthropicMessageText(json)
      : extractOpenAiMessageText(json);
    if (!summary) {
      return baseline;
    }
    return {
      ...baseline,
      summary,
      goal: extractGoalLine(summary) ?? baseline.goal,
      tokensAfter: estimateTokenCount(summary),
      modelUsed: `${target.profile.id}:${target.model}`,
    };
  } catch {
    return baseline;
  }
}

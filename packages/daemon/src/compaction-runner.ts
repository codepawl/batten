import {
  buildDeterministicCompactionCheckpoint,
  estimateTokenCount,
  type CompactionCheckpointPayload,
} from "@batten/core";
import {
  DETERMINISTIC_COMPACTION_MODEL,
  type RuntimeProfile,
  type SessionNode,
} from "@batten/protocol";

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
  activeProfileId?: string | null;
  activeModel?: string | null;
  systemPrompt?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface CompactionTurnMessage {
  role: "user" | "assistant";
  content: string;
}

const DEFAULT_COMPACTION_TIMEOUT_MS = 20_000;
const MAX_TRANSCRIPT_CHARS = 24_000;
const REASONING_MODEL_PATTERN = /(?:^|\/)(?:gpt-5|o[1345])(?:$|[-_/:.])/i;
const COMPACTION_INSTRUCTION = [
  "Summarize the conversation history above into a compact checkpoint for resuming work accurately.",
  "Include exact sections: Goal, Key Decisions, Edited Files, Verification State, Open Issues.",
  "Keep it factual and concise (under 250 words). Do not invent facts.",
].join("\n");

function joinBaseUrl(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${suffix}`;
}

function extractGoalLine(summary: string): string | null {
  const match = /(?:^|\n)\s*(?:#+\s*)?\*{0,2}Goal\*{0,2}\s*:\s*(.+)/i.exec(summary);
  const candidate = match?.[1]?.replace(/\s+/g, " ").trim();
  return candidate ? candidate.slice(0, 220) : null;
}

function hasUsableCompactionCredentials(
  profile: RuntimeProfile,
  env: Record<string, string | undefined>,
): boolean {
  if (!profile.baseUrl?.trim()) {
    return false;
  }
  const keyName = profile.apiKeyEnv?.trim();
  if (!keyName) {
    return true;
  }
  const value = env[keyName];
  return typeof value === "string" && value.trim().length > 0;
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
  if (!trimmed || trimmed === DETERMINISTIC_COMPACTION_MODEL) {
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

export function resolveCompactionTarget(
  options: Pick<
    RunCompactionCheckpointOptions,
    "compactionModel" | "readyProfiles" | "env" | "fallbackProfileId" | "activeProfileId" | "activeModel"
  >,
): ResolvedCompactionTarget | null {
  const configured = options.compactionModel?.trim() ?? "";
  if (configured === DETERMINISTIC_COMPACTION_MODEL) {
    return null;
  }

  if (configured.length > 0) {
    const explicit = parseCompactionModelSpec(
      configured,
      options.readyProfiles,
      options.fallbackProfileId,
    );
    if (!explicit || !hasUsableCompactionCredentials(explicit.profile, options.env)) {
      return null;
    }
    return explicit;
  }

  // Auto mode (null / ""): use the active session's native-llm profile and model
  // so summarization preserves quality and hits the same-model prompt cache prefix.
  const targetProfileId = options.activeProfileId ?? options.fallbackProfileId ?? null;
  if (!targetProfileId) {
    return null;
  }
  const activeProfile = options.readyProfiles.find(
    (profile) => profile.id === targetProfileId && profile.driver === "native-llm",
  );
  if (!activeProfile || !hasUsableCompactionCredentials(activeProfile, options.env)) {
    return null;
  }
  const chosenModel =
    options.activeModel?.trim() ||
    activeProfile.defaultModel?.trim() ||
    activeProfile.models[0]?.trim() ||
    "";
  if (!chosenModel) {
    return null;
  }
  return { profile: activeProfile, model: chosenModel };
}

export function buildCompactionMessages(
  olderNodes: readonly SessionNode[],
): CompactionTurnMessage[] {
  const rawTurns: CompactionTurnMessage[] = [];
  let totalChars = 0;

  for (const node of olderNodes) {
    let role: "user" | "assistant" | null = null;
    let content = "";

    if (node.kind === "user_message") {
      const text = String(node.payload["text"] ?? "").trim().slice(0, 600);
      if (text) {
        role = "user";
        content = text;
      }
    } else if (node.kind === "assistant_message") {
      const text = String(node.payload["text"] ?? "").trim().slice(0, 800);
      if (text) {
        role = "assistant";
        content = text;
      }
    } else if (node.kind === "file_diff") {
      const filePath = String(node.payload["filePath"] ?? "").trim();
      if (filePath) {
        role = "user";
        content = `[File diff: ${filePath} (+${node.payload["additions"] ?? 0}/-${node.payload["deletions"] ?? 0})]`;
      }
    } else if (node.kind === "system_note" && node.payload["subtype"] === "verify_report") {
      const report = node.payload["report"] as { passed?: boolean; results?: unknown[] } | undefined;
      role = "user";
      content = `[Verify: ${report?.passed ? "PASS" : "FAIL"} (${report?.results?.length ?? 0} checks)]`;
    }

    if (!role || !content) {
      continue;
    }

    const remaining = MAX_TRANSCRIPT_CHARS - totalChars;
    if (remaining <= 0) {
      break;
    }
    const clipped = content.length > remaining ? content.slice(0, remaining) : content;
    totalChars += clipped.length;

    const previous = rawTurns[rawTurns.length - 1];
    if (previous && previous.role === role) {
      previous.content = `${previous.content}\n\n${clipped}`;
    } else {
      rawTurns.push({ role, content: clipped });
    }
  }

  // Ensure Anthropic/OpenAI multi-turn history starts with a user turn.
  if (rawTurns.length > 0 && rawTurns[0]?.role === "assistant") {
    rawTurns.unshift({
      role: "user",
      content: "[Conversation context continued below]",
    });
  }

  return rawTurns;
}

export async function runCompactionCheckpoint(
  options: RunCompactionCheckpointOptions,
): Promise<CompactionCheckpointPayload> {
  const baseline = buildDeterministicCompactionCheckpoint(options.olderNodes, {
    tokensBefore: options.tokensBefore,
    modelUsed: null,
  });

  const target = resolveCompactionTarget(options);
  if (!target || !target.profile.baseUrl) {
    return baseline;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMPACTION_TIMEOUT_MS;
  const historyMessages = buildCompactionMessages(options.olderNodes);
  const systemPrompt = options.systemPrompt?.trim() || "";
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

  let bodyPayload: Record<string, unknown>;
  if (isAnthropic) {
    const anthropicMessages: Array<{
      role: "user" | "assistant";
      content: string | Array<{ type: "text"; text: string; cache_control?: { type: "ephemeral" } }>;
    }> = historyMessages.map((turn, index) => {
      const isLastHistoryTurn = index === historyMessages.length - 1;
      if (isLastHistoryTurn) {
        return {
          role: turn.role,
          content: [
            {
              type: "text",
              text: turn.content,
              cache_control: { type: "ephemeral" },
            },
          ],
        };
      }
      return { role: turn.role, content: turn.content };
    });

    const lastTurn = anthropicMessages[anthropicMessages.length - 1];
    if (lastTurn && lastTurn.role === "user") {
      anthropicMessages.push({
        role: "assistant",
        content: "Understood. I will summarize the conversation accurately.",
      });
    }
    anthropicMessages.push({ role: "user", content: COMPACTION_INSTRUCTION });

    bodyPayload = {
      model: target.model,
      max_tokens: 700,
      messages: anthropicMessages,
    };
    if (systemPrompt) {
      bodyPayload["system"] = [
        {
          type: "text",
          text: systemPrompt,
          cache_control: { type: "ephemeral" },
        },
      ];
    }
  } else {
    const openAiMessages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [];
    if (systemPrompt) {
      openAiMessages.push({ role: "system", content: systemPrompt });
    }
    for (const turn of historyMessages) {
      openAiMessages.push({ role: turn.role, content: turn.content });
    }
    openAiMessages.push({ role: "user", content: COMPACTION_INSTRUCTION });

    bodyPayload = {
      model: target.model,
      messages: openAiMessages,
    };
    if (REASONING_MODEL_PATTERN.test(target.model.trim())) {
      bodyPayload["max_completion_tokens"] = 700;
    } else {
      bodyPayload["max_tokens"] = 700;
      bodyPayload["temperature"] = 0.2;
    }
  }

  try {
    let response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (
      !response.ok &&
      response.status === 400 &&
      !isAnthropic &&
      "temperature" in bodyPayload
    ) {
      delete bodyPayload["temperature"];
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(bodyPayload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    }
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

import {
  buildDecisionTrackingPromptHint,
  buildTurnReminder,
  listBattenPlaybooks,
  readOptInRepoInstructions,
  suggestMatchingPlaybooks,
} from "@batten/core";
import {
  isFrontierWidgetCapable,
  type AuditInventory,
  type DriverKind,
  type ExperienceProfile,
  type ModelWidgetProfileInput,
  type TurnHistoryMessage,
} from "@batten/protocol";

export function formatCompactRepoDossier(inventory: AuditInventory): string {
  if (inventory.summary.totalFiles < 15) {
    return "";
  }
  const langs = Object.entries(inventory.summary.languages)
    .sort((left, right) => right[1].loc - left[1].loc)
    .slice(0, 5)
    .map(([lang, stats]) => `${lang}(${stats.files}f/${stats.loc}L)`)
    .join(", ");
  const dirs = [...inventory.tree]
    .sort((left, right) => right.totalLoc - left.totalLoc)
    .slice(0, 5)
    .map((entry) => `${entry.dir || "."}(${entry.fileCount}f)`)
    .join(", ");
  const hotspots = [...inventory.hotspots]
    .sort((left, right) => right.loc - left.loc)
    .slice(0, 5)
    .map((item) => `${item.path}(${item.loc}L)`)
    .join(", ");
  const lines = [
    `Repo snapshot: ${inventory.summary.totalFiles} files, ${inventory.summary.totalLoc} LOC, ${inventory.summary.hotspotCount} hotspots (>=${inventory.hotspotThresholdLoc} LOC), ${inventory.summary.todoCount} TODO/FIXME`,
  ];
  if (langs) {
    lines.push(`Languages: ${langs}`);
  }
  if (dirs) {
    lines.push(`Top dirs: ${dirs}`);
  }
  if (hotspots) {
    lines.push(`Hotspots: ${hotspots}`);
  }
  return lines.join("\n");
}

export const MAX_SKILL_DIRECTIVES_PER_TURN = 3;
export const MAX_SKILL_CONTENT_CHARS = 12_000;
const SKILL_TOKEN_PATTERN = /(?:^|\s)\/([a-z0-9][a-z0-9_-]{1,63})(?=$|[\s.,;:!?()[\]{}])/g;
const INLINE_SKILL_DRIVERS = new Set(["native-llm", "stream-cli"]);

const INITIAL_HISTORY_MAX_MESSAGES = 24;
const INITIAL_HISTORY_MAX_CHARS = 24_000;

export function parseSkillFrontmatter(rawText: string, fallbackName: string): {
  name: string;
  description: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(rawText);
  if (!match) {
    return { name: fallbackName, description: "" };
  }
  const block = match[1] ?? "";
  let parsedName = fallbackName;
  let parsedDescription = "";
  const lines = block.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const nameMatch = /^name:\s*(.+)$/.exec(line);
    if (nameMatch) {
      const value = (nameMatch[1] ?? "").trim().replace(/^["']|["']$/g, "");
      if (value) {
        parsedName = value;
      }
      continue;
    }
    const descriptionMatch = /^description:\s*(.*)$/.exec(line);
    if (descriptionMatch) {
      const rawValue = (descriptionMatch[1] ?? "").trim();
      if (rawValue === ">-" || rawValue === ">" || rawValue === "|-" || rawValue === "|") {
        const foldedLines: string[] = [];
        for (let nextIndex = index + 1; nextIndex < lines.length; nextIndex += 1) {
          const nextLine = lines[nextIndex] ?? "";
          if (/^\s+/.test(nextLine)) {
            foldedLines.push(nextLine.trim());
          } else {
            break;
          }
        }
        parsedDescription = foldedLines.join(" ").trim();
      } else {
        parsedDescription = rawValue.replace(/^["']|["']$/g, "");
      }
    }
  }

  return {
    name: parsedName,
    description: parsedDescription.slice(0, 200),
  };
}

export function resolvePromptSkillDirectives(
  prompt: string,
  workingDirectory: string,
  options: { driver?: string; globalSkillsDir?: string } = {},
): {
  matchedSkills: Array<{ name: string; path: string; source: "Workspace" | "Global" }>;
  injectedBlock: string;
} {
  const candidates: string[] = [];
  const seen = new Set<string>();
  SKILL_TOKEN_PATTERN.lastIndex = 0;
  let match = SKILL_TOKEN_PATTERN.exec(prompt);
  while (match !== null && candidates.length < MAX_SKILL_DIRECTIVES_PER_TURN) {
    const skillName = (match[1] ?? "").toLowerCase();
    if (skillName && !seen.has(skillName)) {
      seen.add(skillName);
      candidates.push(skillName);
    }
    match = SKILL_TOKEN_PATTERN.exec(prompt);
  }
  if (candidates.length === 0) {
    return { matchedSkills: [], injectedBlock: "" };
  }

  const playbooks = listBattenPlaybooks({
    globalDir: options.globalSkillsDir,
    projectDir: workingDirectory.trim() || undefined,
  });
  const byName = new Map(playbooks.map((entry) => [entry.name.toLowerCase(), entry]));
  const shouldInline = INLINE_SKILL_DRIVERS.has(options.driver ?? "");
  const matchedSkills: Array<{ name: string; path: string; source: "Workspace" | "Global" }> = [];
  const blocks: string[] = [];

  for (const name of candidates) {
    const playbook = byName.get(name);
    if (!playbook) {
      continue;
    }
    const source: "Workspace" | "Global" = playbook.source === "project" ? "Workspace" : "Global";
    matchedSkills.push({ name: playbook.name, path: playbook.path, source });
    if (shouldInline) {
      const trimmedContent =
        playbook.content.length > MAX_SKILL_CONTENT_CHARS
          ? `${playbook.content.slice(0, MAX_SKILL_CONTENT_CHARS)}\n[...truncated]`
          : playbook.content.trim();
      blocks.push(`[Batten Playbook: ${playbook.name} (${playbook.path})]\n${trimmedContent}`);
    } else {
      blocks.push(`[Batten Playbook: ${playbook.name}] Follow the playbook instructions at ${playbook.path}.`);
    }
  }

  return {
    matchedSkills,
    injectedBlock: blocks.join("\n\n"),
  };
}

function mergeHistoryMessage(
  messages: TurnHistoryMessage[],
  role: TurnHistoryMessage["role"],
  rawContent: string,
): void {
  const content = rawContent.trim();
  if (content.length === 0) {
    return;
  }
  const previous = messages[messages.length - 1];
  if (previous && previous.role === role) {
    previous.content = `${previous.content}\n\n${content}`;
    return;
  }
  messages.push({ role, content });
}

export function buildInitialHistoryFromBranchNodes(
  nodes: readonly { kind: string; payload: Record<string, unknown> }[],
): TurnHistoryMessage[] {
  let startIndex = 0;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    if (nodes[index]?.kind === "compaction_checkpoint") {
      startIndex = index + 1;
      break;
    }
  }

  const messages: TurnHistoryMessage[] = [];
  const toolNameByCallId = new Map<string, string>();
  let pendingTools: string[] = [];
  let lastPendingToolWasInterruptedAskUser = false;

  const flushPendingTools = (assistantText?: string): void => {
    const parts: string[] = [];
    if (pendingTools.length > 0) {
      parts.push(`[Prior tools: ${pendingTools.slice(-12).join(", ")}]`);
      pendingTools = [];
    }
    if (assistantText && assistantText.trim().length > 0) {
      parts.push(assistantText.trim());
    }
    if (parts.length > 0) {
      mergeHistoryMessage(messages, "assistant", parts.join("\n\n"));
    }
    lastPendingToolWasInterruptedAskUser = false;
  };

  for (let index = startIndex; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (!node) {
      continue;
    }
    if (node.kind === "user_message") {
      if (Boolean(node.payload["hidden"])) {
        continue;
      }
      flushPendingTools();
      const text = typeof node.payload["text"] === "string" ? node.payload["text"] : "";
      mergeHistoryMessage(messages, "user", text);
      continue;
    }
    if (node.kind === "tool_call") {
      const callId = String(node.payload["callId"] ?? "");
      const toolName = String(node.payload["toolName"] ?? "tool");
      if (callId) {
        toolNameByCallId.set(callId, toolName);
      }
      pendingTools.push(toolName);
      continue;
    }
    if (node.kind === "tool_result") {
      const callId = String(node.payload["callId"] ?? "");
      const toolName = toolNameByCallId.get(callId) ?? "tool";
      const summary = String(node.payload["summary"] ?? node.payload["status"] ?? "done")
        .trim()
        .slice(0, 60);
      const isInterruptedResult =
        /interrupted|stopped/i.test(summary) ||
        Boolean(node.payload["isError"]) ||
        Boolean(node.payload["synthetic"]);
      lastPendingToolWasInterruptedAskUser = toolName === "ask_user" && isInterruptedResult;
      const label = summary.length > 0 ? `${toolName} (${summary})` : toolName;
      const lastPending = pendingTools[pendingTools.length - 1];
      if (lastPending === toolName) {
        pendingTools[pendingTools.length - 1] = label;
      } else {
        pendingTools.push(label);
      }
      continue;
    }
    if (node.kind === "assistant_message") {
      const text = typeof node.payload["text"] === "string" ? node.payload["text"] : "";
      flushPendingTools(text);
      continue;
    }
    if (node.kind === "system_note") {
      const subtype = String(node.payload["subtype"] ?? "");
      if (subtype === "assistant_step") {
        const text = typeof node.payload["text"] === "string" ? node.payload["text"] : "";
        flushPendingTools(text);
      } else if (subtype === "asking_submission") {
        flushPendingTools();
        const answer =
          typeof node.payload["formattedAnswer"] === "string"
            ? node.payload["formattedAnswer"]
            : typeof node.payload["answer"] === "string"
              ? node.payload["answer"]
              : "";
        if (answer.trim().length > 0) {
          mergeHistoryMessage(messages, "user", `[Answered clarifying question]\n${answer.trim()}`);
        }
      } else if (subtype === "turn_interrupted") {
        if (lastPendingToolWasInterruptedAskUser) {
          flushPendingTools(
            "[Previous turn was interrupted by an app restart while waiting for the user to answer your ask_user question. The user never saw or skipped your question. Do NOT guess or build ahead on your own; ask your clarifying question again with ask_user.]",
          );
        } else {
          flushPendingTools(
            "[Previous turn was interrupted before completion. Continue from the exact unfinished step without assuming the user skipped any question or confirmation.]",
          );
        }
      }
    }
  }
  flushPendingTools();

  let bounded = messages.slice(-INITIAL_HISTORY_MAX_MESSAGES);
  let totalChars = bounded.reduce((sum, entry) => sum + entry.content.length, 0);
  while (bounded.length > 1 && totalChars > INITIAL_HISTORY_MAX_CHARS) {
    const removed = bounded.shift();
    totalChars -= removed?.content.length ?? 0;
  }
  return bounded;
}

export function buildTurnSystemPromptAppend(input: {
  profileId: string;
  driver: string;
  prompt: string;
  workingDirectory: string;
  model?: string;
  profile?: ModelWidgetProfileInput & { defaultModel?: string };
  userSystemPromptAppend?: string;
  frozenMemoryBlock?: string;
  learnedContext?: string;
  repoDossier?: string;
  globalSkillsDir?: string;
  mode?: "auto" | "plan" | "ask" | "accept-edits";
  readRepoAgentsMd?: boolean;
  experienceProfile?: ExperienceProfile;
  trackDesignDecisions?: boolean;
}): string {
  const dynamicNotes: string[] = [
    `Runtime context: running inside batten via driver "${input.driver}" (profile "${input.profileId}").`,
  ];
  if (
    input.driver !== "native-llm" &&
    input.frozenMemoryBlock &&
    input.frozenMemoryBlock.trim().length > 0
  ) {
    dynamicNotes.push(input.frozenMemoryBlock.trim());
  }
  if (input.experienceProfile === "guided") {
    dynamicNotes.push(
      "User profile: Guided. Explain outcomes in plain everyday language without unexplained technical jargon, verify your work before finishing, and phrase any ask_user choices clearly for non-specialists.",
    );
  } else if (input.experienceProfile === "pro") {
    dynamicNotes.push(
      "User profile: Pro. Keep responses terse and technical with exact file paths, commands, diffs, and exit codes.",
    );
  }
  const resolvedSkills = resolvePromptSkillDirectives(input.prompt, input.workingDirectory, {
    driver: input.driver,
    globalSkillsDir: input.globalSkillsDir,
  });
  if (resolvedSkills.injectedBlock) {
    dynamicNotes.push(resolvedSkills.injectedBlock);
  } else {
    const availablePlaybooks = listBattenPlaybooks({
      globalDir: input.globalSkillsDir,
      projectDir: input.workingDirectory,
    });
    const suggested = suggestMatchingPlaybooks(input.prompt, availablePlaybooks, 2);
    if (suggested.length > 0) {
      dynamicNotes.push(
        `Suggested playbooks: ${suggested.map((entry) => `/${entry.name} (${entry.description})`).join(", ")}`,
      );
    }
  }
  if (input.driver !== "native-llm" && input.repoDossier && input.repoDossier.trim().length > 0) {
    dynamicNotes.push(input.repoDossier.trim());
  }
  if (input.userSystemPromptAppend && input.userSystemPromptAppend.trim().length > 0) {
    dynamicNotes.push(input.userSystemPromptAppend.trim());
  }
  if (input.learnedContext && input.learnedContext.trim().length > 0) {
    const recalledBody = input.learnedContext
      .replace(/^<learned-context>\s*/i, "")
      .replace(/\s*<\/learned-context>$/i, "")
      .trim();
    if (recalledBody.length > 0) {
      dynamicNotes.push(`Verified learned context:\n${recalledBody}`);
    }
  }
  if (input.driver !== "native-llm") {
    const widgetProfile: ModelWidgetProfileInput = input.profile ?? {
      id: input.profileId,
      label: input.profileId,
      driver: (input.driver as DriverKind) ?? "acp",
      baseUrl: undefined,
    };
    const resolvedModel =
      (typeof input.model === "string" && input.model.trim().length > 0
        ? input.model.trim()
        : input.profile?.defaultModel?.trim()) || undefined;
    if (!isFrontierWidgetCapable(widgetProfile, resolvedModel)) {
      dynamicNotes.push(
        "Widget constraint: This model tier supports Tier 1 native structured outputs only. Do NOT generate freeform HTML/CSS/SVG widgets.",
      );
    }
  }
  const repoInstructions = readOptInRepoInstructions(
    input.workingDirectory,
    Boolean(input.readRepoAgentsMd),
  );
  if (input.driver === "native-llm") {
    if (input.trackDesignDecisions !== false) {
      dynamicNotes.push(buildDecisionTrackingPromptHint(input.experienceProfile));
    }
    return buildTurnReminder({
      workingDirectory: input.workingDirectory,
      mode: input.mode,
      strategy: "direct",
      repoInstructions,
      dynamicNotes,
    });
  }
  if (repoInstructions) {
    dynamicNotes.push(repoInstructions.content);
  }
  if (input.trackDesignDecisions !== false) {
    dynamicNotes.push(buildDecisionTrackingPromptHint(input.experienceProfile));
  }
  return dynamicNotes.join("\n\n");
}

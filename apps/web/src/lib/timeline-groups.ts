import type {
  SessionNode,
  SubagentRunRecord,
  SubmittedQuestionRecord,
  WebSearchSource,
} from "./types";
import { reconstructSubmittedQuestionsFromNodes } from "./widget-state";

export interface TimelineToolEntry {
  callId: string;
  toolName: string;
  category: "command" | "file_edit" | "file_read" | "web_search" | "mcp" | "other";
  target: string;
  status: string;
  exitCode?: number;
  summary: string;
  output: string;
  outputTruncated: boolean;
  sources: WebSearchSource[];
  diff?: {
    filePath: string;
    patch: string;
    additions: number;
    deletions: number;
  };
}

export type TurnStep =
  | { id: string; kind: "narrative"; text: string }
  | { id: string; kind: "activity_cluster"; summary: string; entries: TimelineToolEntry[] }
  | { id: string; kind: "compaction"; summary: string }
  | { id: string; kind: "subagent"; run: SubagentRunRecord }
  | { id: string; kind: "question_submission"; record: SubmittedQuestionRecord };

const COMMAND_TOOL_PATTERN = /^(bash|shell|exec|run_command|terminal|command)$/i;
const EDIT_TOOL_PATTERN = /^(edit|edit_file|write|write_file|create_file|file_change|apply_patch|patch|str_replace)/i;
const READ_TOOL_PATTERN = /^(read|read_file|read_session|list_sessions|view_file|list_dir|glob|grep|rg|ws_search|ws_glob)/i;
const SEARCH_TOOL_PATTERN = /^(search_web|web_search|web_fetch|fetch_url)/i;

export function classifyToolCategory(toolName: string): TimelineToolEntry["category"] {
  if (COMMAND_TOOL_PATTERN.test(toolName)) {
    return "command";
  }
  if (EDIT_TOOL_PATTERN.test(toolName)) {
    return "file_edit";
  }
  if (READ_TOOL_PATTERN.test(toolName)) {
    return "file_read";
  }
  if (SEARCH_TOOL_PATTERN.test(toolName)) {
    return "web_search";
  }
  if (toolName.includes(".") || toolName.startsWith("mcp_")) {
    return "mcp";
  }
  return "other";
}

export function extractDomainFromUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, "");
  } catch {
    return rawUrl;
  }
}

export function extractWebSources(
  rawSources: unknown,
  fallbackText: string,
): WebSearchSource[] {
  const results: WebSearchSource[] = [];
  const seen = new Set<string>();
  const pushSource = (title: string, url: string) => {
    const cleanUrl = url.trim();
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl) || seen.has(cleanUrl)) {
      return;
    }
    seen.add(cleanUrl);
    results.push({
      title: title.trim() || extractDomainFromUrl(cleanUrl),
      url: cleanUrl,
      domain: extractDomainFromUrl(cleanUrl),
    });
  };

  if (Array.isArray(rawSources)) {
    for (const item of rawSources) {
      if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        if (typeof record["url"] === "string") {
          pushSource(typeof record["title"] === "string" ? record["title"] : "", record["url"]);
        }
      }
      if (results.length >= 16) {
        return results;
      }
    }
  }

  if (results.length === 0 && fallbackText) {
    const linkPattern = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/g;
    let match: RegExpExecArray | null = linkPattern.exec(fallbackText);
    while (match !== null && results.length < 16) {
      pushSource(match[1] ?? "", match[2] ?? "");
      match = linkPattern.exec(fallbackText);
    }
  }
  return results;
}

export function summarizeActivityCluster(entries: TimelineToolEntry[]): string {
  let commandCount = 0;
  let editCount = 0;
  let readCount = 0;
  let searchCount = 0;
  let otherCount = 0;

  for (const entry of entries) {
    if (entry.category === "command") {
      commandCount += 1;
    } else if (entry.category === "file_edit") {
      editCount += 1;
    } else if (entry.category === "file_read") {
      readCount += 1;
    } else if (entry.category === "web_search") {
      searchCount += 1;
    } else {
      otherCount += 1;
    }
  }

  const parts: string[] = [];
  if (editCount > 0) {
    parts.push(editCount === 1 ? "Edited a file" : `Edited ${editCount} files`);
  }
  if (readCount > 0) {
    parts.push(readCount === 1 ? "Read a file" : `Read ${readCount} files`);
  }
  if (commandCount > 0) {
    parts.push(commandCount === 1 ? "Ran a command" : `Ran ${commandCount} commands`);
  }
  if (searchCount > 0) {
    parts.push("Searched the web");
  }
  if (otherCount > 0) {
    parts.push(otherCount === 1 ? "Ran 1 tool" : `Ran ${otherCount} tools`);
  }

  if (parts.length === 0) {
    return "Worked";
  }
  return parts
    .map((part, index) => (index === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1)))
    .join(", ");
}

export function formatWorkedDuration(durationMs: number | null | undefined): string | null {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs <= 0) {
    return null;
  }
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) {
    return `Worked for ${seconds}s`;
  }
  return seconds === 0 ? `Worked for ${minutes}m` : `Worked for ${minutes}m ${seconds}s`;
}

export function isQuotaLimitError(message: string | null | undefined): boolean {
  if (!message) {
    return false;
  }
  return /quota|rate[_\s-]?limit|usage\s+limit|out of usage|too many requests|\b429\b|billing|insufficient[_\s-]?credit/i.test(
    message,
  );
}

export function buildTurnSteps(
  toolCalls: TimelineToolEntry[],
  diffs: SessionNode[],
  stepNodes: SessionNode[],
): TurnStep[] {
  const steps: TurnStep[] = [];
  let pendingCluster: TimelineToolEntry[] = [];

  const flushCluster = () => {
    if (pendingCluster.length === 0) {
      return;
    }
    const entries = pendingCluster;
    pendingCluster = [];
    steps.push({
      id: `cluster-${entries[0]!.callId}`,
      kind: "activity_cluster",
      summary: summarizeActivityCluster(entries),
      entries,
    });
  };

  if (stepNodes.length === 0) {
    const usedDiffIds = new Set<string>();
    for (const tool of toolCalls) {
      if (tool.category === "file_edit" && !tool.diff && diffs.length > 0) {
        const match = diffs.find((diffNode) => !usedDiffIds.has(diffNode.id));
        if (match) {
          usedDiffIds.add(match.id);
          tool.diff = {
            filePath: String(match.payload["filePath"] ?? "file"),
            patch: String(match.payload["patch"] ?? ""),
            additions: Number(match.payload["additions"] ?? 0),
            deletions: Number(match.payload["deletions"] ?? 0),
          };
        }
      }
      pendingCluster.push(tool);
    }
    flushCluster();
    return steps;
  }

  const toolByCallId = new Map<string, TimelineToolEntry>();
  for (const tool of toolCalls) {
    toolByCallId.set(tool.callId, tool);
  }
  const seenCallIds = new Set<string>();
  const usedDiffIds = new Set<string>();

  const hasAskingSubmission = stepNodes.some(
    (node) => node.kind === "system_note" && node.payload["subtype"] === "asking_submission",
  );

  for (const node of stepNodes) {
    if (node.kind === "tool_call") {
      const callId = String(node.payload["callId"] ?? node.id);
      const entry = toolByCallId.get(callId);
      if (entry && !seenCallIds.has(callId)) {
        seenCallIds.add(callId);
        const suppressAskUser =
          entry.toolName === "ask_user" &&
          (hasAskingSubmission || (entry.status === "ok" && entry.summary === "user answered"));
        const suppressUpdateTasks =
          entry.toolName === "update_tasks" && entry.status === "ok";
        if (!suppressAskUser && !suppressUpdateTasks) {
          pendingCluster.push(entry);
        }
      }
      continue;
    }
    if (node.kind === "file_diff") {
      const filePath = String(node.payload["filePath"] ?? "file");
      const diffInfo = {
        filePath,
        patch: String(node.payload["patch"] ?? ""),
        additions: Number(node.payload["additions"] ?? 0),
        deletions: Number(node.payload["deletions"] ?? 0),
      };
      const existingEdit = [...pendingCluster]
        .reverse()
        .find((entry) => entry.category === "file_edit" && !entry.diff);
      if (existingEdit && !usedDiffIds.has(node.id)) {
        usedDiffIds.add(node.id);
        existingEdit.diff = diffInfo;
        if (!existingEdit.target) {
          existingEdit.target = filePath;
        }
      } else if (!usedDiffIds.has(node.id)) {
        usedDiffIds.add(node.id);
        pendingCluster.push({
          callId: node.id,
          toolName: "file_change",
          category: "file_edit",
          target: filePath,
          status: "ok",
          summary: `${diffInfo.additions > 0 ? `+${diffInfo.additions}` : "+0"} -${diffInfo.deletions}`,
          output: "",
          outputTruncated: false,
          sources: [],
          diff: diffInfo,
        });
      }
      continue;
    }
    if (node.kind === "system_note") {
      const subtype = String(node.payload["subtype"] ?? "");
      if (subtype === "assistant_step") {
        const text = String(node.payload["text"] ?? "").trim();
        if (text.length > 0) {
          flushCluster();
          steps.push({ id: node.id, kind: "narrative", text });
        }
      } else if (subtype === "context_compacted") {
        flushCluster();
        steps.push({
          id: node.id,
          kind: "compaction",
          summary: String(node.payload["summary"] ?? "Context automatically compacted"),
        });
      } else if (subtype === "subagent_run") {
        flushCluster();
        steps.push({
          id: node.id,
          kind: "subagent",
          run: {
            subagentId: String(node.payload["subagentId"] ?? node.id),
            role: String(node.payload["role"] ?? "Subagent"),
            model: typeof node.payload["model"] === "string" ? node.payload["model"] : null,
            effort: typeof node.payload["effort"] === "string" ? node.payload["effort"] : null,
            status: node.payload["status"] === "failed" ? "failed" : "completed",
            text: String(node.payload["text"] ?? ""),
            durationMs:
              typeof node.payload["durationMs"] === "number" ? node.payload["durationMs"] : null,
            createdAt: node.createdAt,
          },
        });
      } else if (subtype === "asking_submission") {
        flushCluster();
        const reconstructed = Object.values(
          reconstructSubmittedQuestionsFromNodes([node], node.threadId, node.branchId || "main"),
        );
        const record = reconstructed[0];
        if (record) {
          steps.push({ id: node.id, kind: "question_submission", record });
        }
      }
    }
  }

  for (const tool of toolCalls) {
    if (!seenCallIds.has(tool.callId)) {
      pendingCluster.push(tool);
    }
  }
  flushCluster();
  return steps;
}

export interface ParsedShellOutput {
  text: string;
  exitCode?: number;
  isEmpty: boolean;
}

export function parseShellOutput(
  rawOutput: string,
  fallbackExitCode?: number,
): ParsedShellOutput {
  let exitCode = fallbackExitCode;
  let cleaned = rawOutput ?? "";

  const exitMatch = /^Command exited with code (\d+)\.?\r?\n+/.exec(cleaned);
  if (exitMatch) {
    if (exitCode === undefined) {
      exitCode = Number(exitMatch[1]);
    }
    cleaned = cleaned.slice(exitMatch[0].length);
  }

  const headerMatch = /^(?:Command output|Stdout):\r?\n/.exec(cleaned);
  if (headerMatch) {
    cleaned = cleaned.slice(headerMatch[0].length);
  }

  const trimmedCheck = cleaned.trim();
  if (!trimmedCheck || /^no output from the command\.?$/i.test(trimmedCheck)) {
    return { text: "", exitCode, isEmpty: true };
  }

  const withoutTrailingBlanks = cleaned.replace(/(?:\r?\n[ \t]*)+$/, "");
  return {
    text: withoutTrailingBlanks,
    exitCode,
    isEmpty: withoutTrailingBlanks.length === 0,
  };
}

export interface ParsedFileReadOutput {
  rangeLabel: string | null;
  body: string;
}

export function parseFileReadOutput(rawOutput: string): ParsedFileReadOutput {
  const source = rawOutput ?? "";
  const headerMatch = /^Showing lines (\d+)-(\d+) of (\d+)\r?\n/.exec(source);
  if (!headerMatch) {
    return { rangeLabel: null, body: source };
  }
  return {
    rangeLabel: `L${headerMatch[1]}-${headerMatch[2]} / ${headerMatch[3]}`,
    body: source.slice(headerMatch[0].length),
  };
}

export function formatDisplayPath(
  rawPath: string,
  workingDirectory?: string | null,
): string {
  const normalizedPath = rawPath.replace(/\\/g, "/").trim();
  if (!normalizedPath) {
    return "";
  }
  const cleanRoot = (workingDirectory ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (cleanRoot) {
    const isWindowsDrive = /^[A-Za-z]:\//.test(cleanRoot) || /^[A-Za-z]:$/.test(cleanRoot);
    const left = isWindowsDrive ? normalizedPath.toLowerCase() : normalizedPath;
    const right = isWindowsDrive ? cleanRoot.toLowerCase() : cleanRoot;
    if (left === right) {
      return ".";
    }
    if (left.startsWith(`${right}/`)) {
      return normalizedPath.slice(cleanRoot.length + 1);
    }
  }
  const isAbsolute = normalizedPath.startsWith("/") || /^[A-Za-z]:\//.test(normalizedPath);
  if (isAbsolute) {
    const segments = normalizedPath.split("/").filter(Boolean);
    if (segments.length > 3) {
      return segments.slice(-3).join("/");
    }
  }
  return normalizedPath;
}

const CODE_FENCE_LANG_BY_EXT: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  json: "json",
  rs: "rust",
  py: "python",
  toml: "toml",
  css: "css",
  html: "html",
  md: "markdown",
  sh: "bash",
  bash: "bash",
  diff: "diff",
};

export function inferCodeFenceLang(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").trim();
  const baseName = normalized.split("/").pop() ?? normalized;
  const dotIndex = baseName.lastIndexOf(".");
  if (dotIndex < 0 || dotIndex === baseName.length - 1) {
    return "text";
  }
  const ext = baseName.slice(dotIndex + 1).toLowerCase();
  return CODE_FENCE_LANG_BY_EXT[ext] ?? "text";
}

export type ShellTokenTone =
  | "plain"
  | "hash"
  | "keyword"
  | "scope"
  | "punct"
  | "ok"
  | "bad"
  | "warn"
  | "info"
  | "muted";

export interface ShellToken {
  text: string;
  tone: ShellTokenTone;
}

const CONVENTIONAL_LOG_PATTERN =
  /^([0-9a-f]{7,12})(\s+)([a-z]+)(\([^)]+\))?(!?:)(\s+)(.*)$/;
const PLAIN_LOG_PATTERN = /^([0-9a-f]{7,12})(\s+)(.*)$/;
const PROMPT_LINE_PATTERN = /^(\$|>)(\s+)(.*)$/;
const FAIL_LINE_PATTERN = /\b(FAIL|FAILED|ERROR|ERR!|Exception|Traceback)\b/;
const ZERO_FAIL_PATTERN = /\b0\s+(?:fail|failed|error|errors)\b/i;
const WARN_LINE_PATTERN = /\b(WARN|WARNING)\b|^warning:/i;
const OK_LINE_PATTERN = /^(PASS|✓|ok\b|clean\b)|\b0 fail\b/i;

export function tokenizeShellLine(line: string): ShellToken[] {
  if (!line) {
    return [{ text: " ", tone: "plain" }];
  }

  const conventionalMatch = CONVENTIONAL_LOG_PATTERN.exec(line);
  if (conventionalMatch) {
    const [, hash, sp1, commitType, scope, colon, sp2, subject] = conventionalMatch;
    const typeTone: ShellTokenTone =
      commitType === "feat" ? "ok" : commitType === "fix" ? "info" : "keyword";
    const tokens: ShellToken[] = [
      { text: hash!, tone: "hash" },
      { text: sp1!, tone: "plain" },
      { text: commitType!, tone: typeTone },
    ];
    if (scope) {
      tokens.push({ text: scope, tone: "scope" });
    }
    tokens.push({ text: colon!, tone: "punct" });
    tokens.push({ text: sp2!, tone: "plain" });
    tokens.push({ text: subject!, tone: "plain" });
    return tokens;
  }

  const plainLogMatch = PLAIN_LOG_PATTERN.exec(line);
  if (plainLogMatch) {
    const [, hash, sp, subject] = plainLogMatch;
    return [
      { text: hash!, tone: "hash" },
      { text: sp!, tone: "plain" },
      { text: subject!, tone: "plain" },
    ];
  }

  if (/^@@.*@@/.test(line)) {
    return [{ text: line, tone: "scope" }];
  }
  if (/^\+(?!\+\+)/.test(line)) {
    return [{ text: line, tone: "ok" }];
  }
  if (/^-(?!--)/.test(line)) {
    return [{ text: line, tone: "bad" }];
  }

  const promptMatch = PROMPT_LINE_PATTERN.exec(line);
  if (promptMatch) {
    const [, prompt, sp, cmd] = promptMatch;
    return [
      { text: prompt!, tone: "info" },
      { text: sp!, tone: "plain" },
      { text: cmd!, tone: "plain" },
    ];
  }

  if (FAIL_LINE_PATTERN.test(line) && !ZERO_FAIL_PATTERN.test(line)) {
    return [{ text: line, tone: "bad" }];
  }
  if (WARN_LINE_PATTERN.test(line)) {
    return [{ text: line, tone: "warn" }];
  }
  if (OK_LINE_PATTERN.test(line)) {
    return [{ text: line, tone: "ok" }];
  }

  return [{ text: line, tone: "plain" }];
}

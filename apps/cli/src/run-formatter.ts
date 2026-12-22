import { isAbsolute, posix, relative, resolve, win32 } from "node:path";
import type { ApprovalDecisionAction } from "@batten/protocol";

export interface UsageLike {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

function normalizeSlashes(inputPath: string): string {
  return inputPath.replace(/\\/g, "/");
}

function toDisplayPath(rawPath: string, workingDirectory: string): string {
  const cleaned = rawPath.replace(/^\/([a-zA-Z]:\/)/, "$1");
  const isWindowsStyle =
    /^[a-zA-Z]:[\\/]/.test(cleaned) || /^[a-zA-Z]:[\\/]/.test(workingDirectory);

  if (isWindowsStyle) {
    const winRoot = win32.resolve(workingDirectory);
    const winTarget = win32.resolve(winRoot, cleaned);
    const relWin = normalizeSlashes(win32.relative(winRoot, winTarget));
    if (relWin.length === 0) {
      return ".";
    }
    if (relWin !== ".." && !relWin.startsWith("../") && !win32.isAbsolute(relWin)) {
      return relWin;
    }
    return normalizeSlashes(cleaned);
  }

  const normalizedTarget = normalizeSlashes(cleaned);
  const normalizedRoot = normalizeSlashes(resolve(workingDirectory)).replace(/\/+$/, "");

  if (isAbsolute(cleaned)) {
    const relativePath = normalizeSlashes(
      posix.relative(normalizedRoot, normalizedTarget),
    );
    if (relativePath.length === 0) {
      return ".";
    }
    if (relativePath !== ".." && !relativePath.startsWith("../") && !isAbsolute(relativePath)) {
      return relativePath;
    }
  }
  return normalizedTarget;
}

function truncateText(text: string, maxLength: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLength) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLength - 3)}...`;
}

export function formatToolTarget(
  toolName: string,
  args: Record<string, unknown>,
  workingDirectory: string,
): string {
  if (typeof args["command"] === "string" && args["command"].trim().length > 0) {
    return truncateText(args["command"], 72);
  }

  if (Array.isArray(args["paths"]) && args["paths"].length > 0) {
    const firstPath = args["paths"][0];
    if (typeof firstPath === "string" && firstPath.length > 0) {
      const display = toDisplayPath(firstPath, workingDirectory);
      const extraCount = args["paths"].length - 1;
      return extraCount > 0 ? `${display} (+${extraCount})` : display;
    }
  }

  for (const fieldName of ["Path", "path", "filePath", "file_path", "targetPath", "SearchPath"]) {
    const fieldValue = args[fieldName];
    if (typeof fieldValue === "string" && fieldValue.length > 0) {
      return toDisplayPath(fieldValue, workingDirectory);
    }
  }

  if (typeof args["title"] === "string" && args["title"].trim().length > 0) {
    return truncateText(args["title"], 72);
  }

  return toolName.length > 0 ? "" : "";
}

export function formatToolDisplay(
  toolName: string,
  args: Record<string, unknown>,
  workingDirectory: string,
): { name: string; target: string } {
  if (toolName === "call_mcp_tool") {
    let mcpName = "";
    for (const [key, value] of Object.entries(args)) {
      if (key.toLowerCase() === "toolname" && typeof value === "string" && value.length > 0) {
        mcpName = value;
        break;
      }
    }
    if (!mcpName && typeof args["title"] === "string") {
      const match = /^MCP Tool\s+(.+)$/i.exec(args["title"].trim());
      if (match && match[1]) {
        mcpName = match[1].trim();
      }
    }

    const nestedArgs =
      args["Arguments"] && typeof args["Arguments"] === "object" && !Array.isArray(args["Arguments"])
        ? (args["Arguments"] as Record<string, unknown>)
        : args["arguments"] && typeof args["arguments"] === "object" && !Array.isArray(args["arguments"])
          ? (args["arguments"] as Record<string, unknown>)
          : {};

    let conciseTarget = "";
    for (const key of ["pattern", "query", "Pattern", "Query"]) {
      const value = nestedArgs[key];
      if (typeof value === "string" && value.trim().length > 0) {
        conciseTarget = truncateText(value, 48);
        break;
      }
    }
    if (!conciseTarget) {
      for (const key of ["path", "Path", "directory", "dir"]) {
        const value = nestedArgs[key];
        if (typeof value === "string" && value.trim().length > 0) {
          conciseTarget = toDisplayPath(value, workingDirectory);
          break;
        }
      }
    }

    return {
      name: mcpName ? `mcp:${mcpName}` : "mcp",
      target: conciseTarget,
    };
  }

  return {
    name: toolName,
    target: formatToolTarget(toolName, args, workingDirectory),
  };
}

export function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) {
    return `${Math.max(0, Math.round(milliseconds))}ms`;
  }
  return `${(milliseconds / 1000).toFixed(1)}s`;
}

export function formatUsageSummary(usage: UsageLike): string {
  const base = `${usage.inputTokens}in/${usage.outputTokens}out`;
  if (usage.cachedTokens > 0) {
    return `${base} (${usage.cachedTokens} cached)`;
  }
  return base;
}

export function parseApprovalChoice(rawInput: string): ApprovalDecisionAction {
  const normalized = rawInput.trim().toLowerCase();
  if (normalized === "y" || normalized === "yes") {
    return "allow_once";
  }
  if (normalized === "a" || normalized === "all" || normalized === "task") {
    return "allow_task";
  }
  if (normalized === "n" || normalized === "no") {
    return "deny_and_continue";
  }
  return "deny_stop";
}

export function formatThinkingChunk(
  delta: string,
  atLineStart: boolean,
  useAnsi: boolean,
): { text: string; endsAtLineStart: boolean } {
  if (delta.length === 0) {
    return { text: "", endsAtLineStart: atLineStart };
  }
  const normalized = delta.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let result = "";

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const isLast = index === lines.length - 1;
    const shouldPrefix = index === 0 ? atLineStart && line.length > 0 : !isLast || line.length > 0;
    if (shouldPrefix) {
      result += "  | ";
    }
    result += line;
    if (!isLast) {
      result += "\n";
    }
  }

  const endsAtLineStart = normalized.endsWith("\n");
  if (!useAnsi) {
    return { text: result, endsAtLineStart };
  }
  return {
    text: `\x1b[2m${result}\x1b[0m`,
    endsAtLineStart,
  };
}

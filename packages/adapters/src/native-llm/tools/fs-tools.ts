import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { resolveEffectiveEditFormat } from "@batten/protocol";
import { applyHashlineEdit, formatWithHashlines } from "../../hashline-edit";
import type { ToolExecutionContext, ToolExecutionResult } from "../types";
import {
  capLinesAndBytes,
  computeSimpleDiff,
  MAX_READ_BYTES,
  MAX_READ_LINES,
  resolveTurnModel,
} from "../utils/context";
import {
  collectPostEditDiagnostics,
  collectPostEditSiblingHints,
} from "../utils/diagnostics";

const SKIP_SCAN_DIRS = new Set([".git", "node_modules", ".next", "dist", "target"]);
const decoder = new TextDecoder();

export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/");
  let source = "^";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index]!;
    const next = normalized[index + 1];
    if (char === "*" && next === "*") {
      if (normalized[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(char)) {
      source += `\\${char}`;
    } else {
      source += char;
    }
  }
  source += "$";
  return new RegExp(source, "i");
}

export function walkWorkspaceFiles(
  rootDir: string,
  currentDir: string,
  output: string[],
  limit: number,
): void {
  if (output.length >= limit) {
    return;
  }
  let entries;
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (output.length >= limit) {
      return;
    }
    if (entry.isDirectory()) {
      if (SKIP_SCAN_DIRS.has(entry.name)) {
        continue;
      }
      walkWorkspaceFiles(rootDir, resolve(currentDir, entry.name), output, limit);
    } else if (entry.isFile()) {
      output.push(relative(rootDir, resolve(currentDir, entry.name)).replace(/\\/g, "/"));
    }
  }
}

export async function handleGlob(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  const pattern = typeof call.arguments["pattern"] === "string" ? call.arguments["pattern"].trim() : "";
  if (!pattern) {
    return { status: "error", content: "Missing glob pattern", summary: "invalid_args" };
  }
  const cwdArg = typeof call.arguments["cwd"] === "string" ? call.arguments["cwd"].trim() : "";
  const searchRoot = cwdArg ? resolve(input.workingDirectory, cwdArg) : input.workingDirectory;
  if (!existsSync(searchRoot)) {
    return { status: "error", content: `Directory not found: ${cwdArg || "."}`, summary: "dir_not_found" };
  }
  const limit =
    typeof call.arguments["limit"] === "number" && call.arguments["limit"] > 0
      ? Math.min(MAX_READ_LINES, Math.trunc(call.arguments["limit"]))
      : 200;
  if (ctx.nativeSearch && !cwdArg) {
    try {
      const persistent = await ctx.nativeSearch.glob({
        root: input.workingDirectory,
        pattern,
        limit,
      });
      if (persistent.available) {
        const body =
          persistent.files.length > 0
            ? capLinesAndBytes(persistent.files.join("\n"))
            : "(no matches)";
        return {
          status: "ok",
          content: body,
          summary: `glob ${pattern} (${persistent.files.length})`,
        };
      }
    } catch {
      // Fall back to one-shot native or TS glob walk.
    }
  }
  const activeGuardPath = ctx.getGuardBinaryPath ? ctx.getGuardBinaryPath() : ctx.guardBinaryPath;
  if (activeGuardPath && existsSync(activeGuardPath) && !cwdArg) {
    try {
      const nativeOutput = Bun.spawnSync([
        activeGuardPath,
        "glob",
        "--root",
        input.workingDirectory,
        "--pattern",
        pattern,
        "--limit",
        String(limit),
      ]);
      if (nativeOutput.exitCode === 0) {
        const parsed = JSON.parse(decoder.decode(nativeOutput.stdout)) as {
          files?: string[];
        };
        const nativeFiles = Array.isArray(parsed.files) ? parsed.files : [];
        const body =
          nativeFiles.length > 0 ? capLinesAndBytes(nativeFiles.join("\n")) : "(no matches)";
        return { status: "ok", content: body, summary: `glob ${pattern} (${nativeFiles.length})` };
      }
    } catch {
      // Fall back cleanly to TypeScript glob walk.
    }
  }
  const matcher = globToRegExp(pattern);
  const candidates: string[] = [];
  walkWorkspaceFiles(input.workingDirectory, searchRoot, candidates, 10_000);
  const matched = candidates.filter((filePath) => matcher.test(filePath)).slice(0, limit);
  const body = matched.length > 0 ? capLinesAndBytes(matched.join("\n")) : "(no matches)";
  return { status: "ok", content: body, summary: `glob ${pattern} (${matched.length})` };
}

export async function handleGrep(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  const pattern = typeof call.arguments["pattern"] === "string" ? call.arguments["pattern"] : "";
  if (!pattern) {
    return { status: "error", content: "Missing grep pattern", summary: "invalid_args" };
  }
  const pathArg = typeof call.arguments["path"] === "string" ? call.arguments["path"].trim() : "";
  const targetRoot = pathArg ? resolve(input.workingDirectory, pathArg) : input.workingDirectory;
  if (!existsSync(targetRoot)) {
    return { status: "error", content: `Path not found: ${pathArg || "."}`, summary: "path_not_found" };
  }
  const caseSensitive = Boolean(call.arguments["caseSensitive"]);
  const limit =
    typeof call.arguments["limit"] === "number" && call.arguments["limit"] > 0
      ? Math.min(MAX_READ_LINES, Math.trunc(call.arguments["limit"]))
      : 200;
  if (ctx.nativeSearch) {
    try {
      const persistent = await ctx.nativeSearch.grep({
        root: input.workingDirectory,
        path: pathArg || undefined,
        pattern,
        caseSensitive,
        limit,
      });
      if (persistent.available) {
        const body =
          persistent.matches.length > 0
            ? capLinesAndBytes(persistent.matches.join("\n"))
            : "(no matches)";
        return {
          status: "ok",
          content: body,
          summary: `grep ${pattern} (${persistent.matches.length})`,
        };
      }
    } catch {
      // Fall back to one-shot native or TS grep scan.
    }
  }
  const activeGuardPath = ctx.getGuardBinaryPath ? ctx.getGuardBinaryPath() : ctx.guardBinaryPath;
  if (activeGuardPath && existsSync(activeGuardPath)) {
    try {
      const grepArgs = [
        activeGuardPath,
        "grep",
        "--root",
        input.workingDirectory,
        "--pattern",
        pattern,
        "--limit",
        String(limit),
      ];
      if (pathArg) {
        grepArgs.push("--path", pathArg);
      }
      if (caseSensitive) {
        grepArgs.push("--case-sensitive");
      }
      const nativeOutput = Bun.spawnSync(grepArgs);
      if (nativeOutput.exitCode === 0) {
        const parsed = JSON.parse(decoder.decode(nativeOutput.stdout)) as {
          matches?: string[];
        };
        const nativeMatches = Array.isArray(parsed.matches) ? parsed.matches : [];
        const body =
          nativeMatches.length > 0
            ? capLinesAndBytes(nativeMatches.join("\n"))
            : "(no matches)";
        return { status: "ok", content: body, summary: `grep ${pattern} (${nativeMatches.length})` };
      }
    } catch {
      // Fall back cleanly to TypeScript grep scan.
    }
  }
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, caseSensitive ? "" : "i");
  } catch {
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    regex = new RegExp(escaped, caseSensitive ? "" : "i");
  }
  const fileList: string[] = [];
  if (statSync(targetRoot).isFile()) {
    fileList.push(relative(input.workingDirectory, targetRoot).replace(/\\/g, "/"));
  } else {
    walkWorkspaceFiles(input.workingDirectory, targetRoot, fileList, 5_000);
  }
  const hits: string[] = [];
  for (const relPath of fileList) {
    if (hits.length >= limit) {
      break;
    }
    const fullPath = resolve(input.workingDirectory, relPath);
    let text: string;
    try {
      if (statSync(fullPath).size > 2 * 1024 * 1024) {
        continue;
      }
      text = readFileSync(fullPath, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex]!;
      if (regex.test(line)) {
        hits.push(`${relPath}:${lineIndex + 1}:${line.slice(0, 240)}`);
        if (hits.length >= limit) {
          break;
        }
      }
    }
  }
  const body = hits.length > 0 ? capLinesAndBytes(hits.join("\n")) : "(no matches)";
  return { status: "ok", content: body, summary: `grep ${pattern} (${hits.length})` };
}

export async function handleRead(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input, profile, rawPath, resolvedPath } = ctx;
  if (!resolvedPath || !existsSync(resolvedPath)) {
    return { status: "error", content: `File not found: ${rawPath}`, summary: "file_not_found" };
  }
  const forceRead = call.arguments["force"] === true;
  const hasStartArg = typeof call.arguments["startLine"] === "number";
  const hasEndArg = typeof call.arguments["endLine"] === "number";
  const requestedStart = hasStartArg ? Math.max(1, Math.trunc(call.arguments["startLine"] as number)) : 1;
  const requestedEnd = hasEndArg
    ? Math.max(requestedStart, Math.trunc(call.arguments["endLine"] as number))
    : Number.MAX_SAFE_INTEGER;
  const requestedFullFile = !hasStartArg && !hasEndArg;
  if (!forceRead && ctx.checkReadCache) {
    const hit = ctx.checkReadCache(resolvedPath, requestedStart, requestedEnd, requestedFullFile);
    if (hit) {
      return {
        status: "ok",
        content: `[Already read ${rawPath}:${hit.start}-${hit.end} (${hit.linesCount} lines) with no edits since; content is still in your active context. Pass force: true to re-read from disk.]`,
        summary: `read ${rawPath} (cached)`,
      };
    }
  }
  const rawText = readFileSync(resolvedPath, "utf8");
  const lines = rawText.split(/\r?\n/);
  const start = requestedStart;
  const end = hasEndArg ? Math.min(lines.length, requestedEnd) : lines.length;
  const slice = lines.slice(start - 1, end).join("\n");
  const effectiveFormat = resolveEffectiveEditFormat(
    profile,
    resolveTurnModel(profile, input.model),
  );
  const formattedSlice =
    effectiveFormat === "hashline" ? formatWithHashlines(slice, start) : slice;
  const capped = capLinesAndBytes(formattedSlice, MAX_READ_LINES, MAX_READ_BYTES);
  const fullFileCovered = start === 1 && end >= lines.length && capped === formattedSlice;
  ctx.recordReadCache?.(resolvedPath, start, end, lines.length, fullFileCovered);
  return { status: "ok", content: capped, summary: `read ${rawPath}` };
}

export async function handleWrite(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input, onEvent, rawPath, resolvedPath, turnId } = ctx;
  if (!resolvedPath || typeof call.arguments["content"] !== "string") {
    return { status: "error", content: "Missing path or content", summary: "invalid_args" };
  }
  const before = existsSync(resolvedPath) ? readFileSync(resolvedPath, "utf8") : "";
  ctx.onBeforeFileMutate?.(input.threadId, resolvedPath);
  mkdirSync(dirname(resolvedPath), { recursive: true });
  const content = call.arguments["content"];
  writeFileSync(resolvedPath, content, "utf8");
  ctx.bumpEditEpoch?.(resolvedPath);
  const diff = computeSimpleDiff(before, content);
  onEvent({
    type: "file_diff",
    threadId: input.threadId,
    branchId: input.branchId,
    turnId,
    filePath: rawPath,
    patch: diff.patch,
    additions: diff.additions,
    deletions: diff.deletions,
    timestamp: new Date().toISOString(),
  });
  const diagnosticSuffix = await collectPostEditDiagnostics({
    enabled: ctx.enablePostEditDiagnostics,
    lspHub: ctx.lspHub,
    workingDirectory: input.workingDirectory,
    resolvedPath,
    syncContent: content,
    env: ctx.getEnv ? ctx.getEnv() : undefined,
  });
  return {
    status: "ok",
    content: `Wrote ${rawPath} (+${diff.additions}/-${diff.deletions})${diagnosticSuffix}`,
    summary: `wrote ${rawPath}`,
  };
}

export async function handleEdit(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input, onEvent, rawPath, resolvedPath, turnId } = ctx;
  const startHash = typeof call.arguments["startHash"] === "string" ? call.arguments["startHash"].trim() : "";
  const target = typeof call.arguments["target"] === "string" ? call.arguments["target"] : "";
  const replacement =
    typeof call.arguments["replacement"] === "string" ? call.arguments["replacement"] : "";
  if (!resolvedPath || !existsSync(resolvedPath)) {
    return { status: "error", content: `File not found: ${rawPath}`, summary: "file_not_found" };
  }
  const before = readFileSync(resolvedPath, "utf8");
  let after: string;
  if (startHash.length > 0) {
    const endHash = typeof call.arguments["endHash"] === "string" ? call.arguments["endHash"] : undefined;
    const operation =
      call.arguments["operation"] === "insert_after" || call.arguments["operation"] === "delete"
        ? call.arguments["operation"]
        : "replace";
    const hashlineOutcome = applyHashlineEdit(before, {
      startHash,
      endHash,
      replacement,
      operation,
    });
    if (!hashlineOutcome.ok) {
      return {
        status: "error",
        content: hashlineOutcome.error ?? "Hashline edit failed.",
        summary: "hashline_mismatch",
      };
    }
    after = hashlineOutcome.content;
  } else {
    if (target.length === 0) {
      return { status: "error", content: "Invalid path or empty target/startHash", summary: "invalid_args" };
    }
    if (!before.includes(target)) {
      return { status: "error", content: `Target text not found in ${rawPath}`, summary: "target_not_found" };
    }
    after = before.replace(target, replacement);
  }
  ctx.onBeforeFileMutate?.(input.threadId, resolvedPath);
  writeFileSync(resolvedPath, after, "utf8");
  ctx.bumpEditEpoch?.(resolvedPath);
  const diff = computeSimpleDiff(before, after);
  onEvent({
    type: "file_diff",
    threadId: input.threadId,
    branchId: input.branchId,
    turnId,
    filePath: rawPath,
    patch: diff.patch,
    additions: diff.additions,
    deletions: diff.deletions,
    timestamp: new Date().toISOString(),
  });
  const diagnosticSuffix = await collectPostEditDiagnostics({
    enabled: ctx.enablePostEditDiagnostics,
    lspHub: ctx.lspHub,
    workingDirectory: input.workingDirectory,
    resolvedPath,
    syncContent: after,
    env: ctx.getEnv ? ctx.getEnv() : undefined,
  });
  const siblingSuffix = await collectPostEditSiblingHints({
    enabled: ctx.enablePostEditDiagnostics,
    lspHub: ctx.lspHub,
    workingDirectory: input.workingDirectory,
    resolvedPath,
    beforeContent: before,
    afterContent: after,
  });
  const hookResult = ctx.onPostEditHook
    ? await ctx.onPostEditHook(input.workingDirectory, resolvedPath)
    : null;
  const hookSuffix =
    hookResult?.extraContext && hookResult.extraContext.length > 0
      ? `\n[post_edit hook]\n${hookResult.extraContext.join("\n")}`
      : "";
  return {
    status: "ok",
    content: `Edited ${rawPath} (+${diff.additions}/-${diff.deletions})${diagnosticSuffix}${siblingSuffix}${hookSuffix}`,
    summary: `edited ${rawPath}`,
  };
}

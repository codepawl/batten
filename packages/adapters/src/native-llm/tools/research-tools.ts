import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { collectRepoInventoryFallback } from "@batten/core";
import type { AuditInventory } from "@batten/protocol";
import { runIsolatedNativeSubagent } from "../subagent";
import type { ToolExecutionContext, ToolExecutionResult } from "../types";
import { capLinesAndBytes } from "../utils/context";

function formatInventorySummary(inventory: AuditInventory, maxHotspots: number): string {
  const { summary } = inventory;
  const lines: string[] = [
    `root: ${inventory.root}`,
    `files: ${summary.totalFiles} | loc: ${summary.totalLoc} | hotspots (>=${inventory.hotspotThresholdLoc} LOC): ${summary.hotspotCount} | todos: ${summary.todoCount}${summary.truncated ? " [truncated]" : ""}`,
  ];
  const langEntries = Object.entries(summary.languages)
    .sort((left, right) => right[1].loc - left[1].loc)
    .slice(0, 8);
  if (langEntries.length > 0) {
    lines.push(
      `languages: ${langEntries.map(([lang, stats]) => `${lang}(${stats.files}f/${stats.loc}L)`).join(", ")}`,
    );
  }
  const topDirs = [...inventory.tree]
    .sort((left, right) => right.totalLoc - left.totalLoc)
    .slice(0, 12);
  if (topDirs.length > 0) {
    lines.push("top_dirs:");
    for (const dir of topDirs) {
      lines.push(`- ${dir.dir || "."} (${dir.fileCount} files, ${dir.totalLoc} LOC)`);
    }
  }
  const symbolsByPath = new Map(inventory.files.map((file) => [file.path, file.symbols]));
  const hotspots = [...inventory.hotspots]
    .sort((left, right) => right.loc - left.loc)
    .slice(0, maxHotspots);
  if (hotspots.length > 0) {
    lines.push("hotspots:");
    for (const item of hotspots) {
      const topSymbols = (symbolsByPath.get(item.path) ?? [])
        .slice(0, 4)
        .map((sym) => sym.name)
        .join(", ");
      lines.push(
        `- ${item.path} (${item.loc} LOC)${topSymbols ? ` [${topSymbols}]` : ""}`,
      );
    }
  }
  if (inventory.todos.length > 0) {
    lines.push(`todo_samples (${inventory.todos.length} total):`);
    for (const todo of inventory.todos.slice(0, 8)) {
      lines.push(`- ${todo.file}:${todo.line} [${todo.kind}] ${todo.text.slice(0, 90)}`);
    }
  }
  return lines.join("\n");
}

function isAuditInventoryLike(value: unknown): value is AuditInventory {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate["root"] === "string" &&
    Boolean(candidate["summary"] && typeof candidate["summary"] === "object") &&
    Array.isArray(candidate["hotspots"]) &&
    Array.isArray(candidate["tree"])
  );
}

export async function handleRepoInventory(
  ctx: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  const subPathArg = typeof call.arguments["path"] === "string" ? call.arguments["path"].trim() : "";
  const targetRoot = subPathArg ? resolve(input.workingDirectory, subPathArg) : input.workingDirectory;
  if (!existsSync(targetRoot)) {
    return {
      status: "error",
      content: `Directory not found: ${subPathArg || "."}`,
      summary: "dir_not_found",
    };
  }
  const hotspotLoc =
    typeof call.arguments["hotspotLoc"] === "number" && call.arguments["hotspotLoc"] > 0
      ? Math.trunc(call.arguments["hotspotLoc"])
      : 400;
  const maxHotspots =
    typeof call.arguments["maxHotspots"] === "number" && call.arguments["maxHotspots"] > 0
      ? Math.min(40, Math.trunc(call.arguments["maxHotspots"]))
      : 15;

  let inventory: AuditInventory | null = null;
  if (ctx.nativeSearch?.inventory) {
    try {
      const nativeRes = await ctx.nativeSearch.inventory({ root: targetRoot, hotspotLoc });
      if (nativeRes.available && isAuditInventoryLike(nativeRes.inventory)) {
        inventory = nativeRes.inventory;
      }
    } catch {
      // Fall back cleanly to TypeScript inventory collector.
    }
  }
  if (!inventory) {
    inventory = collectRepoInventoryFallback(targetRoot, { hotspotLoc });
  }
  const formatted = formatInventorySummary(inventory, maxHotspots);
  return {
    status: "ok",
    content: capLinesAndBytes(formatted),
    summary: `repo_inventory ${subPathArg || "."} (${inventory.summary.totalFiles} files, ${inventory.summary.hotspotCount} hotspots)`,
  };
}

export async function handleSpawnReader(
  ctx: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  if (ctx.enableSpawnReader === false) {
    return {
      status: "blocked",
      content: "Nested spawn_reader calls are disabled inside reader subagents.",
      summary: "nested_spawn_blocked",
    };
  }
  const promptArg =
    typeof ctx.call.arguments["prompt"] === "string" ? ctx.call.arguments["prompt"].trim() : "";
  if (!promptArg) {
    return {
      status: "error",
      content: "Missing required prompt for spawn_reader.",
      summary: "invalid_args",
    };
  }
  const pathsArg = Array.isArray(ctx.call.arguments["paths"])
    ? ctx.call.arguments["paths"]
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .slice(0, 10)
    : [];
  const rawMaxSteps =
    typeof ctx.call.arguments["maxSteps"] === "number" ? Math.trunc(ctx.call.arguments["maxSteps"]) : 10;
  const maxSteps = Math.max(4, Math.min(16, rawMaxSteps));
  const fullPrompt =
    pathsArg.length > 0
      ? `${promptArg}\n\nFocus paths: ${pathsArg.join(", ")}\n\nReturn a concise, file:line-grounded summary.`
      : `${promptArg}\n\nReturn a concise, file:line-grounded summary.`;

  const result = await runIsolatedNativeSubagent({
    profile: ctx.profile,
    model: ctx.input.model,
    workingDirectory: ctx.input.workingDirectory,
    prompt: fullPrompt,
    systemPrompt:
      "You are a focused read-only code reader subagent. Inspect files with glob, grep, read, and repo_inventory, then return a concise answer citing exact file paths and line numbers.",
    allowBash: false,
    maxToolSteps: maxSteps,
    driverOptions: {
      ...(ctx.driverOptionsSnapshot ?? {}),
      enableSpawnReader: false,
    },
  });

  if (result.status !== "completed") {
    return {
      status: "error",
      content: `spawn_reader ${result.status}: ${result.errorMessage ?? result.text.slice(0, 400)}`,
      summary: `spawn_reader ${result.status} (${result.toolCallsCount} steps)`,
    };
  }
  const body = result.text.trim() || "(reader returned empty output)";
  return {
    status: "ok",
    content: capLinesAndBytes(body),
    summary: `spawn_reader ok (${result.toolCallsCount} calls, ${result.durationMs}ms)`,
  };
}

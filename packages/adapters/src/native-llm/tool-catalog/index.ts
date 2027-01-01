import type { NativeToolDefinition } from "../types";
import { FS_AND_BASH_TOOL_SCHEMAS } from "./fs-and-bash-schemas";
import { RUNTIME_TOOL_SCHEMAS } from "./runtime-schemas";

export const PARALLEL_SAFE_TOOLS = new Set([
  "bash_output",
  "browser_check",
  "consult_advisor",
  "list_sessions",
  "lsp_definition",
  "lsp_diagnostics",
  "lsp_references",
  "lsp_symbols",
  "read",
  "read_session",
  "read_widget_guide",
  "repo_inventory",
  "session_search",
  "spawn_reader",
  "glob",
  "grep",
  "web_search",
  "web_fetch",
  "tool_search",
]);

// Deterministically sorted alphabetically for stable KV prefix caching across turns.
export const CORE_TOOLS: NativeToolDefinition[] = [
  ...FS_AND_BASH_TOOL_SCHEMAS,
  ...RUNTIME_TOOL_SCHEMAS,
].sort((left, right) => left.name.localeCompare(right.name));

export function getSortedCoreTools(options?: {
  readOnly?: boolean;
  focus?: boolean;
  allowedTools?: string[];
  includeToolSearch?: boolean;
  enableTier3Widgets?: boolean;
  enableCrossSession?: boolean;
  enableLsp?: boolean;
  enableMemory?: boolean;
  enableSessionSearch?: boolean;
  enableSkillManage?: boolean;
  enableAdvisor?: boolean;
  enableSpawnReader?: boolean;
}): NativeToolDefinition[] {
  let pool = CORE_TOOLS;
  if (options?.focus === true && !(options.allowedTools && options.allowedTools.length > 0)) {
    return pool
      .filter((tool) => tool.name === "glob" || tool.name === "grep" || tool.name === "read")
      .sort((left, right) => left.name.localeCompare(right.name));
  }
  if (options?.enableAdvisor !== true) {
    pool = pool.filter((tool) => tool.name !== "consult_advisor");
  }
  if (options?.includeToolSearch === false) {
    pool = pool.filter((tool) => tool.name !== "tool_search" && tool.name !== "mcp_call");
  }
  if (options?.enableTier3Widgets === false) {
    pool = pool.filter((tool) => tool.name !== "read_widget_guide" && tool.name !== "show_widget");
  }
  if (options?.enableCrossSession === false) {
    pool = pool.filter(
      (tool) =>
        tool.name !== "list_sessions" &&
        tool.name !== "read_session" &&
        tool.name !== "message_session" &&
        tool.name !== "operate_session",
    );
  }
  if (options?.enableLsp === false) {
    pool = pool.filter(
      (tool) =>
        tool.name !== "lsp_definition" &&
        tool.name !== "lsp_diagnostics" &&
        tool.name !== "lsp_references" &&
        tool.name !== "lsp_symbols",
    );
  }
  if (options?.enableMemory === false) {
    pool = pool.filter((tool) => tool.name !== "memory");
  }
  if (options?.enableSessionSearch === false) {
    pool = pool.filter((tool) => tool.name !== "session_search");
  }
  if (options?.enableSkillManage === false) {
    pool = pool.filter((tool) => tool.name !== "skill_manage");
  }
  if (options?.enableSpawnReader === false) {
    pool = pool.filter((tool) => tool.name !== "spawn_reader");
  }
  if (options?.allowedTools && options.allowedTools.length > 0) {
    const allowedSet = new Set(options.allowedTools.map((name) => name.trim().toLowerCase()));
    pool = pool.filter((tool) => allowedSet.has(tool.name));
  } else if (options?.readOnly) {
    pool = pool.filter(
      (tool) =>
        tool.name === "browser_check" ||
        (options.enableAdvisor === true && tool.name === "consult_advisor") ||
        tool.name === "glob" ||
        tool.name === "grep" ||
        tool.name === "read" ||
        tool.name === "repo_inventory" ||
        (options.enableSpawnReader !== false && tool.name === "spawn_reader") ||
        tool.name === "web_fetch" ||
        tool.name === "web_search" ||
        (options.enableLsp !== false &&
          (tool.name === "lsp_definition" ||
            tool.name === "lsp_diagnostics" ||
            tool.name === "lsp_references" ||
            tool.name === "lsp_symbols")) ||
        (options.enableCrossSession !== false &&
          (tool.name === "list_sessions" || tool.name === "read_session")) ||
        (options.enableSessionSearch !== false && tool.name === "session_search") ||
        (options.includeToolSearch !== false && tool.name === "tool_search"),
    );
  }
  return [...pool].sort((left, right) => left.name.localeCompare(right.name));
}

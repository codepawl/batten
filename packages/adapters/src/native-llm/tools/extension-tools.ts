import { randomUUID } from "node:crypto";
import { isFrontierWidgetCapable, type ChatWidgetPayload } from "@batten/protocol";
import type { ToolExecutionContext, ToolExecutionResult } from "../types";
import { capLinesAndBytes, resolveTurnModel } from "../utils/context";

export async function handleToolSearch(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  const query = typeof call.arguments["query"] === "string" ? call.arguments["query"].trim().toLowerCase() : "";
  if (!query) {
    return { status: "error", content: "Missing search query", summary: "invalid_args" };
  }
  const catalog = await ctx.resolveMcpToolCatalog(input.workingDirectory);
  const matches = catalog
    .filter(
      (entry) =>
        entry.toolName.toLowerCase().includes(query) ||
        entry.serverName.toLowerCase().includes(query) ||
        entry.description.toLowerCase().includes(query),
    )
    .slice(0, 20);
  return {
    status: "ok",
    content: matches.length > 0 ? JSON.stringify(matches, null, 2) : "(no matching MCP tools)",
    summary: `tool_search ${query} (${matches.length})`,
  };
}

export async function handleMemory(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call } = ctx;
  if (!ctx.memoryStore) {
    return { status: "error", content: "Frozen memory store is not enabled.", summary: "memory_unavailable" };
  }
  const target = call.arguments["target"] === "user" ? "user" : "memory";
  const rawAction = String(call.arguments["action"] ?? "");
  if (rawAction !== "add" && rawAction !== "patch" && rawAction !== "remove") {
    return { status: "error", content: `Invalid memory action: ${rawAction}`, summary: "invalid_args" };
  }
  const result = ctx.memoryStore.applyOperation({
    target,
    action: rawAction,
    text: typeof call.arguments["text"] === "string" ? call.arguments["text"] : undefined,
    oldText: typeof call.arguments["oldText"] === "string" ? call.arguments["oldText"] : undefined,
  });
  return {
    status: result.ok ? "ok" : "error",
    content: result.message,
    summary: result.ok ? `memory ${rawAction} ${target}` : `memory rejected`,
  };
}

export async function handleSkillManage(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  if (!ctx.manageSkill) {
    return {
      status: "error",
      content: "Skill management is not wired for this runtime.",
      summary: "skill_manage_unavailable",
    };
  }
  const slug = typeof call.arguments["slug"] === "string" ? call.arguments["slug"].trim() : "";
  const rawAction = String(call.arguments["action"] ?? "");
  const rawScope = String(call.arguments["scope"] ?? "project");
  if (!slug || (rawAction !== "create" && rawAction !== "patch")) {
    return {
      status: "error",
      content: "Invalid arguments: require slug and action ('create' or 'patch').",
      summary: "invalid_args",
    };
  }
  const scope = rawScope === "global" ? "global" : "project";
  const result = await ctx.manageSkill({
    slug,
    scope,
    action: rawAction,
    projectDirectory: input.workingDirectory,
    content: typeof call.arguments["content"] === "string" ? call.arguments["content"] : undefined,
    oldText: typeof call.arguments["oldText"] === "string" ? call.arguments["oldText"] : undefined,
    text: typeof call.arguments["text"] === "string" ? call.arguments["text"] : undefined,
  });
  if (!result.ok) {
    if (result.humanModified) {
      return {
        status: "error",
        content: `Preserved existing human edits in ${result.filePath ?? slug}: ${result.reason ?? "file hash changed"}. Present proposed changes to the user instead of overwriting.`,
        summary: `skill_manage preserved ${slug}`,
      };
    }
    return {
      status: "error",
      content: result.reason ?? `Skill ${rawAction} failed for '${slug}'.`,
      summary: `skill_manage rejected`,
    };
  }
  return {
    status: "ok",
    content: `Skill '${slug}' ${rawAction === "create" ? "created" : "patched"} at ${result.filePath ?? slug} (ledger=${result.ledgerId ?? "recorded"}).`,
    summary: `skill_manage ${rawAction} ${slug}`,
  };
}

export async function handleMcpCall(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input, profile, signal } = ctx;
  if (!ctx.callMcpTool) {
    return {
      status: "error",
      content: "MCP execution is not wired for this runtime.",
      summary: "mcp_unavailable",
    };
  }
  const serverName =
    typeof call.arguments["server"] === "string" ? call.arguments["server"].trim() : "";
  const toolName =
    typeof call.arguments["tool"] === "string" ? call.arguments["tool"].trim() : "";
  const argumentsPayload =
    call.arguments["arguments"] && typeof call.arguments["arguments"] === "object"
      ? (call.arguments["arguments"] as Record<string, unknown>)
      : {};
  if (!serverName || !toolName) {
    return {
      status: "error",
      content: "Missing required arguments: server and tool.",
      summary: "invalid_args",
    };
  }
  try {
    const outcome = await ctx.callMcpTool(
      serverName,
      toolName,
      argumentsPayload,
      signal,
      input.workingDirectory,
    );
    const chosenModel = resolveTurnModel(profile, input.model);
    let widget: ChatWidgetPayload | undefined;
    if (
      !outcome.isError &&
      typeof outcome.uiResourceUri === "string" &&
      outcome.uiResourceUri.startsWith("ui://") &&
      isFrontierWidgetCapable(profile, chosenModel)
    ) {
      widget = {
        widgetId: `widget-${randomUUID()}`,
        tier: 3,
        title: `${serverName}: ${toolName}`,
        kind: "mcp_app",
        resourceUri: outcome.uiResourceUri,
        serverName,
        ...(outcome.structuredContent ? { initialData: outcome.structuredContent } : {}),
      };
    }
    return {
      status: outcome.isError ? "error" : "ok",
      content: capLinesAndBytes(outcome.content),
      summary: `mcp ${serverName}/${toolName}`,
      ...(widget ? { widget } : {}),
    };
  } catch (mcpError) {
    const message = mcpError instanceof Error ? mcpError.message : String(mcpError);
    return {
      status: "error",
      content: `MCP call failed (${serverName}/${toolName}): ${message}`,
      summary: `mcp_error ${serverName}/${toolName}`,
    };
  }
}

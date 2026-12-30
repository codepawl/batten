import { scrubSecrets } from "@batten/core";
import type { ToolExecutionContext, ToolExecutionResult } from "../types";
import { capLinesAndBytes } from "../utils/context";

export async function handleListSessions(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  if (!ctx.listSessions) {
    return {
      status: "error",
      content: "Cross-session listing is not available in this runtime.",
      summary: "list_sessions unavailable",
    };
  }
  const query = typeof call.arguments["query"] === "string" ? call.arguments["query"] : undefined;
  const project = typeof call.arguments["project"] === "string" ? call.arguments["project"] : undefined;
  const limit = typeof call.arguments["limit"] === "number" ? call.arguments["limit"] : undefined;
  const output = await ctx.listSessions({
    currentThreadId: input.threadId,
    query,
    project,
    limit,
  });
  return {
    status: "ok",
    content: capLinesAndBytes(output),
    summary: query ? `list_sessions ${query}` : "list_sessions",
  };
}

export async function handleReadSession(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  if (!ctx.readSession) {
    return {
      status: "error",
      content: "Cross-session reading is not available in this runtime.",
      summary: "read_session unavailable",
    };
  }
  const targetThreadId =
    typeof call.arguments["threadId"] === "string" ? call.arguments["threadId"].trim() : "";
  if (!targetThreadId) {
    return { status: "error", content: "Missing required argument: threadId.", summary: "invalid_args" };
  }
  const includeRaw = call.arguments["include"];
  const include =
    includeRaw === "messages" || includeRaw === "diffs" || includeRaw === "tasks" || includeRaw === "all"
      ? includeRaw
      : undefined;
  const result = await ctx.readSession({
    currentThreadId: input.threadId,
    threadId: targetThreadId,
    branchId: typeof call.arguments["branchId"] === "string" ? call.arguments["branchId"] : undefined,
    include,
    limit: typeof call.arguments["limit"] === "number" ? call.arguments["limit"] : undefined,
    beforeIndex: typeof call.arguments["beforeIndex"] === "number" ? call.arguments["beforeIndex"] : undefined,
    search: typeof call.arguments["search"] === "string" ? call.arguments["search"] : undefined,
  });
  return {
    status: result.ok ? "ok" : "error",
    content: capLinesAndBytes(result.content),
    summary: `read_session ${result.title ?? targetThreadId}`,
  };
}

export async function handleMessageSession(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input, signal } = ctx;
  if (!ctx.messageSession) {
    return {
      status: "error",
      content: "Cross-session messaging is not available in this runtime.",
      summary: "message_session unavailable",
    };
  }
  const targetThreadId =
    typeof call.arguments["threadId"] === "string" ? call.arguments["threadId"].trim() : "";
  const message =
    typeof call.arguments["message"] === "string" ? call.arguments["message"] : "";
  if (!targetThreadId || !message.trim()) {
    return {
      status: "error",
      content: "Missing required arguments: threadId and message.",
      summary: "invalid_args",
    };
  }
  const modeRaw = call.arguments["mode"];
  const mode =
    modeRaw === "send" || modeRaw === "interrupt" || modeRaw === "note" ? modeRaw : undefined;
  const result = await ctx.messageSession(
    {
      sourceThreadId: input.threadId,
      sourceBranchId: input.branchId,
      targetThreadId,
      message,
      mode,
      waitForReply: Boolean(call.arguments["waitForReply"]),
      notifyOnComplete: Boolean(call.arguments["notifyOnComplete"]),
      timeoutSeconds:
        typeof call.arguments["timeoutSeconds"] === "number"
          ? call.arguments["timeoutSeconds"]
          : undefined,
    },
    signal,
  );
  return {
    status: result.ok ? "ok" : "error",
    content: capLinesAndBytes(result.content),
    summary: `message_session ${result.targetTitle ?? targetThreadId}`,
  };
}

export async function handleOperateSession(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  if (!ctx.operateSession) {
    return {
      status: "error",
      content: "Cross-session operations are not available in this runtime.",
      summary: "operate_session unavailable",
    };
  }
  const targetThreadId =
    typeof call.arguments["threadId"] === "string" ? call.arguments["threadId"].trim() : "";
  const actionRaw = call.arguments["action"];
  if (
    !targetThreadId ||
    (actionRaw !== "status" &&
      actionRaw !== "cancel" &&
      actionRaw !== "fork" &&
      actionRaw !== "sync_context" &&
      actionRaw !== "copy_tasks")
  ) {
    return {
      status: "error",
      content: "Missing or invalid arguments: threadId and action.",
      summary: "invalid_args",
    };
  }
  const directionRaw = call.arguments["direction"];
  const direction = directionRaw === "push" || directionRaw === "pull" ? directionRaw : undefined;
  const result = await ctx.operateSession({
    sourceThreadId: input.threadId,
    sourceBranchId: input.branchId,
    targetThreadId,
    action: actionRaw,
    label: typeof call.arguments["label"] === "string" ? call.arguments["label"] : undefined,
    direction,
  });
  return {
    status: result.ok ? "ok" : "error",
    content: capLinesAndBytes(result.content),
    summary: `operate_session ${actionRaw} ${result.targetTitle ?? targetThreadId}`,
  };
}

export async function handleSessionSearch(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  if (!ctx.searchSessions) {
    return {
      status: "error",
      content: "Session search is not wired for this runtime.",
      summary: "session_search_unavailable",
    };
  }
  const query = typeof call.arguments["query"] === "string" ? call.arguments["query"].trim() : "";
  if (!query) {
    return { status: "error", content: "Missing required argument: query.", summary: "invalid_args" };
  }
  const rawScope = String(call.arguments["scope"] ?? "workspace");
  const scope = rawScope === "thread" || rawScope === "all" ? rawScope : "workspace";
  const rawLimit = typeof call.arguments["limit"] === "number" ? Math.trunc(call.arguments["limit"]) : 8;
  const limit = Math.max(1, Math.min(20, rawLimit));
  const hits = await ctx.searchSessions({
    query,
    limit,
    threadId: scope === "thread" ? input.threadId : undefined,
    workingDirectory: scope === "all" ? undefined : input.workingDirectory,
  });
  if (hits.length === 0) {
    return {
      status: "ok",
      content: `No matching session turns found for "${query}".`,
      summary: "session_search 0 hits",
    };
  }
  const secretValues = ctx.getSecretValues?.() ?? [];
  const formatted = hits
    .map(
      (hit, idx) =>
        `[${idx + 1}] (${hit.kind} @ ${hit.createdAt.slice(0, 19)} | thread=${hit.threadId}) ${hit.snippet}`,
    )
    .join("\n");
  const scrubbed = scrubSecrets(formatted, { exactSecrets: secretValues }).text;
  const capped = scrubbed.length > 2_400 ? `${scrubbed.slice(0, 2_400)}\n... [truncated]` : scrubbed;
  return {
    status: "ok",
    content: capped,
    summary: `session_search ${hits.length} hit${hits.length === 1 ? "" : "s"}`,
  };
}

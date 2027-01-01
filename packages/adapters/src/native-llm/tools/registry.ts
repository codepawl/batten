import { AutoApprovalEngine } from "@batten/core";
import type { ExecutionMode } from "@batten/protocol";
import type {
  NativeToolHandler,
  NativeToolName,
  ToolExecutionContext,
  ToolExecutionResult,
} from "../types";
import { handleBash, handleBashKill, handleBashOutput } from "./bash-tools";
import {
  handleMcpCall,
  handleMemory,
  handleSkillManage,
  handleToolSearch,
} from "./extension-tools";
import { handleEdit, handleGlob, handleGrep, handleRead, handleWrite } from "./fs-tools";
import {
  handleLspDefinition,
  handleLspDiagnostics,
  handleLspReferences,
  handleLspSymbols,
} from "./lsp-tools";
import { handleRepoInventory, handleSpawnReader } from "./research-tools";
import {
  handleListSessions,
  handleMessageSession,
  handleOperateSession,
  handleReadSession,
  handleSessionSearch,
} from "./session-tools";
import {
  handleAskUser,
  handleConsultAdvisor,
  handleManageTask,
  handleReadWidgetGuide,
  handleSchedule,
  handleShowNativeWidget,
  handleShowWidget,
  handleUpdateTasks,
} from "./ui-workflow-tools";
import { handleBrowserCheck, handleWebFetch, handleWebSearch } from "./web-tools";

export const TOOL_HANDLERS: Record<NativeToolName, NativeToolHandler> = {
  ask_user: handleAskUser,
  bash: handleBash,
  bash_kill: handleBashKill,
  bash_output: handleBashOutput,
  browser_check: handleBrowserCheck,
  consult_advisor: handleConsultAdvisor,
  edit: handleEdit,
  glob: handleGlob,
  grep: handleGrep,
  list_sessions: handleListSessions,
  lsp_definition: handleLspDefinition,
  lsp_diagnostics: handleLspDiagnostics,
  lsp_references: handleLspReferences,
  lsp_symbols: handleLspSymbols,
  manage_task: handleManageTask,
  mcp_call: handleMcpCall,
  memory: handleMemory,
  message_session: handleMessageSession,
  operate_session: handleOperateSession,
  read: handleRead,
  read_session: handleReadSession,
  read_widget_guide: handleReadWidgetGuide,
  repo_inventory: handleRepoInventory,
  schedule: handleSchedule,
  session_search: handleSessionSearch,
  show_native_widget: handleShowNativeWidget,
  show_widget: handleShowWidget,
  skill_manage: handleSkillManage,
  spawn_reader: handleSpawnReader,
  tool_search: handleToolSearch,
  update_tasks: handleUpdateTasks,
  web_fetch: handleWebFetch,
  web_search: handleWebSearch,
  write: handleWrite,
};

export async function executeToolWithGate(
  ctx: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  const { call, input, onEvent, signal, commandText, resolvedPath } = ctx;
  const executionMode: ExecutionMode = input.mode ?? "auto";
  const mcpToolName =
    call.name === "mcp_call" && typeof call.arguments["tool"] === "string"
      ? call.arguments["tool"].trim()
      : undefined;
  const targetPaths = resolvedPath ? [resolvedPath] : [];

  const effectiveApprovalEngine =
    ctx.approvalEngine ?? (input.readOnly === true ? new AutoApprovalEngine() : null);

  if (effectiveApprovalEngine) {
    const targetThreadId =
      (call.name === "message_session" || call.name === "operate_session") &&
      typeof call.arguments["threadId"] === "string"
        ? call.arguments["threadId"].trim()
        : undefined;
    const crossAction =
      call.name === "operate_session" && typeof call.arguments["action"] === "string"
        ? call.arguments["action"].trim()
        : undefined;
    const resolvedSessionContext =
      targetThreadId && ctx.getSessionApprovalContext
        ? ctx.getSessionApprovalContext(input.threadId, targetThreadId)
        : undefined;
    const crossSessionContext =
      call.name === "message_session" || call.name === "operate_session"
        ? {
            action: crossAction,
            targetThreadId,
            targetWorkingDirectory: resolvedSessionContext?.targetWorkingDirectory,
            mentionedThreadIds: resolvedSessionContext?.mentionedThreadIds,
          }
        : undefined;
    const activeSandboxMode = ctx.getSandboxMode?.() ?? "off";
    const evaluated = await effectiveApprovalEngine.evaluate({
      threadId: input.threadId,
      branchId: input.branchId,
      toolName: call.name,
      mcpToolName,
      command: commandText,
      targetPaths,
      workingDirectory: input.workingDirectory,
      mode: executionMode,
      readOnly: input.readOnly,
      sandboxMode: activeSandboxMode,
      additionalDirectories: input.additionalDirectories,
      ...(crossSessionContext ? { crossSessionContext } : {}),
    });

    if (evaluated.outcome === "deny_and_continue") {
      return {
        status: "blocked",
        content: `Blocked by policy (${evaluated.rule ?? "guard"}): ${evaluated.reason}`,
        summary: evaluated.reason,
      };
    }

    if (evaluated.outcome === "ask_user") {
      const decision = await ctx.requestUserApproval(
        input,
        call.name,
        commandText,
        targetPaths,
        evaluated.reason,
        evaluated.rule,
        onEvent,
        signal,
      );
      if (decision.action === "deny_stop") {
        throw new Error(`Approval denied by user: ${evaluated.reason}`);
      }
      if (decision.action === "deny_and_continue") {
        return {
          status: "blocked",
          content: `Denied by user: ${decision.note ?? evaluated.reason}`,
          summary: decision.note ?? evaluated.reason,
        };
      }
    }
  }

  if (ctx.onBeforeToolHook) {
    const hookCheck = await ctx.onBeforeToolHook(
      input.workingDirectory,
      call.name,
      call.arguments,
    );
    if (!hookCheck.allowed) {
      return {
        status: "blocked",
        content: hookCheck.denyMessage ?? `Blocked by pre_tool hook for '${call.name}'.`,
        summary: `hook denied ${call.name}`,
      };
    }
  }

  const handler = Object.hasOwn(TOOL_HANDLERS, call.name)
    ? TOOL_HANDLERS[call.name as NativeToolName]
    : undefined;
  if (!handler) {
    return { status: "error", content: `Unknown tool: ${call.name}`, summary: "unknown_tool" };
  }
  return handler(ctx);
}

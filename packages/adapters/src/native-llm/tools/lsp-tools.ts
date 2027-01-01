import { existsSync } from "node:fs";
import type { ToolExecutionContext, ToolExecutionResult } from "../types";
import { capLinesAndBytes } from "../utils/context";
import { runFastPostEditDiagnostics } from "../utils/diagnostics";

export async function handleLspDiagnostics(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { input, rawPath, resolvedPath } = ctx;
  if (!rawPath) {
    if (!ctx.lspHub) {
      return { status: "error", content: "LSP hub is not available.", summary: "lsp_unavailable" };
    }
    const workspaceResult = await ctx.lspHub.getWorkspaceDiagnostics(input.workingDirectory);
    if (!workspaceResult.available) {
      return {
        status: "ok",
        content: "No active workspace LSP diagnostics (open or edit a file, or specify path).",
        summary: "lsp_diagnostics workspace (0)",
      };
    }
    return {
      status: "ok",
      content:
        workspaceResult.diagnostics.length > 0
          ? capLinesAndBytes(workspaceResult.formatted)
          : `No workspace diagnostics from ${workspaceResult.serverId}.`,
      summary: `lsp_diagnostics workspace (${workspaceResult.diagnostics.length})`,
    };
  }
  if (!resolvedPath || !existsSync(resolvedPath)) {
    return {
      status: "error",
      content: `File not found: ${rawPath}`,
      summary: "file_not_found",
    };
  }
  if (ctx.lspHub) {
    const result = await ctx.lspHub.getDiagnostics(input.workingDirectory, resolvedPath, {
      waitMs: 1500,
    });
    if (result.available) {
      return {
        status: "ok",
        content:
          result.diagnostics.length > 0
            ? capLinesAndBytes(result.formatted)
            : `No diagnostics from ${result.serverId}.`,
        summary: `lsp_diagnostics ${rawPath} (${result.diagnostics.length})`,
      };
    }
  }
  const fallback = await runFastPostEditDiagnostics(
    input.workingDirectory,
    resolvedPath,
    ctx.getEnv ? ctx.getEnv() : undefined,
  );
  return {
    status: "ok",
    content: fallback ?? "No diagnostics (no LSP server installed for this language).",
    summary: `lsp_diagnostics ${rawPath} (fallback)`,
  };
}

export async function handleLspDefinition(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input, rawPath, resolvedPath } = ctx;
  if (!rawPath || !resolvedPath || !existsSync(resolvedPath)) {
    return { status: "error", content: `File not found: ${rawPath}`, summary: "file_not_found" };
  }
  if (!ctx.lspHub) {
    return { status: "error", content: "LSP hub is not available.", summary: "lsp_unavailable" };
  }
  const line = typeof call.arguments["line"] === "number" ? call.arguments["line"] : 1;
  const character = typeof call.arguments["character"] === "number" ? call.arguments["character"] : 1;
  const result = await ctx.lspHub.getDefinition(input.workingDirectory, resolvedPath, line, character);
  if (!result.available) {
    return {
      status: "error",
      content: `No language server installed for ${rawPath}.`,
      summary: "lsp_unavailable",
    };
  }
  return {
    status: "ok",
    content: capLinesAndBytes(result.formatted),
    summary: `lsp_definition ${rawPath} (${result.locations.length})`,
  };
}

export async function handleLspReferences(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input, rawPath, resolvedPath } = ctx;
  if (!rawPath || !resolvedPath || !existsSync(resolvedPath)) {
    return { status: "error", content: `File not found: ${rawPath}`, summary: "file_not_found" };
  }
  if (!ctx.lspHub) {
    return { status: "error", content: "LSP hub is not available.", summary: "lsp_unavailable" };
  }
  const line = typeof call.arguments["line"] === "number" ? call.arguments["line"] : 1;
  const character = typeof call.arguments["character"] === "number" ? call.arguments["character"] : 1;
  const includeDeclaration = call.arguments["includeDeclaration"] !== false;
  const limit =
    typeof call.arguments["limit"] === "number" && call.arguments["limit"] > 0
      ? Math.min(200, Math.trunc(call.arguments["limit"]))
      : 40;
  const result = await ctx.lspHub.getReferences(
    input.workingDirectory,
    resolvedPath,
    line,
    character,
    includeDeclaration,
    limit,
  );
  if (!result.available) {
    return {
      status: "error",
      content: `No language server installed for ${rawPath}.`,
      summary: "lsp_unavailable",
    };
  }
  return {
    status: "ok",
    content: capLinesAndBytes(result.formatted),
    summary: `lsp_references ${rawPath} (${result.locations.length})`,
  };
}

export async function handleLspSymbols(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  if (!ctx.lspHub) {
    return { status: "error", content: "LSP hub is not available.", summary: "lsp_unavailable" };
  }
  const filePathArg =
    typeof call.arguments["path"] === "string" ? call.arguments["path"].trim() : "";
  const queryArg =
    typeof call.arguments["query"] === "string" ? call.arguments["query"].trim() : "";
  const limit =
    typeof call.arguments["limit"] === "number" && call.arguments["limit"] > 0
      ? Math.min(200, Math.trunc(call.arguments["limit"]))
      : 60;
  const result = await ctx.lspHub.getSymbols(input.workingDirectory, {
    filePath: filePathArg || undefined,
    query: queryArg || undefined,
    limit,
  });
  if (!result.available) {
    return {
      status: "error",
      content: "No matching language server installed.",
      summary: "lsp_unavailable",
    };
  }
  return {
    status: "ok",
    content: capLinesAndBytes(result.formatted),
    summary: `lsp_symbols (${result.symbols.length})`,
  };
}

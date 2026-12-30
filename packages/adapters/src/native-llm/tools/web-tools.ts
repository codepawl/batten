import { executeWebFetch, executeWebSearch, runBrowserCheck } from "@batten/core";
import type { ToolExecutionContext, ToolExecutionResult } from "../types";
import { capLinesAndBytes } from "../utils/context";

export async function handleBrowserCheck(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call } = ctx;
  const targetUrl = typeof call.arguments["url"] === "string" ? call.arguments["url"].trim() : "";
  if (!targetUrl) {
    return { status: "error", content: "Missing required argument: url", summary: "invalid_args" };
  }
  const mobileCheck =
    typeof call.arguments["mobileCheck"] === "boolean" ? call.arguments["mobileCheck"] : true;
  const width = typeof call.arguments["width"] === "number" ? call.arguments["width"] : undefined;
  const height = typeof call.arguments["height"] === "number" ? call.arguments["height"] : undefined;
  const timeoutMs =
    typeof call.arguments["timeoutMs"] === "number" ? call.arguments["timeoutMs"] : undefined;
  const checkResult = await runBrowserCheck({
    url: targetUrl,
    mobileCheck,
    width,
    height,
    timeoutMs,
    includeScreenshotBase64: false,
  });
  const payload = {
    ok: checkResult.ok,
    url: checkResult.url,
    title: checkResult.title,
    consoleErrors: checkResult.consoleErrors,
    pageErrors: checkResult.pageErrors,
    desktopOverflowPx: checkResult.desktopOverflowPx,
    mobileOverflowPx: checkResult.mobileOverflowPx,
    ...(checkResult.error ? { error: checkResult.error } : {}),
  };
  return {
    status: checkResult.ok ? "ok" : "error",
    content: JSON.stringify(payload, null, 2),
    summary: checkResult.ok
      ? `browser_check ok (${checkResult.desktopOverflowPx}px/${checkResult.mobileOverflowPx ?? "-"}px)`
      : `browser_check failed`,
  };
}

export async function handleWebSearch(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call } = ctx;
  const query = typeof call.arguments["query"] === "string" ? call.arguments["query"].trim() : "";
  if (!query) {
    return { status: "error", content: "Missing search query", summary: "invalid_args" };
  }
  const maxResults =
    typeof call.arguments["maxResults"] === "number" ? call.arguments["maxResults"] : undefined;
  const allowedDomains = Array.isArray(call.arguments["allowedDomains"])
    ? call.arguments["allowedDomains"].filter((entry): entry is string => typeof entry === "string")
    : undefined;
  const blockedDomains = Array.isArray(call.arguments["blockedDomains"])
    ? call.arguments["blockedDomains"].filter((entry): entry is string => typeof entry === "string")
    : undefined;
  const searchConfig = ctx.getWebSearchConfig?.() ?? { provider: "auto" as const, searxngUrl: null };
  const outcome = await executeWebSearch(
    { query, maxResults, allowedDomains, blockedDomains },
    {
      provider: searchConfig.provider,
      searxngUrl: searchConfig.searxngUrl,
      env: ctx.getEnv ? ctx.getEnv() : process.env,
      fetchImpl: ctx.getWebFetchImpl?.() ?? ctx.fetchImpl,
    },
  );
  return {
    status: outcome.ok ? "ok" : "error",
    content: capLinesAndBytes(outcome.content),
    summary: outcome.ok
      ? `web_search ${outcome.provider} (${outcome.results.length}${outcome.cached ? ", cached" : ""})`
      : `web_search failed (${outcome.provider})`,
    sources:
      outcome.ok && outcome.results.length > 0
        ? outcome.results.map((entry) => ({ title: entry.title, url: entry.url }))
        : undefined,
    suggestedCapabilities: outcome.suggestedCapabilities,
  };
}

export async function handleWebFetch(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call } = ctx;
  const url = typeof call.arguments["url"] === "string" ? call.arguments["url"].trim() : "";
  if (!url) {
    return { status: "error", content: "Missing url", summary: "invalid_args" };
  }
  const offset = typeof call.arguments["offset"] === "number" ? call.arguments["offset"] : undefined;
  const maxChars = typeof call.arguments["maxChars"] === "number" ? call.arguments["maxChars"] : undefined;
  const outcome = await executeWebFetch(
    { url, offset, maxChars },
    {
      fetchImpl: ctx.getWebFetchImpl?.() ?? ctx.fetchImpl,
      renderSpaHtml: ctx.renderSpaHtml,
    },
  );
  return {
    status: outcome.ok ? "ok" : "error",
    content: outcome.content,
    summary: outcome.ok
      ? outcome.redirectedTo
        ? `web_fetch redirect`
        : `web_fetch ${outcome.status ?? 200}${outcome.renderedSpa ? " (spa)" : ""}${outcome.cached ? " (cached)" : ""}`
      : `web_fetch failed`,
    suggestedCapabilities: outcome.suggestedCapabilities,
  };
}

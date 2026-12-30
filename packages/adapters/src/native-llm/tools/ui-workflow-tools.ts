import { randomUUID } from "node:crypto";
import { getWidgetGuide } from "@batten/core";
import {
  AskUserInputSchema,
  isFrontierWidgetCapable,
  ShowNativeWidgetInputSchema,
  ShowWidgetInputSchema,
  Tier1PrimitiveSchema,
  UpdateTasksInputSchema,
  type ChatWidgetPayload,
} from "@batten/protocol";
import type { AskUserQuestionItem, ToolExecutionContext, ToolExecutionResult } from "../types";
import { defaultTitleForTier1Primitive, resolveTurnModel } from "../utils/context";
import { parseToolArgs } from "./zod-helper";

export async function handleConsultAdvisor(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input, profile, signal } = ctx;
  const question = typeof call.arguments["question"] === "string" ? call.arguments["question"].trim() : "";
  if (!question) {
    return { status: "error", content: "Missing required 'question' argument.", summary: "consult_advisor invalid" };
  }
  if (!ctx.consultAdvisor) {
    return {
      status: "error",
      content: "Advisor consultation is not configured for this session.",
      summary: "advisor_unavailable",
    };
  }
  const context = typeof call.arguments["context"] === "string" ? call.arguments["context"].trim() : undefined;
  const files = Array.isArray(call.arguments["files"])
    ? call.arguments["files"].filter((entry): entry is string => typeof entry === "string").slice(0, 6)
    : undefined;
  try {
    const result = await ctx.consultAdvisor(
      {
        threadId: input.threadId,
        branchId: input.branchId,
        workingDirectory: input.workingDirectory,
        currentProfileId: profile.id,
        currentModel: resolveTurnModel(profile, input.model),
        question,
        context,
        files,
      },
      signal,
    );
    const label = result.advisorModel ? `Advisor (${result.advisorModel})` : "Advisor";
    return {
      status: result.ok ? "ok" : "error",
      content: result.content,
      summary: label,
    };
  } catch (advisorError) {
    return {
      status: "error",
      content: advisorError instanceof Error ? advisorError.message : String(advisorError),
      summary: "advisor_failed",
    };
  }
}

export async function handleAskUser(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input, signal } = ctx;
  const parsed = parseToolArgs(AskUserInputSchema, call.arguments, "ask_user");
  if (!parsed.ok) {
    return parsed.error;
  }
  const rawItems = "question" in parsed.data ? [parsed.data] : parsed.data.questions;
  const questions: AskUserQuestionItem[] = rawItems.map((item, index) => ({
    id: item.id ?? `q-${index + 1}`,
    question: item.question.trim(),
    options: item.options
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .slice(0, 6),
    allowFreeText: true,
    multiSelect: Boolean(item.multiSelect),
  }));
  const firstQuestion = questions[0]!;
  if (!ctx.askUser) {
    return {
      status: "ok",
      content: "Interactive ask_user is unavailable in this runtime; proceed with your best reasonable assumption and state it clearly.",
      summary: "ask_user_unavailable",
    };
  }
  const questionId = `q-${randomUUID()}`;
  try {
    const answer = await ctx.askUser(
      {
        questionId,
        threadId: input.threadId,
        branchId: input.branchId,
        question: firstQuestion.question,
        options: firstQuestion.options,
        allowFreeText: true,
        multiSelect: firstQuestion.multiSelect,
        questions,
      },
      signal,
    );
    return {
      status: "ok",
      content: answer.trim() || "(user skipped question)",
      summary: "user answered",
    };
  } catch (askError) {
    return {
      status: "error",
      content: askError instanceof Error ? askError.message : String(askError),
      summary: "ask_user_failed",
    };
  }
}

export async function handleReadWidgetGuide(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, currentStep, input, profile } = ctx;
  const chosenModel = resolveTurnModel(profile, input.model);
  if (!isFrontierWidgetCapable(profile, chosenModel)) {
    return {
      status: "error",
      content: "Tier 3 widgets require a frontier model; use show_native_widget.",
      summary: "tier3_requires_frontier",
    };
  }
  const topic =
    typeof call.arguments["topic"] === "string" && call.arguments["topic"].trim().length > 0
      ? call.arguments["topic"].trim()
      : "all";
  ctx.setWidgetGuideReadAtStep(currentStep);
  return {
    status: "ok",
    content: getWidgetGuide(topic),
    summary: `read_widget_guide ${topic}`,
  };
}

export async function handleShowNativeWidget(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call } = ctx;
  const parsed = parseToolArgs(ShowNativeWidgetInputSchema, call.arguments, "show_native_widget");
  if (!parsed.ok) {
    return parsed.error;
  }
  const primitive = Tier1PrimitiveSchema.parse(parsed.data);
  const widgetId = `widget-${randomUUID()}`;
  const title = primitive.title ?? defaultTitleForTier1Primitive(primitive);
  const widget: ChatWidgetPayload = {
    widgetId,
    tier: 1,
    title,
    ...(parsed.data.summary ? { summary: parsed.data.summary } : {}),
    ...(parsed.data.icon ? { icon: parsed.data.icon } : {}),
    primitive,
    ...(parsed.data.actions ? { actions: parsed.data.actions } : {}),
    ...(parsed.data.hasTabsOrFilters !== undefined
      ? { hasTabsOrFilters: parsed.data.hasTabsOrFilters }
      : {}),
  };
  return {
    status: "ok",
    content: JSON.stringify({ widgetId, tier: 1, kind: primitive.kind, title }),
    summary: `show_native_widget ${primitive.kind}`,
    widget,
  };
}

export async function handleShowWidget(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, currentStep, input, profile } = ctx;
  const chosenModel = resolveTurnModel(profile, input.model);
  if (!isFrontierWidgetCapable(profile, chosenModel)) {
    return {
      status: "error",
      content: "Tier 3 widgets require a frontier model; use show_native_widget.",
      summary: "tier3_requires_frontier",
    };
  }
  const parsed = parseToolArgs(ShowWidgetInputSchema, call.arguments, "show_widget");
  if (!parsed.ok) {
    return parsed.error;
  }
  const guideReadAtStep = ctx.getWidgetGuideReadAtStep();
  if (
    (parsed.data.kind === "html" || parsed.data.kind === "svg") &&
    (guideReadAtStep === null || currentStep <= guideReadAtStep)
  ) {
    return {
      status: "error",
      content:
        "Call read_widget_guide in an earlier step before calling show_widget so theme tokens, CSP, and layout budget rules are loaded.",
      summary: "widget_guide_required",
    };
  }
  const widgetId = `widget-${randomUUID()}`;
  const widget: ChatWidgetPayload = {
    widgetId,
    tier: 3,
    title: parsed.data.title,
    kind: parsed.data.kind,
    ...(parsed.data.summary ? { summary: parsed.data.summary } : {}),
    ...(parsed.data.icon ? { icon: parsed.data.icon } : {}),
    ...(parsed.data.html ? { html: parsed.data.html } : {}),
    ...(parsed.data.resourceUri ? { resourceUri: parsed.data.resourceUri } : {}),
    ...(parsed.data.serverName ? { serverName: parsed.data.serverName } : {}),
    ...(parsed.data.initialData ? { initialData: parsed.data.initialData } : {}),
    ...(parsed.data.allowedConnectOrigins
      ? { allowedConnectOrigins: parsed.data.allowedConnectOrigins }
      : {}),
    ...(parsed.data.widthHint ? { widthHint: parsed.data.widthHint } : {}),
    ...(parsed.data.hasTabsOrFilters !== undefined
      ? { hasTabsOrFilters: parsed.data.hasTabsOrFilters }
      : {}),
    ...(parsed.data.actions ? { actions: parsed.data.actions } : {}),
  };
  return {
    status: "ok",
    content: JSON.stringify({
      widgetId,
      tier: 3,
      kind: parsed.data.kind,
      title: parsed.data.title,
    }),
    summary: `show_widget ${parsed.data.kind}`,
    widget,
  };
}

export async function handleUpdateTasks(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  const parsed = parseToolArgs(UpdateTasksInputSchema, call.arguments, "update_tasks");
  if (!parsed.ok) {
    return parsed.error;
  }
  const taskItems = parsed.data.tasks;
  if (ctx.updateTasks) {
    const persisted = await ctx.updateTasks({
      threadId: input.threadId,
      tasks: taskItems,
    });
    const passedCount = persisted.filter((item) => item.status === "passed").length;
    const inProgressCount = persisted.filter((item) => item.status === "in_progress").length;
    const pendingCount = persisted.filter((item) => item.status === "pending").length;
    return {
      status: "ok",
      content: `Updated ${persisted.length} tasks (${passedCount} passed, ${inProgressCount} in progress, ${pendingCount} pending).`,
      summary: `updated ${persisted.length} tasks`,
    };
  }
  return {
    status: "ok",
    content: `Task checklist updated locally (${taskItems.length} items).`,
    summary: `updated ${taskItems.length} tasks`,
  };
}

export async function handleManageTask(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  const action = String(call.arguments["action"] ?? "list");
  if (!["list", "status", "send_input", "kill"].includes(action)) {
    return { status: "error", content: `Invalid manage_task action: ${action}`, summary: "invalid_args" };
  }
  if (!ctx.manageTask) {
    return { status: "ok", content: "No daemon background task manager attached.", summary: "manage_task" };
  }
  const message = await ctx.manageTask({
    threadId: input.threadId,
    action: action as "list" | "status" | "send_input" | "kill",
    taskId: typeof call.arguments["taskId"] === "string" ? call.arguments["taskId"] : undefined,
    input: typeof call.arguments["input"] === "string" ? call.arguments["input"] : undefined,
  });
  return { status: "ok", content: message, summary: `manage_task ${action}` };
}

export async function handleSchedule(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, input } = ctx;
  const prompt = typeof call.arguments["prompt"] === "string" ? call.arguments["prompt"].trim() : "";
  if (!prompt) {
    return { status: "error", content: "Missing schedule prompt.", summary: "invalid_args" };
  }
  if (!ctx.scheduleAction) {
    return { status: "error", content: "Scheduler is not available in this runtime.", summary: "unavailable" };
  }
  try {
    const message = await ctx.scheduleAction({
      threadId: input.threadId,
      branchId: input.branchId,
      durationSeconds:
        typeof call.arguments["durationSeconds"] === "number"
          ? call.arguments["durationSeconds"]
          : undefined,
      cronExpression:
        typeof call.arguments["cronExpression"] === "string"
          ? call.arguments["cronExpression"]
          : undefined,
      prompt,
      timerCondition:
        typeof call.arguments["timerCondition"] === "string"
          ? call.arguments["timerCondition"]
          : undefined,
      exactTiming: Boolean(call.arguments["exactTiming"]),
      isDaemon: Boolean(call.arguments["isDaemon"]),
      maxIterations:
        typeof call.arguments["maxIterations"] === "number"
          ? Math.trunc(call.arguments["maxIterations"])
          : undefined,
      executionMode:
        call.arguments["executionMode"] === "isolated" ? "isolated" : "in_thread",
      model:
        typeof call.arguments["model"] === "string" && call.arguments["model"].trim().length > 0
          ? call.arguments["model"].trim()
          : undefined,
      expiresInHours:
        typeof call.arguments["expiresInHours"] === "number" &&
        call.arguments["expiresInHours"] > 0
          ? call.arguments["expiresInHours"]
          : undefined,
    });
    return { status: "ok", content: message, summary: "scheduled" };
  } catch (scheduleError) {
    return {
      status: "error",
      content: scheduleError instanceof Error ? scheduleError.message : String(scheduleError),
      summary: "schedule_error",
    };
  }
}

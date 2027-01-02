import { existsSync } from "node:fs";
import {
  AlwaysAllowRuleNotFoundError,
  findCuratedJudgeModel,
  formatAlwaysAllowRuleLabel,
  GUARD_RULE_CATALOG,
} from "@batten/core";
import { AppSettingsSchema, type ApprovalDecision } from "@batten/protocol";
import { classifyWithApiJudge } from "../../judge-runner";
import { saveAppSettings } from "../helpers/settings-store";
import { parseJsonBody, parseOptionalJsonBody } from "../http-utils";
import {
  AddAlwaysAllowBodySchema,
  DeleteAlwaysAllowBodySchema,
  GuardCheckBodySchema,
  JudgeModelIdBodySchema,
  JudgeTestBodySchema,
  ResolveApprovalBodySchema,
  UpdateAlwaysAllowBodySchema,
} from "../schemas";
import type { DaemonContext, RouteRequestContext } from "../types";

interface SandboxStatusPayload {
  backend: string;
  kernelEnforced: boolean;
  supportsNetworkOff: boolean;
}

const SANDBOX_STATUS_CACHE_TTL_MS = 30_000;
const SANDBOX_PROBE_TIMEOUT_MS = 3_000;
let cachedSandboxStatus: {
  guardPath: string;
  expiresAt: number;
  value: SandboxStatusPayload;
} | null = null;

async function probeSandboxStatusAsync(guardPath: string): Promise<SandboxStatusPayload | null> {
  const now = Date.now();
  if (
    cachedSandboxStatus &&
    cachedSandboxStatus.guardPath === guardPath &&
    cachedSandboxStatus.expiresAt > now
  ) {
    return cachedSandboxStatus.value;
  }
  try {
    const proc = Bun.spawn([guardPath, "sandbox-status"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<number>((resolveTimeout) => {
      timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // Best-effort kill on probe timeout.
        }
        resolveTimeout(-1);
      }, SANDBOX_PROBE_TIMEOUT_MS);
    });
    const [exitCode, stdoutText] = await Promise.all([
      Promise.race([proc.exited, timeoutPromise]),
      new Response(proc.stdout).text().catch(() => ""),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    if (exitCode !== 0 || !stdoutText.trim()) {
      return null;
    }
    const parsedProbe = JSON.parse(stdoutText) as {
      backend?: string;
      kernelEnforced?: boolean;
      supportsNetworkOff?: boolean;
    };
    if (!parsedProbe.backend) {
      return null;
    }
    const value: SandboxStatusPayload = {
      backend: parsedProbe.backend,
      kernelEnforced: Boolean(parsedProbe.kernelEnforced),
      supportsNetworkOff: Boolean(parsedProbe.supportsNetworkOff),
    };
    cachedSandboxStatus = {
      guardPath,
      expiresAt: Date.now() + SANDBOX_STATUS_CACHE_TTL_MS,
      value,
    };
    return value;
  } catch {
    return null;
  }
}

export async function handlePermissionsJudgeRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { config, state, services, ops } = ctx;
  const { request, pathname, reply } = req;

  if (pathname === "/api/permissions/rules" && request.method === "GET") {
    const alwaysAllowRules = services.approvalEngine.listAlwaysAllowRules().map((ruleKey) => ({
      key: ruleKey,
      label: formatAlwaysAllowRuleLabel(ruleKey),
    }));
    const effectiveGuardPath = ops.resolveEffectiveGuardBinaryPath();
    let sandboxStatus = {
      backend: process.platform === "win32" ? "windows-job-guarded" : "env-only",
      kernelEnforced: false,
      supportsNetworkOff: false,
    };
    if (effectiveGuardPath && existsSync(effectiveGuardPath)) {
      const probed = await probeSandboxStatusAsync(effectiveGuardPath);
      if (probed) {
        sandboxStatus = probed;
      }
    }
    return reply({
      guardRules: GUARD_RULE_CATALOG,
      alwaysAllowRules,
      disabledGuardRules: state.currentSettings.disabledGuardRules,
      sandboxStatus,
    });
  }

  if (pathname === "/api/permissions/always-allow" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, AddAlwaysAllowBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    try {
      const normalizedKey = services.approvalEngine.addAlwaysAllowRule(bodyResult.data.key);
      const alwaysAllowRules = services.approvalEngine.listAlwaysAllowRules().map((ruleKey) => ({
        key: ruleKey,
        label: formatAlwaysAllowRuleLabel(ruleKey),
      }));
      return reply({ ok: true, key: normalizedKey, alwaysAllowRules }, 201);
    } catch (ruleError) {
      return reply(
        { error: ruleError instanceof Error ? ruleError.message : String(ruleError) },
        400,
      );
    }
  }

  if (pathname === "/api/permissions/always-allow" && request.method === "PATCH") {
    const bodyResult = await parseJsonBody(request, UpdateAlwaysAllowBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    try {
      const normalizedKey = services.approvalEngine.updateAlwaysAllowRule(
        bodyResult.data.oldKey,
        bodyResult.data.newKey,
      );
      const alwaysAllowRules = services.approvalEngine.listAlwaysAllowRules().map((ruleKey) => ({
        key: ruleKey,
        label: formatAlwaysAllowRuleLabel(ruleKey),
      }));
      return reply({ ok: true, key: normalizedKey, alwaysAllowRules });
    } catch (ruleError) {
      if (ruleError instanceof AlwaysAllowRuleNotFoundError) {
        return reply({ error: ruleError.message }, 404);
      }
      return reply(
        { error: ruleError instanceof Error ? ruleError.message : String(ruleError) },
        400,
      );
    }
  }

  if (pathname === "/api/permissions/always-allow" && request.method === "DELETE") {
    const bodyResult = await parseOptionalJsonBody(request, DeleteAlwaysAllowBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const key = bodyResult.data.key?.trim() || undefined;
    const serializeRules = () =>
      services.approvalEngine.listAlwaysAllowRules().map((ruleKey) => ({
        key: ruleKey,
        label: formatAlwaysAllowRuleLabel(ruleKey),
      }));
    if (key) {
      const removed = services.approvalEngine.revokeAlwaysAllowRule(key);
      return reply({ ok: true, removed, alwaysAllowRules: serializeRules() });
    }
    const clearedCount = services.approvalEngine.clearAlwaysAllowRules();
    return reply({ ok: true, clearedCount, alwaysAllowRules: serializeRules() });
  }

  if (pathname === "/api/permissions/judge" && request.method === "GET") {
    return reply(ops.buildJudgeStatusReport());
  }

  if (pathname === "/api/permissions/judge/cache" && request.method === "DELETE") {
    const cleared = services.judgeVerdictCache.clear();
    return reply({ ok: true, cleared, status: ops.buildJudgeStatusReport() });
  }

  if (pathname === "/api/permissions/judge/download" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, JudgeModelIdBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    if (!findCuratedJudgeModel(bodyResult.data.modelId)) {
      return reply({ error: "invalid_judge_model" }, 400);
    }
    try {
      services.judgeManager.startDownload(bodyResult.data.modelId);
      return reply(ops.buildJudgeStatusReport());
    } catch (downloadError) {
      return reply(
        { error: downloadError instanceof Error ? downloadError.message : String(downloadError) },
        400,
      );
    }
  }

  if (pathname === "/api/permissions/judge/cancel" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, JudgeModelIdBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const cancelled = services.judgeManager.cancelDownload(bodyResult.data.modelId);
    return reply({ ok: true, cancelled, status: ops.buildJudgeStatusReport() });
  }

  if (pathname === "/api/permissions/judge/test" && request.method === "POST") {
    const bodyResult = await parseOptionalJsonBody(request, JudgeTestBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const commandText = bodyResult.data.command;
    try {
      const probeCommand =
        commandText && commandText.trim().length > 0
          ? commandText.trim()
          : "bun run scripts/check.ts";
      const resolved = ops.resolveEffectiveJudgeBackend();
      if (resolved.resolvedBackend === "api" && resolved.apiTarget) {
        const apiResult = await classifyWithApiJudge({
          target: resolved.apiTarget,
          input: {
            toolName: "bash",
            command: probeCommand,
            workingDirectory: process.cwd(),
            targetPaths: [],
          },
          strictness: state.currentSettings.autoApprovalStrictness,
          env: resolved.effectiveEnv,
        });
        return reply({
          ok: true,
          backend: "api",
          modelId: apiResult.modelId,
          modelLabel: resolved.resolvedModelLabel,
          command: probeCommand,
          verdict: apiResult.outcome,
          reason: apiResult.reason,
          latencyMs: apiResult.latencyMs,
          inputTokens: apiResult.inputTokens ?? 0,
          outputTokens: apiResult.outputTokens ?? 0,
        });
      }
      if (resolved.resolvedBackend === "local") {
        const localResult = await services.judgeManager.testActiveJudge(probeCommand);
        return reply({
          ...localResult,
          backend: "local",
          modelLabel: resolved.resolvedModelLabel,
        });
      }
      return reply(
        {
          ok: false,
          error:
            state.currentSettings.autoJudgeBackend === "local"
              ? "Select a downloaded local safety judge model first."
              : "No ready API or local safety judge model found.",
        },
        400,
      );
    } catch (testError) {
      return reply(
        { ok: false, error: testError instanceof Error ? testError.message : String(testError) },
        400,
      );
    }
  }

  const deleteJudgeModelMatch = /^\/api\/permissions\/judge\/([^/]+)$/.exec(pathname);
  if (deleteJudgeModelMatch && request.method === "DELETE") {
    const modelId = decodeURIComponent(deleteJudgeModelMatch[1] ?? "");
    if (!findCuratedJudgeModel(modelId)) {
      return reply({ error: "invalid_judge_model" }, 400);
    }
    const deleted = services.judgeManager.deleteModel(modelId);
    if (state.currentSettings.autoJudgeModelId === modelId) {
      services.judgeVerdictCache.clear();
      state.currentSettings = AppSettingsSchema.parse({
        ...state.currentSettings,
        autoJudgeModelId: null,
        autoJudgeEnabled:
          state.currentSettings.autoJudgeBackend === "local"
            ? false
            : state.currentSettings.autoJudgeEnabled,
      });
      saveAppSettings(config.settingsPath, state.currentSettings);
      ops.broadcast({ type: "settings_updated", settings: state.currentSettings });
    }
    return reply({
      ok: true,
      deleted,
      status: ops.buildJudgeStatusReport(),
      settings: state.currentSettings,
    });
  }

  if (pathname === "/api/guard/check" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, GuardCheckBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    try {
      const checkResult = await services.guardClient.check(bodyResult.data);
      return reply(checkResult);
    } catch (guardError) {
      return reply(
        { error: guardError instanceof Error ? guardError.message : String(guardError) },
        500,
      );
    }
  }

  if (pathname === "/api/approvals" && request.method === "GET") {
    const approvals = Array.from(state.pendingApprovals.values()).map((entry) => entry.request);
    return reply({ approvals });
  }

  const resolveApprovalMatch = /^\/api\/approvals\/([^/]+)\/resolve$/.exec(pathname);
  if (resolveApprovalMatch && request.method === "POST") {
    const approvalId = decodeURIComponent(resolveApprovalMatch[1] ?? "");
    const entry = state.pendingApprovals.get(approvalId);
    if (!entry) {
      return reply({ error: "approval_not_found" }, 404);
    }
    const bodyResult = await parseJsonBody(request, ResolveApprovalBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    state.pendingApprovals.delete(approvalId);
    const decision: ApprovalDecision = {
      approvalId,
      action: bodyResult.data.action,
      note: bodyResult.data.note,
      decidedBy: "user",
      decidedAt: new Date().toISOString(),
    };
    try {
      await entry.instance.resolveApproval(decision);
    } catch (resolveError) {
      return reply(
        { error: resolveError instanceof Error ? resolveError.message : String(resolveError) },
        409,
      );
    }
    return reply({ ok: true, decision });
  }

  return undefined;
}

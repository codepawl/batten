import { resolve } from "node:path";
import { getSortedCoreTools } from "@batten/adapters";
import {
  checkMcpDrift,
  deleteUserProviderProfile,
  discoverOpenAiModels,
  findCuratedJudgeModel,
  getWebSearchConfiguredKeys,
  inspectProjectHooks,
  inspectProviderStatus,
  measureContextBudget,
  resolveActiveWebSearchProvider,
  saveSecretEnvKey,
  saveUserProviderProfile,
  setProjectHooksTrust,
  summarizeApprovalAndJudgeTelemetry,
  type TraceKind,
} from "@batten/core";
import {
  AppSettingsSchema,
  formatProviderDisplayName,
  RuntimeProfileSchema,
} from "@batten/protocol";
import { saveAppSettings } from "../helpers/settings-store";
import { parseJsonBody, VALID_TRACE_KINDS } from "../http-utils";
import {
  DesktopBridgeBodySchema,
  PatchSettingsBodySchema,
  ProjectHooksTrustBodySchema,
  ProviderSecretBodySchema,
} from "../schemas";
import type { DaemonContext, RouteRequestContext } from "../types";

export async function handleSettingsProvidersRoutes(
  ctx: DaemonContext,
  req: RouteRequestContext,
): Promise<Response | undefined> {
  const { config, state, services, ops } = ctx;
  const { request, requestUrl, pathname, reply } = req;

  if (pathname === "/api/projects/hooks" && request.method === "GET") {
    const cwdParam = requestUrl.searchParams.get("cwd")?.trim() ?? "";
    if (!cwdParam) {
      return reply({ error: "missing_cwd" }, 400);
    }
    const status = inspectProjectHooks(resolve(cwdParam), { dataDirectory: config.dataDirectory });
    return reply(status);
  }

  if (pathname === "/api/projects/hooks/trust" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, ProjectHooksTrustBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    const status = setProjectHooksTrust(
      resolve(bodyResult.data.cwd),
      bodyResult.data.trusted,
      { dataDirectory: config.dataDirectory },
    );
    return reply(status);
  }

  if (pathname === "/api/debug/metrics" && request.method === "GET") {
    return reply({
      ok: true,
      uptimeMs: Math.max(0, Date.now() - config.startedAtMs),
      guard: services.guardClient.getMetrics(),
      traces: services.traceBus.getStats(),
      activeInstances: state.activeInstances.size,
      hibernatedSessions: state.hibernatedSessionIds.size,
      activeTurns: state.activeTurns.size,
      pendingApprovals: state.pendingApprovals.size,
    });
  }

  if (pathname === "/api/debug/traces" && request.method === "GET") {
    const rawKind = requestUrl.searchParams.get("kind");
    const kind =
      rawKind && VALID_TRACE_KINDS.has(rawKind as TraceKind)
        ? (rawKind as TraceKind)
        : undefined;
    const threadId = requestUrl.searchParams.get("threadId") ?? undefined;
    const branchId = requestUrl.searchParams.get("branchId") ?? undefined;
    const rawLimit = requestUrl.searchParams.get("limit");
    const parsedLimit = rawLimit ? Number(rawLimit) : undefined;
    const limit =
      parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.trunc(parsedLimit)
        : undefined;
    const traces = services.traceBus.query({ kind, threadId, branchId, limit });
    const summary = summarizeApprovalAndJudgeTelemetry(
      services.traceBus.query({ threadId, branchId, limit: 2000 }),
    );
    return reply({ traces, summary });
  }

  if (pathname === "/api/settings" && request.method === "GET") {
    return reply({ settings: state.currentSettings });
  }

  if (pathname === "/api/desktop/bridge" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, DesktopBridgeBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    if (!bodyResult.data.url.startsWith("http://127.0.0.1:")) {
      return reply({ error: "Bridge URL must be loopback http://127.0.0.1:<port>" }, 400);
    }
    state.desktopBridge = {
      url: bodyResult.data.url.replace(/\/+$/, ""),
      secret: bodyResult.data.secret,
    };
    return reply({ ok: true, connected: true });
  }

  if (pathname === "/api/desktop/bridge" && request.method === "DELETE") {
    state.desktopBridge = null;
    return reply({ ok: true, connected: false });
  }

  if (pathname === "/api/web-search/status" && request.method === "GET") {
    const effectiveEnv = ops.resolveEffectiveEnv();
    const configuredKeys = getWebSearchConfiguredKeys(effectiveEnv);
    const resolvedProvider = resolveActiveWebSearchProvider({
      provider: state.currentSettings.webSearchProvider,
      searxngUrl: state.currentSettings.searxngUrl,
      env: effectiveEnv,
    });
    return reply({
      provider: state.currentSettings.webSearchProvider,
      searxngUrl: state.currentSettings.searxngUrl,
      resolvedProvider,
      configuredKeys,
      desktopBridgeConnected: Boolean(state.desktopBridge),
    });
  }

  if (pathname === "/api/settings" && request.method === "PATCH") {
    const bodyResult = await parseJsonBody(request, PatchSettingsBodySchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    if (
      bodyResult.data.autoJudgeModelId !== undefined &&
      bodyResult.data.autoJudgeModelId !== null &&
      !findCuratedJudgeModel(bodyResult.data.autoJudgeModelId)
    ) {
      return reply({ error: "invalid_judge_model" }, 400);
    }
    const previousRemoteAccess = state.currentSettings.remoteAccessEnabled;
    const previousJudgeCacheDeps = {
      strictness: state.currentSettings.autoApprovalStrictness,
      backend: state.currentSettings.autoJudgeBackend,
      apiModel: state.currentSettings.autoJudgeApiModel,
      modelId: state.currentSettings.autoJudgeModelId,
    };
    state.currentSettings = AppSettingsSchema.parse({
      ...state.currentSettings,
      ...bodyResult.data,
    });
    if (
      bodyResult.data.remoteAccessEnabled !== undefined &&
      state.currentSettings.remoteAccessEnabled !== previousRemoteAccess &&
      !config.lanForcedByCli
    ) {
      const result = ops.syncLanListeners(state.currentSettings.remoteAccessEnabled);
      state.currentSettings = AppSettingsSchema.parse({
        ...state.currentSettings,
        remoteAccessEnabled: result.enabled,
      });
    }
    saveAppSettings(config.settingsPath, state.currentSettings);
    services.approvalEngine.setDisabledGuardRules(state.currentSettings.disabledGuardRules);
    services.approvalEngine.setStrictness(state.currentSettings.autoApprovalStrictness);
    services.backgroundRegistry.setMaxConcurrent(state.currentSettings.maxConcurrentBackgroundTasks);
    services.scheduler.setAppOpenState(
      state.connectedSockets.size > 0,
      state.currentSettings.backgroundCronWhenClosed,
    );
    if (
      state.currentSettings.autoApprovalStrictness !== previousJudgeCacheDeps.strictness ||
      state.currentSettings.autoJudgeBackend !== previousJudgeCacheDeps.backend ||
      state.currentSettings.autoJudgeApiModel !== previousJudgeCacheDeps.apiModel ||
      state.currentSettings.autoJudgeModelId !== previousJudgeCacheDeps.modelId
    ) {
      services.judgeVerdictCache.clear();
    }
    ops.broadcast({ type: "settings_updated", settings: state.currentSettings });
    return reply({ settings: state.currentSettings });
  }

  if (pathname === "/api/providers" && request.method === "GET") {
    const forceRefresh = requestUrl.searchParams.get("refresh") === "true";
    return reply(await ops.loadProviderSnapshotWithDiscovery(forceRefresh));
  }

  if (pathname === "/api/providers/secret" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, ProviderSecretBodySchema);
    if (!bodyResult.ok) {
      return reply({ ok: false, error: bodyResult.error }, 400);
    }
    try {
      const cleanEnvKey = bodyResult.data.envKey.trim();
      saveSecretEnvKey(config.secretsEnvPath, cleanEnvKey, bodyResult.data.value);
      const trimmedSecret = bodyResult.data.value.trim();
      if (trimmedSecret.length === 0) {
        delete state.loadedSecretEnv[cleanEnvKey];
      } else {
        state.loadedSecretEnv[cleanEnvKey] = trimmedSecret;
      }
      const catalogSnapshot = ops.loadProviderSnapshot();
      for (const profile of catalogSnapshot.profiles) {
        if (profile.apiKeyEnv === cleanEnvKey || profile.envKeys.includes(cleanEnvKey)) {
          state.discoveredModelsByProfileId.delete(profile.id);
        }
      }
      if (cleanEnvKey === "OPENMATHOS_PLATFORM_KEY") {
        state.cachedQuotas = null;
      }
      return reply({
        ok: true,
        envKey: cleanEnvKey,
        configured: bodyResult.data.value.trim().length > 0,
      });
    } catch (secretError) {
      return reply(
        { ok: false, error: secretError instanceof Error ? secretError.message : String(secretError) },
        400,
      );
    }
  }

  if (pathname === "/api/usage" && request.method === "GET") {
    const rawWindow = requestUrl.searchParams.get("window") ?? "7d";
    const usageWindow: "24h" | "7d" | "30d" | "all" =
      rawWindow === "24h" || rawWindow === "7d" || rawWindow === "30d" || rawWindow === "all"
        ? rawWindow
        : "7d";
    const nowMs = Date.now();
    const sinceIso =
      usageWindow === "24h"
        ? new Date(nowMs - 24 * 60 * 60 * 1000).toISOString()
        : usageWindow === "7d"
          ? new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString()
          : usageWindow === "30d"
            ? new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString()
            : undefined;
    const limitParam = Number(requestUrl.searchParams.get("limit") ?? "25");
    const recentLimit =
      Number.isFinite(limitParam) && limitParam > 0
        ? Math.max(1, Math.min(100, Math.trunc(limitParam)))
        : 25;

    const summary = services.store.summarizeUsage({
      sinceIso,
      recentLimit,
      bucketGranularity: usageWindow === "24h" ? "hour" : "day",
      bucketCount:
        usageWindow === "24h" ? 24 : usageWindow === "7d" ? 7 : usageWindow === "30d" ? 30 : undefined,
      nowMs,
    });
    const snapshot = ops.loadProviderSnapshot();
    const forceRefresh = requestUrl.searchParams.get("refresh") === "true";
    const quotas = await ops.getProviderQuotas(snapshot.statuses, forceRefresh);
    const statusById = new Map(snapshot.statuses.map((entry) => [entry.profile.id, entry]));
    const usageById = new Map(summary.byProvider.map((entry) => [entry.profileId, entry]));
    const allProfileIds = new Set<string>([...usageById.keys(), ...statusById.keys()]);

    const providers = Array.from(allProfileIds)
      .map((profileId) => {
        const usage = usageById.get(profileId);
        const status = statusById.get(profileId);
        const totalTokens = usage?.totalTokens ?? 0;
        const turns = usage?.turns ?? 0;
        const sharePercent =
          summary.totals.totalTokens > 0
            ? Math.round((totalTokens / summary.totals.totalTokens) * 100)
            : summary.totals.turns > 0
              ? Math.round((turns / summary.totals.turns) * 100)
              : 0;
        return {
          profileId,
          displayName: status ? formatProviderDisplayName(status.profile) : profileId,
          driver: status?.profile.driver ?? "unknown",
          ready: status?.ready ?? false,
          turns,
          inputTokens: usage?.inputTokens ?? 0,
          outputTokens: usage?.outputTokens ?? 0,
          cachedTokens: usage?.cachedTokens ?? 0,
          totalTokens,
          estimatedCostUsd: usage?.estimatedCostUsd ?? 0,
          cacheSavingsUsd: usage?.cacheSavingsUsd ?? 0,
          pricedTurns: usage?.pricedTurns ?? 0,
          unpricedTurns: usage?.unpricedTurns ?? 0,
          sharePercent,
          avgDurationMs: usage?.avgDurationMs ?? null,
          lastUsedAt: usage?.lastUsedAt ?? null,
          models: usage?.models ?? [],
        };
      })
      .sort((first, second) => {
        if (second.totalTokens !== first.totalTokens) return second.totalTokens - first.totalTokens;
        if (second.turns !== first.turns) return second.turns - first.turns;
        if (first.ready !== second.ready) return first.ready ? -1 : 1;
        return first.displayName.localeCompare(second.displayName);
      });

    return reply({
      window: usageWindow,
      sinceIso: sinceIso ?? null,
      totals: summary.totals,
      series: summary.series,
      topThreads: summary.topThreads,
      toolActivity: summary.toolActivity,
      approvalTelemetry: summarizeApprovalAndJudgeTelemetry(
        services.traceBus.query({ limit: 2000 }),
        { sinceIso },
      ),
      quotas,
      providers,
      recent: summary.recent,
    });
  }

  if (pathname === "/api/providers/test" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, RuntimeProfileSchema);
    if (!bodyResult.ok) {
      return reply({ ok: false, ready: false, message: bodyResult.error }, 400);
    }
    const profile = RuntimeProfileSchema.parse(bodyResult.data);
    const status = inspectProviderStatus(profile, "user");
    if (profile.driver !== "native-llm") {
      const message = status.binaryFound
        ? `Found executable for ${profile.label}.`
        : `Executable '${profile.command?.[0] ?? ""}' was not found on PATH.`;
      return reply({
        ok: Boolean(status.binaryFound),
        ready: status.ready,
        message,
        missingEnvKey: status.missingEnvKey,
        binaryFound: status.binaryFound,
      });
    }
    if (status.missingEnvKey) {
      return reply({
        ok: false,
        ready: false,
        message: `Missing environment variable ${status.missingEnvKey}.`,
        missingEnvKey: status.missingEnvKey,
        binaryFound: null,
      });
    }
    try {
      const probeUrl = profile.baseUrl as string;
      if (profile.apiFormat !== "anthropic") {
        const apiKey = profile.apiKeyEnv ? process.env[profile.apiKeyEnv] : undefined;
        const discovery = await discoverOpenAiModels(probeUrl, apiKey, { timeoutMs: 4_500 });
        if (discovery.ok && discovery.models.length > 0) {
          state.discoveredModelsByProfileId.set(profile.id, {
            models: discovery.models,
            fetchedAt: Date.now(),
          });
        }
        return reply({
          ok: discovery.ok,
          ready: discovery.ok && status.ready,
          message: discovery.message,
          discoveredModels: discovery.models,
          missingEnvKey: null,
          binaryFound: null,
        });
      }
      const abortController = new AbortController();
      const timeoutHandle = setTimeout(() => abortController.abort(), 3000);
      try {
        const probeResponse = await fetch(probeUrl, {
          method: "GET",
          signal: abortController.signal,
        });
        const reachable = probeResponse.status < 500;
        return reply({
          ok: reachable,
          ready: reachable && status.ready,
          message: reachable
            ? `Endpoint responded with HTTP ${probeResponse.status}.`
            : `Endpoint returned HTTP ${probeResponse.status}.`,
          discoveredModels: [],
          missingEnvKey: null,
          binaryFound: null,
        });
      } finally {
        clearTimeout(timeoutHandle);
      }
    } catch (probeError) {
      return reply({
        ok: false,
        ready: false,
        message: probeError instanceof Error ? probeError.message : String(probeError),
        missingEnvKey: null,
        binaryFound: null,
      });
    }
  }

  if (pathname === "/api/providers" && request.method === "POST") {
    const bodyResult = await parseJsonBody(request, RuntimeProfileSchema);
    if (!bodyResult.ok) {
      return reply({ error: bodyResult.error }, 400);
    }
    try {
      const saved = saveUserProviderProfile(config.userProvidersDirectory, bodyResult.data);
      return reply(saved, 201);
    } catch (providerError) {
      return reply(
        { error: providerError instanceof Error ? providerError.message : String(providerError) },
        400,
      );
    }
  }

  const providerDeleteMatch = /^\/api\/providers\/([^/]+)$/.exec(pathname);
  if (providerDeleteMatch && request.method === "DELETE") {
    const providerId = decodeURIComponent(providerDeleteMatch[1] ?? "");
    try {
      const deleted = deleteUserProviderProfile(config.userProvidersDirectory, providerId);
      if (!deleted) {
        return reply({ error: "provider_not_found" }, 404);
      }
      return reply({ ok: true });
    } catch (providerError) {
      return reply(
        { error: providerError instanceof Error ? providerError.message : String(providerError) },
        400,
      );
    }
  }

  if (pathname === "/api/context/budget" && request.method === "GET") {
    const directory = requestUrl.searchParams.get("directory") ?? undefined;
    const normalizedKey =
      directory && directory.trim().length > 0 ? resolve(directory.trim()) : "general";
    const projectConfig = services.store.getProjectConfig(normalizedKey);
    const drift = checkMcpDrift({
      canonicalPath: config.mcpCanonicalPath,
      targets: [],
      traceBus: null,
    });
    const report = measureContextBudget({
      workingDirectory: directory,
      readRepoAgentsMd: Boolean(
        projectConfig?.readRepoAgentsMd || state.currentSettings.readRepoAgentsMd,
      ),
      budgetTokens: state.currentSettings.contextBudgetTokens,
      sortedTools: getSortedCoreTools(),
      mcpServerCount: drift.canonicalCount,
    });
    return reply({ report });
  }

  return undefined;
}

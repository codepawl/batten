import {
  estimateTokenCostUsd,
  findCuratedJudgeModel,
  summarizeApprovalAndJudgeTelemetry,
  type FallbackClassifier,
} from "@batten/core";
import { formatModelDisplayName, formatProviderDisplayName } from "@batten/protocol";
import {
  buildJudgeCacheKey,
  classifyWithApiJudge,
  resolveActiveApiJudgeTarget,
} from "../../judge-runner";
import type { DaemonContext, EffectiveJudgeBackend, JudgeStatusReport } from "../types";

export function createJudgeService(ctx: DaemonContext) {
  const resolveEffectiveJudgeBackend = (): EffectiveJudgeBackend => {
    const { state, services, ops } = ctx;
    const readyProfiles = ops
      .loadProviderSnapshot()
      .statuses.filter((status) => status.ready)
      .map((status) => status.profile);
    const effectiveEnv = ops.resolveEffectiveEnv();
    const apiTarget = resolveActiveApiJudgeTarget({
      backend: state.currentSettings.autoJudgeBackend,
      apiModel: state.currentSettings.autoJudgeApiModel,
      readyProfiles,
      env: effectiveEnv,
      fallbackProfileId: state.currentSettings.defaultProfileId,
    });
    const localModelSpec = state.currentSettings.autoJudgeModelId
      ? findCuratedJudgeModel(state.currentSettings.autoJudgeModelId)
      : null;
    const localReady = Boolean(
      localModelSpec && services.judgeManager.isModelDownloaded(localModelSpec.id),
    );
    if (state.currentSettings.autoJudgeBackend === "api") {
      if (apiTarget) {
        return {
          resolvedBackend: "api",
          resolvedSource: apiTarget.source,
          resolvedModelId: `${apiTarget.profile.id}:${apiTarget.model}`,
          resolvedModelLabel: `${formatModelDisplayName(apiTarget.model)} (${formatProviderDisplayName(apiTarget.profile)})`,
          localFallbackReady: false,
          apiTarget,
          effectiveEnv,
        };
      }
      return {
        resolvedBackend: "none",
        resolvedSource: "none",
        resolvedModelId: null,
        resolvedModelLabel: null,
        localFallbackReady: false,
        apiTarget: null,
        effectiveEnv,
      };
    }
    if (state.currentSettings.autoJudgeBackend === "local") {
      if (localReady && localModelSpec) {
        return {
          resolvedBackend: "local",
          resolvedSource: "local",
          resolvedModelId: localModelSpec.id,
          resolvedModelLabel: `${localModelSpec.name} (local GGUF)`,
          localFallbackReady: true,
          apiTarget: null,
          effectiveEnv,
        };
      }
      return {
        resolvedBackend: "none",
        resolvedSource: "none",
        resolvedModelId: null,
        resolvedModelLabel: null,
        localFallbackReady: false,
        apiTarget: null,
        effectiveEnv,
      };
    }
    if (apiTarget) {
      return {
        resolvedBackend: "api",
        resolvedSource: apiTarget.source,
        resolvedModelId: `${apiTarget.profile.id}:${apiTarget.model}`,
        resolvedModelLabel: `${formatModelDisplayName(apiTarget.model)} (${formatProviderDisplayName(apiTarget.profile)})`,
        localFallbackReady: localReady,
        apiTarget,
        effectiveEnv,
      };
    }
    if (localReady && localModelSpec) {
      return {
        resolvedBackend: "local",
        resolvedSource: "local",
        resolvedModelId: localModelSpec.id,
        resolvedModelLabel: `${localModelSpec.name} (local GGUF)`,
        localFallbackReady: true,
        apiTarget: null,
        effectiveEnv,
      };
    }
    return {
      resolvedBackend: "none",
      resolvedSource: "none",
      resolvedModelId: null,
      resolvedModelLabel: null,
      localFallbackReady: false,
      apiTarget: null,
      effectiveEnv,
    };
  };

  const buildJudgeStatusReport = (): JudgeStatusReport => {
    const { state, services } = ctx;
    const base = services.judgeManager.getStatus();
    const resolved = resolveEffectiveJudgeBackend();
    return {
      ...base,
      backend: state.currentSettings.autoJudgeBackend,
      strictness: state.currentSettings.autoApprovalStrictness,
      cacheEnabled: state.currentSettings.autoJudgeCacheEnabled,
      cacheSize: services.judgeVerdictCache.size(),
      apiModel: state.currentSettings.autoJudgeApiModel,
      localFallbackReady: resolved.localFallbackReady,
      resolvedBackend: resolved.resolvedBackend,
      resolvedSource: resolved.resolvedSource,
      resolvedModelId: resolved.resolvedModelId,
      resolvedModelLabel: resolved.resolvedModelLabel,
      telemetry: summarizeApprovalAndJudgeTelemetry(services.traceBus.query({ limit: 2000 })),
    };
  };

  const liveClassifier: FallbackClassifier = async (input) => {
    const { config, state, services } = ctx;
    if (config.options.classifier) {
      return await config.options.classifier(input);
    }
    const commandPreview = (input.command ?? "").slice(0, 120);
    const cacheKey = buildJudgeCacheKey(input, state.currentSettings.autoApprovalStrictness);
    if (state.currentSettings.autoJudgeCacheEnabled) {
      const cached = services.judgeVerdictCache.get(cacheKey);
      if (cached) {
        services.traceBus.emit({
          kind: "classifier_call",
          threadId: input.threadId,
          branchId: input.branchId,
          durationMs: 0,
          outcome: "allow",
          detail: "cache | hit",
          meta: {
            backend: "cache",
            cacheHit: true,
            modelId: null,
            modelLabel: "Verdict cache",
            profileId: null,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            estimatedCostUsd: 0,
            toolName: input.toolName,
            commandPreview,
            reason: cached.reason,
          },
        });
        return {
          outcome: "allow",
          reason: `${cached.reason} (cached)`,
        };
      }
    }
    const resolved = resolveEffectiveJudgeBackend();
    if (resolved.resolvedBackend === "api" && resolved.apiTarget) {
      const startedAt = performance.now();
      try {
        const result = await classifyWithApiJudge({
          target: resolved.apiTarget,
          input,
          strictness: state.currentSettings.autoApprovalStrictness,
          env: resolved.effectiveEnv,
          timeoutMs: resolved.localFallbackReady ? 4_000 : undefined,
        });
        const inputTokens = result.inputTokens ?? 0;
        const outputTokens = result.outputTokens ?? 0;
        const cachedTokens = result.cachedTokens ?? 0;
        const cost = estimateTokenCostUsd({
          model: resolved.apiTarget.model,
          driver: resolved.apiTarget.profile.driver,
          profileId: resolved.apiTarget.profile.id,
          inputTokens,
          outputTokens,
          cachedTokens,
        });
        services.traceBus.emit({
          kind: "classifier_call",
          threadId: input.threadId,
          branchId: input.branchId,
          durationMs: result.latencyMs,
          outcome: result.outcome === "allow" ? "allow" : "ask_user",
          detail: `${resolved.resolvedModelLabel ?? result.modelId} | api`,
          meta: {
            backend: "api",
            cacheHit: false,
            modelId: resolved.resolvedModelId,
            modelLabel: resolved.resolvedModelLabel,
            profileId: resolved.apiTarget.profile.id,
            inputTokens,
            outputTokens,
            cachedTokens,
            estimatedCostUsd: cost.costUsd,
            toolName: input.toolName,
            commandPreview,
            reason: result.reason,
          },
        });
        if (result.outcome === "allow" && state.currentSettings.autoJudgeCacheEnabled) {
          services.judgeVerdictCache.setAllow(cacheKey, result.reason);
        }
        return { outcome: result.outcome, reason: result.reason };
      } catch (apiError) {
        if (state.currentSettings.autoJudgeBackend === "auto" && resolved.localFallbackReady) {
          try {
            const localStartedAt = performance.now();
            const fallbackResult = await services.judgeManager.classify(input);
            const fallbackModelId = services.judgeManager.getStatus().activeModelId ?? "local";
            services.traceBus.emit({
              kind: "classifier_call",
              threadId: input.threadId,
              branchId: input.branchId,
              durationMs: Math.round(performance.now() - localStartedAt),
              outcome: fallbackResult.outcome === "allow" ? "allow" : "ask_user",
              detail: `${fallbackModelId} | local`,
              meta: {
                backend: "local",
                cacheHit: false,
                modelId: fallbackModelId,
                modelLabel: fallbackModelId,
                profileId: null,
                inputTokens: 0,
                outputTokens: 0,
                cachedTokens: 0,
                estimatedCostUsd: 0,
                toolName: input.toolName,
                commandPreview,
                reason: fallbackResult.reason,
              },
            });
            if (fallbackResult.outcome === "allow" && state.currentSettings.autoJudgeCacheEnabled) {
              services.judgeVerdictCache.setAllow(cacheKey, fallbackResult.reason);
            }
            return fallbackResult;
          } catch (localError) {
            const localMessage =
              localError instanceof Error ? localError.message : String(localError);
            services.traceBus.emit({
              kind: "classifier_call",
              threadId: input.threadId,
              branchId: input.branchId,
              durationMs: Math.round(performance.now() - startedAt),
              outcome: "error",
              error: localMessage,
              detail: "local | error",
              meta: {
                backend: "local",
                cacheHit: false,
                modelId: null,
                modelLabel: null,
                toolName: input.toolName,
                commandPreview,
              },
            });
            throw localError;
          }
        }
        const errorMessage = apiError instanceof Error ? apiError.message : String(apiError);
        services.traceBus.emit({
          kind: "classifier_call",
          threadId: input.threadId,
          branchId: input.branchId,
          durationMs: Math.round(performance.now() - startedAt),
          outcome: "error",
          error: errorMessage,
          detail: `${resolved.resolvedModelLabel ?? "api"} | error`,
          meta: {
            backend: "api",
            cacheHit: false,
            modelId: resolved.resolvedModelId,
            modelLabel: resolved.resolvedModelLabel,
            profileId: resolved.apiTarget.profile.id,
            toolName: input.toolName,
            commandPreview,
          },
        });
        throw apiError;
      }
    }
    if (resolved.resolvedBackend === "local") {
      const startedAt = performance.now();
      try {
        const result = await services.judgeManager.classify(input);
        const localModelId =
          resolved.resolvedModelId ?? services.judgeManager.getStatus().activeModelId ?? "local";
        const localModelLabel = resolved.resolvedModelLabel ?? localModelId;
        services.traceBus.emit({
          kind: "classifier_call",
          threadId: input.threadId,
          branchId: input.branchId,
          durationMs: Math.round(performance.now() - startedAt),
          outcome: result.outcome === "allow" ? "allow" : "ask_user",
          detail: `${localModelLabel} | local`,
          meta: {
            backend: "local",
            cacheHit: false,
            modelId: localModelId,
            modelLabel: localModelLabel,
            profileId: null,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            estimatedCostUsd: 0,
            toolName: input.toolName,
            commandPreview,
            reason: result.reason,
          },
        });
        if (result.outcome === "allow" && state.currentSettings.autoJudgeCacheEnabled) {
          services.judgeVerdictCache.setAllow(cacheKey, result.reason);
        }
        return result;
      } catch (localError) {
        const localMessage = localError instanceof Error ? localError.message : String(localError);
        services.traceBus.emit({
          kind: "classifier_call",
          threadId: input.threadId,
          branchId: input.branchId,
          durationMs: Math.round(performance.now() - startedAt),
          outcome: "error",
          error: localMessage,
          detail: `${resolved.resolvedModelLabel ?? "local"} | error`,
          meta: {
            backend: "local",
            cacheHit: false,
            modelId: resolved.resolvedModelId,
            modelLabel: resolved.resolvedModelLabel,
            toolName: input.toolName,
            commandPreview,
          },
        });
        throw localError;
      }
    }
    return null;
  };

  return {
    resolveEffectiveJudgeBackend,
    buildJudgeStatusReport,
    liveClassifier,
  };
}

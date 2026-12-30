import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  buildToolOverrideEnv,
  detectGitRepoRoot,
  discoverOpenAiModels,
  inspectProviderStatus,
  loadProviderCatalog,
  loadProviderProfiles,
  type ProviderQuotaSnapshot,
  type ProviderStatus,
} from "@batten/core";
import type { RuntimeInstance, RuntimeProfile } from "@batten/protocol";
import {
  MAX_KNOWN_PROJECTS,
  normalizeProjectPathKey,
  stripWorktreeSuffix,
} from "../helpers/project-fs";
import type { DaemonContext, ProjectListEntry, ProviderSnapshotResult } from "../types";

export function createProviderService(ctx: DaemonContext) {
  const listKnownProjects = (): ProjectListEntry[] => {
    const { config, state, services } = ctx;
    const projects: ProjectListEntry[] = [];
    const seen = new Set<string>([config.scratchKey]);
    const projectNameByKey = new Map<string, string>();
    for (const projConfig of services.store.listProjectConfigs()) {
      if (projConfig.projectKey === "general") {
        continue;
      }
      const key = normalizeProjectPathKey(resolve(projConfig.projectKey));
      if (projConfig.displayName) {
        projectNameByKey.set(key, projConfig.displayName);
      }
    }
    const pushCandidate = (
      candidatePath: string | null | undefined,
      source: "recent" | "discovered",
    ) => {
      if (!candidatePath || !candidatePath.trim() || projects.length >= MAX_KNOWN_PROJECTS) {
        return;
      }
      const resolvedPath = resolve(candidatePath.trim());
      const key = normalizeProjectPathKey(resolvedPath);
      if (seen.has(key)) {
        return;
      }
      try {
        if (!existsSync(resolvedPath) || !statSync(resolvedPath).isDirectory()) {
          return;
        }
      } catch {
        return;
      }
      seen.add(key);
      projects.push({
        path: resolvedPath,
        name: projectNameByKey.get(key) ?? (basename(resolvedPath) || resolvedPath),
        isGitRepo: detectGitRepoRoot(resolvedPath) !== null,
        source,
      });
    };

    for (const projConfig of services.store.listProjectConfigs()) {
      if (projConfig.projectKey !== "general") {
        pushCandidate(stripWorktreeSuffix(projConfig.projectKey), "recent");
      }
    }
    const sortedThreads = [...services.store.listThreads()].sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    );
    for (const thread of sortedThreads) {
      pushCandidate(stripWorktreeSuffix(thread.workingDirectory), "recent");
    }
    pushCandidate(
      state.currentSettings.defaultWorkingDirectory
        ? stripWorktreeSuffix(state.currentSettings.defaultWorkingDirectory)
        : null,
      "recent",
    );

    return projects;
  };

  const getProviderQuotas = async (
    statuses: ProviderStatus[],
    forceRefresh: boolean,
  ): Promise<ProviderQuotaSnapshot[]> => {
    const { config, state, ops } = ctx;
    if (
      !forceRefresh &&
      state.cachedQuotas &&
      Date.now() - state.cachedQuotas.fetchedAtMs < config.quotaCacheTtlMs
    ) {
      return state.cachedQuotas.quotas;
    }
    if (!forceRefresh && state.inflightQuotas) {
      return state.inflightQuotas;
    }
    const pending = ops
      .quotaCollector(statuses)
      .then((quotas) => {
        state.cachedQuotas = { fetchedAtMs: Date.now(), quotas };
        return quotas;
      })
      .finally(() => {
        if (state.inflightQuotas === pending) {
          state.inflightQuotas = null;
        }
      });
    state.inflightQuotas = pending;
    return pending;
  };

  const loadAlwaysAllowedKeys = (): string[] => {
    const { config } = ctx;
    try {
      if (!existsSync(config.alwaysAllowPath)) {
        return [];
      }
      const parsed = JSON.parse(readFileSync(config.alwaysAllowPath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed.filter(
        (entry): entry is string => typeof entry === "string" && entry.length > 0,
      );
    } catch {
      return [];
    }
  };

  const persistAlwaysAllowedKeys = (keys: string[]): void => {
    const { config } = ctx;
    try {
      mkdirSync(config.dataDirectory, { recursive: true });
      writeFileSync(config.alwaysAllowPath, JSON.stringify(keys, null, 2), "utf8");
    } catch {
      // Non-fatal persistence failure.
    }
  };

  const resolveEffectiveGuardBinaryPath = (): string | undefined => {
    const { config, state } = ctx;
    if (!state.currentSettings.useNativeGuard) {
      return undefined;
    }
    const override = state.currentSettings.guardBinaryPath?.trim();
    if (override && override.length > 0) {
      return override;
    }
    return config.guardBinaryPath;
  };

  const resolveEffectiveEnv = (): Record<string, string> => {
    const { state } = ctx;
    return buildToolOverrideEnv(
      process.env,
      state.currentSettings.toolPathOverrides,
      state.currentSettings.customEnvVars,
    );
  };

  const resolveWebFetchImpl = (): ((
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>) => {
    const activeBridge = ctx.state.desktopBridge;
    if (!activeBridge) {
      return fetch;
    }
    return async (input, init) => {
      const targetUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headerRecord: Record<string, string> = {};
      if (init?.headers) {
        const normalizedHeaders = new Headers(init.headers);
        normalizedHeaders.forEach((value, key) => {
          headerRecord[key] = value;
        });
      }
      try {
        const bridgeResponse = await fetch(`${activeBridge.url}/fetch`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${activeBridge.secret}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            url: targetUrl,
            method: init?.method ?? "GET",
            headers: headerRecord,
            body: typeof init?.body === "string" ? init.body : undefined,
          }),
          signal: init?.signal ?? undefined,
        });
        if (!bridgeResponse.ok) {
          return fetch(input, init);
        }
        const payload = (await bridgeResponse.json()) as {
          status: number;
          statusText?: string;
          headers?: Record<string, string>;
          bodyBase64?: string;
        };
        const bytes = payload.bodyBase64
          ? Buffer.from(payload.bodyBase64, "base64")
          : new Uint8Array(0);
        return new Response(bytes, {
          status: payload.status,
          statusText: payload.statusText ?? "",
          headers: payload.headers ?? {},
        });
      } catch {
        return fetch(input, init);
      }
    };
  };

  const renderSpaHtmlViaBridge = async (url: string): Promise<string | null> => {
    const activeBridge = ctx.state.desktopBridge;
    if (!activeBridge) {
      return null;
    }
    try {
      const bridgeResponse = await fetch(`${activeBridge.url}/render-spa`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${activeBridge.secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url, timeoutMs: 10_000 }),
      });
      if (!bridgeResponse.ok) {
        return null;
      }
      const payload = (await bridgeResponse.json()) as { html?: string | null };
      return typeof payload.html === "string" ? payload.html : null;
    } catch {
      return null;
    }
  };

  const hibernateIdleInstances = async (nowMs = Date.now()): Promise<number> => {
    const { config, state, services } = ctx;
    if (config.instanceIdleTimeoutMs <= 0) {
      return 0;
    }
    const toHibernate: Array<{ key: string; instance: RuntimeInstance }> = [];
    for (const [key, instance] of state.activeInstances) {
      const separatorIndex = key.lastIndexOf(":");
      const turnScopeKey = separatorIndex > 0 ? key.slice(0, separatorIndex) : key;
      if (state.activeTurns.has(turnScopeKey)) {
        continue;
      }
      const lastActive = state.instanceLastActiveAt.get(key) ?? nowMs;
      if (nowMs - lastActive >= config.instanceIdleTimeoutMs) {
        toHibernate.push({ key, instance });
      }
    }
    for (const entry of toHibernate) {
      state.activeInstances.delete(entry.key);
      state.instanceLastActiveAt.delete(entry.key);
      if (entry.instance.vendorSessionId) {
        state.hibernatedSessionIds.set(entry.key, entry.instance.vendorSessionId);
      }
      await entry.instance.dispose().catch(() => {});
      const parts = entry.key.split(":");
      services.traceBus.emit({
        kind: "driver_turn",
        threadId: parts[0],
        branchId: parts[1],
        outcome: "hibernated",
        detail: parts.slice(2).join(":"),
      });
    }
    return toHibernate.length;
  };

  const invalidateBranchInstances = async (
    threadId: string,
    branchId?: string,
    options?: { keepProfileId?: string; clearHibernated?: boolean },
  ): Promise<number> => {
    const { state } = ctx;
    const prefix = branchId ? `${threadId}:${branchId}:` : `${threadId}:`;
    const keepKey =
      branchId && options?.keepProfileId ? `${threadId}:${branchId}:${options.keepProfileId}` : null;
    const toDispose: RuntimeInstance[] = [];
    for (const [key, instance] of state.activeInstances) {
      if (!key.startsWith(prefix) || (keepKey && key === keepKey)) {
        continue;
      }
      state.activeInstances.delete(key);
      state.instanceLastActiveAt.delete(key);
      toDispose.push(instance);
    }
    for (const instance of toDispose) {
      await instance.dispose().catch(() => {});
    }
    if (options?.clearHibernated !== false) {
      for (const key of Array.from(state.hibernatedSessionIds.keys())) {
        if (!key.startsWith(prefix) || (keepKey && key === keepKey)) {
          continue;
        }
        state.hibernatedSessionIds.delete(key);
      }
    }
    return toDispose.length;
  };

  const clearPendingApprovalsForScope = (threadId: string, branchId?: string): void => {
    const { state, ops } = ctx;
    const decidedAt = new Date().toISOString();
    for (const [approvalId, entry] of state.pendingApprovals) {
      const sameThread = entry.request.threadId === threadId;
      const sameBranch = branchId === undefined || entry.request.branchId === branchId;
      if (sameThread && sameBranch) {
        state.pendingApprovals.delete(approvalId);
        ops.broadcast({
          type: "approval_resolved",
          threadId: entry.request.threadId,
          branchId: entry.request.branchId,
          decision: {
            approvalId,
            action: "deny_stop",
            decidedBy: "guard",
            decidedAt,
            note: "Turn cancelled",
          },
          timestamp: decidedAt,
        });
      }
    }
  };

  const mergeDiscoveredModels = (
    profiles: RuntimeProfile[],
    statuses: ProviderStatus[],
  ): { profiles: RuntimeProfile[]; statuses: ProviderStatus[] } => {
    const { config, state } = ctx;
    const nowMs = Date.now();
    const mergedById = new Map<string, RuntimeProfile>();
    const nextProfiles = profiles.map((profile) => {
      const cached = state.discoveredModelsByProfileId.get(profile.id);
      if (
        !cached ||
        nowMs - cached.fetchedAt >= config.discoveredModelsTtlMs ||
        cached.models.length === 0
      ) {
        mergedById.set(profile.id, profile);
        return profile;
      }
      const combined = Array.from(
        new Set([
          ...cached.models,
          ...(profile.defaultModel ? [profile.defaultModel] : []),
          ...profile.models,
        ]),
      );
      const updated = { ...profile, models: combined };
      mergedById.set(profile.id, updated);
      return updated;
    });
    const nextStatuses = statuses.map((status) => ({
      ...status,
      profile: mergedById.get(status.profile.id) ?? status.profile,
    }));
    return { profiles: nextProfiles, statuses: nextStatuses };
  };

  const loadProviderSnapshot = (): ProviderSnapshotResult => {
    const { config } = ctx;
    const baseSnapshot =
      config.providerDirectories.length === 2
        ? loadProviderCatalog(
            config.providerDirectories[0] as string,
            config.providerDirectories[1] as string,
            { isolated: config.isolateProviders },
          )
        : (() => {
            const loaded = loadProviderProfiles(config.providerDirectories);
            return {
              templates: [],
              profiles: loaded.profiles,
              statuses: loaded.profiles.map((profile) => inspectProviderStatus(profile, "user")),
              errors: loaded.errors,
            };
          })();
    const merged = mergeDiscoveredModels(baseSnapshot.profiles, baseSnapshot.statuses);
    return {
      ...baseSnapshot,
      profiles: merged.profiles,
      statuses: merged.statuses,
      platformKeyConfigured: Boolean(process.env["OPENMATHOS_PLATFORM_KEY"]?.trim()),
    };
  };

  const loadProviderSnapshotWithDiscovery = async (
    forceRefresh = false,
  ): Promise<ProviderSnapshotResult> => {
    const { config, state } = ctx;
    const snapshot = loadProviderSnapshot();
    const nowMs = Date.now();
    const candidates = snapshot.statuses.filter((status) => {
      if (status.profile.driver !== "native-llm" || !status.ready) {
        return false;
      }
      if (status.profile.apiFormat === "anthropic" || !status.profile.baseUrl) {
        return false;
      }
      const cached = state.discoveredModelsByProfileId.get(status.profile.id);
      if (!forceRefresh && cached && nowMs - cached.fetchedAt < config.discoveredModelsTtlMs) {
        return false;
      }
      return true;
    });
    if (candidates.length === 0) {
      return snapshot;
    }
    await Promise.all(
      candidates.map(async (status) => {
        const apiKey = status.profile.apiKeyEnv
          ? process.env[status.profile.apiKeyEnv]
          : undefined;
        const result = await discoverOpenAiModels(status.profile.baseUrl as string, apiKey, {
          timeoutMs: 2_500,
        });
        if (result.ok && result.models.length > 0) {
          state.discoveredModelsByProfileId.set(status.profile.id, {
            models: result.models,
            fetchedAt: Date.now(),
          });
        }
      }),
    );
    return loadProviderSnapshot();
  };

  const getOrCreateInstance = async (
    threadId: string,
    branchId: string,
    profileId: string,
    workingDirectory: string,
  ): Promise<RuntimeInstance> => {
    const { state, services } = ctx;
    const instanceKey = `${threadId}:${branchId}:${profileId}`;
    const existing = state.activeInstances.get(instanceKey);
    if (existing) {
      state.instanceLastActiveAt.set(instanceKey, Date.now());
      return existing;
    }
    const inflight = state.inflightInstances.get(instanceKey);
    if (inflight) {
      return inflight;
    }
    const loadedProfiles = loadProviderSnapshot().profiles;
    const profile = loadedProfiles.find((candidate) => candidate.id === profileId);
    if (!profile) {
      throw new Error(`Provider profile '${profileId}' not found`);
    }
    const savedVendorSessionId = state.hibernatedSessionIds.get(instanceKey);
    const creationPromise = services.driverRegistry
      .createInstance(profile, {
        workingDirectory,
        vendorSessionId: savedVendorSessionId,
      })
      .then((instance) => {
        state.hibernatedSessionIds.delete(instanceKey);
        state.activeInstances.set(instanceKey, instance);
        state.instanceLastActiveAt.set(instanceKey, Date.now());
        return instance;
      })
      .finally(() => {
        state.inflightInstances.delete(instanceKey);
      });
    state.inflightInstances.set(instanceKey, creationPromise);
    return creationPromise;
  };

  return {
    listKnownProjects,
    getProviderQuotas,
    loadAlwaysAllowedKeys,
    persistAlwaysAllowedKeys,
    resolveEffectiveGuardBinaryPath,
    resolveEffectiveEnv,
    resolveWebFetchImpl,
    renderSpaHtmlViaBridge,
    hibernateIdleInstances,
    invalidateBranchInstances,
    clearPendingApprovalsForScope,
    mergeDiscoveredModels,
    loadProviderSnapshot,
    loadProviderSnapshotWithDiscovery,
    getOrCreateInstance,
  };
}

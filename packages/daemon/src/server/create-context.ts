import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  AcpDriver,
  CodexRpcDriver,
  DriverRegistry,
  McpRuntimeManager,
  StreamCliDriver,
} from "@batten/adapters";
import {
  AutoApprovalEngine,
  collectProviderQuotas,
  detectDefaultMcpTargets,
  ExtensionManager,
  FrozenMemoryStore,
  LearningEngine,
  loadSecretEnvFile,
  LocalSafetyJudgeManager,
  LspHub,
  PromptCacheBoundaryRegistry,
  PromptSuggestionCoordinator,
  SchedulerEngine,
  SkillManager,
  SqliteSessionStore,
  TraceBus,
  WorkspaceManager,
} from "@batten/core";
import { DaemonAuthManager, loadOrCreateDaemonToken } from "../auth";
import { GuardClient } from "../guard-client";
import { JudgeVerdictCache } from "../judge-runner";
import { PtySessionManager } from "../pty-manager";
import { normalizeProjectPathKey, pickFolderNative } from "./helpers/project-fs";
import { loadAppSettings } from "./helpers/settings-store";
import { defaultGuardBinaryPath } from "./http-utils";
import { createBroadcaster } from "./services/broadcaster";
import { createCrossSessionService } from "./services/cross-session-service";
import { createJudgeService } from "./services/judge-service";
import { createMcpService } from "./services/mcp-service";
import { createNativeLlmDriverForContext } from "./services/native-driver-wiring";
import { createNetworkLanService } from "./services/network-lan";
import { createProviderService } from "./services/provider-service";
import { createBackgroundRegistryForContext, createWakeupService } from "./services/wakeup-service";
import type {
  DaemonConfig,
  DaemonContext,
  DaemonMutableState,
  DaemonOps,
  DaemonOptions,
  DaemonServices,
  WsConnectionData,
} from "./types";

export function createDaemonContext(options: DaemonOptions = {}): DaemonContext {
  const daemonSrcDir = resolve(import.meta.dir, "..");
  const dataDirectory = options.dataDirectory ?? join(homedir(), ".batten");
  const isDefaultDataDir = resolve(dataDirectory) === resolve(join(homedir(), ".batten"));
  const isolateProviders =
    options.isolated ?? (!isDefaultDataDir || Boolean(options.providerDirectories));
  const hostname = options.hostname ?? "127.0.0.1";
  const requestedPort = options.port ?? 4710;
  const token =
    options.token ?? loadOrCreateDaemonToken(join(dataDirectory, "daemon.token"));
  const databasePath = options.databasePath ?? join(dataDirectory, "sessions.sqlite");
  const templateDirectory =
    options.providerDirectories?.[0] ?? join(daemonSrcDir, "../../../templates/providers");
  const userProvidersDirectory = join(dataDirectory, "providers");
  const providerDirectories = options.providerDirectories ?? [
    templateDirectory,
    userProvidersDirectory,
  ];
  const guardBinaryPath = options.guardBinaryPath ?? defaultGuardBinaryPath();
  const explicitAllowedOrigins = options.allowedOrigins ?? [];
  const defaultStaticDir = join(daemonSrcDir, "../../../apps/web/dist");
  const staticDir =
    options.staticDir ?? (existsSync(defaultStaticDir) ? defaultStaticDir : undefined);
  const settingsPath = join(dataDirectory, "settings.json");
  const secretsEnvPath = join(dataDirectory, "secrets.env");
  const alwaysAllowPath = join(dataDirectory, "always-allow.json");
  const defaultScratchDirectory = resolve(join(dataDirectory, "workspaces", "default"));
  const scratchKey = normalizeProjectPathKey(defaultScratchDirectory);
  const mcpCanonicalPath = options.mcpCanonicalPath ?? join(dataDirectory, "mcp.json");
  const mcpTargets =
    options.mcpTargets ??
    (isDefaultDataDir || options.isolated === false
      ? detectDefaultMcpTargets(mcpCanonicalPath)
      : []);
  const wsBatchMs = Math.max(0, options.wsBatchMs ?? 16);
  const instanceIdleTimeoutMs = Math.max(0, options.instanceIdleTimeoutMs ?? 10 * 60 * 1000);
  const lanForcedByCli = Boolean(options.allowLanOrigins) || hostname === "0.0.0.0";
  const startedAtMs = Date.now();
  const buildId = (() => {
    if (staticDir) {
      const indexPath = join(staticDir, "index.html");
      if (existsSync(indexPath)) {
        try {
          return createHash("sha256").update(readFileSync(indexPath)).digest("hex").slice(0, 12);
        } catch {
          // Fall through to timestamp-based ID.
        }
      }
    }
    return startedAtMs.toString(36);
  })();

  const config: DaemonConfig = {
    options,
    dataDirectory,
    isDefaultDataDir,
    isolateProviders,
    hostname,
    requestedPort,
    databasePath,
    templateDirectory,
    userProvidersDirectory,
    providerDirectories,
    guardBinaryPath,
    explicitAllowedOrigins,
    staticDir,
    settingsPath,
    secretsEnvPath,
    alwaysAllowPath,
    defaultScratchDirectory,
    scratchKey,
    mcpCanonicalPath,
    mcpTargets,
    wsBatchMs,
    instanceIdleTimeoutMs,
    lanForcedByCli,
    startedAtMs,
    buildId,
    discoveredModelsTtlMs: 5 * 60_000,
    quotaCacheTtlMs: 30_000,
    wakeupCircuitWindowMs: 120_000,
    wakeupCircuitMaxRuns: 6,
    maxToolOutputChars: 16_384,
    daemonSrcDir,
  };

  const state: DaemonMutableState = {
    loadedSecretEnv: loadSecretEnvFile(secretsEnvPath),
    discoveredModelsByProfileId: new Map(),
    currentSettings: loadAppSettings(settingsPath),
    cachedQuotas: null,
    inflightQuotas: null,
    frozenMemorySnapshots: new Map(),
    completedTurnsSinceDream: 0,
    guardWarmupPromise: null,
    mcpToolCatalogCache: null,
    mcpConfigWatcher: null,
    mcpWatchDebounceTimer: null,
    desktopBridge: null,
    wakeupTimestampsByScope: new Map(),
    activeInstances: new Map(),
    instanceLastActiveAt: new Map(),
    hibernatedSessionIds: new Map(),
    inflightInstances: new Map(),
    activeTurns: new Set(),
    activeCrossSessionMeta: new Map(),
    redirectCancelThreads: new Set(),
    activeGoalControllers: new Map(),
    pausedGoalThreads: new Set(),
    activeGoalPromises: new Map(),
    threadSwarms: new Map(),
    activeSwarmControllers: new Map(),
    activeAuditControllers: new Map(),
    activeAuditPromises: new Map(),
    activeCompactions: new Set(),
    pendingQuestions: new Map(),
    pendingApprovals: new Map(),
    activeTerminals: new Map(),
    connectedSockets: new Set(),
    socketPtyIds: new Map(),
    lanRuntimeEnabled: lanForcedByCli,
    lanServers: new Map(),
    pendingDeltaEvents: [],
    batchTimer: null,
    activePort: requestedPort,
    hibernationInterval: null,
  };

  const auth = new DaemonAuthManager(token);
  const store = new SqliteSessionStore(databasePath);
  const reconciledOnBoot = store.reconcileInterruptedTurns("daemon_restarted");
  if (reconciledOnBoot > 0) {
    process.stdout.write(`[batten] Reconciled ${reconciledOnBoot} interrupted turn(s) on boot.\n`);
  }
  const reconciledBgTasks = store.reconcileInterruptedBackgroundTasks();
  if (reconciledBgTasks > 0) {
    process.stdout.write(
      `[batten] Marked ${reconciledBgTasks} interrupted background task(s) killed on boot.\n`,
    );
  }
  const reconciledGoals = store.reconcileInterruptedGoalRuns();
  if (reconciledGoals > 0) {
    process.stdout.write(`[batten] Paused ${reconciledGoals} interrupted goal run(s) on boot.\n`);
  }
  const reconciledAudits = store.reconcileInterruptedAudits();
  if (reconciledAudits.runs > 0 || reconciledAudits.findings > 0) {
    process.stdout.write(
      `[batten] Reconciled ${reconciledAudits.runs} interrupted audit run(s) and ${reconciledAudits.findings} fixing finding(s) on boot.\n`,
    );
  }

  const traceBus =
    options.traceBus ?? new TraceBus({ filePath: join(dataDirectory, "logs", "trace.jsonl") });
  const workspaceManager = new WorkspaceManager({ dataDirectory, traceBus });
  const guardClient = new GuardClient(guardBinaryPath, { traceBus });
  const lspHub = new LspHub({ traceBus });
  const memoryStore = new FrozenMemoryStore({ dataDirectory });
  const cacheBoundaries = new PromptCacheBoundaryRegistry();
  const learningEngine = new LearningEngine(store);
  const skillManager = new SkillManager({ dataDirectory });
  const promptSuggestionCoordinator = new PromptSuggestionCoordinator();
  const extensionManager = new ExtensionManager({ dataDirectory });
  const judgeVerdictCache = new JudgeVerdictCache();
  const judgeManager = new LocalSafetyJudgeManager({
    dataDirectory,
    getSettings: () => ({
      enabled: state.currentSettings.autoJudgeEnabled,
      activeModelId: state.currentSettings.autoJudgeModelId,
      strictness: state.currentSettings.autoApprovalStrictness,
    }),
  });
  const mcpRuntime = new McpRuntimeManager({ idleTimeoutMs: options.mcpIdleTimeoutMs });
  const driverRegistry = new DriverRegistry();
  const ptyManager = new PtySessionManager();

  // Instantiate broadcaster FIRST to break circular dependencies cleanly.
  const broadcaster = createBroadcaster(config, state);

  const ops = {} as DaemonOps;
  const services = {
    auth,
    store,
    traceBus,
    workspaceManager,
    guardClient,
    lspHub,
    memoryStore,
    cacheBoundaries,
    learningEngine,
    skillManager,
    promptSuggestionCoordinator,
    extensionManager,
    judgeVerdictCache,
    judgeManager,
    mcpRuntime,
    driverRegistry,
    ptyManager,
  } as DaemonServices;

  const ctx: DaemonContext = { token, config, state, services, ops };

  const providerService = createProviderService(ctx);
  const judgeService = createJudgeService(ctx);
  const mcpService = createMcpService(ctx);
  const wakeupService = createWakeupService(ctx);
  const crossSessionService = createCrossSessionService(ctx);
  const networkLanService = createNetworkLanService(ctx);

  Object.assign(ops, {
    pickFolder: options.pickFolder ?? pickFolderNative,
    quotaCollector: options.quotaCollector ?? collectProviderQuotas,
    ...broadcaster,
    ...providerService,
    ...judgeService,
    hasAnyExtensionFiles: mcpService.hasAnyExtensionFiles,
    broadcastMcpUpdated: mcpService.broadcastMcpUpdated,
    listEnabledCanonicalMcpSpecs: mcpService.listEnabledCanonicalMcpSpecs,
    loadMcpToolCatalog: mcpService.loadMcpToolCatalog,
    ...wakeupService,
    ...crossSessionService,
    detectTailscaleIpv4: networkLanService.detectTailscaleIpv4,
    detectLanAddresses: networkLanService.detectLanAddresses,
    detectLanUrls: networkLanService.detectLanUrls,
    buildNetworkStatusPayload: networkLanService.buildNetworkStatusPayload,
    syncLanListeners: (_enable: boolean) => ({
      enabled: state.lanRuntimeEnabled,
      urls: [],
      failedAddresses: [],
    }),
    releaseSocketPty: (socket: Bun.ServerWebSocket<WsConnectionData>, ptyId: string) => {
      const owned = state.socketPtyIds.get(socket);
      if (!owned) {
        return;
      }
      owned.delete(ptyId);
      if (owned.size === 0) {
        state.socketPtyIds.delete(socket);
      }
    },
  });

  const approvalEngine = new AutoApprovalEngine({
    guardEvaluator: guardClient,
    disabledGuardRules: options.disabledGuardRules ?? state.currentSettings.disabledGuardRules,
    strictness: state.currentSettings.autoApprovalStrictness,
    classifier:
      options.classifier ??
      ((input) => {
        if (!state.currentSettings.autoJudgeEnabled) {
          return Promise.resolve(null);
        }
        return ops.liveClassifier(input);
      }),
    classifierTimeoutMs: options.classifierTimeoutMs,
    initialAlwaysAllowedKeys: ops.loadAlwaysAllowedKeys(),
    onAlwaysAllowAdded: () => {
      ops.persistAlwaysAllowedKeys(approvalEngine.getAlwaysAllowedKeys());
    },
    onDecision: ({ input, outcome, durationMs }) => {
      traceBus.emit({
        kind: "approval_decision",
        threadId: input.threadId,
        branchId: input.branchId,
        durationMs,
        outcome: outcome.outcome,
        rule: outcome.rule,
        detail: `${input.toolName} (L${outcome.layer}/${outcome.decidedBy})`,
        meta: {
          layer: outcome.layer,
          decidedBy: outcome.decidedBy,
          toolName: input.toolName,
          risk: outcome.risk,
          reason: outcome.reason.slice(0, 160),
        },
      });
    },
  });
  services.approvalEngine = approvalEngine;

  state.guardWarmupPromise =
    state.currentSettings.useNativeGuard && guardClient.isAvailable()
      ? guardClient
          .check({ tool: "read_file", command: "", paths: [] })
          .then(() => undefined)
          .catch(() => undefined)
      : null;

  mcpService.startMcpWatcher();

  services.backgroundRegistry = createBackgroundRegistryForContext(
    ctx,
    join(dataDirectory, "task-logs"),
  );

  const scheduler = new SchedulerEngine({
    store,
    onChanged: () => {
      ops.broadcast({
        type: "schedules_updated",
        schedules: scheduler.list(),
      });
    },
    onFire: (record) => {
      if (record.executionMode === "isolated") {
        void ops.runIsolatedScheduledTurn(record);
      } else {
        ops.enqueueThreadWakeup(record.threadId, record.branchId, record.prompt, record.id);
      }
    },
  });
  services.scheduler = scheduler;
  scheduler.setAppOpenState(false, state.currentSettings.backgroundCronWhenClosed);
  scheduler.start();
  for (const pendingScope of store.listPendingWakeupScopes()) {
    ops.drainPendingWakeups(pendingScope.threadId, pendingScope.branchId);
  }

  driverRegistry.register(new AcpDriver({ approvalEngine }));
  driverRegistry.register(new CodexRpcDriver({ approvalEngine }));
  driverRegistry.register(new StreamCliDriver({ guardBinaryPath }));
  driverRegistry.register(createNativeLlmDriverForContext(ctx));

  if (instanceIdleTimeoutMs > 0) {
    state.hibernationInterval = setInterval(
      () => {
        void ops.hibernateIdleInstances();
      },
      Math.min(60_000, Math.max(50, Math.floor(instanceIdleTimeoutMs / 2))),
    );
  }

  return ctx;
}

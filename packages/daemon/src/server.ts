import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createDaemonContext } from "./server/create-context";
import { createHttpRequestHandler } from "./server/routes";
import { createNetworkLanService } from "./server/services/network-lan";
import { createWebsocketHandlers } from "./server/services/ws-hub";
import type { DaemonOptions, RunningDaemon, WsConnectionData } from "./server/types";

export {
  buildInitialHistoryFromBranchNodes,
  buildTurnSystemPromptAppend,
  resolvePromptSkillDirectives,
} from "./server/helpers/turn-prompt";
export type { DaemonOptions, RunningDaemon } from "./server/types";

export function startBattenDaemon(options: DaemonOptions = {}): RunningDaemon {
  const ctx = createDaemonContext(options);
  const { config, state, services, ops, token } = ctx;
  const handleHttpRequest = createHttpRequestHandler(ctx);
  const websocketHandlers = createWebsocketHandlers(ctx);
  const networkLanService = createNetworkLanService(ctx);

  ops.syncLanListeners = networkLanService.createSyncLanListeners(
    handleHttpRequest,
    websocketHandlers,
  );

  const server = Bun.serve<WsConnectionData>({
    hostname: config.hostname,
    port: config.requestedPort,
    fetch: handleHttpRequest,
    websocket: websocketHandlers,
  });

  state.activePort = server.port ?? config.requestedPort;
  const daemonInfoPath = join(config.dataDirectory, "daemon.info.json");
  try {
    mkdirSync(config.dataDirectory, { recursive: true });
    writeFileSync(
      daemonInfoPath,
      JSON.stringify(
        {
          url: `http://${config.hostname}:${state.activePort}`,
          port: state.activePort,
          pid: process.pid,
          startedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      "utf8",
    );
  } catch {
    // Non-fatal discovery metadata write failure.
  }

  if (!config.lanForcedByCli && state.currentSettings.remoteAccessEnabled) {
    ops.syncLanListeners(true);
  }

  const close = async (): Promise<void> => {
    if (state.hibernationInterval) {
      clearInterval(state.hibernationInterval);
      state.hibernationInterval = null;
    }
    ops.flushDeltaBatch();
    for (const [, instance] of state.activeInstances) {
      await instance.dispose().catch(() => {});
    }
    state.activeInstances.clear();
    state.instanceLastActiveAt.clear();
    state.hibernatedSessionIds.clear();
    state.inflightInstances.clear();
    state.activeTurns.clear();
    for (const [, controller] of state.activeGoalControllers) {
      controller.abort();
    }
    state.activeGoalControllers.clear();
    for (const [, controller] of state.activeSwarmControllers) {
      controller.abort();
    }
    state.activeSwarmControllers.clear();
    for (const [, controller] of state.activeAuditControllers) {
      controller.abort();
    }
    state.activeAuditControllers.clear();
    if (state.activeGoalPromises.size > 0) {
      await Promise.race([
        Promise.allSettled(Array.from(state.activeGoalPromises.values())),
        new Promise((resolveWait) => setTimeout(resolveWait, 2000)),
      ]);
      state.activeGoalPromises.clear();
    }
    if (state.activeAuditPromises.size > 0) {
      await Promise.race([
        Promise.allSettled(Array.from(state.activeAuditPromises.values())),
        new Promise((resolveWait) => setTimeout(resolveWait, 2000)),
      ]);
      state.activeAuditPromises.clear();
    }
    for (const [, pending] of state.pendingQuestions) {
      pending.resolve("Daemon shutting down.");
    }
    state.pendingQuestions.clear();
    state.pendingApprovals.clear();
    for (const [, terminalEntry] of state.activeTerminals) {
      try {
        terminalEntry.subprocess.kill();
      } catch {
        // Ignore exited process.
      }
    }
    state.activeTerminals.clear();
    services.scheduler.dispose();
    services.backgroundRegistry.dispose();
    services.ptyManager.disposeAll();
    for (const socket of state.connectedSockets) {
      socket.close();
    }
    state.connectedSockets.clear();
    if (state.mcpWatchDebounceTimer) {
      clearTimeout(state.mcpWatchDebounceTimer);
      state.mcpWatchDebounceTimer = null;
    }
    if (state.mcpConfigWatcher) {
      try {
        state.mcpConfigWatcher.close();
      } catch {
        // Ignore already-closed watcher.
      }
      state.mcpConfigWatcher = null;
    }
    for (const [, lanServer] of state.lanServers) {
      try {
        lanServer.stop(true);
      } catch {
        // Ignore already-stopped LAN listener.
      }
    }
    state.lanServers.clear();
    server.stop(true);
    try {
      if (existsSync(daemonInfoPath)) {
        const parsedInfo = JSON.parse(readFileSync(daemonInfoPath, "utf8")) as { pid?: number };
        if (parsedInfo.pid === process.pid) {
          unlinkSync(daemonInfoPath);
        }
      }
    } catch {
      // Ignore already-removed daemon info metadata.
    }
    await services.judgeManager.dispose();
    await services.mcpRuntime.shutdownAll();
    if (state.guardWarmupPromise) {
      await Promise.race([
        state.guardWarmupPromise.catch(() => {}),
        new Promise<void>((resolveWait) => setTimeout(resolveWait, 1500)),
      ]);
      state.guardWarmupPromise = null;
    }
    await services.guardClient.dispose();
    await services.lspHub.dispose();
    services.store.checkpoint();
    services.store.close();
  };

  return {
    server,
    port: state.activePort,
    url: `http://${config.hostname}:${state.activePort}`,
    token,
    store: services.store,
    guardClient: services.guardClient,
    traceBus: services.traceBus,
    workspaceManager: services.workspaceManager,
    approvalEngine: services.approvalEngine,
    driverRegistry: services.driverRegistry,
    broadcast: ops.broadcast,
    hibernateIdleInstances: ops.hibernateIdleInstances,
    close,
  };
}

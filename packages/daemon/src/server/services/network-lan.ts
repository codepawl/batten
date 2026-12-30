import { networkInterfaces } from "node:os";
import type {
  DaemonContext,
  LanSyncResult,
  NetworkStatusPayload,
  WsConnectionData,
} from "../types";

export function createNetworkLanService(ctx: DaemonContext) {
  const detectTailscaleIpv4 = (): string | null => {
    const interfaces = networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      if (!entries) {
        continue;
      }
      for (const info of entries) {
        if (info.family !== "IPv4" || info.internal) {
          continue;
        }
        const octets = info.address.split(".").map((part) => Number(part));
        if (
          octets.length === 4 &&
          octets[0] === 100 &&
          typeof octets[1] === "number" &&
          octets[1] >= 64 &&
          octets[1] <= 127
        ) {
          return info.address;
        }
      }
    }
    return null;
  };

  const detectLanAddresses = (): string[] => {
    const addresses = new Set<string>();
    const interfaces = networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      if (!entries) {
        continue;
      }
      for (const info of entries) {
        if (info.family === "IPv4" && !info.internal) {
          addresses.add(info.address);
        }
      }
    }
    return Array.from(addresses).sort((left, right) => {
      const leftOctets = left.split(".").map((part) => Number(part));
      const rightOctets = right.split(".").map((part) => Number(part));
      const leftTailscale =
        leftOctets[0] === 100 &&
        typeof leftOctets[1] === "number" &&
        leftOctets[1] >= 64 &&
        leftOctets[1] <= 127
          ? 0
          : 1;
      const rightTailscale =
        rightOctets[0] === 100 &&
        typeof rightOctets[1] === "number" &&
        rightOctets[1] >= 64 &&
        rightOctets[1] <= 127
          ? 0
          : 1;
      return leftTailscale - rightTailscale;
    });
  };

  const detectLanUrls = (port: number): string[] => {
    return detectLanAddresses().map((address) => `http://${address}:${port}`);
  };

  const buildNetworkStatusPayload = (): NetworkStatusPayload => {
    const { config, state } = ctx;
    const activeLanUrls =
      state.lanRuntimeEnabled && !config.lanForcedByCli
        ? Array.from(state.lanServers.keys()).map((address) => `http://${address}:${state.activePort}`)
        : detectLanUrls(state.activePort);
    const tailscaleIp = detectTailscaleIpv4();
    return {
      bindHost: state.lanRuntimeEnabled && !config.lanForcedByCli ? "127.0.0.1 + LAN" : config.hostname,
      port: state.activePort,
      lanEnabled: state.lanRuntimeEnabled,
      lanLockedByCli: config.lanForcedByCli,
      tailscaleUrl: tailscaleIp ? `http://${tailscaleIp}:${state.activePort}` : null,
      urls: activeLanUrls,
    };
  };

  const createSyncLanListeners = (
    handleHttpRequest: (
      request: Request,
      bunServer: Bun.Server<WsConnectionData>,
    ) => Promise<Response | undefined>,
    websocketHandlers: Bun.WebSocketHandler<WsConnectionData>,
  ): ((enable: boolean) => LanSyncResult) => {
    return (enable: boolean): LanSyncResult => {
      const { config, state } = ctx;
      if (config.lanForcedByCli) {
        state.lanRuntimeEnabled = true;
        return {
          enabled: true,
          urls: detectLanUrls(state.activePort),
          failedAddresses: [],
        };
      }
      if (!enable) {
        for (const [, lanServer] of state.lanServers) {
          try {
            lanServer.stop(true);
          } catch {
            // Ignore already-stopped LAN listener.
          }
        }
        state.lanServers.clear();
        state.lanRuntimeEnabled = false;
        return { enabled: false, urls: [], failedAddresses: [] };
      }
      const desiredAddresses = detectLanAddresses();
      const desiredSet = new Set(desiredAddresses);
      for (const [address, lanServer] of state.lanServers) {
        if (!desiredSet.has(address)) {
          try {
            lanServer.stop(true);
          } catch {
            // Ignore already-stopped LAN listener.
          }
          state.lanServers.delete(address);
        }
      }
      const failedAddresses: string[] = [];
      for (const address of desiredAddresses) {
        if (state.lanServers.has(address)) {
          continue;
        }
        try {
          const lanServer = Bun.serve<WsConnectionData>({
            hostname: address,
            port: state.activePort,
            fetch: handleHttpRequest,
            websocket: websocketHandlers,
          });
          state.lanServers.set(address, lanServer);
        } catch {
          failedAddresses.push(address);
        }
      }
      state.lanRuntimeEnabled = state.lanServers.size > 0;
      return {
        enabled: state.lanRuntimeEnabled,
        urls: Array.from(state.lanServers.keys()).map(
          (address) => `http://${address}:${state.activePort}`,
        ),
        failedAddresses,
      };
    };
  };

  return {
    detectTailscaleIpv4,
    detectLanAddresses,
    detectLanUrls,
    buildNetworkStatusPayload,
    createSyncLanListeners,
  };
}

export {
  ApiError,
  formatApiErrorMessage,
  type NetworkStatusResponse,
  type PairingCodeResponse,
  fetchNetworkStatus,
  setRemoteAccessEnabled,
  createPairingCode,
  exchangePairingCode,
  extractAndExchangeHashToken,
  createAuthSession,
  fetchHealth,
  fetchMetrics,
  fetchTraces,
  compactStorage,
  issueWsTicket,
  connectDaemonSocket,
} from "./api/client";
export * from "./api/git";
export * from "./api/fs";
export * from "./api/threads";
export * from "./api/settings";
export * from "./api/providers";
export * from "./api/mcp";
export * from "./api/memory";
export * from "./api/audit";

import type { AutoApprovalStrictness } from "@batten/protocol";

export interface SafetyJudgeModelSpec {
  id: string;
  name: string;
  quant: string;
  license: string;
  sizeBytes: number;
  summary: string;
  filename: string;
  url: string;
  recommended?: boolean;
  disableThinkingPrefix?: string;
}

export type JudgeModelDownloadState =
  | "available"
  | "downloading_runtime"
  | "downloading"
  | "downloaded"
  | "error";

export interface JudgeModelStatus extends SafetyJudgeModelSpec {
  state: JudgeModelDownloadState;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  localPath: string;
}

export interface JudgeStatusReport {
  enabled: boolean;
  activeModelId: string | null;
  runtimeAvailable: boolean;
  runtimeSource: "path" | "managed" | "none";
  runtimePath: string | null;
  models: JudgeModelStatus[];
}

export interface JudgeVerdictResult {
  outcome: "allow" | "deny_and_continue" | "ask_user";
  reason: string;
  latencyMs: number;
  modelId: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
}

export interface JudgeManagerOptions {
  dataDirectory?: string;
  catalogOverride?: readonly SafetyJudgeModelSpec[];
  fetchImpl?: typeof fetch;
  runtimeBinaryOverride?: string | null;
  runtimeProvisionerOverride?: (onProgress: (downloaded: number, total: number) => void, signal: AbortSignal) => Promise<string>;
  idleTimeoutMs?: number;
  inferenceEndpointOverride?: string | null;
  startupTimeoutMs?: number;
  requestTimeoutMs?: number;
  getSettings?: () => {
    enabled: boolean;
    activeModelId: string | null;
    strictness?: AutoApprovalStrictness;
  };
}

export interface ActiveDownloadState {
  modelId: string;
  state: "downloading_runtime" | "downloading";
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  abortController: AbortController;
}

export interface RunningServer {
  modelId: string;
  port: number;
  endpoint: string;
  subprocess: Bun.Subprocess;
  lastUsedAt: number;
}

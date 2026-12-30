import type { TraceBus } from "../trace-bus";

export interface LspServerCandidate {
  command: string;
  args: string[];
  workspaceRelativePaths?: string[];
  extraAbsolutePaths?: string[];
}

export interface LspServerSpec {
  id: string;
  label: string;
  extensions: string[];
  languageIdByExt: Record<string, string>;
  candidates: LspServerCandidate[];
  installHint: string;
}

export interface LspServerStatus {
  id: string;
  label: string;
  extensions: string[];
  available: boolean;
  executablePath: string | null;
  installHint: string;
  running: boolean;
  workspaceRoot: string | null;
  requestCount: number;
  avgLatencyMs: number;
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface LspDiagnosticItem {
  filePath: string;
  line: number;
  character: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source?: string;
  code?: string | number;
}

export interface LspDiagnosticsResult {
  available: boolean;
  serverId: string | null;
  diagnostics: LspDiagnosticItem[];
  formatted: string;
  durationMs: number;
}

export interface LspLocationItem {
  filePath: string;
  line: number;
  character: number;
  endLine?: number;
  endCharacter?: number;
}

export interface LspLocationsResult {
  available: boolean;
  serverId: string | null;
  locations: LspLocationItem[];
  formatted: string;
  durationMs: number;
}

export interface LspSymbolItem {
  name: string;
  kind: string;
  filePath: string;
  line: number;
  character: number;
  containerName?: string;
}

export interface LspSymbolsResult {
  available: boolean;
  serverId: string | null;
  symbols: LspSymbolItem[];
  formatted: string;
  durationMs: number;
}

export interface LspHubOptions {
  traceBus?: TraceBus | null;
  specs?: LspServerSpec[];
  idleTimeoutMs?: number;
  requestTimeoutMs?: number;
  env?: Record<string, string>;
}

export interface PendingRpcRequest {
  method: string;
  startedAt: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

export interface OpenDocumentState {
  version: number;
  text: string;
}

export interface LspSessionStats {
  requestCount: number;
  totalLatencyMs: number;
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface LspServerSession {
  spec: LspServerSpec;
  workspaceRoot: string;
  executablePath: string;
  args: string[];
  subprocess: Bun.Subprocess<"pipe", "pipe", "pipe">;
  nextId: number;
  pending: Map<number, PendingRpcRequest>;
  openDocuments: Map<string, OpenDocumentState>;
  diagnosticsByUri: Map<string, LspDiagnosticItem[]>;
  diagnosticWaiters: Map<string, Array<(items: LspDiagnosticItem[]) => void>>;
  diagnosticSeq: Map<string, number>;
  readLoopPromise: Promise<void>;
  capabilities: Record<string, unknown>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  initialized: boolean;
  disposed: boolean;
}

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export type RequestStatsCallback = (
  serverId: string,
  method: string,
  durationMs: number,
  outcome: "ok" | "error",
  errorMessage?: string,
) => void;

export const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

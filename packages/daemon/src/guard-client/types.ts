import type { TraceBus } from "@batten/core";

export interface GuardCheckInput {
  tool: string;
  command?: string;
  paths?: string[];
  disabledRules?: string[];
}

export interface GuardCheckResult {
  available: boolean;
  action: "allow" | "deny" | "ask";
  rule: string | null;
  reason: string | null;
  durationUs: number;
  roundTripMs: number;
}

export interface GuardGlobInput {
  root: string;
  pattern: string;
  limit?: number;
}

export interface GuardGlobResult {
  available: boolean;
  files: string[];
  truncated: boolean;
  durationUs: number;
  roundTripMs: number;
}

export interface GuardGrepInput {
  root: string;
  path?: string;
  pattern: string;
  caseSensitive?: boolean;
  limit?: number;
}

export interface GuardGrepResult {
  available: boolean;
  matches: string[];
  truncated: boolean;
  durationUs: number;
  roundTripMs: number;
}

export interface GuardInventoryInput {
  root: string;
  hotspotLoc?: number;
  maxFiles?: number;
  maxSymbolsPerFile?: number;
  maxTodos?: number;
}

export interface GuardInventorySymbol {
  name: string;
  kind: string;
  line: number;
}

export interface GuardInventoryFileEntry {
  path: string;
  dir: string;
  loc: number;
  bytes: number;
  language: string;
  isHotspot: boolean;
  symbols: GuardInventorySymbol[];
}

export interface GuardInventoryTreeDir {
  dir: string;
  fileCount: number;
  totalLoc: number;
  hotspotCount: number;
}

export interface GuardInventoryHotspot {
  path: string;
  loc: number;
  bytes: number;
  language: string;
}

export interface GuardInventoryTodo {
  file: string;
  line: number;
  kind: "TODO" | "FIXME" | "HACK" | "XXX";
  text: string;
}

export interface GuardInventorySummary {
  totalFiles: number;
  totalLoc: number;
  totalBytes: number;
  hotspotCount: number;
  todoCount: number;
  truncated: boolean;
  languages: Record<string, { files: number; loc: number }>;
}

export interface GuardAuditInventory {
  root: string;
  hotspotThresholdLoc: number;
  summary: GuardInventorySummary;
  tree: GuardInventoryTreeDir[];
  files: GuardInventoryFileEntry[];
  hotspots: GuardInventoryHotspot[];
  todos: GuardInventoryTodo[];
}

export interface GuardInventoryResult {
  available: boolean;
  inventory: GuardAuditInventory | null;
  durationUs: number;
  roundTripMs: number;
}

export interface GuardClientOptions {
  traceBus?: TraceBus | null;
  requestTimeoutMs?: number;
  maxRespawnsPerWindow?: number;
  respawnWindowMs?: number;
}

export interface GuardMetrics {
  available: boolean;
  totalChecks: number;
  timeoutCount: number;
  errorCount: number;
  respawnCount: number;
  circuitOpen: boolean;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export interface PendingGuardRequest {
  kind: "guard" | "glob" | "grep" | "inventory";
  startedAt: number;
  tool: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

export interface WireGuardResponse {
  id: string;
  action?: "allow" | "deny" | "ask";
  rule?: string | null;
  reason?: string | null;
  duration_us?: number;
  ok?: boolean;
  files?: string[];
  matches?: string[];
  inventory?: GuardAuditInventory | null;
  truncated?: boolean;
  error?: string;
}

export const DEFAULT_GUARD_REQUEST_TIMEOUT_MS = 3000;
export const DEFAULT_SEARCH_REQUEST_TIMEOUT_MS = 10_000;
export const DEFAULT_INVENTORY_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RESPAWNS_PER_WINDOW = 5;
export const DEFAULT_RESPAWN_WINDOW_MS = 60_000;
export const MAX_LATENCY_SAMPLES = 512;

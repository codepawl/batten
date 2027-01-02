import { z } from "zod";

export const McpServerConfigSchema = z
  .object({
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    url: z.string().url().optional(),
    headers: z.record(z.string()).optional(),
    env: z.record(z.string()).optional(),
    enabled: z.boolean().optional(),
  })
  .passthrough();

export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export interface McpTargetSpec {
  id: string;
  label?: string;
  filePath: string;
  readOnly?: boolean;
}

export interface McpUnifiedServerEntry {
  serverName: string;
  sources: string[];
  scope: "shared" | "single_harness" | "canonical_only";
  hasConflict: boolean;
  changedKeys: string[];
  commandPreview: string | null;
  inCanonical: boolean;
  enabled: boolean;
  transport: "stdio" | "http";
  command: string | null;
  args: string[];
  url: string | null;
  envKeys: string[];
  headerKeys?: string[];
}

export type McpServerDriftStatus =
  | "in_sync"
  | "missing_in_target"
  | "extra_in_target"
  | "config_mismatch";

export interface McpServerDriftEntry {
  serverName: string;
  status: McpServerDriftStatus;
  changedKeys: string[];
}

export interface McpTargetDriftReport {
  id: string;
  label?: string;
  filePath: string;
  exists: boolean;
  readOnly?: boolean;
  inSync: boolean;
  servers: McpServerDriftEntry[];
}

export interface McpDriftReport {
  canonicalPath: string;
  canonicalCount: number;
  allInSync: boolean;
  targets: McpTargetDriftReport[];
  unifiedServers: McpUnifiedServerEntry[];
}

export interface McpTargetSyncResult {
  id: string;
  filePath: string;
  applied: boolean;
  added: string[];
  updated: string[];
  pruned: string[];
  unchanged: string[];
}

export interface McpImportResult {
  canonicalPath: string;
  imported: Array<{ serverName: string; sourceId: string }>;
  skippedExisting: string[];
  totalCanonical: number;
}

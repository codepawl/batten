import { z } from "zod";
import { SafeRelativeAuditDirSchema, SafeRelativeAuditPathSchema } from "./security";

export const AuditLensSchema = z.enum([
  "bugs",
  "missing_features",
  "security",
  "perf_bloat",
]);
export type AuditLens = z.infer<typeof AuditLensSchema>;

export const AUDIT_LENSES: readonly AuditLens[] = [
  "bugs",
  "missing_features",
  "security",
  "perf_bloat",
];

export function normalizeAuditLens(raw: string): AuditLens | null {
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  switch (normalized) {
    case "bugs":
    case "bug":
      return "bugs";
    case "missing_features":
    case "missing":
      return "missing_features";
    case "security":
    case "weakness/security":
    case "weakness_security":
      return "security";
    case "perf_bloat":
    case "perf/bloat":
    case "perf":
      return "perf_bloat";
    default:
      return null;
  }
}

export const AuditPrioritySchema = z.enum(["P0", "P1", "P2", "P3"]);
export type AuditPriority = z.infer<typeof AuditPrioritySchema>;

export const AUDIT_PRIORITIES: readonly AuditPriority[] = ["P0", "P1", "P2", "P3"];

export const AuditFindingStatusSchema = z.enum([
  "open",
  "skipped",
  "fixing",
  "verified",
  "reopened",
  "wont_fix",
]);
export type AuditFindingStatus = z.infer<typeof AuditFindingStatusSchema>;

export const AuditRunStatusSchema = z.enum([
  "snapshotting",
  "auditing",
  "synthesizing",
  "ready",
  "remediating",
  "completed",
  "failed",
  "cancelled",
]);
export type AuditRunStatus = z.infer<typeof AuditRunStatusSchema>;

export const AuditLanguageStatsSchema = z.object({
  files: z.number().int().nonnegative(),
  loc: z.number().int().nonnegative(),
});
export type AuditLanguageStats = z.infer<typeof AuditLanguageStatsSchema>;

export const AuditInventorySummarySchema = z.object({
  totalFiles: z.number().int().nonnegative(),
  totalLoc: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  hotspotCount: z.number().int().nonnegative(),
  todoCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
  languages: z.record(z.string(), AuditLanguageStatsSchema),
});
export type AuditInventorySummary = z.infer<typeof AuditInventorySummarySchema>;

export const AuditInventoryTreeEntrySchema = z.object({
  dir: SafeRelativeAuditDirSchema,
  fileCount: z.number().int().nonnegative(),
  totalLoc: z.number().int().nonnegative(),
  hotspotCount: z.number().int().nonnegative(),
});
export type AuditInventoryTreeEntry = z.infer<typeof AuditInventoryTreeEntrySchema>;

export const AuditSymbolOutlineSchema = z.object({
  name: z.string(),
  kind: z.string(),
  line: z.number().int().positive(),
});
export type AuditSymbolOutline = z.infer<typeof AuditSymbolOutlineSchema>;

export const AuditInventoryFileSchema = z.object({
  path: SafeRelativeAuditPathSchema,
  dir: SafeRelativeAuditDirSchema,
  loc: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  language: z.string(),
  isHotspot: z.boolean(),
  symbols: z.array(AuditSymbolOutlineSchema),
});
export type AuditInventoryFile = z.infer<typeof AuditInventoryFileSchema>;

export const AuditHotspotEntrySchema = z.object({
  path: SafeRelativeAuditPathSchema,
  loc: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  language: z.string(),
});
export type AuditHotspotEntry = z.infer<typeof AuditHotspotEntrySchema>;

export const AuditTodoKindSchema = z.enum(["TODO", "FIXME", "HACK", "XXX"]);
export type AuditTodoKind = z.infer<typeof AuditTodoKindSchema>;

export const AuditTodoEntrySchema = z.object({
  file: SafeRelativeAuditPathSchema,
  line: z.number().int().positive(),
  kind: AuditTodoKindSchema,
  text: z.string(),
});
export type AuditTodoEntry = z.infer<typeof AuditTodoEntrySchema>;

export const AuditInventorySchema = z.object({
  root: z.string(),
  hotspotThresholdLoc: z.number().int().positive(),
  summary: AuditInventorySummarySchema,
  tree: z.array(AuditInventoryTreeEntrySchema),
  files: z.array(AuditInventoryFileSchema),
  hotspots: z.array(AuditHotspotEntrySchema),
  todos: z.array(AuditTodoEntrySchema),
});
export type AuditInventory = z.infer<typeof AuditInventorySchema>;

export const StaticCheckSeveritySchema = z.enum(["error", "warning", "info"]);
export type StaticCheckSeverity = z.infer<typeof StaticCheckSeveritySchema>;

export const StaticCheckFindingSchema = z.object({
  id: z.string().min(1),
  tool: z.string().min(1),
  file: SafeRelativeAuditPathSchema.nullable(),
  line: z.number().int().positive().nullable(),
  column: z.number().int().positive().nullable(),
  severity: StaticCheckSeveritySchema,
  code: z.string().nullable(),
  message: z.string(),
});
export type StaticCheckFinding = z.infer<typeof StaticCheckFindingSchema>;

export const AuditStaticCheckResultSummarySchema = z.object({
  name: z.string(),
  passed: z.boolean(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().nonnegative(),
  findingCount: z.number().int().nonnegative(),
});
export type AuditStaticCheckResultSummary = z.infer<
  typeof AuditStaticCheckResultSummarySchema
>;

export const AuditRepoGraphOrphanFileSchema = z.object({
  path: SafeRelativeAuditPathSchema,
  loc: z.number().int().nonnegative(),
  reason: z.string(),
});
export type AuditRepoGraphOrphanFile = z.infer<typeof AuditRepoGraphOrphanFileSchema>;

export const AuditRepoGraphUnusedExportSchema = z.object({
  file: SafeRelativeAuditPathSchema,
  symbol: z.string().min(1),
  line: z.number().int().positive(),
  kind: z.string(),
});
export type AuditRepoGraphUnusedExport = z.infer<typeof AuditRepoGraphUnusedExportSchema>;

export const AuditRepoGraphUnusedDepSchema = z.object({
  manifest: SafeRelativeAuditPathSchema,
  name: z.string().min(1),
  section: z.enum(["dependencies", "devDependencies"]),
});
export type AuditRepoGraphUnusedDep = z.infer<typeof AuditRepoGraphUnusedDepSchema>;

export const AuditRepoGraphWiringGapSchema = z.object({
  kind: z.enum(["uncalled_route", "unread_setting", "unwired_module"]),
  target: z.string().min(1),
  definedIn: SafeRelativeAuditPathSchema,
  detail: z.string(),
});
export type AuditRepoGraphWiringGap = z.infer<typeof AuditRepoGraphWiringGapSchema>;

export const AuditRepoGraphSchema = z.object({
  scannedFiles: z.number().int().nonnegative(),
  entrypoints: z.array(SafeRelativeAuditPathSchema),
  orphanFiles: z.array(AuditRepoGraphOrphanFileSchema),
  unusedExports: z.array(AuditRepoGraphUnusedExportSchema),
  unusedDependencies: z.array(AuditRepoGraphUnusedDepSchema),
  wiringGaps: z.array(AuditRepoGraphWiringGapSchema),
  durationMs: z.number().nonnegative(),
});
export type AuditRepoGraph = z.infer<typeof AuditRepoGraphSchema>;

export const AuditArchitectureReportSchema = z.object({
  generatedAt: z.string().min(1),
  model: z.string(),
  summary: z.string(),
  wiringGaps: z.array(
    z.object({
      title: z.string(),
      severity: z.enum(["high", "medium", "low"]),
      modules: z.array(z.string()),
      evidence: z.string(),
      recommendation: z.string(),
    }),
  ),
  pruneAndOffload: z.array(
    z.object({
      title: z.string(),
      impact: z.enum(["high", "medium", "low"]),
      targets: z.array(z.string()),
      evidence: z.string(),
      action: z.enum(["delete", "merge", "offload", "lazy_load"]),
    }),
  ),
  systemOptimizations: z.array(
    z.object({
      title: z.string(),
      impact: z.enum(["high", "medium", "low"]),
      modules: z.array(z.string()),
      evidence: z.string(),
      recommendation: z.string(),
    }),
  ),
  featureProposals: z.array(
    z.object({
      title: z.string(),
      leverage: z.enum(["high", "medium", "low"]),
      connectsModules: z.array(z.string()),
      userPain: z.string(),
      minimalScope: z.string(),
    }),
  ),
});
export type AuditArchitectureReport = z.infer<typeof AuditArchitectureReportSchema>;

export const AuditSnapshotSchema = z.object({
  capturedAt: z.string().min(1),
  workingDirectory: z.string().min(1),
  source: z.enum(["native", "fallback"]),
  inventory: AuditInventorySchema,
  staticChecks: z.object({
    passed: z.boolean(),
    durationMs: z.number().nonnegative(),
    results: z.array(AuditStaticCheckResultSummarySchema),
    findings: z.array(StaticCheckFindingSchema),
  }),
  repoGraph: AuditRepoGraphSchema.optional(),
  architectureReport: AuditArchitectureReportSchema.nullable().optional(),
});
export type AuditSnapshot = z.infer<typeof AuditSnapshotSchema>;

export const AuditShardStatusSchema = z.enum(["queued", "running", "completed", "failed"]);
export type AuditShardStatus = z.infer<typeof AuditShardStatusSchema>;

export const AuditShardSchema = z.object({
  id: z.string().min(1),
  index: z.number().int().nonnegative(),
  moduleName: z.string(),
  dirPrefix: SafeRelativeAuditDirSchema,
  files: z.array(SafeRelativeAuditPathSchema),
  totalLoc: z.number().int().nonnegative(),
  lens: AuditLensSchema,
  status: AuditShardStatusSchema,
  workerProviderId: z.string(),
  workerModel: z.string(),
  findingCount: z.number().int().nonnegative(),
  error: z.string().nullable().optional(),
});
export type AuditShard = z.infer<typeof AuditShardSchema>;

export const AuditFindingSourceSchema = z.enum([
  "static_check",
  "secret_scan",
  "ai_worker",
]);
export type AuditFindingSource = z.infer<typeof AuditFindingSourceSchema>;

export const AuditFindingRecordSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  threadId: z.string().nullable(),
  source: AuditFindingSourceSchema,
  lens: AuditLensSchema,
  priority: AuditPrioritySchema,
  status: AuditFindingStatusSchema,
  selected: z.boolean(),
  rootCauseKey: z.string().min(1),
  title: z.string().min(1),
  description: z.string(),
  file: SafeRelativeAuditPathSchema,
  line: z.number().int().positive(),
  lineEnd: z.number().int().positive().nullable(),
  snippet: z.string(),
  ownedPaths: z.array(SafeRelativeAuditPathSchema),
  evidenceVerified: z.boolean(),
  mergedCount: z.number().int().positive(),
  lenses: z.array(AuditLensSchema),
  reportedBy: z.array(z.string()),
  swarmId: z.string().nullable(),
  waveIndex: z.number().int().nonnegative().nullable(),
  reopenedReason: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type AuditFindingRecord = z.infer<typeof AuditFindingRecordSchema>;

export const AuditWaveStatusSchema = z.enum([
  "queued",
  "running",
  "verifying",
  "completed",
  "failed",
]);
export type AuditWaveStatus = z.infer<typeof AuditWaveStatusSchema>;

export const AuditWaveCriticVerdictSchema = z.enum([
  "clean",
  "bug",
  "skipped",
  "error",
]);
export type AuditWaveCriticVerdict = z.infer<typeof AuditWaveCriticVerdictSchema>;

export const AuditWaveRecordSchema = z.object({
  waveIndex: z.number().int().nonnegative(),
  status: AuditWaveStatusSchema,
  swarmId: z.string().nullable(),
  findingIds: z.array(z.string()),
  ownedPaths: z.array(SafeRelativeAuditPathSchema),
  verifiedIds: z.array(z.string()),
  reopenedIds: z.array(z.string()),
  verifyPassed: z.boolean().nullable(),
  criticVerdict: AuditWaveCriticVerdictSchema.nullable(),
  summary: z.string(),
});
export type AuditWaveRecord = z.infer<typeof AuditWaveRecordSchema>;

export const AuditPriorityCountsSchema = z.object({
  P0: z.number().int().nonnegative().default(0),
  P1: z.number().int().nonnegative().default(0),
  P2: z.number().int().nonnegative().default(0),
  P3: z.number().int().nonnegative().default(0),
});
export type AuditPriorityCounts = z.infer<typeof AuditPriorityCountsSchema>;

export const AuditRunCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  open: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  fixing: z.number().int().nonnegative(),
  verified: z.number().int().nonnegative(),
  reopened: z.number().int().nonnegative(),
  wontFix: z.number().int().nonnegative().default(0),
  byPriority: AuditPriorityCountsSchema,
});
export type AuditRunCounts = z.infer<typeof AuditRunCountsSchema>;

export const AuditRunRecordSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().nullable(),
  workingDirectory: z.string().min(1),
  status: AuditRunStatusSchema,
  lenses: z.array(AuditLensSchema),
  driverProfileId: z.string(),
  model: z.string(),
  snapshot: AuditSnapshotSchema.nullable(),
  postSnapshot: AuditSnapshotSchema.nullable(),
  shards: z.array(AuditShardSchema),
  waves: z.array(AuditWaveRecordSchema),
  counts: AuditRunCountsSchema,
  rejectedFindingsCount: z.number().int().nonnegative(),
  totalCostUsd: z.number().nonnegative(),
  error: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  completedAt: z.string().nullable(),
});
export type AuditRunRecord = z.infer<typeof AuditRunRecordSchema>;

export const AuditWsEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("audit_updated"),
    runId: z.string().min(1),
    threadId: z.string().nullable(),
    run: AuditRunRecordSchema,
  }),
  z.object({
    type: z.literal("audit_findings_updated"),
    runId: z.string().min(1),
    threadId: z.string().nullable(),
    findings: z.array(AuditFindingRecordSchema),
  }),
]);
export type AuditWsEvent = z.infer<typeof AuditWsEventSchema>;

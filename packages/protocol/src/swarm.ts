import { z } from "zod";
import { SafeGitBranchNameSchema, SafeRelativeAuditPathSchema } from "./security";

export const SwarmPresetSchema = z.enum(["guided_auto", "builder_balanced", "pro_custom"]);
export type SwarmPreset = z.infer<typeof SwarmPresetSchema>;

export const SwarmRunStatusSchema = z.enum([
  "planning",
  "running",
  "verifying",
  "merging",
  "completed",
  "failed",
  "cancelled",
]);
export type SwarmRunStatus = z.infer<typeof SwarmRunStatusSchema>;

export const SwarmWorkerStatusSchema = z.enum([
  "queued",
  "running",
  "verifying",
  "passed",
  "failed",
  "merged",
  "blocked",
  "cancelled",
]);
export type SwarmWorkerStatus = z.infer<typeof SwarmWorkerStatusSchema>;

export const SwarmWorkerRecordSchema = z.object({
  id: z.string().min(1),
  role: z.string().min(1),
  title: z.string().min(1),
  prompt: z.string().min(1),
  ownedPaths: z.array(SafeRelativeAuditPathSchema).default([]),
  providerId: z.string().min(1),
  model: z.string().min(1),
  worktreeThreadId: z.string().min(1),
  worktreePath: z.string().nullable().default(null),
  branchName: SafeGitBranchNameSchema.nullable().default(null),
  status: SwarmWorkerStatusSchema,
  summary: z.string().default(""),
  verifyPassed: z.boolean().nullable().default(null),
  verifySummary: z.string().default(""),
  diffFilesCount: z.number().int().nonnegative().default(0),
  additions: z.number().int().nonnegative().default(0),
  deletions: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative().default(0),
  durationMs: z.number().nonnegative().default(0),
  error: z.string().nullable().default(null),
});
export type SwarmWorkerRecord = z.infer<typeof SwarmWorkerRecordSchema>;

export const SwarmRunRecordSchema = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  branchId: z.string().min(1),
  goal: z.string().min(1),
  preset: SwarmPresetSchema,
  status: SwarmRunStatusSchema,
  plannerProviderId: z.string().min(1),
  plannerModel: z.string().min(1),
  workerProviderId: z.string().min(1),
  workerModel: z.string().min(1),
  verifierProviderId: z.string().min(1),
  verifierModel: z.string().min(1),
  maxParallelWorkers: z.number().int().positive().max(8),
  workers: z.array(SwarmWorkerRecordSchema).default([]),
  verifierVerdict: z.enum(["pass", "warn", "fail"]).optional(),
  verifierSummary: z.string().optional(),
  mergedBranches: z.array(SafeGitBranchNameSchema).default([]),
  blockedBranches: z.array(SafeGitBranchNameSchema).default([]),
  totalCostUsd: z.number().nonnegative().default(0),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  completedAt: z.string().optional(),
  error: z.string().optional(),
});
export type SwarmRunRecord = z.infer<typeof SwarmRunRecordSchema>;

import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type {
  AuditFindingRecord,
  AuditRunRecord,
  ExecutionMode,
  ProjectConfig,
  ReasoningEffort,
  SessionNode,
  ThreadTask,
  ThreadTaskStatus,
} from "@batten/protocol";
import type { ScheduleRecord, ScheduleStatus } from "./scheduler";
import { AuditRepo } from "./session-store/audit-repo";
import { CheckpointRepo } from "./session-store/checkpoint-repo";
import { OpsRepo } from "./session-store/ops-repo";
import { ProjectTaskRepo } from "./session-store/project-task-repo";
import {
  configurePragmas,
  getPragmaValue,
  initializeSchema,
} from "./session-store/schema";
import {
  exportJsonl,
  exportMarkdown,
  listRecentUserPrompts,
  searchText,
} from "./session-store/search-and-export";
import { ThreadNodeRepo } from "./session-store/thread-node-repo";
import type {
  AppendNodeInput,
  BranchRecord,
  CreateAuditRunInput,
  CreateThreadInput,
  ForkBranchInput,
  GoalRunRecord,
  ListAuditFindingsFilter,
  ListAuditRunsFilter,
  PendingWakeupRecord,
  PersistedBackgroundTaskRecord,
  ReconcileInterruptedAuditsResult,
  SearchHit,
  ThreadRecord,
  TransitionAuditFindingsInput,
  TurnCheckpointRecord,
  UpdateAuditFindingPatch,
  UpdateAuditRunPatch,
  UpdateThreadPatch,
  UpsertAuditFindingInput,
  UsageSummary,
} from "./session-store/types";
import { summarizeUsage } from "./session-store/usage-analytics";

export type {
  AppendNodeInput,
  BranchRecord,
  CreateAuditRunInput,
  CreateThreadInput,
  ForkBranchInput,
  GoalRunRecord,
  ListAuditFindingsFilter,
  ListAuditRunsFilter,
  ModelUsageSummary,
  PendingWakeupRecord,
  PersistedBackgroundTaskRecord,
  ProviderUsageSummary,
  RecentUsageEntry,
  ReconcileInterruptedAuditsResult,
  SearchHit,
  ThreadRecord,
  ToolActivityBucket,
  ToolActivitySummary,
  TopThreadUsage,
  TransitionAuditFindingsInput,
  TurnCheckpointRecord,
  UpdateAuditFindingPatch,
  UpdateAuditRunPatch,
  UpdateThreadPatch,
  UpsertAuditFindingInput,
  UsageSummary,
  UsageTimeBucket,
} from "./session-store/types";

export class SqliteSessionStore {
  private readonly database: Database;
  private readonly databasePath: string;
  private readonly threads: ThreadNodeRepo;
  private readonly projectTasks: ProjectTaskRepo;
  private readonly checkpoints: CheckpointRepo;
  private readonly ops: OpsRepo;
  private readonly audits: AuditRepo;

  constructor(databasePath: string) {
    this.databasePath = databasePath;
    if (databasePath !== ":memory:") {
      mkdirSync(dirname(databasePath), { recursive: true });
    }
    this.database = new Database(databasePath, { create: true });
    configurePragmas(this.database);
    initializeSchema(this.database);
    this.threads = new ThreadNodeRepo(this.database);
    this.projectTasks = new ProjectTaskRepo(this.database);
    this.checkpoints = new CheckpointRepo(this.database, (threadId, branchId, includeUndone) =>
      this.threads.getBranchNodes(threadId, branchId, includeUndone),
    );
    this.ops = new OpsRepo(this.database);
    this.audits = new AuditRepo(this.database);
  }

  getPragmaValue(pragmaName: string): unknown {
    return getPragmaValue(this.database, pragmaName);
  }

  getNodePayloadCodec(nodeId: string): string | null {
    return this.threads.getNodePayloadCodec(nodeId);
  }

  createThread(input: CreateThreadInput): ThreadRecord {
    return this.threads.createThread(input);
  }

  listThreads(): ThreadRecord[] {
    return this.threads.listThreads();
  }

  getThread(threadId: string): ThreadRecord | null {
    return this.threads.getThread(threadId);
  }

  listBranches(threadId: string): BranchRecord[] {
    return this.threads.listBranches(threadId);
  }

  recordThreadModelSelection(
    threadId: string,
    selection: {
      profileId: string | null;
      model?: string | null;
      effort?: ReasoningEffort | null;
    },
  ): ThreadRecord | null {
    return this.threads.recordThreadModelSelection(threadId, selection);
  }

  updateThreadMetadata(threadId: string, patch: UpdateThreadPatch): ThreadRecord | null {
    return this.threads.updateThreadMetadata(threadId, patch);
  }

  updateThreadTitle(threadId: string, title: string): ThreadRecord | null {
    return this.threads.updateThreadTitle(threadId, title);
  }

  switchBranch(threadId: string, branchId: string): ThreadRecord {
    return this.threads.switchBranch(threadId, branchId);
  }

  deleteThread(threadId: string): boolean {
    return this.threads.deleteThread(threadId);
  }

  appendNode(input: AppendNodeInput): SessionNode {
    return this.threads.appendNode(input);
  }

  getNode(nodeId: string): SessionNode | null {
    return this.threads.getNode(nodeId);
  }

  getBranchPath(nodeId: string, includeUndone = false): SessionNode[] {
    return this.threads.getBranchPath(nodeId, includeUndone);
  }

  getBranchNodes(threadId: string, branchId?: string, includeUndone = false): SessionNode[] {
    return this.threads.getBranchNodes(threadId, branchId, includeUndone);
  }

  updateNodePayload(nodeId: string, payload: Record<string, unknown>): boolean {
    return this.threads.updateNodePayload(nodeId, payload);
  }

  forkBranch(input: ForkBranchInput): BranchRecord {
    return this.threads.forkBranch(input);
  }

  getDatabase(): Database {
    return this.database;
  }

  searchText(
    query: string,
    limit = 20,
    options?: { threadId?: string; workingDirectory?: string },
  ): SearchHit[] {
    return searchText(this.database, query, limit, options);
  }

  listRecentUserPrompts(options?: {
    threadId?: string;
    workingDirectory?: string;
    prefix?: string;
    limit?: number;
  }): string[] {
    return listRecentUserPrompts(this.database, options);
  }

  exportJsonl(threadId: string, branchId?: string): string {
    return exportJsonl(this.threads, threadId, branchId);
  }

  exportMarkdown(threadId: string, branchId?: string): string {
    return exportMarkdown(this.threads, threadId, branchId);
  }

  summarizeUsage(options?: {
    sinceIso?: string;
    recentLimit?: number;
    bucketGranularity?: "hour" | "day";
    bucketCount?: number;
    nowMs?: number;
  }): UsageSummary {
    return summarizeUsage(this.database, options);
  }

  truncateBranchAfterNode(
    threadId: string,
    branchId: string,
    keepThroughNodeId: string,
  ): { removedCount: number; nodes: SessionNode[] } {
    return this.threads.truncateBranchAfterNode(threadId, branchId, keepThroughNodeId);
  }

  updateUserNodeText(
    threadId: string,
    branchId: string,
    nodeId: string,
    text: string,
  ): SessionNode | null {
    return this.threads.updateUserNodeText(threadId, branchId, nodeId, text);
  }

  reconcileInterruptedTurns(
    reason: "daemon_restarted" | "user_stopped" | "redirect" = "daemon_restarted",
    onlyThreadId?: string,
  ): number {
    return this.threads.reconcileInterruptedTurns(reason, onlyThreadId);
  }

  getProjectConfig(projectKey: string): ProjectConfig | null {
    return this.projectTasks.getProjectConfig(projectKey);
  }

  upsertProjectConfig(
    projectKey: string,
    patch: {
      displayName?: string | null;
      additionalDirectories?: string[];
      instructions?: string;
      readRepoAgentsMd?: boolean;
      defaultModel?: string | null;
      defaultEffort?: ReasoningEffort | null;
      defaultMode?: ExecutionMode | null;
    },
  ): ProjectConfig {
    return this.projectTasks.upsertProjectConfig(projectKey, patch);
  }

  listProjectConfigs(): ProjectConfig[] {
    return this.projectTasks.listProjectConfigs();
  }

  listThreadTasks(threadId: string): ThreadTask[] {
    return this.projectTasks.listThreadTasks(threadId);
  }

  createThreadTask(input: {
    threadId: string;
    title: string;
    verifyCommand?: string | null;
  }): ThreadTask {
    return this.projectTasks.createThreadTask(input);
  }

  updateThreadTask(
    threadId: string,
    taskId: string,
    patch: {
      title?: string;
      status?: ThreadTaskStatus;
      verifyCommand?: string | null;
      lastEvidence?: string | null;
    },
  ): ThreadTask | null {
    return this.projectTasks.updateThreadTask(threadId, taskId, patch);
  }

  deleteThreadTask(threadId: string, taskId: string): boolean {
    return this.projectTasks.deleteThreadTask(threadId, taskId);
  }

  replaceThreadTasks(
    threadId: string,
    items: Array<{
      title: string;
      status: ThreadTaskStatus;
      evidence?: string | null;
    }>,
  ): ThreadTask[] {
    return this.projectTasks.replaceThreadTasks(threadId, items);
  }

  createTurnCheckpoint(input: {
    threadId: string;
    branchId: string;
    turnId: string;
    userNodeId: string;
    preSnapshotRef: string | null;
    promptText: string;
  }): TurnCheckpointRecord {
    return this.checkpoints.createTurnCheckpoint(input);
  }

  completeTurnCheckpoint(
    checkpointId: string,
    input: { assistantNodeId: string | null; postSnapshotRef: string | null },
  ): void {
    this.checkpoints.completeTurnCheckpoint(checkpointId, input);
  }

  listTurnCheckpoints(threadId: string, branchId: string): TurnCheckpointRecord[] {
    return this.checkpoints.listTurnCheckpoints(threadId, branchId);
  }

  undoLatestTurnCheckpoint(
    threadId: string,
    branchId: string,
    targetUserNodeId?: string,
  ): { checkpoint: TurnCheckpointRecord; undoneCount: number } | null {
    return this.checkpoints.undoLatestTurnCheckpoint(threadId, branchId, targetUserNodeId);
  }

  redoLatestTurnCheckpoint(
    threadId: string,
    branchId: string,
  ): { checkpoint: TurnCheckpointRecord; restoredCount: number } | null {
    return this.checkpoints.redoLatestTurnCheckpoint(threadId, branchId);
  }

  upsertSchedule(record: ScheduleRecord): void {
    this.ops.upsertSchedule(record);
  }

  getSchedule(id: string): ScheduleRecord | null {
    return this.ops.getSchedule(id);
  }

  listSchedules(filter?: { threadId?: string; status?: ScheduleStatus }): ScheduleRecord[] {
    return this.ops.listSchedules(filter);
  }

  deleteSchedule(id: string): boolean {
    return this.ops.deleteSchedule(id);
  }

  upsertGoalRun(record: GoalRunRecord): void {
    this.ops.upsertGoalRun(record);
  }

  getLatestGoalRun(threadId: string): GoalRunRecord | null {
    return this.ops.getLatestGoalRun(threadId);
  }

  listActiveGoalRuns(): GoalRunRecord[] {
    return this.ops.listActiveGoalRuns();
  }

  listRunningOrPausedGoalRuns(): GoalRunRecord[] {
    return this.ops.listRunningOrPausedGoalRuns();
  }

  reconcileInterruptedGoalRuns(): number {
    return this.ops.reconcileInterruptedGoalRuns();
  }

  enqueuePendingWakeup(record: PendingWakeupRecord): void {
    this.ops.enqueuePendingWakeup(record);
  }

  takePendingWakeups(threadId: string, branchId: string): PendingWakeupRecord[] {
    return this.ops.takePendingWakeups(threadId, branchId);
  }

  listPendingWakeupScopes(): Array<{ threadId: string; branchId: string }> {
    return this.ops.listPendingWakeupScopes();
  }

  upsertBackgroundTask(snapshot: PersistedBackgroundTaskRecord): void {
    this.ops.upsertBackgroundTask(snapshot);
  }

  listBackgroundTasks(filter?: {
    threadId?: string;
    includeFinished?: boolean;
  }): PersistedBackgroundTaskRecord[] {
    return this.ops.listBackgroundTasks(filter);
  }

  reconcileInterruptedBackgroundTasks(): number {
    return this.ops.reconcileInterruptedBackgroundTasks();
  }

  createAuditRun(input: CreateAuditRunInput): AuditRunRecord {
    return this.audits.createAuditRun(input);
  }

  updateAuditRun(runId: string, patch: UpdateAuditRunPatch): AuditRunRecord | null {
    return this.audits.updateAuditRun(runId, patch);
  }

  getAuditRun(runId: string): AuditRunRecord | null {
    return this.audits.getAuditRun(runId);
  }

  listAuditRuns(filter?: ListAuditRunsFilter): AuditRunRecord[] {
    return this.audits.listAuditRuns(filter);
  }

  deleteAuditRun(runId: string): boolean {
    return this.audits.deleteAuditRun(runId);
  }

  upsertAuditFindings(findings: UpsertAuditFindingInput[]): AuditFindingRecord[] {
    return this.audits.upsertAuditFindings(findings);
  }

  listAuditFindings(runId: string, filter?: ListAuditFindingsFilter): AuditFindingRecord[] {
    return this.audits.listAuditFindings(runId, filter);
  }

  getAuditFinding(findingId: string, runId?: string): AuditFindingRecord | null {
    return this.audits.getAuditFinding(findingId, runId);
  }

  updateAuditFinding(
    findingId: string,
    patch: UpdateAuditFindingPatch,
    runId?: string,
  ): AuditFindingRecord | null {
    return this.audits.updateAuditFinding(findingId, patch, runId);
  }

  bulkSelectAuditFindings(
    runId: string,
    findingIds: string[],
    selected: boolean,
  ): AuditFindingRecord[] {
    return this.audits.bulkSelectAuditFindings(runId, findingIds, selected);
  }

  transitionAuditFindingsStatus(
    runId: string,
    findingIds: string[],
    input: TransitionAuditFindingsInput,
  ): AuditFindingRecord[] {
    return this.audits.transitionAuditFindingsStatus(runId, findingIds, input);
  }

  reconcileInterruptedAudits(): ReconcileInterruptedAuditsResult {
    return this.audits.reconcileInterruptedAudits();
  }

  private measureDatabaseBytes(): number {
    if (this.databasePath === ":memory:") {
      return 0;
    }
    let total = 0;
    for (const candidate of [
      this.databasePath,
      `${this.databasePath}-wal`,
      `${this.databasePath}-shm`,
    ]) {
      try {
        if (existsSync(candidate)) {
          total += statSync(candidate).size;
        }
      } catch {
        // Ignore transient stat failures on WAL/SHM sidecars.
      }
    }
    return total;
  }

  compactStorage(): { beforeBytes: number; afterBytes: number } {
    const beforeBytes = this.measureDatabaseBytes();
    this.checkpoint();
    this.database.exec("VACUUM;");
    this.checkpoint();
    const afterBytes = this.measureDatabaseBytes();
    return { beforeBytes, afterBytes };
  }

  checkpoint(): void {
    this.database.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  }

  close(): void {
    this.database.close();
  }
}

import { normalizeAuditLens } from "@batten/protocol";
import {
  resolveProjectDisplayDirectory,
  type AuditFindingRecord,
  type AuditFindingStatus,
  type AuditLens,
  type AuditPriority,
  type AuditRunRecord,
  type AuditRunStatus,
  type LiveDiffResponse,
  type ProjectInspection,
  type ThreadRecord,
} from "./types";

export type AuditFilterKey = "all" | "open" | "p0_p1" | "selected";

export interface AuditFindingsSummary {
  total: number;
  open: number;
  skipped: number;
  fixing: number;
  verified: number;
  reopened: number;
  wontFix: number;
  selectedCount: number;
  actionableSelectedCount: number;
  selectableCount: number;
  byPriority: Record<AuditPriority, number>;
  rejectedFindingsCount: number;
}

export interface RemediationGitReadiness {
  ready: boolean;
  reason: string | null;
}

export interface ParsedAuditSlashCommand {
  ok: true;
  staticOnly: boolean;
  architect?: boolean;
  lenses?: AuditLens[];
  hotspotLoc?: number;
}

export interface ParsedAuditSlashError {
  ok: false;
  error: string;
}

const PRIORITY_RANK: Record<AuditPriority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

const STATUS_RANK: Record<AuditFindingStatus, number> = {
  open: 0,
  reopened: 1,
  fixing: 2,
  skipped: 3,
  verified: 4,
  wont_fix: 5,
};

export function normalizeAuditDirectoryKey(directory: string | null | undefined): string {
  const trimmed = directory?.trim() ?? "";
  if (!trimmed) {
    return "";
  }
  const display = resolveProjectDisplayDirectory(trimmed);
  return display.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function auditScopeKeyForThread(
  thread: Pick<ThreadRecord, "id" | "workingDirectory"> | null | undefined,
  isScratch: boolean,
): string {
  if (!thread) {
    return "";
  }
  if (isScratch) {
    return `thread:${thread.id}`;
  }
  const dirKey = normalizeAuditDirectoryKey(thread.workingDirectory);
  return dirKey ? `dir:${dirKey}` : `thread:${thread.id}`;
}

export function buildAuditQueryForThread(
  thread: Pick<ThreadRecord, "id" | "workingDirectory"> | null | undefined,
  options: { isScratch: boolean; hasThreadAuditRun?: boolean },
): { threadId?: string; workingDirectory?: string; scope: "exact" | "project" } | null {
  if (!thread) {
    return null;
  }
  if (options.isScratch) {
    if (!options.hasThreadAuditRun) {
      return null;
    }
    return { threadId: thread.id, scope: "exact" };
  }
  const workingDirectory = resolveProjectDisplayDirectory(thread.workingDirectory);
  if (!workingDirectory) {
    return { threadId: thread.id, scope: "exact" };
  }
  return {
    workingDirectory,
    threadId: thread.id,
    scope: "project",
  };
}

const AUDIT_RUN_PHASE_RANK: Record<AuditRunStatus, number> = {
  snapshotting: 0,
  auditing: 1,
  synthesizing: 2,
  ready: 3,
  remediating: 4,
  completed: 5,
  failed: 5,
  cancelled: 5,
};

export function shouldAcceptIncomingAuditRun(
  existing: Pick<AuditRunRecord, "status" | "updatedAt"> | undefined | null,
  incoming: Pick<AuditRunRecord, "status" | "updatedAt">,
): boolean {
  if (!existing) {
    return true;
  }
  const existingRank = AUDIT_RUN_PHASE_RANK[existing.status];
  const incomingRank = AUDIT_RUN_PHASE_RANK[incoming.status];
  if (incoming.updatedAt < existing.updatedAt && incomingRank <= existingRank) {
    return false;
  }
  if (incomingRank < existingRank && incoming.updatedAt <= existing.updatedAt) {
    return false;
  }
  if (existingRank >= 5 && incomingRank < 5 && incoming.updatedAt <= existing.updatedAt) {
    return false;
  }
  return true;
}

export function matchesAuditRunForThread(
  run: Pick<AuditRunRecord, "threadId" | "workingDirectory">,
  thread: Pick<ThreadRecord, "id" | "workingDirectory"> | null | undefined,
  isScratch: boolean,
): boolean {
  if (!thread) {
    return false;
  }
  if (run.threadId && run.threadId === thread.id) {
    return true;
  }
  if (isScratch) {
    return false;
  }
  const runDir = normalizeAuditDirectoryKey(run.workingDirectory);
  const threadDir = normalizeAuditDirectoryKey(thread.workingDirectory);
  return Boolean(runDir && threadDir && runDir === threadDir);
}

export function isAuditRunActive(status: AuditRunStatus | null | undefined): boolean {
  return (
    status === "snapshotting" ||
    status === "auditing" ||
    status === "synthesizing" ||
    status === "remediating"
  );
}

export function isActionableFinding(
  finding: Pick<AuditFindingRecord, "status">,
): boolean {
  return finding.status === "open" || finding.status === "reopened";
}

export function isSelectableFinding(
  finding: Pick<AuditFindingRecord, "status">,
): boolean {
  return (
    finding.status === "open" ||
    finding.status === "reopened" ||
    finding.status === "skipped"
  );
}

export function filterAuditFindings(
  findings: readonly AuditFindingRecord[],
  filter: AuditFilterKey,
): AuditFindingRecord[] {
  let matched: AuditFindingRecord[];
  switch (filter) {
    case "open":
      matched = findings.filter(
        (entry) => entry.status === "open" || entry.status === "reopened",
      );
      break;
    case "p0_p1":
      matched = findings.filter(
        (entry) => entry.priority === "P0" || entry.priority === "P1",
      );
      break;
    case "selected":
      matched = findings.filter((entry) => entry.selected);
      break;
    case "all":
    default:
      matched = [...findings];
      break;
  }
  return sortAuditFindings(matched);
}

export function sortAuditFindings(
  findings: readonly AuditFindingRecord[],
): AuditFindingRecord[] {
  return [...findings].sort((left, right) => {
    const priorityDiff = PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
    if (priorityDiff !== 0) {
      return priorityDiff;
    }
    const statusDiff = STATUS_RANK[left.status] - STATUS_RANK[right.status];
    if (statusDiff !== 0) {
      return statusDiff;
    }
    const fileDiff = left.file.localeCompare(right.file);
    if (fileDiff !== 0) {
      return fileDiff;
    }
    return left.line - right.line;
  });
}

export function summarizeAuditFindings(
  findings: readonly AuditFindingRecord[],
  run: Pick<AuditRunRecord, "counts" | "rejectedFindingsCount"> | null | undefined,
): AuditFindingsSummary {
  const byPriority: Record<AuditPriority, number> = { P0: 0, P1: 0, P2: 0, P3: 0 };
  let open = 0;
  let skipped = 0;
  let fixing = 0;
  let verified = 0;
  let reopened = 0;
  let wontFix = 0;
  let selectedCount = 0;
  let actionableSelectedCount = 0;
  let selectableCount = 0;

  if (findings.length === 0 && run?.counts && run.counts.total > 0) {
    return {
      total: run.counts.total,
      open: run.counts.open,
      skipped: run.counts.skipped,
      fixing: run.counts.fixing,
      verified: run.counts.verified,
      reopened: run.counts.reopened,
      wontFix: run.counts.wontFix ?? 0,
      selectedCount: 0,
      actionableSelectedCount: 0,
      selectableCount: run.counts.open + run.counts.reopened + run.counts.skipped,
      byPriority: {
        P0: run.counts.byPriority.P0 ?? 0,
        P1: run.counts.byPriority.P1 ?? 0,
        P2: run.counts.byPriority.P2 ?? 0,
        P3: run.counts.byPriority.P3 ?? 0,
      },
      rejectedFindingsCount: run.rejectedFindingsCount ?? 0,
    };
  }

  for (const finding of findings) {
    byPriority[finding.priority] = (byPriority[finding.priority] ?? 0) + 1;
    switch (finding.status) {
      case "open":
        open += 1;
        break;
      case "skipped":
        skipped += 1;
        break;
      case "fixing":
        fixing += 1;
        break;
      case "verified":
        verified += 1;
        break;
      case "reopened":
        reopened += 1;
        break;
      case "wont_fix":
        wontFix += 1;
        break;
    }
    if (finding.selected) {
      selectedCount += 1;
      if (isActionableFinding(finding)) {
        actionableSelectedCount += 1;
      }
    }
    if (isSelectableFinding(finding)) {
      selectableCount += 1;
    }
  }

  return {
    total: findings.length,
    open,
    skipped,
    fixing,
    verified,
    reopened,
    wontFix,
    selectedCount,
    actionableSelectedCount,
    selectableCount,
    byPriority,
    rejectedFindingsCount: run?.rejectedFindingsCount ?? 0,
  };
}

export function evaluateRemediationGitReadiness(input: {
  workingDirectory?: string | null;
  isScratch?: boolean;
  liveDiff?: Pick<LiveDiffResponse, "isGitRepo" | "repoRoot"> | null;
  projectInspection?: Pick<ProjectInspection, "isGitRepo" | "canWorktree" | "branch"> | null;
}): RemediationGitReadiness {
  const dir = input.workingDirectory?.trim() ?? "";
  if (!dir || input.isScratch) {
    return {
      ready: false,
      reason: "Open a project repository thread to remediate findings in Swarm or Waves.",
    };
  }
  if (input.liveDiff && !input.liveDiff.isGitRepo) {
    return {
      ready: false,
      reason:
        "Workspace is not a Git repository. Initialize Git with at least one commit to enable Swarm or Wave remediation.",
    };
  }
  if (input.projectInspection && !input.projectInspection.isGitRepo) {
    return {
      ready: false,
      reason:
        "Workspace is not a Git repository. Initialize Git with at least one commit to enable Swarm or Wave remediation.",
    };
  }
  if (input.projectInspection && input.projectInspection.isGitRepo && !input.projectInspection.canWorktree) {
    return {
      ready: false,
      reason:
        "Git repository has no commits yet (unborn HEAD). Create an initial commit so isolated worktrees can be created.",
    };
  }
  if (!input.liveDiff && !input.projectInspection) {
    return {
      ready: false,
      reason: "Checking Git repository status...",
    };
  }
  return { ready: true, reason: null };
}

export function parseAuditSlashCommand(
  rawText: string,
): ParsedAuditSlashCommand | ParsedAuditSlashError {
  const body = rawText.trim().replace(/^\/audit\b/i, "").trim();
  if (!body) {
    return { ok: true, staticOnly: false };
  }
  const tokens = body.split(/\s+/);
  let staticOnly = false;
  let architect = false;
  let lenses: AuditLens[] | undefined;
  let hotspotLoc: number | undefined;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token === "--static-only") {
      staticOnly = true;
      continue;
    }
    if (token === "--architect") {
      architect = true;
      continue;
    }
    if (token === "--lenses") {
      const next = tokens[index + 1];
      if (!next) {
        return { ok: false, error: "Usage: /audit [--static-only] [--architect] [--lenses bugs,security,...]" };
      }
      const parsedLenses: AuditLens[] = [];
      for (const part of next.split(",")) {
        const normalized = normalizeAuditLens(part);
        if (!normalized) {
          return { ok: false, error: `Unknown audit lens '${part}'.` };
        }
        if (!parsedLenses.includes(normalized)) {
          parsedLenses.push(normalized);
        }
      }
      lenses = parsedLenses;
      index += 1;
      continue;
    }
    if (token === "--hotspot-loc") {
      const next = tokens[index + 1];
      const parsed = next ? Number.parseInt(next, 10) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return { ok: false, error: "--hotspot-loc must be a positive integer." };
      }
      hotspotLoc = parsed;
      index += 1;
      continue;
    }
    return {
      ok: false,
      error: `Unknown /audit flag '${token}'. Use --static-only, --architect, --lenses, or --hotspot-loc.`,
    };
  }

  return {
    ok: true,
    staticOnly,
    ...(architect ? { architect: true } : {}),
    ...(lenses && lenses.length > 0 ? { lenses } : {}),
    ...(hotspotLoc !== undefined ? { hotspotLoc } : {}),
  };
}

export function formatAuditLensLabel(lens: AuditLens): string {
  switch (lens) {
    case "bugs":
      return "Bugs";
    case "missing_features":
      return "Missing";
    case "security":
      return "Security";
    case "perf_bloat":
      return "Perf/Bloat";
  }
}

export function formatAuditStatusLabel(status: AuditFindingStatus): string {
  switch (status) {
    case "open":
      return "Open";
    case "skipped":
      return "Skipped";
    case "fixing":
      return "Fixing";
    case "verified":
      return "Verified";
    case "reopened":
      return "Reopened";
    case "wont_fix":
      return "Won't fix";
  }
}

export function formatAuditRunStatusLabel(status: AuditRunStatus): string {
  switch (status) {
    case "snapshotting":
      return "Snapshotting";
    case "auditing":
      return "Auditing";
    case "synthesizing":
      return "Synthesizing";
    case "ready":
      return "Ready";
    case "remediating":
      return "Remediating";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
  }
}

export function priorityTextClass(priority: AuditPriority): string {
  switch (priority) {
    case "P0":
      return "text-bad";
    case "P1":
      return "text-warn";
    case "P2":
      return "text-fg";
    case "P3":
      return "text-muted";
  }
}

export function findingStatusTextClass(status: AuditFindingStatus): string {
  switch (status) {
    case "verified":
      return "text-ok";
    case "reopened":
      return "text-warn";
    case "fixing":
      return "text-info";
    case "skipped":
    case "wont_fix":
      return "text-subtle";
    case "open":
    default:
      return "text-fg";
  }
}

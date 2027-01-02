import { describe, expect, test } from "bun:test";
import { createStore } from "solid-js/store";
import { createAuditActionsSlice } from "../state/audit-actions";
import { createInitialState } from "../state/initial-state";
import type { BattenState } from "../state/types";
import type { AuditFindingRecord, AuditRunRecord } from "./types";
import {
  auditScopeKeyForThread,
  buildAuditQueryForThread,
  evaluateRemediationGitReadiness,
  filterAuditFindings,
  formatAuditLensLabel,
  formatAuditStatusLabel,
  matchesAuditRunForThread,
  normalizeAuditDirectoryKey,
  parseAuditSlashCommand,
  priorityTextClass,
  shouldAcceptIncomingAuditRun,
  summarizeAuditFindings,
} from "./audit-ui";

function makeFinding(overrides: Partial<AuditFindingRecord> = {}): AuditFindingRecord {
  return {
    id: overrides.id ?? "f-1",
    runId: overrides.runId ?? "audit-1",
    threadId: overrides.threadId ?? null,
    source: overrides.source ?? "ai_worker",
    lens: overrides.lens ?? "bugs",
    priority: overrides.priority ?? "P1",
    status: overrides.status ?? "open",
    selected: overrides.selected ?? true,
    rootCauseKey: overrides.rootCauseKey ?? "rc-1",
    title: overrides.title ?? "Null dereference in handler",
    description: overrides.description ?? "Possible undefined access",
    file: overrides.file ?? "src/index.ts",
    line: overrides.line ?? 42,
    lineEnd: overrides.lineEnd ?? null,
    snippet: overrides.snippet ?? "const x = a.b;",
    ownedPaths: overrides.ownedPaths ?? ["src/index.ts"],
    evidenceVerified: overrides.evidenceVerified ?? true,
    mergedCount: overrides.mergedCount ?? 1,
    lenses: overrides.lenses ?? ["bugs"],
    reportedBy: overrides.reportedBy ?? ["openai:gpt-5:bugs"],
    swarmId: overrides.swarmId ?? null,
    waveIndex: overrides.waveIndex ?? null,
    reopenedReason: overrides.reopenedReason ?? null,
    createdAt: overrides.createdAt ?? "2026-12-31T10:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-31T10:00:00.000Z",
  };
}

function makeRun(overrides: Partial<AuditRunRecord> = {}): AuditRunRecord {
  return {
    id: overrides.id ?? "audit-1",
    threadId: overrides.threadId ?? null,
    workingDirectory: overrides.workingDirectory ?? "/repo/batten",
    status: overrides.status ?? "ready",
    lenses: overrides.lenses ?? ["bugs", "security"],
    driverProfileId: overrides.driverProfileId ?? "openai",
    model: overrides.model ?? "gpt-5",
    snapshot: overrides.snapshot ?? null,
    postSnapshot: overrides.postSnapshot ?? null,
    shards: overrides.shards ?? [],
    waves: overrides.waves ?? [],
    counts: overrides.counts ?? {
      total: 0,
      open: 0,
      skipped: 0,
      fixing: 0,
      verified: 0,
      reopened: 0,
      wontFix: 0,
      byPriority: { P0: 0, P1: 0, P2: 0, P3: 0 },
    },
    rejectedFindingsCount: overrides.rejectedFindingsCount ?? 0,
    totalCostUsd: overrides.totalCostUsd ?? 0,
    error: overrides.error ?? null,
    createdAt: overrides.createdAt ?? "2026-12-31T10:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-31T10:00:00.000Z",
    completedAt: overrides.completedAt ?? "2026-12-31T10:01:00.000Z",
  };
}

describe("audit-ui pure helpers", () => {
  test("filters and sorts findings deterministically across all filter pills", () => {
    const findings: AuditFindingRecord[] = [
      makeFinding({ id: "f-p3", priority: "P3", status: "open", selected: true, file: "z.ts", line: 10 }),
      makeFinding({ id: "f-p0", priority: "P0", status: "reopened", selected: true, file: "a.ts", line: 5 }),
      makeFinding({ id: "f-p1-skip", priority: "P1", status: "skipped", selected: false, file: "b.ts", line: 20 }),
      makeFinding({ id: "f-p2-ver", priority: "P2", status: "verified", selected: true, file: "c.ts", line: 30 }),
    ];

    expect(filterAuditFindings(findings, "all").map((f) => f.id)).toEqual([
      "f-p0",
      "f-p1-skip",
      "f-p2-ver",
      "f-p3",
    ]);
    expect(filterAuditFindings(findings, "open").map((f) => f.id)).toEqual([
      "f-p0",
      "f-p3",
    ]);
    expect(filterAuditFindings(findings, "p0_p1").map((f) => f.id)).toEqual([
      "f-p0",
      "f-p1-skip",
    ]);
    expect(filterAuditFindings(findings, "selected").map((f) => f.id)).toEqual([
      "f-p0",
      "f-p2-ver",
      "f-p3",
    ]);
  });

  test("summarizes counts, actionable selections, and rejected evidence", () => {
    const findings: AuditFindingRecord[] = [
      makeFinding({ id: "f-1", priority: "P0", status: "open", selected: true }),
      makeFinding({ id: "f-2", priority: "P1", status: "reopened", selected: true }),
      makeFinding({ id: "f-3", priority: "P1", status: "skipped", selected: false }),
      makeFinding({ id: "f-4", priority: "P2", status: "verified", selected: true }),
      makeFinding({ id: "f-5", priority: "P3", status: "fixing", selected: true }),
    ];
    const run = makeRun({ rejectedFindingsCount: 4 });
    const summary = summarizeAuditFindings(findings, run);

    expect(summary).toEqual({
      total: 5,
      open: 1,
      skipped: 1,
      fixing: 1,
      verified: 1,
      reopened: 1,
      wontFix: 0,
      selectedCount: 4,
      actionableSelectedCount: 2,
      selectableCount: 3,
      byPriority: { P0: 1, P1: 2, P2: 1, P3: 1 },
      rejectedFindingsCount: 4,
    });
  });

  test("gates Swarm and Wave remediation when workspace is not a git repo with HEAD", () => {
    expect(
      evaluateRemediationGitReadiness({
        workingDirectory: "/tmp/scratch",
        isScratch: true,
        liveDiff: { isGitRepo: false, repoRoot: null },
      }).ready,
    ).toBe(false);

    const nonGit = evaluateRemediationGitReadiness({
      workingDirectory: "/projects/plain-folder",
      isScratch: false,
      liveDiff: { isGitRepo: false, repoRoot: null },
    });
    expect(nonGit.ready).toBe(false);
    expect(nonGit.reason).toContain("not a Git repository");

    const unbornHead = evaluateRemediationGitReadiness({
      workingDirectory: "/projects/new-repo",
      isScratch: false,
      liveDiff: { isGitRepo: true, repoRoot: "/projects/new-repo" },
      projectInspection: { isGitRepo: true, canWorktree: false, branch: "unborn" },
    });
    expect(unbornHead.ready).toBe(false);
    expect(unbornHead.reason).toContain("no commits yet");

    const ready = evaluateRemediationGitReadiness({
      workingDirectory: "/projects/batten",
      isScratch: false,
      liveDiff: { isGitRepo: true, repoRoot: "/projects/batten" },
      projectInspection: { isGitRepo: true, canWorktree: true, branch: "main" },
    });
    expect(ready).toEqual({ ready: true, reason: null });
  });

  test("matches CLI-created project audits and excludes scratch directory auto-fetch", () => {
    const worktreeDir = ["C:", "repo", "batten", ".worktrees", "batten-feat"].join("\\") + "/";
    const projectThread = {
      id: "thread-1",
      workingDirectory: worktreeDir,
    };
    const cliRun = makeRun({
      id: "audit-cli",
      threadId: null,
      workingDirectory: "c:/repo/batten",
    });
    expect(normalizeAuditDirectoryKey(projectThread.workingDirectory)).toBe("c:/repo/batten");
    expect(matchesAuditRunForThread(cliRun, projectThread, false)).toBe(true);
    expect(auditScopeKeyForThread(projectThread, false)).toBe("dir:c:/repo/batten");
    expect(buildAuditQueryForThread(projectThread, { isScratch: false })).toEqual({
      workingDirectory: "C:\\repo\\batten",
      threadId: "thread-1",
      scope: "project",
    });

    const scratchThread = { id: "thread-gen", workingDirectory: "/home/u/.batten/scratch" };
    expect(auditScopeKeyForThread(scratchThread, true)).toBe("thread:thread-gen");
    expect(buildAuditQueryForThread(scratchThread, { isScratch: true, hasThreadAuditRun: false })).toBeNull();
    expect(buildAuditQueryForThread(scratchThread, { isScratch: true, hasThreadAuditRun: true })).toEqual({
      threadId: "thread-gen",
      scope: "exact",
    });
    expect(matchesAuditRunForThread(cliRun, scratchThread, true)).toBe(false);
    expect(
      matchesAuditRunForThread(
        makeRun({ threadId: "thread-gen", workingDirectory: "/home/u/.batten/scratch" }),
        scratchThread,
        true,
      ),
    ).toBe(true);
  });

  test("parses /audit slash command flags and maps UI semantic tokens", () => {
    expect(parseAuditSlashCommand("/audit")).toEqual({ ok: true, staticOnly: false });
    expect(
      parseAuditSlashCommand("/audit --static-only --lenses bugs,weakness/security --hotspot-loc 300"),
    ).toEqual({
      ok: true,
      staticOnly: true,
      lenses: ["bugs", "security"],
      hotspotLoc: 300,
    });
    expect(parseAuditSlashCommand("/audit --unknown").ok).toBe(false);

    expect(priorityTextClass("P0")).toBe("text-bad");
    expect(priorityTextClass("P1")).toBe("text-warn");
    expect(priorityTextClass("P2")).toBe("text-fg");
    expect(priorityTextClass("P3")).toBe("text-muted");
    expect(formatAuditLensLabel("perf_bloat")).toBe("Perf/Bloat");
    expect(formatAuditStatusLabel("reopened")).toBe("Reopened");
  });

  test("prevents stale run status regressions while allowing forward transitions", () => {
    const readyRun = makeRun({
      status: "ready",
      updatedAt: "2026-12-31T10:00:05.000Z",
    });
    const staleSnapshotting = makeRun({
      status: "snapshotting",
      updatedAt: "2026-12-31T10:00:01.000Z",
    });
    expect(shouldAcceptIncomingAuditRun(readyRun, staleSnapshotting)).toBe(false);
    expect(
      shouldAcceptIncomingAuditRun(
        readyRun,
        makeRun({ status: "remediating", updatedAt: "2026-12-31T10:00:06.000Z" }),
      ),
    ).toBe(true);

    const completedRun = makeRun({
      status: "completed",
      updatedAt: "2026-12-31T10:01:00.000Z",
    });
    expect(
      shouldAcceptIncomingAuditRun(
        completedRun,
        makeRun({ status: "remediating", updatedAt: "2026-12-31T10:00:59.000Z" }),
      ),
    ).toBe(false);
  });

  test("preserves WS-delivered ready run and findings when HTTP 202 startAudit resolves later", async () => {
    const [state, setState] = createStore<BattenState>(createInitialState());
    setState("threads", [
      {
        id: "thread-1",
        title: "Test",
        workingDirectory: "/repo/batten",
        workspaceMode: "default",
        activeBranchId: "main",
        pinned: false,
        archived: false,
        createdAt: "2026-12-31T10:00:00.000Z",
        updatedAt: "2026-12-31T10:00:00.000Z",
      },
    ]);
    setState("activeThreadId", "thread-1");

    const actions = createAuditActionsSlice({
      state,
      setState,
      showToast: () => {},
      isScratchDirectory: () => false,
      openInspectorTab: () => {},
    });

    const originalFetch = globalThis.fetch;
    let resolveStartResponse!: (res: Response) => void;
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolveStartResponse = resolve;
      })) as unknown as typeof fetch;

    try {
      const startPromise = actions.startAudit();
      const wsReadyRun = makeRun({
        id: "audit-fast",
        threadId: "thread-1",
        status: "ready",
        updatedAt: "2026-12-31T10:00:02.000Z",
      });
      const wsFinding = makeFinding({ id: "f-ws-1", runId: "audit-fast" });
      actions.handleAuditWsUpdated(wsReadyRun);
      actions.handleAuditFindingsWsUpdated("audit-fast", [wsFinding]);

      const httpInitialRun = makeRun({
        id: "audit-fast",
        threadId: "thread-1",
        status: "snapshotting",
        updatedAt: "2026-12-31T10:00:01.000Z",
      });
      resolveStartResponse(
        new Response(JSON.stringify({ ok: true, run: httpInitialRun }), {
          status: 202,
          headers: { "content-type": "application/json" },
        }),
      );
      await startPromise;

      expect(actions.getActiveAuditRun()?.status).toBe("ready");
      expect(actions.getActiveAuditFindings().map((f) => f.id)).toEqual(["f-ws-1"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("parses /audit --architect flag alongside --static-only and --lenses", () => {
    expect(parseAuditSlashCommand("/audit --architect")).toEqual({
      ok: true,
      staticOnly: false,
      architect: true,
    });
    expect(parseAuditSlashCommand("/audit --static-only --architect --lenses bugs")).toEqual({
      ok: true,
      staticOnly: true,
      architect: true,
      lenses: ["bugs"],
    });
  });
});

import { describe, expect, test } from "bun:test";
import {
  AUDIT_LENSES,
  AUDIT_PRIORITIES,
  AuditFindingRecordSchema,
  AuditFindingStatusSchema,
  AuditInventorySchema,
  AuditLensSchema,
  AuditPrioritySchema,
  AuditRunRecordSchema,
  AuditRunStatusSchema,
  AuditShardSchema,
  AuditSnapshotSchema,
  AuditWaveRecordSchema,
  AuditWsEventSchema,
  normalizeAuditLens,
  StaticCheckFindingSchema,
} from "./index";

describe("@batten/protocol audit schemas", () => {
  test("normalizes audit lenses and rejects unknown lenses", () => {
    expect(AUDIT_LENSES).toEqual(["bugs", "missing_features", "security", "perf_bloat"]);
    expect(AUDIT_PRIORITIES).toEqual(["P0", "P1", "P2", "P3"]);

    expect(normalizeAuditLens("bugs")).toBe("bugs");
    expect(normalizeAuditLens("BUGS")).toBe("bugs");
    expect(normalizeAuditLens("missing_features")).toBe("missing_features");
    expect(normalizeAuditLens("missing")).toBe("missing_features");
    expect(normalizeAuditLens("missing-features")).toBe("missing_features");
    expect(normalizeAuditLens("weakness/security")).toBe("security");
    expect(normalizeAuditLens("weakness_security")).toBe("security");
    expect(normalizeAuditLens("security")).toBe("security");
    expect(normalizeAuditLens("perf/bloat")).toBe("perf_bloat");
    expect(normalizeAuditLens("perf_bloat")).toBe("perf_bloat");
    expect(normalizeAuditLens("perf")).toBe("perf_bloat");
    expect(normalizeAuditLens("unknown_lens")).toBeNull();
    expect(normalizeAuditLens("")).toBeNull();
  });

  test("validates enum schemas", () => {
    expect(AuditLensSchema.parse("security")).toBe("security");
    expect(AuditPrioritySchema.parse("P0")).toBe("P0");
    expect(AuditFindingStatusSchema.parse("reopened")).toBe("reopened");
    expect(AuditRunStatusSchema.parse("remediating")).toBe("remediating");
    expect(() => AuditPrioritySchema.parse("P4")).toThrow();
    expect(() => AuditFindingStatusSchema.parse("unknown")).toThrow();
  });

  test("validates inventory, static checks, snapshot, shard, finding, wave, run, and WS events", () => {
    const now = new Date().toISOString();

    const inventory = AuditInventorySchema.parse({
      root: "/repo",
      hotspotThresholdLoc: 400,
      summary: {
        totalFiles: 2,
        totalLoc: 510,
        totalBytes: 12040,
        hotspotCount: 1,
        todoCount: 1,
        truncated: false,
        languages: {
          typescript: { files: 2, loc: 510 },
        },
      },
      tree: [
        { dir: "src", fileCount: 2, totalLoc: 510, hotspotCount: 1 },
      ],
      files: [
        {
          path: "src/index.ts",
          dir: "src",
          loc: 450,
          bytes: 10500,
          language: "typescript",
          isHotspot: true,
          symbols: [{ name: "runApp", kind: "function", line: 10 }],
        },
        {
          path: "src/util.ts",
          dir: "src",
          loc: 60,
          bytes: 1540,
          language: "typescript",
          isHotspot: false,
          symbols: [],
        },
      ],
      hotspots: [
        { path: "src/index.ts", loc: 450, bytes: 10500, language: "typescript" },
      ],
      todos: [
        { file: "src/util.ts", line: 14, kind: "TODO", text: "handle edge case" },
      ],
    });

    const staticFinding = StaticCheckFindingSchema.parse({
      id: "sf-1",
      tool: "tsc",
      file: "src/index.ts",
      line: 12,
      column: 5,
      severity: "error",
      code: "TS2322",
      message: "Type 'string' is not assignable to type 'number'.",
    });

    const snapshot = AuditSnapshotSchema.parse({
      capturedAt: now,
      workingDirectory: "/repo",
      source: "native",
      inventory,
      staticChecks: {
        passed: false,
        durationMs: 125,
        results: [
          { name: "typecheck", passed: false, exitCode: 1, durationMs: 125, findingCount: 1 },
        ],
        findings: [staticFinding],
      },
    });

    const shard = AuditShardSchema.parse({
      id: "shard-0-bugs",
      index: 0,
      moduleName: "src",
      dirPrefix: "src",
      files: ["src/index.ts", "src/util.ts"],
      totalLoc: 510,
      lens: "bugs",
      status: "completed",
      workerProviderId: "native-openai",
      workerModel: "gpt-6.3-astra",
      findingCount: 1,
      error: null,
    });

    const finding = AuditFindingRecordSchema.parse({
      id: "find-1",
      runId: "audit-1",
      threadId: null,
      source: "ai_worker",
      lens: "bugs",
      priority: "P1",
      status: "open",
      selected: true,
      rootCauseKey: "src/index.ts:12:ts2322",
      title: "Type mismatch in runApp",
      description: "Assigning string to numeric accumulator.",
      file: "src/index.ts",
      line: 12,
      lineEnd: 14,
      snippet: "const count: number = raw;",
      ownedPaths: ["src/index.ts"],
      evidenceVerified: true,
      mergedCount: 2,
      lenses: ["bugs", "security"],
      reportedBy: ["shard-0-bugs", "typecheck"],
      swarmId: null,
      waveIndex: 0,
      reopenedReason: null,
      createdAt: now,
      updatedAt: now,
    });

    const wave = AuditWaveRecordSchema.parse({
      waveIndex: 0,
      status: "completed",
      swarmId: "swarm-1",
      findingIds: ["find-1"],
      ownedPaths: ["src/index.ts"],
      verifiedIds: ["find-1"],
      reopenedIds: [],
      verifyPassed: true,
      criticVerdict: "clean",
      summary: "Wave 0 fixed 1 finding.",
    });

    const run = AuditRunRecordSchema.parse({
      id: "audit-1",
      threadId: null,
      workingDirectory: "/repo",
      status: "ready",
      lenses: ["bugs", "security"],
      driverProfileId: "native-openai",
      model: "gpt-6.3-astra",
      snapshot,
      postSnapshot: null,
      shards: [shard],
      waves: [wave],
      counts: {
        total: 1,
        open: 1,
        skipped: 0,
        fixing: 0,
        verified: 0,
        reopened: 0,
        wontFix: 0,
        byPriority: { P0: 0, P1: 1, P2: 0, P3: 0 },
      },
      rejectedFindingsCount: 0,
      totalCostUsd: 0.02,
      error: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    });

    expect(run.counts.byPriority.P1).toBe(1);
    expect(run.counts.wontFix).toBe(0);
    const legacyCounts = AuditRunRecordSchema.parse({
      ...run,
      counts: {
        total: 1,
        open: 1,
        skipped: 0,
        fixing: 0,
        verified: 0,
        reopened: 0,
        byPriority: { P0: 0, P1: 1, P2: 0, P3: 0 },
      },
    }).counts;
    expect(legacyCounts.wontFix).toBe(0);
    expect(
      AuditWsEventSchema.parse({
        type: "audit_updated",
        runId: run.id,
        threadId: null,
        run,
      }).type,
    ).toBe("audit_updated");
    expect(
      AuditWsEventSchema.parse({
        type: "audit_findings_updated",
        runId: run.id,
        threadId: null,
        findings: [finding],
      }).type,
    ).toBe("audit_findings_updated");

    for (const unsafePath of [
      "../secret.ts",
      "src/../../etc/passwd",
      "/etc/passwd",
      "C:\\Windows\\win.ini",
      "src/a.ts\0",
      "src/a\n.ts",
      " ../secret.ts",
      " /etc/passwd",
      "src/a.ts ",
    ]) {
      expect(
        AuditFindingRecordSchema.safeParse({ ...finding, file: unsafePath }).success,
      ).toBe(false);
      expect(
        AuditFindingRecordSchema.safeParse({ ...finding, ownedPaths: [unsafePath] }).success,
      ).toBe(false);
      expect(
        AuditWaveRecordSchema.safeParse({ ...wave, ownedPaths: [unsafePath] }).success,
      ).toBe(false);
      expect(
        AuditShardSchema.safeParse({ ...shard, files: [unsafePath] }).success,
      ).toBe(false);
      expect(
        AuditInventorySchema.safeParse({
          ...inventory,
          files: [{ ...inventory.files[0]!, path: unsafePath }],
        }).success,
      ).toBe(false);
      expect(
        AuditInventorySchema.safeParse({
          ...inventory,
          hotspots: [{ ...inventory.hotspots[0]!, path: unsafePath }],
        }).success,
      ).toBe(false);
      expect(
        AuditInventorySchema.safeParse({
          ...inventory,
          todos: [{ ...inventory.todos[0]!, file: unsafePath }],
        }).success,
      ).toBe(false);
      expect(
        StaticCheckFindingSchema.safeParse({ ...staticFinding, file: unsafePath }).success,
      ).toBe(false);
      expect(
        AuditInventorySchema.safeParse({
          ...inventory,
          tree: [{ ...inventory.tree[0]!, dir: unsafePath }],
        }).success,
      ).toBe(false);
      expect(
        AuditShardSchema.safeParse({ ...shard, dirPrefix: unsafePath }).success,
      ).toBe(false);
    }

    expect(StaticCheckFindingSchema.safeParse({ ...staticFinding, file: null }).success).toBe(true);
    expect(AuditShardSchema.safeParse({ ...shard, dirPrefix: "." }).success).toBe(true);
    expect(AuditShardSchema.safeParse({ ...shard, dirPrefix: "" }).success).toBe(true);
    expect(
      AuditInventorySchema.safeParse({
        ...inventory,
        tree: [{ ...inventory.tree[0]!, dir: "." }],
      }).success,
    ).toBe(true);
    expect(
      AuditInventorySchema.safeParse({
        ...inventory,
        tree: [{ ...inventory.tree[0]!, dir: "" }],
      }).success,
    ).toBe(true);
  });
});

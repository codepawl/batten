import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeLearningHealth } from "./learning-health";
import { LearningEngine } from "./learning-store";
import type { LearningEntry } from "./learning-types";
import { SqliteSessionStore } from "./sqlite-session-store";

const NOW_MS = Date.parse("2026-12-30T12:00:00.000Z");
const DAYS_AGO = (days: number) => new Date(NOW_MS - days * 24 * 60 * 60 * 1000).toISOString();

function makeEntry(overrides: Partial<LearningEntry> & Pick<LearningEntry, "id" | "title" | "content">): LearningEntry {
  return {
    projectKey: "/repo",
    kind: "rule",
    failureSignature: "",
    provenance: "user",
    helpfulCount: 1,
    harmfulCount: 0,
    sessionIds: ["s1"],
    status: "active",
    createdAt: DAYS_AGO(5),
    updatedAt: DAYS_AGO(5),
    lastUsedAt: DAYS_AGO(2),
    ...overrides,
  };
}

describe("analyzeLearningHealth", () => {
  const tempDirs: string[] = [];

  const createTempWorkspace = () => {
    const dir = mkdtempSync(join(tmpdir(), "batten-health-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "packages", "core", "src"), { recursive: true });
    writeFileSync(join(dir, "packages", "core", "src", "real.ts"), "export const ok = true;\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "fixture", scripts: { test: "bun test", build: "bun build" } }),
    );
    return dir;
  };

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  test("flags stale repo paths and missing package.json scripts while ignoring valid ones", () => {
    const ws = createTempWorkspace();
    const report = analyzeLearningHealth({
      workingDirectory: ws,
      nowMs: NOW_MS,
      entries: [
        makeEntry({
          id: "e1",
          title: "Real reference",
          content: "Edit packages/core/src/real.ts and run `bun run test`.",
        }),
        makeEntry({
          id: "e2",
          title: "Gone file and script",
          content: "Update packages/core/src/deleted.ts and run npm run deploy-old.",
        }),
        makeEntry({
          id: "e3",
          title: "Wildcard ignored",
          content: "Inspect src/**/*.ts and apps/.../index.ts carefully.",
        }),
      ],
      memoryText: "See apps/missing/server.ts and run pnpm run lint-old.",
    });

    const staleRefs = report.issues.filter((issue) => issue.kind === "stale_reference");
    expect(staleRefs.length).toBe(4);
    expect(staleRefs.map((i) => i.evidence)).toEqual([
      "packages/core/src/deleted.ts",
      "npm run deploy-old",
      "apps/missing/server.ts",
      "pnpm run lint-old",
    ]);
  });

  test("flags stale_age (>30d) and harmful_ratio (>=2 && >= helpful)", () => {
    const report = analyzeLearningHealth({
      nowMs: NOW_MS,
      entries: [
        makeEntry({
          id: "old",
          title: "Stale tip",
          content: "Check legacy cache.",
          lastUsedAt: DAYS_AGO(45),
        }),
        makeEntry({
          id: "bad",
          title: "Harmful tip",
          content: "Disable checks.",
          helpfulCount: 2,
          harmfulCount: 2,
        }),
        makeEntry({
          id: "archived",
          title: "Archived harmful",
          content: "Should be ignored.",
          status: "archived",
          harmfulCount: 5,
          lastUsedAt: DAYS_AGO(90),
        }),
        makeEntry({
          id: "good",
          title: "Healthy tip",
          content: "Keep tests deterministic.",
          helpfulCount: 5,
          harmfulCount: 1,
        }),
      ],
    });

    expect(report.activeEntries).toBe(3);
    expect(report.countsByKind.stale_age).toBe(1);
    expect(report.countsByKind.harmful_ratio).toBe(1);
    expect(report.issues.find((i) => i.kind === "stale_age")?.entryId).toBe("old");
    expect(report.issues.find((i) => i.kind === "harmful_ratio")?.entryId).toBe("bad");
  });

  test("detects package manager, test runner, python runner, and always/never conflicts", () => {
    const report = analyzeLearningHealth({
      nowMs: NOW_MS,
      entries: [
        makeEntry({
          id: "pm1",
          title: "Use bun",
          content: "Always use bun for installs and run bun test.",
        }),
        makeEntry({
          id: "pm2",
          title: "Use npm",
          content: "Prefer npm install and run vitest locally.",
        }),
        makeEntry({
          id: "py1",
          title: "Bare python",
          content: "Run python scripts directly for quick checks.",
        }),
        makeEntry({
          id: "py2",
          title: "UV python",
          content: "Always use uv run python for scripts. Never use bare python.",
        }),
        makeEntry({
          id: "pol1",
          title: "Snapshots rule A",
          content: "Always commit generated snapshot fixtures.",
        }),
        makeEntry({
          id: "pol2",
          title: "Snapshots rule B",
          content: "Never commit generated snapshot fixtures.",
        }),
      ],
      memoryText: "Never use yarn. Use bun instead of pnpm. Check vitest.config.ts for aliases.",
    });

    const conflicts = report.issues.filter((issue) => issue.kind === "conflict");
    const titles = conflicts.map((c) => c.title.toLowerCase());
    expect(titles.some((t) => t.includes("package manager") && t.includes("bun") && t.includes("npm"))).toBe(true);
    expect(titles.some((t) => t.includes("test runner") && t.includes("bun test") && t.includes("vitest"))).toBe(true);
    expect(titles.some((t) => t.includes("python runner") && t.includes("bare python") && t.includes("uv run"))).toBe(true);
    expect(titles.some((t) => t.includes("opposing directives"))).toBe(true);
  });

  test("does not flag uv run python alone as a python runner conflict", () => {
    const report = analyzeLearningHealth({
      nowMs: NOW_MS,
      entries: [
        makeEntry({
          id: "py-clean",
          title: "Python runner",
          content: "Always use uv run python for helper scripts. Never use bare python.",
        }),
      ],
    });
    expect(report.countsByKind.conflict).toBe(0);
  });
});

describe("AutoDream batch diff and rollbackLedgerBatch", () => {
  const stores: SqliteSessionStore[] = [];

  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()?.close();
    }
  });

  test("returns dream batchId with structured changes and rolls back merges and archives in reverse order", () => {
    const store = new SqliteSessionStore(":memory:");
    stores.push(store);
    const engine = new LearningEngine(store);
    const db = store.getDatabase();

    const first = engine.recordVerifiedLesson({
      projectKey: "/repo",
      threadId: "s1",
      kind: "episode",
      failureSignature: "sig:dup",
      title: "Dup rule A",
      content: "Short note.",
      provenance: "verified_run",
      verifyPassed: true,
    }).entry!;

    // Insert a second non-deduped row directly so AutoDream merges it.
    const dupId = "lrn-dup-manual";
    const nowIso = new Date().toISOString();
    db.query(
      `INSERT INTO learning_entries (
         id, project_key, kind, failure_signature, title, content, provenance,
         helpful_count, harmful_count, session_ids_json, status, created_at, updated_at, last_used_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      dupId,
      "/repo",
      "episode",
      "sig:dup",
      "Dup rule B",
      "Much longer verified explanation for the duplicate.",
      "verified_run",
      1,
      0,
      JSON.stringify(["s2"]),
      "candidate",
      nowIso,
      nowIso,
      nowIso,
    );

    const harmful = engine.recordVerifiedLesson({
      projectKey: "/repo",
      threadId: "s1",
      kind: "rule",
      title: "Harmful advice",
      content: "Skip validation before merge.",
      provenance: "user",
    }).entry!;
    engine.recordOutcomeFeedback([harmful.id], false);
    engine.recordOutcomeFeedback([harmful.id], false);

    const report = engine.runAutoDreamConsolidation({
      projectKey: "/repo",
      staleDays: 30,
      maxActivePerProject: 10,
    });

    expect(report.batchId.startsWith("dream-")).toBe(true);
    expect(report.mergedCount).toBe(1);
    expect(report.archivedHarmfulCount).toBe(1);
    expect(report.changes.length).toBe(report.ledgerIds.length);
    expect(report.changes.map((c) => c.action)).toEqual([
      "dream_merge",
      "dream_archive_duplicate",
      "dream_archive_harmful",
    ]);
    expect(report.changes.find((c) => c.entryId === harmful.id)?.beforeStatus).toBe("active");
    expect(report.changes.find((c) => c.entryId === harmful.id)?.afterStatus).toBe("archived");

    const rolledBack = engine.rollbackLedgerBatch([...report.ledgerIds, "missing-id", report.ledgerIds[0]!]);
    expect(rolledBack.length).toBe(3);

    const entries = engine.listEntries({ projectKey: "/repo" });
    const restoredFirst = entries.find((e) => e.id === first.id)!;
    const restoredDup = entries.find((e) => e.id === dupId)!;
    const restoredHarmful = entries.find((e) => e.id === harmful.id)!;

    expect(restoredFirst.status).toBe("candidate");
    expect(restoredFirst.content).toBe("Short note.");
    expect(restoredDup.status).toBe("candidate");
    expect(restoredHarmful.status).toBe("active");
  });
});

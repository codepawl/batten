import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditFindingRecord, AuditInventory, AuditSnapshot } from "@batten/protocol";
import {
  buildAuditShards,
  collectRepoInventoryFallback,
  discoverAuditStaticChecks,
  parseStaticCheckOutput,
  parseWorkerAuditJson,
  partitionFindingsIntoWaves,
  runAuditRemediationWaves,
  runStaticAuditChecks,
  scanWorkspaceSecretsForAudit,
  synthesizeAuditFindings,
  verifyWorkerFindingOnDisk,
} from "./audit";
import { detectDefaultVerifyChecks } from "./verify-gate";
import { WorkspaceManager } from "./workspace-manager";

function makeFakeOpenAiKey(): string {
  return ["sk", "-proj-", "AbCdEfGhIjKlMnOpQrStUvWxYz12"].join("");
}

function makeFakeGithubToken(): string {
  return ["ghp_", "1234567890abcdefghij1234567890abcdef"].join("");
}

function initTempGitRepo(prefix = "batten-audit-git-"): string {
  const repoDir = mkdtempSync(join(tmpdir(), prefix));
  const runGit = (args: string[]) => {
    const out = Bun.spawnSync(["git", "-C", repoDir, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (out.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(out.stderr)}`);
    }
  };
  runGit(["init", "-b", "main"]);
  runGit(["config", "user.email", "test@example.com"]);
  runGit(["config", "user.name", "Test Runner"]);
  writeFileSync(join(repoDir, "README.md"), "# Audit Test\n", "utf8");
  runGit(["add", "README.md"]);
  runGit(["commit", "-m", "init"]);
  return repoDir;
}

function commitAll(dir: string, message: string): void {
  Bun.spawnSync(["git", "-C", dir, "add", "-A"], { stdout: "pipe", stderr: "pipe" });
  Bun.spawnSync(["git", "-C", dir, "commit", "-m", message], { stdout: "pipe", stderr: "pipe" });
}

describe("audit inventory fallback", () => {
  test("collects tree, LOC, hotspots, symbols, and TODOs while honoring gitignore and binary/size filters", () => {
    const root = mkdtempSync(join(tmpdir(), "batten-audit-inv-"));
    try {
      mkdirSync(join(root, "src", "nested"), { recursive: true });
      mkdirSync(join(root, "node_modules", "dep"), { recursive: true });
      writeFileSync(join(root, ".gitignore"), "ignored.ts\n", "utf8");
      writeFileSync(
        join(root, "root.ts"),
        "// TODO: top level item\nexport function greet(name: string) {\n  return name;\n}\n",
        "utf8",
      );
      writeFileSync(
        join(root, "src", "lib.rs"),
        "pub struct Engine;\npub async fn run_step() {}\n// FIXME(core): handle retry\n",
        "utf8",
      );
      writeFileSync(
        join(root, "src", "nested", "mod.py"),
        "class Worker:\n    pass\n# HACK: fallback path\ndef run_worker():\n    return 1\n",
        "utf8",
      );
      writeFileSync(
        join(root, "src", "nested", "server.go"),
        "package main\ntype Config struct{}\nfunc (c *Config) Boot() {}\n",
        "utf8",
      );
      const hotspotBody = Array.from({ length: 6 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join("\n") + "\n";
      writeFileSync(join(root, "src", "big.ts"), hotspotBody, "utf8");
      writeFileSync(join(root, "ignored.ts"), "export const nope = 1;\n", "utf8");
      writeFileSync(join(root, "node_modules", "dep", "index.ts"), "export const dep = 1;\n", "utf8");
      writeFileSync(join(root, "src", "blob.bin"), Buffer.from([0x61, 0x62, 0x00, 0x01]));
      writeFileSync(join(root, "src", "huge.ts"), Buffer.alloc(2 * 1024 * 1024 + 64, 0x61));
      writeFileSync(join(root, "src", "bad_utf8.txt"), Buffer.from([0xff, 0xfe, 0xfd]));

      const inv = collectRepoInventoryFallback(root, { hotspotLoc: 6 });
      expect(inv.summary.truncated).toBe(false);
      expect(inv.hotspotThresholdLoc).toBe(6);
      expect(inv.summary.totalFiles).toBe(6);
      expect(inv.summary.hotspotCount).toBe(1);
      expect(inv.summary.todoCount).toBe(3);
      expect(inv.hotspots[0]).toMatchObject({ path: "src/big.ts", loc: 6 });
      expect(inv.files.map((f) => f.path)).toEqual([
        ".gitignore",
        "root.ts",
        "src/big.ts",
        "src/lib.rs",
        "src/nested/mod.py",
        "src/nested/server.go",
      ]);
      expect(inv.files[1]?.symbols.map((s) => s.name)).toEqual(["greet"]);
      expect(inv.files[3]?.symbols.map((s) => s.name)).toEqual(["Engine", "run_step"]);
      expect(inv.files[4]?.symbols.map((s) => s.name)).toEqual(["Worker", "run_worker"]);
      expect(inv.files[5]?.symbols.map((s) => s.name)).toEqual(["Config", "Boot"]);
      expect(inv.todos.map((t) => [t.file, t.kind])).toEqual([
        ["root.ts", "TODO"],
        ["src/lib.rs", "FIXME"],
        ["src/nested/mod.py", "HACK"],
      ]);

      const capped = collectRepoInventoryFallback(root, { maxFiles: 2, maxTodos: 1, maxSymbolsPerFile: 1 });
      expect(capped.summary.truncated).toBe(true);
      expect(capped.files).toHaveLength(2);
      expect(capped.todos).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("audit static checks & secret scan", () => {
  test("parses TypeScript, ESLint/Ruff, Rust, and Bun test traces and deduplicates", () => {
    const root = "/workspace/repo";
    const sample = [
      "\u001b[31msrc/app.ts(10,3): error TS2345: Bad arg\u001b[0m",
      "src/app.ts:10:3 - error TS2345: Bad arg",
      "src/dup.ts:14:2 - error TS7006: Implicit any",
      "error[E0308]: mismatched types",
      "  --> native/src/main.rs:22:9",
      "src/linted.py:5:1: F401 'os' imported but unused",
      "(fail) math > adds numbers [1.1ms]",
      "      at testFn (packages/core/src/math.test.ts:19:7)",
    ].join("\n");

    const parsed = parseStaticCheckOutput("polyglot", sample, root, root);
    expect(parsed).toHaveLength(5);
    expect(parsed[0]).toMatchObject({ file: "src/app.ts", line: 10, column: 3, code: "TS2345" });
    expect(parsed[1]).toMatchObject({ file: "src/dup.ts", line: 14, code: "TS7006" });
    expect(parsed[2]).toMatchObject({ file: "native/src/main.rs", line: 22, column: 9, code: "E0308" });
    expect(parsed[3]).toMatchObject({ file: "src/linted.py", line: 5, code: "F401" });
    expect(parsed[4]).toMatchObject({
      file: "packages/core/src/math.test.ts",
      line: 19,
      code: "test_failure",
    });
  });

  test("discovers polyglot checks beyond detectDefaultVerifyChecks 3-check limit", () => {
    const root = mkdtempSync(join(tmpdir(), "batten-audit-poly-"));
    try {
      mkdirSync(join(root, "native", "batten-exec"), { recursive: true });
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({
          name: "poly",
          scripts: { typecheck: "tsc", lint: "eslint .", test: "bun test" },
        }),
        "utf8",
      );
      writeFileSync(join(root, "Cargo.toml"), "[package]\nname='root'\n", "utf8");
      writeFileSync(join(root, "native", "batten-exec", "Cargo.toml"), "[package]\nname='exec'\n", "utf8");
      writeFileSync(join(root, "pyproject.toml"), "[tool.pytest.ini_options]\n[tool.ruff]\n", "utf8");

      expect(detectDefaultVerifyChecks(root)).toHaveLength(3);
      const discovered = discoverAuditStaticChecks(root);
      expect(discovered.source).toBe("polyglot");
      expect(discovered.checks.map((c) => c.name)).toEqual([
        "typecheck",
        "lint",
        "test",
        "cargo-check",
        "cargo-test",
        "batten-exec-check",
        "batten-exec-test",
        "ruff",
        "pytest",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("scans workspace secrets with 1-based line numbers while skipping templates, placeholders, and test fixtures", async () => {
    const root = mkdtempSync(join(tmpdir(), "batten-audit-sec-"));
    try {
      mkdirSync(join(root, "src", "__fixtures__"), { recursive: true });
      const realKey = makeFakeOpenAiKey();
      const ghToken = makeFakeGithubToken();

      writeFileSync(join(root, ".env.example"), `OPENAI_API_KEY=${realKey}\n`, "utf8");
      writeFileSync(
        join(root, "src", "config.ts"),
        [
          "export const placeholder = 'your_api_key_placeholder_123456789012345';",
          `export const leaked = "${realKey}";`,
          `export const fallback = process.env.OPENAI_API_KEY ?? "${realKey}";`,
        ].join("\n"),
        "utf8",
      );
      writeFileSync(join(root, "src", "app.test.ts"), `const tok = "${ghToken}";\n`, "utf8");
      writeFileSync(join(root, "src", "__fixtures__", "fake.ts"), `const tok = "${ghToken}";\n`, "utf8");

      const inv = collectRepoInventoryFallback(root);
      const findings = scanWorkspaceSecretsForAudit(root, inv);
      expect(findings).toHaveLength(2);
      expect(findings[0]).toMatchObject({
        tool: "secret-scan",
        file: "src/config.ts",
        line: 2,
        code: "openai_key",
      });
      expect(findings[1]).toMatchObject({
        tool: "secret-scan",
        file: "src/config.ts",
        line: 3,
        code: "openai_key",
      });
      expect(findings[0]?.message).not.toContain(realKey);

      const withFixtures = scanWorkspaceSecretsForAudit(root, inv, { includeTestFixtures: true });
      expect(withFixtures.length).toBe(4);

      const full = await runStaticAuditChecks(root, { inventory: inv, skipVerifyChecks: true });
      expect(full.passed).toBe(false);
      expect(full.findings).toHaveLength(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("audit sharding, evidence verification, and synthesizer", () => {
  test("shards modules respecting min/max files, maxShardLoc, and lenses", () => {
    const files: AuditInventory["files"] = [];
    for (let i = 0; i < 30; i += 1) {
      files.push({
        path: `packages/core/src/f${String(i).padStart(2, "0")}.ts`,
        dir: "packages/core/src",
        loc: 500,
        bytes: 1000,
        language: "typescript",
        isHotspot: false,
        symbols: [],
      });
    }
    for (let i = 0; i < 4; i += 1) {
      files.push({
        path: `apps/cli/src/c${i}.ts`,
        dir: "apps/cli/src",
        loc: 100,
        bytes: 300,
        language: "typescript",
        isHotspot: false,
        symbols: [],
      });
    }
    for (let i = 0; i < 4; i += 1) {
      files.push({
        path: `apps/web/src/w${i}.ts`,
        dir: "apps/web/src",
        loc: 100,
        bytes: 300,
        language: "typescript",
        isHotspot: false,
        symbols: [],
      });
    }

    const inv: AuditInventory = {
      root: "/repo",
      hotspotThresholdLoc: 400,
      summary: {
        totalFiles: files.length,
        totalLoc: 15800,
        totalBytes: 32400,
        hotspotCount: 0,
        todoCount: 0,
        truncated: false,
        languages: { typescript: { files: files.length, loc: 15800 } },
      },
      tree: [],
      files,
      hotspots: [],
      todos: [],
    };

    const shards = buildAuditShards(inv, {
      minShardFiles: 10,
      maxShardFiles: 25,
      maxShardLoc: 6000,
      lenses: ["bugs", "weakness/security"],
    });

    // apps/cli (4) + apps/web (4) coalesce into 1 bucket (8 files, 800 LOC);
    // packages/core (30 * 500 = 15000 LOC) splits into 12 (6000), 12 (6000), 6 (3000) -> 3 buckets.
    // Total 4 file buckets * 2 lenses = 8 shards.
    expect(shards).toHaveLength(8);
    expect(shards.every((s) => s.files.length <= 25 && s.totalLoc <= 6000)).toBe(true);
    expect(new Set(shards.map((s) => s.lens))).toEqual(new Set(["bugs", "security"]));
  });

  test("parses worker JSON defensively and rejects invalid/traversal/out-of-range evidence on disk", () => {
    const root = mkdtempSync(join(tmpdir(), "batten-audit-ev-"));
    const outside = mkdtempSync(join(tmpdir(), "batten-audit-outside-"));
    try {
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "src", "ok.ts"), "const a = 1;\nconst b = 2;\nconst c = 3;\n", "utf8");
      writeFileSync(join(root, "src", "bin.dat"), Buffer.from([0x00, 0x01, 0x02]));
      writeFileSync(join(outside, "secret.txt"), "outside\n", "utf8");
      try {
        symlinkSync(join(outside, "secret.txt"), join(root, "src", "escape.txt"));
      } catch {
        // Symlink creation may require privilege on some Windows hosts; path traversal still tested below.
      }

      const parsed = parseWorkerAuditJson(
        'Here is the output:\n```json\n{"findings":[{"title":"Bug","file":"src/ok.ts","line":2}]}\n```',
      );
      expect(parsed.ok).toBe(true);
      expect(parsed.findings).toHaveLength(1);
      expect(parseWorkerAuditJson("totally broken output").ok).toBe(false);

      const good = verifyWorkerFindingOnDisk(root, { file: "src/ok.ts", line: 2, title: "Bug" });
      expect(good.valid).toBe(true);
      if (good.valid) {
        expect(good.finding.snippet).toContain("const b = 2;");
        expect(good.finding.ownedPaths).toEqual(["src/ok.ts"]);
      }

      expect(verifyWorkerFindingOnDisk(root, { file: "", line: 1 }).valid).toBe(false);
      expect(verifyWorkerFindingOnDisk(root, { file: "../outside.txt", line: 1 }).valid).toBe(false);
      expect(verifyWorkerFindingOnDisk(root, { file: "src/missing.ts", line: 1 }).valid).toBe(false);
      expect(verifyWorkerFindingOnDisk(root, { file: "src", line: 1 }).valid).toBe(false);
      expect(verifyWorkerFindingOnDisk(root, { file: "src/bin.dat", line: 1 }).valid).toBe(false);
      expect(verifyWorkerFindingOnDisk(root, { file: "src/ok.ts", line: 0 }).valid).toBe(false);
      expect(verifyWorkerFindingOnDisk(root, { file: "src/ok.ts", line: 99 }).valid).toBe(false);
      if (existsSync(join(root, "src", "escape.txt"))) {
        expect(verifyWorkerFindingOnDisk(root, { file: "src/escape.txt", line: 1 }).valid).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("synthesizes and deduplicates overlapping findings by root-cause family with P0-P3 priorities", () => {
    const synthesized = synthesizeAuditFindings({
      runId: "run-1",
      threadId: "t-1",
      workingDirectory: "/repo",
      staticFindings: [
        {
          id: "s1",
          tool: "secret-scan",
          file: "src/auth.ts",
          line: 10,
          column: 1,
          severity: "error",
          code: "openai_key",
          message: "API key detected",
        },
        {
          id: "s2",
          tool: "typecheck",
          file: "src/math.ts",
          line: 20,
          column: 1,
          severity: "error",
          code: "TS2322",
          message: "Type string is not assignable to number",
        },
      ],
      workerFindings: [
        {
          title: "Type mismatch assigning string to number",
          description: "Type string is not assignable to number",
          file: "src/math.ts",
          line: 21,
          lineEnd: null,
          snippet: "const x: number = 'abc';",
          lens: "bugs",
          priorityHint: null,
          severityHint: "high",
          rootCauseKey: null,
          ownedPaths: ["src/math.ts"],
        },
        {
          title: "Add export button",
          description: "Missing CSV export helper",
          file: "src/export.ts",
          line: 5,
          lineEnd: null,
          snippet: "export function exportData() {}",
          lens: "missing_features",
          priorityHint: null,
          severityHint: "medium",
          rootCauseKey: null,
          ownedPaths: ["src/export.ts"],
        },
        {
          title: "TODO cleanup unused helper",
          description: "Minor bloat cleanup",
          file: "src/util.ts",
          line: 3,
          lineEnd: null,
          snippet: "// TODO",
          lens: "perf_bloat",
          priorityHint: "P3",
          severityHint: "low",
          rootCauseKey: null,
          ownedPaths: ["src/util.ts"],
        },
      ],
    });

    expect(synthesized).toHaveLength(4);
    expect(synthesized.map((f) => f.priority)).toEqual(["P0", "P1", "P2", "P3"]);
    const mergedMath = synthesized.find((f) => f.file === "src/math.ts")!;
    expect(mergedMath.mergedCount).toBe(2);
    expect(mergedMath.ownedPaths).toContain("src/math.ts");
  });

  test("assigns distinct IDs to unmerged findings on the same file:line sharing their first 4 sorted title stems", () => {
    const base = {
      line: 10,
      lineEnd: null,
      snippet: "doThing()",
      lens: "bugs" as const,
      priorityHint: null,
      severityHint: "medium",
      rootCauseKey: null,
      file: "src/dup.ts",
      ownedPaths: ["src/dup.ts"],
    };
    const synthesized = synthesizeAuditFindings({
      runId: "run-collide",
      workingDirectory: "/repo",
      workerFindings: [
        {
          ...base,
          title: "alpha beta delta gamma epsilon zeta theta iota",
          description: "first distinct issue",
        },
        {
          ...base,
          title: "alpha beta delta gamma kappa lambda mu nu",
          description: "second distinct issue",
        },
      ],
    });
    expect(synthesized).toHaveLength(2);
    expect(synthesized[0]?.id).not.toBe(synthesized[1]?.id);
  });
});

function makeTestFinding(
  id: string,
  priority: AuditFindingRecord["priority"],
  file: string,
  ownedPaths: string[] = [file],
  selected = true,
  status: AuditFindingRecord["status"] = "open",
): AuditFindingRecord {
  return {
    id,
    runId: "r1",
    threadId: "t1",
    source: "static_check",
    lens: "bugs",
    priority,
    status,
    selected,
    rootCauseKey: id,
    title: `Fix ${file}`,
    description: `Fix ${file}`,
    file,
    line: 1,
    lineEnd: null,
    snippet: "",
    ownedPaths,
    evidenceVerified: true,
    mergedCount: 1,
    lenses: ["bugs"],
    reportedBy: ["typecheck"],
    swarmId: null,
    waveIndex: null,
    reopenedReason: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

describe("audit waves & Layer 4 remediation", () => {
  test("partitions selected open/reopened findings into disjoint ownedPaths waves sorted P0->P3", () => {
    const waves = partitionFindingsIntoWaves(
      [
        makeTestFinding("f-p3", "P3", "src/d.ts", ["src/d.ts"]),
        makeTestFinding("f-p0-a", "P0", "src/a/one.ts", ["src/a/one.ts", "src/shared.ts"]),
        makeTestFinding("f-p2-overlap", "P2", "src/a/two.ts", ["src/shared.ts"]),
        makeTestFinding("f-p1", "P1", "src/b.ts", ["src/b.ts"]),
        makeTestFinding("f-skip", "P0", "src/skip.ts", ["src/skip.ts"], false, "open"),
        makeTestFinding("f-done", "P0", "src/done.ts", ["src/done.ts"], true, "verified"),
      ],
      { maxParallelWorkers: 2 },
    );

    expect(waves).toHaveLength(2);
    expect(waves[0]?.tasks.map((t) => t.role)).toEqual(["wave-0-task-0", "wave-0-task-1"]);
    expect(waves[0]?.tasks[0]?.findingIds).toEqual(["f-p0-a", "f-p2-overlap"]);
    expect(waves[0]?.tasks[1]?.findingIds).toEqual(["f-p1"]);
    expect(waves[1]?.tasks.map((t) => t.role)).toEqual(["wave-1-task-0"]);
    expect(waves[1]?.tasks[0]?.findingIds).toEqual(["f-p3"]);
  });

  test("runs waves with VerifyGate + blinded critic + postSnapshot reopening regressed findings", async () => {
    const repoDir = initTempGitRepo();
    const dataDir = mkdtempSync(join(tmpdir(), "batten-audit-rem-"));
    const manager = new WorkspaceManager({ dataDirectory: dataDir });

    try {
      const transitions: Array<{ findingId: string; status: string }> = [];
      const result = await runAuditRemediationWaves({
        runId: "run-rem",
        threadId: "t-rem",
        branchId: "main",
        workingDirectory: repoDir,
        findings: [
          makeTestFinding("f-ok", "P0", "fixed.ts"),
          makeTestFinding("f-regress", "P1", "regressed.ts"),
          makeTestFinding("f-nodiff", "P2", "nodiff.ts"),
        ],
        plannerProviderId: "p1",
        plannerModel: "m1",
        workerProviderId: "p2",
        workerModel: "m2",
        verifierProviderId: "p1",
        verifierModel: "m3",
        maxParallelWorkers: 3,
        onFindingsTransition: (updates) => {
          for (const u of updates) transitions.push({ findingId: u.findingId, status: u.status });
        },
        createWorktree: async (workerId) => {
          const lease = manager.acquire({
            threadId: `t-rem-${workerId}`,
            workingDirectory: repoDir,
            requestedMode: "auto-worktree",
          });
          return {
            worktreeThreadId: lease.threadId,
            worktreePath: lease.effectiveDirectory,
            branchName: lease.branchName,
          };
        },
        runWorker: async (wInput) => {
          const target = wInput.task.ownedPaths[0]!;
          if (target === "nodiff.ts") {
            return { summary: "Did nothing" };
          }
          writeFileSync(join(wInput.worktreeDirectory, target), "export const fixed = true;\n", "utf8");
          commitAll(wInput.worktreeDirectory, `fix ${target}`);
          return { summary: `Fixed ${target}` };
        },
        inspectDiff: async (dir) => {
          if (existsSync(join(dir, "fixed.ts"))) {
            return { diffFilesCount: 1, additions: 1, deletions: 0, patchText: "+++ b/fixed.ts\n+ok" };
          }
          if (existsSync(join(dir, "regressed.ts"))) {
            return { diffFilesCount: 1, additions: 1, deletions: 0, patchText: "+++ b/regressed.ts\n+ok" };
          }
          return { diffFilesCount: 0, additions: 0, deletions: 0, patchText: "" };
        },
        runVerify: async () => ({ passed: true, summary: "VerifyGate passed" }),
        runCritic: async () => ({
          verdict: "clean",
          summary: "Clean diff",
          findings: [],
          durationMs: 1,
          model: "m3",
          effort: "low",
        }),
        mergeWorktree: async (wtId) => {
          manager.mergeWorktree(wtId);
        },
        releaseWorktree: async (wtId) => {
          manager.release(wtId, { force: true });
        },
        runPostSnapshot: async (): Promise<AuditSnapshot> => ({
          capturedAt: "2026-01-01T00:01:00Z",
          workingDirectory: repoDir.replaceAll("\\", "/"),
          source: "fallback",
          inventory: collectRepoInventoryFallback(repoDir),
          staticChecks: {
            passed: false,
            durationMs: 1,
            results: [],
            findings: [
              {
                id: "post-1",
                tool: "typecheck",
                file: "regressed.ts",
                line: 1,
                column: 1,
                severity: "error",
                code: "TS2322",
                message: "Still broken",
              },
            ],
          },
        }),
      });

      const byId = new Map(result.findings.map((f) => [f.id, f]));
      expect(byId.get("f-ok")?.status).toBe("verified");
      expect(byId.get("f-regress")?.status).toBe("reopened");
      expect(byId.get("f-regress")?.reopenedReason).toContain("final deterministic verification snapshot");
      expect(byId.get("f-nodiff")?.status).toBe("reopened");
      expect(transitions.some((t) => t.findingId === "f-ok" && t.status === "fixing")).toBe(true);
      expect(transitions.some((t) => t.findingId === "f-ok" && t.status === "verified")).toBe(true);
      expect(existsSync(join(repoDir, "fixed.ts"))).toBe(true);
      expect(readFileSync(join(repoDir, "fixed.ts"), "utf8")).toContain("fixed");
    } finally {
      for (const lease of manager.listLeases()) {
        manager.release(lease.threadId, { force: true });
      }
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("critic localized bug blocks only matching worker while critic error fails closed", async () => {
    const repoDir = initTempGitRepo("batten-audit-critic-");
    const dataDir = mkdtempSync(join(tmpdir(), "batten-audit-critic-data-"));
    const manager = new WorkspaceManager({ dataDirectory: dataDir });
    try {
      const worktreeArgs = (tag: string) => ({
        createWorktree: async (workerId: string) => {
          const lease = manager.acquire({ threadId: `${tag}-${workerId}`, workingDirectory: repoDir, requestedMode: "auto-worktree" });
          return { worktreeThreadId: lease.threadId, worktreePath: lease.effectiveDirectory, branchName: lease.branchName };
        },
        runWorker: async (w: { task: { ownedPaths: string[] }; worktreeDirectory: string }) => {
          const target = w.task.ownedPaths[0]!;
          writeFileSync(join(w.worktreeDirectory, target), "export const x = 1;\n", "utf8");
          commitAll(w.worktreeDirectory, `fix ${target}`);
          return { summary: `Wrote ${target}` };
        },
        inspectDiff: async (dir: string) => {
          const target = existsSync(join(dir, "good.ts")) ? "good.ts" : "buggy.ts";
          return { diffFilesCount: 1, additions: 1, deletions: 0, patchText: `+++ b/${target}\n+export const x = 1;` };
        },
        runVerify: async () => ({ passed: true, summary: "ok" }),
        mergeWorktree: async (wtId: string) => { manager.mergeWorktree(wtId); },
        releaseWorktree: async (wtId: string) => { manager.release(wtId, { force: true }); },
        runPostSnapshot: async (): Promise<AuditSnapshot> => ({
          capturedAt: "2026-01-01T00:01:00Z",
          workingDirectory: repoDir.replaceAll("\\", "/"),
          source: "fallback",
          inventory: collectRepoInventoryFallback(repoDir),
          staticChecks: { passed: true, durationMs: 1, results: [], findings: [] },
        }),
      });

      const bugRes = await runAuditRemediationWaves({
        runId: "run-bug", threadId: "t-bug", branchId: "main", workingDirectory: repoDir,
        findings: [makeTestFinding("f-good", "P0", "good.ts"), makeTestFinding("f-buggy", "P1", "buggy.ts")],
        plannerProviderId: "p1", plannerModel: "m1", workerProviderId: "p2", workerModel: "m2", verifierProviderId: "p1", verifierModel: "m3",
        maxParallelWorkers: 2,
        ...worktreeArgs("bug"),
        runCritic: async () => ({
          verdict: "bug", summary: "Bug in buggy.ts",
          findings: [{ file: "buggy.ts", line: 1, severity: "high", summary: "Bad logic" }],
          durationMs: 1, model: "m3", effort: "low",
        }),
      });
      expect(bugRes.findings.find((f) => f.id === "f-good")?.status).toBe("verified");
      expect(bugRes.findings.find((f) => f.id === "f-buggy")?.status).toBe("reopened");
      expect(bugRes.waves[0]?.criticVerdict).toBe("bug");

      const errRes = await runAuditRemediationWaves({
        runId: "run-err", threadId: "t-err", branchId: "main", workingDirectory: repoDir,
        findings: [makeTestFinding("f-err", "P0", "err.ts")],
        plannerProviderId: "p1", plannerModel: "m1", workerProviderId: "p2", workerModel: "m2", verifierProviderId: "p1", verifierModel: "m3",
        maxParallelWorkers: 1,
        ...worktreeArgs("err"),
        runCritic: async () => ({
          verdict: "error", summary: "Critic crashed", findings: [], durationMs: 1, model: "m3", effort: "low", error: "timeout",
        }),
      });
      expect(errRes.findings.find((f) => f.id === "f-err")?.status).toBe("reopened");
      expect(errRes.waves[0]?.criticVerdict).toBe("error");

      const aiWorkerFinding: AuditFindingRecord = {
        ...makeTestFinding("f-ai-ok", "P1", "ai-clean.ts"),
        source: "ai_worker",
        line: 10,
      };
      const preExistingWarning = {
        id: "warn-1",
        tool: "lint",
        file: "ai-clean.ts",
        line: 11,
        column: 1,
        severity: "warning" as const,
        code: "no-console",
        message: "Pre-existing lint warning",
      };
      const infoDiag = {
        id: "info-1",
        tool: "lint",
        file: "ai-clean.ts",
        line: 10,
        column: 1,
        severity: "info" as const,
        code: "hint",
        message: "Informational note",
      };
      const aiRes = await runAuditRemediationWaves({
        runId: "run-ai-clean",
        threadId: "t-ai-clean",
        branchId: "main",
        workingDirectory: repoDir,
        findings: [aiWorkerFinding],
        baselineStaticFindings: [preExistingWarning],
        plannerProviderId: "p1",
        plannerModel: "m1",
        workerProviderId: "p2",
        workerModel: "m2",
        verifierProviderId: "p1",
        verifierModel: "m3",
        maxParallelWorkers: 1,
        ...worktreeArgs("ai-clean"),
        inspectDiff: async () => ({
          diffFilesCount: 1,
          additions: 1,
          deletions: 0,
          patchText: "+++ b/ai-clean.ts\n+export const x = 1;",
        }),
        runCritic: async () => ({
          verdict: "clean",
          summary: "Clean diff",
          findings: [],
          durationMs: 1,
          model: "m3",
          effort: "low",
        }),
        runPostSnapshot: async (): Promise<AuditSnapshot> => ({
          capturedAt: "2026-01-01T00:01:00Z",
          workingDirectory: repoDir.replaceAll("\\", "/"),
          source: "fallback",
          inventory: collectRepoInventoryFallback(repoDir),
          staticChecks: {
            passed: true,
            durationMs: 1,
            results: [],
            findings: [preExistingWarning, infoDiag],
          },
        }),
      });
      expect(aiRes.findings.find((f) => f.id === "f-ai-ok")?.status).toBe("verified");
    } finally {
      for (const lease of manager.listLeases()) manager.release(lease.threadId, { force: true });
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

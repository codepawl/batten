import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteSessionStore } from "@batten/core";
import { startBattenDaemon, type RunningDaemon } from "@batten/daemon";
import type { AuditFindingRecord, AuditRunRecord, SwarmRunRecord } from "@batten/protocol";
import { runCli } from "./main";

interface CapturedCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const tempDirs: string[] = [];

function makeTempDir(prefix = "batten-audit-cli-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function removeTempDir(dir: string): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(100);
    }
  }
}

async function captureCli(args: string[]): Promise<CapturedCliResult> {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  const origExitCode = process.exitCode;
  process.exitCode = 0;

  console.log = (...items: unknown[]) => {
    stdoutChunks.push(items.map(String).join(" "));
  };
  console.error = (...items: unknown[]) => {
    stderrChunks.push(items.map(String).join(" "));
  };

  try {
    await runCli(args);
    return {
      exitCode: typeof process.exitCode === "number" ? process.exitCode : 0,
      stdout: stdoutChunks.join("\n"),
      stderr: stderrChunks.join("\n"),
    };
  } finally {
    console.log = origLog;
    console.error = origErr;
    process.exitCode = typeof origExitCode === "number" ? origExitCode : 0;
  }
}

function initGitRepo(dir: string): void {
  const run = (args: string[]) => {
    const proc = Bun.spawnSync(["git", "-C", dir, ...args], { stdout: "pipe", stderr: "pipe" });
    if (proc.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(proc.stderr)}`);
    }
  };
  run(["init"]);
  run(["config", "user.email", "audit-cli-test@example.com"]);
  run(["config", "user.name", "Audit CLI Test"]);
  run(["add", "-A"]);
  run(["commit", "-m", "initial"]);
}

function buildSseText(text: string): Response {
  const payload = [
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 20 } })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  return new Response(payload, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function buildSseToolCall(callId: string, name: string, args: Record<string, unknown>): Response {
  const payload = [
    `data: ${JSON.stringify({ id: "ct", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] })}\n\n`,
    `data: ${JSON.stringify({ id: "ct", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 20, completion_tokens: 10 } })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  return new Response(payload, { status: 200, headers: { "content-type": "text/event-stream" } });
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      await removeTempDir(dir);
    }
  }
});

describe("@batten/cli batten audit", () => {
  test("honors --help/-h with exit 0 and returns exit 2 on invalid flags or usage", async () => {
    const tempDir = makeTempDir();
    const missingDb = join(tempDir, "never-created.sqlite");

    const helpCases: Array<{ args: string[]; expected: string }> = [
      { args: ["audit", "--help"], expected: "Usage: batten audit" },
      { args: ["audit", "-h"], expected: "Usage: batten audit" },
      { args: ["audit", "run", "--help", "--db", missingDb], expected: "Usage: batten audit run" },
      { args: ["audit", "list", "--help"], expected: "Usage: batten audit list" },
      { args: ["audit", "show", "--help"], expected: "Usage: batten audit show" },
      { args: ["audit", "select", "--help"], expected: "Usage: batten audit select" },
      { args: ["audit", "skip", "--help"], expected: "Usage: batten audit skip" },
      { args: ["audit", "fix", "--help"], expected: "Usage: batten audit fix" },
    ];
    for (const entry of helpCases) {
      const res = await captureCli(entry.args);
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toContain(entry.expected);
      expect(res.stderr).toBe("");
    }
    expect(existsSync(missingDb)).toBe(false);

    const invalidCases: string[][] = [
      ["audit"],
      ["audit", "bogus"],
      ["audit", "run", "extra-pos"],
      ["audit", "run", "--bogus"],
      ["audit", "run", "--lenses", "nope"],
      ["audit", "run", "--fail-on", "P9"],
      ["audit", "run", "--hotspot-loc", "0"],
      ["audit", "run", "--min-shard-files", "abc"],
      ["audit", "list", "--limit", "-2"],
      ["audit", "show"],
      ["audit", "show", "run-1", "--status", "invalid_status"],
      ["audit", "show", "run-1", "--priority", "P5"],
      ["audit", "show", "run-1", "--lens", "invalid"],
      ["audit", "select", "run-1"],
      ["audit", "skip", "run-1"],
      ["audit", "fix"],
      ["audit", "fix", "run-1", "--preset", "turbo"],
      ["audit", "fix", "run-1", "--findings", ""],
    ];
    for (const args of invalidCases) {
      const res = await captureCli(args);
      expect(res.exitCode).toBe(2);
    }
  });

  test("offline SQLite fallback handles list, show, select, skip, and missing DB/fix errors", async () => {
    const tempDir = makeTempDir();
    const missingDb = join(tempDir, "missing.sqlite");

    const missingList = await captureCli(["audit", "list", "--db", missingDb, "--json"]);
    expect(missingList.exitCode).toBe(1);
    expect(existsSync(missingDb)).toBe(false);

    const offlineFix = await captureCli(["audit", "fix", "audit-1", "--data-dir", tempDir, "--json"]);
    expect(offlineFix.exitCode).toBe(1);
    expect(JSON.parse(offlineFix.stderr).error).toContain("running batten daemon");

    const offlineRun = await captureCli(["audit", "run", "--cwd", tempDir, "--data-dir", tempDir, "--json"]);
    expect(offlineRun.exitCode).toBe(1);
    expect(JSON.parse(offlineRun.stderr).error).toContain("--standalone");

    const dbPath = join(tempDir, "sessions.sqlite");
    const store = new SqliteSessionStore(dbPath);
    const repoA = join(tempDir, "repo-a");
    const repoB = join(tempDir, "repo-b");
    mkdirSync(repoA, { recursive: true });
    mkdirSync(repoB, { recursive: true });

    const runA = store.createAuditRun({
      id: "audit-a",
      workingDirectory: repoA,
      status: "ready",
      lenses: ["bugs", "security"],
      driverProfileId: "mock-llm",
      model: "m",
    });
    const runB = store.createAuditRun({
      id: "audit-b",
      workingDirectory: repoB,
      status: "ready",
      lenses: ["perf_bloat"],
      driverProfileId: "mock-llm",
      model: "m",
    });
    store.upsertAuditFindings([
      {
        id: "f-p0",
        runId: runA.id,
        source: "secret_scan",
        lens: "security",
        priority: "P0",
        rootCauseKey: "sec-1",
        title: "Hardcoded token",
        description: "Token in code",
        file: "src/auth.ts",
        line: 3,
      },
      {
        id: "f-p2",
        runId: runA.id,
        source: "ai_worker",
        lens: "bugs",
        priority: "P2",
        rootCauseKey: "bug-1",
        title: "Minor bug",
        description: "Edge case",
        file: "src/util.ts",
        line: 9,
      },
    ]);
    store.close();

    const listAll = await captureCli(["audit", "list", "--data-dir", tempDir, "--json"]);
    expect(listAll.exitCode).toBe(0);
    expect((JSON.parse(listAll.stdout) as { count: number }).count).toBe(2);

    const listFiltered = await captureCli(["audit", "list", "--cwd", repoA, "--limit", "1", "--db", dbPath, "--json"]);
    expect(listFiltered.exitCode).toBe(0);
    const parsedFiltered = JSON.parse(listFiltered.stdout) as { count: number; runs: AuditRunRecord[] };
    expect(parsedFiltered.count).toBe(1);
    expect(parsedFiltered.runs[0]!.id).toBe(runA.id);
    expect(runB.id).toBe("audit-b");

    const showFiltered = await captureCli([
      "audit", "show", runA.id, "--priority", "P0", "--lens", "security", "--data-dir", tempDir, "--json",
    ]);
    expect(showFiltered.exitCode).toBe(0);
    const showData = JSON.parse(showFiltered.stdout) as { run: AuditRunRecord; findings: AuditFindingRecord[] };
    expect(showData.run.id).toBe(runA.id);
    expect(showData.findings).toHaveLength(1);
    expect(showData.findings[0]!.id).toBe("f-p0");

    const skipRes = await captureCli(["audit", "skip", runA.id, "f-p0", "--data-dir", tempDir, "--json"]);
    expect(skipRes.exitCode).toBe(0);
    const skippedPayload = JSON.parse(skipRes.stdout) as { selected: boolean; findings: AuditFindingRecord[] };
    expect(skippedPayload.selected).toBe(false);
    expect(skippedPayload.findings[0]!.status).toBe("skipped");
    expect(skippedPayload.findings[0]!.selected).toBe(false);

    const selectRes = await captureCli(["audit", "select", runA.id, "f-p0", "--data-dir", tempDir, "--json"]);
    expect(selectRes.exitCode).toBe(0);
    const selectedPayload = JSON.parse(selectRes.stdout) as { selected: boolean; findings: AuditFindingRecord[] };
    expect(selectedPayload.selected).toBe(true);
    expect(selectedPayload.findings[0]!.status).toBe("open");
    expect(selectedPayload.findings[0]!.selected).toBe(true);

    const missingFinding = await captureCli(["audit", "skip", runA.id, "f-missing", "--data-dir", tempDir, "--json"]);
    expect(missingFinding.exitCode).toBe(1);
  });

  test("run --standalone executes static-only and AI-sharded audits and enforces --fail-on", async () => {
    const tempDir = makeTempDir();
    const dataDir = join(tempDir, "data");
    const providersDir = join(dataDir, "providers");
    const cleanRepo = join(tempDir, "clean-repo");
    const dirtyRepo = join(tempDir, "dirty-repo");
    mkdirSync(providersDir, { recursive: true });
    mkdirSync(join(cleanRepo, "src"), { recursive: true });
    mkdirSync(join(dirtyRepo, "src"), { recursive: true });

    writeFileSync(join(cleanRepo, "src/ok.ts"), "export const ok = 1;\n", "utf8");
    const fakeSecretPrefix = "sk-proj-";
    const fakeSecretBody = "abcdefghijklmnopqrstuvwxyz123456";
    writeFileSync(join(dirtyRepo, "src/leak.ts"), `export const key = "${fakeSecretPrefix}${fakeSecretBody}";\n`, "utf8");

    const cleanRes = await captureCli([
      "audit", "run", "--standalone", "--static-only", "--wait", "--fail-on", "P2",
      "--cwd", cleanRepo, "--data-dir", dataDir, "--json",
    ]);
    expect(cleanRes.exitCode).toBe(0);
    const cleanPayload = JSON.parse(cleanRes.stdout) as { run: AuditRunRecord; findings: AuditFindingRecord[] };
    expect(cleanPayload.run.status).toBe("ready");
    expect(cleanPayload.findings).toHaveLength(0);

    const leakRes = await captureCli([
      "audit", "run", "--standalone", "--static-only", "--wait", "--fail-on", "P0",
      "--cwd", dirtyRepo, "--data-dir", dataDir, "--json",
    ]);
    expect(leakRes.exitCode).toBe(1);
    const leakPayload = JSON.parse(leakRes.stdout) as { run: AuditRunRecord; findings: AuditFindingRecord[] };
    expect(leakPayload.run.status).toBe("ready");
    expect(leakPayload.findings.some((f) => f.priority === "P0" && f.file === "src/leak.ts")).toBe(true);

    const mockLlm = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return buildSseText(
          JSON.stringify({
            findings: [
              { title: "Standalone AI bug", description: "Verified line", file: "src/ok.ts", line: 1, priority: "P1" },
              { title: "Unverified hallucination", description: "Missing", file: "src/nope.ts", line: 1, priority: "P0" },
            ],
          }),
        );
      },
    });
    try {
      writeFileSync(
        join(providersDir, "mock-native.toml"),
        `id = "mock-native"\nlabel = "Mock Native"\ndriver = "native-llm"\napiFormat = "openai"\nbaseUrl = "http://127.0.0.1:${mockLlm.port}/v1"\ndefaultModel = "m"\nmodels = ["m"]\nenabled = true\n`,
        "utf8",
      );
      const aiRes = await captureCli([
        "audit", "run", "--standalone", "--profile", "mock-native", "--lenses", "bugs",
        "--wait", "--fail-on", "P1", "--cwd", cleanRepo, "--data-dir", dataDir, "--json",
      ]);
      expect(aiRes.exitCode).toBe(1);
      const aiPayload = JSON.parse(aiRes.stdout) as { run: AuditRunRecord; findings: AuditFindingRecord[] };
      expect(aiPayload.run.status).toBe("ready");
      expect(aiPayload.run.rejectedFindingsCount).toBe(1);
      expect(aiPayload.findings).toHaveLength(1);
      expect(aiPayload.findings[0]!.priority).toBe("P1");
    } finally {
      mockLlm.stop(true);
    }
  });

  test("online daemon mode supports run --wait, list, show, select/skip, fix (swarm & --waves), and exit codes", async () => {
    const tempDir = makeTempDir();
    const dataDir = join(tempDir, "daemon-data");
    const providersDir = join(tempDir, "providers");
    const repoDir = join(tempDir, "repo");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(providersDir, { recursive: true });
    mkdirSync(join(repoDir, "src"), { recursive: true });
    writeFileSync(join(repoDir, "src/a.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(repoDir, "src/b.ts"), "export const b = 2;\n", "utf8");
    initGitRepo(repoDir);

    let llmMode: "clean" | "fail" = "clean";
    let step = 0;
    const mockLlm = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as { messages?: Array<{ content?: unknown }> };
        const text = JSON.stringify(body.messages ?? []);
        step += 1;
        if (text.includes("READ-ONLY code audit")) {
          return buildSseText(
            JSON.stringify({
              findings: [
                { title: "Online bug A", description: "Fix a.ts", file: "src/a.ts", line: 1, priority: "P1", ownedPaths: ["src/a.ts"] },
                { title: "Online bug B", description: "Fix b.ts", file: "src/b.ts", line: 1, priority: "P2", ownedPaths: ["src/b.ts"] },
              ],
            }),
          );
        }
        if (text.includes("Swarm Planner")) {
          return buildSseText(JSON.stringify({ tasks: [{ role: "fix-a", title: "Fix a", prompt: "Update src/a.ts", ownedPaths: ["src/a.ts"] }] }));
        }
        if (text.includes("Cross-Vendor Verifier") || text.includes("Static code review ONLY")) {
          return llmMode === "clean"
            ? buildSseText(JSON.stringify({ verdict: text.includes("Static code review ONLY") ? "clean" : "pass", summary: "Clean", findings: [] }))
            : buildSseText(JSON.stringify({ verdict: "fail", summary: "Broken fix", blockedWorkerIds: [] }));
        }
        if (text.includes("Audit Wave Worker") || text.includes("Swarm Worker")) {
          if (text.includes("src/a.ts") && !text.includes('"tool_call_id"') && !text.includes("Updated")) {
            return buildSseToolCall(`cw-${step}`, "write", { path: "src/a.ts", content: `export const a = ${100 + step};\n` });
          }
          if (text.includes("src/b.ts") && !text.includes('"tool_call_id"') && !text.includes("Updated")) {
            return buildSseToolCall(`cw-${step}`, "write", { path: "src/b.ts", content: `export const b = ${200 + step};\n` });
          }
        }
        return buildSseText("Updated cleanly.");
      },
    });

    writeFileSync(
      join(providersDir, "llm-a.toml"),
      `id = "llm-a"\nlabel = "LLM A"\ndriver = "native-llm"\napiFormat = "openai"\nbaseUrl = "http://127.0.0.1:${mockLlm.port}/v1"\ndefaultModel = "m"\nmodels = ["m"]\nenabled = true\n`,
      "utf8",
    );

    const daemon: RunningDaemon = startBattenDaemon({
      port: 0,
      dataDirectory: dataDir,
      databasePath: join(dataDir, "sessions.sqlite"),
      providerDirectories: [providersDir],
      quotaCollector: async () => [],
    });

    try {
      const runRes = await captureCli([
        "audit", "run", "--cwd", repoDir, "--profile", "llm-a", "--lenses", "bugs",
        "--wait", "--fail-on", "P1", "--data-dir", dataDir, "--json",
      ]);
      expect(runRes.exitCode).toBe(1);
      const runPayload = JSON.parse(runRes.stdout) as { run: AuditRunRecord; findings: AuditFindingRecord[] };
      expect(runPayload.run.status).toBe("ready");
      expect(runPayload.findings).toHaveLength(2);
      const runId = runPayload.run.id;
      const findingA = runPayload.findings.find((f) => f.file === "src/a.ts")!;
      const findingB = runPayload.findings.find((f) => f.file === "src/b.ts")!;

      const listRes = await captureCli(["audit", "list", "--cwd", repoDir, "--data-dir", dataDir, "--json"]);
      expect(listRes.exitCode).toBe(0);
      expect((JSON.parse(listRes.stdout) as { count: number }).count).toBe(1);

      const skipRes = await captureCli(["audit", "skip", runId, findingB.id, "--data-dir", dataDir, "--json"]);
      expect(skipRes.exitCode).toBe(0);

      const showOpenRes = await captureCli([
        "audit", "show", runId, "--status", "open", "--priority", "P1", "--data-dir", dataDir, "--json",
      ]);
      expect(showOpenRes.exitCode).toBe(0);
      const showOpenPayload = JSON.parse(showOpenRes.stdout) as { findings: AuditFindingRecord[] };
      expect(showOpenPayload.findings).toHaveLength(1);
      expect(showOpenPayload.findings[0]!.id).toBe(findingA.id);

      // Default fix -> Swarm handoff with --wait -> exit 0 when verified
      const fixSwarmRes = await captureCli([
        "audit", "fix", runId, "--findings", findingA.id, "--preset", "balanced", "--wait", "--data-dir", dataDir, "--json",
      ]);
      expect(fixSwarmRes.exitCode).toBe(0);
      const fixSwarmPayload = JSON.parse(fixSwarmRes.stdout) as {
        mode: string;
        swarm: SwarmRunRecord;
        findings: AuditFindingRecord[];
      };
      expect(fixSwarmPayload.mode).toBe("swarm");
      expect(fixSwarmPayload.swarm.status).toBe("completed");
      expect(fixSwarmPayload.findings[0]!.status).toBe("verified");

      // Re-select findingB and fix with --waves --wait -> exit 0 when verified
      await captureCli(["audit", "select", runId, findingB.id, "--data-dir", dataDir, "--json"]);
      const fixWavesRes = await captureCli([
        "audit", "fix", runId, "--findings", findingB.id, "--waves", "--wait", "--data-dir", dataDir, "--json",
      ]);
      expect(fixWavesRes.exitCode).toBe(0);
      const fixWavesPayload = JSON.parse(fixWavesRes.stdout) as {
        mode: string;
        run: AuditRunRecord;
        findings: AuditFindingRecord[];
      };
      expect(fixWavesPayload.mode).toBe("waves");
      expect(fixWavesPayload.run.status).toBe("completed");
      expect(fixWavesPayload.findings.find((f) => f.id === findingB.id)?.status).toBe("verified");

      // Failed remediation with --wait exits 1 when findings are reopened
      llmMode = "fail";
      const failRun = daemon.store.createAuditRun({
        id: "audit-fail-cli",
        workingDirectory: repoDir,
        status: "ready",
        lenses: ["bugs"],
        driverProfileId: "llm-a",
        model: "m",
      });
      daemon.store.upsertAuditFindings([
        {
          id: "f-reopen",
          runId: failRun.id,
          source: "ai_worker",
          lens: "bugs",
          priority: "P1",
          rootCauseKey: "k-reopen",
          title: "Will reopen",
          description: "desc",
          file: "src/a.ts",
          line: 1,
          ownedPaths: ["src/a.ts"],
        },
      ]);
      const failFixRes = await captureCli([
        "audit", "fix", failRun.id, "--wait", "--data-dir", dataDir, "--json",
      ]);
      expect(failFixRes.exitCode).toBe(1);
      const failFixPayload = JSON.parse(failFixRes.stdout) as { findings: AuditFindingRecord[] };
      expect(failFixPayload.findings[0]!.status).toBe("reopened");
    } finally {
      mockLlm.stop(true);
      await daemon.close();
    }
  }, 30_000);

  test("audit graph returns deterministic repoGraph metrics with exit 0", async () => {
    const repoDir = makeTempDir("batten-audit-graph-cli-");
    writeFileSync(join(repoDir, "package.json"), JSON.stringify({ name: "g-demo", main: "src/index.ts" }), "utf8");
    mkdirSync(join(repoDir, "src"), { recursive: true });
    writeFileSync(join(repoDir, "src/index.ts"), `export const live = 1;\n`, "utf8");
    writeFileSync(join(repoDir, "src/lonely.ts"), `export const dead = 2;\n`, "utf8");

    const res = await captureCli(["audit", "graph", "--cwd", repoDir, "--json"]);
    expect(res.exitCode).toBe(0);
    const payload = JSON.parse(res.stdout) as { ok: boolean; repoGraph: { orphanFiles: Array<{ path: string }>; scannedFiles: number } };
    expect(payload.ok).toBe(true);
    expect(payload.repoGraph.scannedFiles).toBeGreaterThanOrEqual(3);
    expect(payload.repoGraph.orphanFiles.map((o) => o.path)).toContain("src/lonely.ts");
  });
});

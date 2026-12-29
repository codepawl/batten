import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SqliteSessionStore, TraceBus } from "@batten/core";
import { runCli } from "./main";

interface CapturedCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const tempDirs: string[] = [];

function makeTempDir(prefix = "batten-cli-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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
    const code = typeof process.exitCode === "number" ? process.exitCode : 0;
    return {
      exitCode: code,
      stdout: stdoutChunks.join("\n"),
      stderr: stderrChunks.join("\n"),
    };
  } finally {
    console.log = origLog;
    console.error = origErr;
    process.exitCode = typeof origExitCode === "number" ? origExitCode : 0;
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@batten/cli", () => {
  test("every subcommand honors --help and -h with exit 0 and zero side effects", async () => {
    const tempDir = makeTempDir();
    const missingDb = join(tempDir, "never-created.sqlite");
    const cases: Array<{ args: string[]; expectedUsage: string }> = [
      { args: ["doctor", "--help"], expectedUsage: "Usage: batten doctor" },
      {
        args: ["up", "--help", "--port", "4799", "--data-dir", tempDir],
        expectedUsage: "Usage: batten up",
      },
      { args: ["daemon", "--help"], expectedUsage: "Usage: batten daemon start" },
      {
        args: ["daemon", "start", "--help", "--port", "4799", "--data-dir", tempDir],
        expectedUsage: "Usage: batten daemon start",
      },
      { args: ["run", "--help"], expectedUsage: "Usage: batten run" },
      {
        args: ["threads", "--help", "--db", missingDb],
        expectedUsage: "Usage: batten threads",
      },
      { args: ["export", "--help"], expectedUsage: "Usage: batten export" },
      { args: ["fork", "--help"], expectedUsage: "Usage: batten fork" },
      { args: ["verify", "--help"], expectedUsage: "Usage: batten verify" },
      { args: ["critic", "--help"], expectedUsage: "Usage: batten critic" },
      { args: ["mcp", "--help"], expectedUsage: "Usage: batten mcp" },
      { args: ["mcp", "drift", "--help"], expectedUsage: "Usage: batten mcp drift" },
      { args: ["mcp", "sync", "--help"], expectedUsage: "Usage: batten mcp sync" },
      { args: ["trace", "--help"], expectedUsage: "Usage: batten trace" },
      { args: ["bench", "--help"], expectedUsage: "Usage: batten bench" },
      { args: ["verify", "-h"], expectedUsage: "Usage: batten verify" },
    ];

    for (const entry of cases) {
      const result = await captureCli(entry.args);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(entry.expectedUsage);
      expect(result.stderr).toBe("");
    }
    expect(existsSync(missingDb)).toBe(false);
  });

  test("batten threads fails cleanly on missing --db or --data-dir DB without creating a file", async () => {
    const tempDir = makeTempDir();
    const missingDb = join(tempDir, "missing.sqlite");

    const textRes = await captureCli(["threads", "--db", missingDb]);
    expect(textRes.exitCode).toBe(1);
    expect(textRes.stdout).toBe("");
    expect(textRes.stderr).toContain("Database file not found");
    expect(existsSync(missingDb)).toBe(false);

    const jsonRes = await captureCli(["threads", "--db", missingDb, "--json"]);
    expect(jsonRes.exitCode).toBe(1);
    expect(jsonRes.stdout).toBe("");
    const parsedErr = JSON.parse(jsonRes.stderr) as { error: string };
    expect(parsedErr.error).toContain("Database file not found");
    expect(existsSync(missingDb)).toBe(false);

    const dataDirRes = await captureCli(["threads", "--data-dir", tempDir, "--json"]);
    expect(dataDirRes.exitCode).toBe(1);
    expect(existsSync(join(tempDir, "sessions.sqlite"))).toBe(false);

    const dbPath = join(tempDir, "sessions.sqlite");
    const store = new SqliteSessionStore(dbPath);
    const created = store.createThread({
      title: "CLI test thread",
      workingDirectory: tempDir,
    });
    store.close();

    const okJson = await captureCli(["threads", "--data-dir", tempDir, "--json"]);
    expect(okJson.exitCode).toBe(0);
    const payload = JSON.parse(okJson.stdout) as {
      count: number;
      threads: Array<{ id: string; title: string }>;
    };
    expect(payload.count).toBe(1);
    expect(payload.threads[0]?.id).toBe(created.id);
    expect(payload.threads[0]?.title).toBe("CLI test thread");
  });

  test("batten export rejects missing, flag-like, or nonexistent thread IDs and exports valid threads", async () => {
    const tempDir = makeTempDir();
    const dbPath = join(tempDir, "sessions.sqlite");
    const store = new SqliteSessionStore(dbPath);
    const created = store.createThread({
      title: "Exportable thread",
      workingDirectory: tempDir,
    });
    store.appendNode({
      threadId: created.id,
      branchId: created.activeBranchId,
      kind: "user_message",
      payload: { text: "hello export" },
    });
    store.close();

    const missingId = await captureCli(["export"]);
    expect(missingId.exitCode).toBe(2);
    expect(missingId.stdout).toBe("");

    const flagAsId = await captureCli(["export", "--db", dbPath]);
    expect(flagAsId.exitCode).toBe(2);
    expect(flagAsId.stdout).toBe("");

    const unknownFlag = await captureCli(["export", "--bogus"]);
    expect(unknownFlag.exitCode).toBe(2);
    expect(unknownFlag.stdout).toBe("");

    const missingThread = await captureCli([
      "export",
      "nonexistent-thread-id",
      "--db",
      dbPath,
    ]);
    expect(missingThread.exitCode).toBe(1);
    expect(missingThread.stdout).toBe("");
    expect(missingThread.stderr).toContain("not found");

    const missingDb = join(tempDir, "absent.sqlite");
    const absentDbRes = await captureCli(["export", created.id, "--db", missingDb]);
    expect(absentDbRes.exitCode).toBe(1);
    expect(existsSync(missingDb)).toBe(false);

    const exportedMd = await captureCli([
      "export",
      created.id,
      "--data-dir",
      tempDir,
      "--format",
      "md",
    ]);
    expect(exportedMd.exitCode).toBe(0);
    expect(exportedMd.stdout).toContain("# Exportable thread");
    expect(exportedMd.stdout).toContain("hello export");
  });

  test("batten verify fails cleanly when --cwd directory does not exist", async () => {
    const tempDir = makeTempDir();
    const missingDir = join(tempDir, "does-not-exist");

    const jsonRes = await captureCli([
      "verify",
      "--cwd",
      missingDir,
      "--data-dir",
      tempDir,
      "--json",
    ]);
    expect(jsonRes.exitCode).toBe(1);
    const report = JSON.parse(jsonRes.stdout) as { passed: boolean; error?: string };
    expect(report.passed).toBe(false);
    expect(report.error).toContain("Directory not found");

    const textRes = await captureCli([
      "verify",
      "--cwd",
      missingDir,
      "--data-dir",
      tempDir,
    ]);
    expect(textRes.exitCode).toBe(1);
    expect(textRes.stderr).toContain("Directory not found");
  });

  test("batten trace validates --limit and honors --data-dir", async () => {
    const tempDir = makeTempDir();
    for (const badLimit of ["abc", "0", "-3", "1.5"]) {
      const badRes = await captureCli([
        "trace",
        "--limit",
        badLimit,
        "--data-dir",
        tempDir,
      ]);
      expect(badRes.exitCode).toBe(2);
      expect(badRes.stderr).toContain("Invalid --limit");
    }

    const tracePath = join(tempDir, "logs", "trace.jsonl");
    const bus = new TraceBus({ filePath: tracePath });
    bus.emit({ kind: "guard_check", outcome: "allow", detail: "first" });
    bus.emit({ kind: "guard_check", outcome: "deny", detail: "second" });

    const okRes = await captureCli([
      "trace",
      "--data-dir",
      tempDir,
      "--limit",
      "1",
      "--json",
    ]);
    expect(okRes.exitCode).toBe(0);
    const parsed = JSON.parse(okRes.stdout) as {
      filePath: string;
      count: number;
      traces: Array<{ detail?: string }>;
    };
    expect(resolve(parsed.filePath)).toBe(resolve(tracePath));
    expect(parsed.count).toBe(1);
    expect(parsed.traces[0]?.detail).toBe("second");
  });

  test("batten mcp drift and sync honor --data-dir isolation and explicit targets", async () => {
    const tempDir = makeTempDir();
    const canonicalPath = join(tempDir, "mcp.json");
    writeFileSync(
      canonicalPath,
      JSON.stringify({
        mcpServers: {
          demo: { command: "bun", args: ["--version"] },
        },
      }),
      "utf8",
    );

    const isolatedDrift = await captureCli([
      "mcp",
      "drift",
      "--data-dir",
      tempDir,
      "--json",
    ]);
    expect(isolatedDrift.exitCode).toBe(0);
    const isolatedReport = JSON.parse(isolatedDrift.stdout) as {
      canonicalPath: string;
      targetsChecked: number;
      targets: unknown[];
      note?: string;
    };
    expect(resolve(isolatedReport.canonicalPath)).toBe(resolve(canonicalPath));
    expect(isolatedReport.targetsChecked).toBe(0);
    expect(isolatedReport.targets).toEqual([]);
    expect(isolatedReport.note).toContain("--data-dir");

    const targetPath = join(tempDir, "client-mcp.json");
    writeFileSync(targetPath, JSON.stringify({ mcpServers: {} }), "utf8");

    const driftRes = await captureCli([
      "mcp",
      "drift",
      "--data-dir",
      tempDir,
      "--target",
      `client=${targetPath}`,
      "--json",
    ]);
    expect(driftRes.exitCode).toBe(1);
    const driftReport = JSON.parse(driftRes.stdout) as {
      allInSync: boolean;
      targetsChecked: number;
    };
    expect(driftReport.allInSync).toBe(false);
    expect(driftReport.targetsChecked).toBe(1);

    const syncRes = await captureCli([
      "mcp",
      "sync",
      "--data-dir",
      tempDir,
      "--target",
      `client=${targetPath}`,
      "--apply",
      "--json",
    ]);
    expect(syncRes.exitCode).toBe(0);

    const afterSync = await captureCli([
      "mcp",
      "drift",
      "--data-dir",
      tempDir,
      "--target",
      `client=${targetPath}`,
      "--json",
    ]);
    expect(afterSync.exitCode).toBe(0);
    const syncedReport = JSON.parse(afterSync.stdout) as { allInSync: boolean };
    expect(syncedReport.allInSync).toBe(true);
    expect(existsSync(join(tempDir, "logs", "trace.jsonl"))).toBe(true);
  });

  test(
    "batten doctor accepts --data-dir and --db without touching default ~/.batten",
    async () => {
      const tempDir = makeTempDir();
      mkdirSync(join(tempDir, "providers"), { recursive: true });

      const okRes = await captureCli(["doctor", "--data-dir", tempDir, "--json"]);
      const report = JSON.parse(okRes.stdout) as {
        dataDirectory: string;
        databasePath: string;
        probes: Array<{ name: string; ok: boolean; detail: string }>;
      };
      expect(resolve(report.dataDirectory)).toBe(resolve(tempDir));
      expect(resolve(report.databasePath)).toBe(
        resolve(join(tempDir, "sessions.sqlite")),
      );
      const dataDirProbe = report.probes.find((probe) => probe.name === "data-dir");
      const dbProbe = report.probes.find((probe) => probe.name === "database");
      expect(dataDirProbe?.ok).toBe(true);
      expect(dbProbe?.ok).toBe(true);

      const missingDb = join(tempDir, "absent.sqlite");
      const missingDbRes = await captureCli([
        "doctor",
        "--data-dir",
        tempDir,
        "--db",
        missingDb,
        "--json",
      ]);
      expect(missingDbRes.exitCode).toBe(1);
      const missingReport = JSON.parse(missingDbRes.stdout) as {
        probes: Array<{ name: string; ok: boolean }>;
      };
      expect(missingReport.probes.find((probe) => probe.name === "database")?.ok).toBe(
        false,
      );
    },
    { timeout: 15_000 },
  );

  test(
    "CLI entrypoint exits cleanly in a real subprocess for --help and missing --db",
    () => {
      const tempDir = makeTempDir();
      const cliEntry = resolve(import.meta.dir, "main.ts");

      const helpProc = Bun.spawnSync(["bun", "run", cliEntry, "verify", "--help"], {
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(helpProc.exitCode).toBe(0);
      expect(helpProc.stdout.toString("utf8")).toContain("Usage: batten verify");

      const missingDb = join(tempDir, "no-such.sqlite");
      const threadsProc = Bun.spawnSync(
        ["bun", "run", cliEntry, "threads", "--db", missingDb],
        {
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(threadsProc.exitCode).toBe(1);
      expect(existsSync(missingDb)).toBe(false);
    },
    { timeout: 15_000 },
  );

  test("batten bench writes paired McNemar markdown report in dry-run mode", () => {
    const tempDir = makeTempDir();
    const outFile = join(tempDir, "bench-report.md");
    const cliEntry = resolve(import.meta.dir, "main.ts");
    const proc = Bun.spawnSync(
      ["bun", "run", cliEntry, "bench", "--suite", "harness", "--layers", "hashline,lsp", "--dry-run", "--out", outFile],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(proc.exitCode).toBe(0);
    const stdoutText = proc.stdout.toString("utf8");
    expect(stdoutText).toContain("# batten bench report (harness)");
    expect(stdoutText).toContain("| hashline |");
    expect(stdoutText).toContain("| lsp |");
    expect(existsSync(outFile)).toBe(true);
  });
});

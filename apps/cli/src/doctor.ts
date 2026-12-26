import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { JsonRpcStdioClient } from "@batten/adapters";
import { loadProviderProfiles, resolveExecutablePath } from "@batten/core";
import { GuardClient } from "@batten/daemon";

export interface RunDoctorOptions {
  dataDirectory?: string;
  databasePath?: string;
}

export interface ProbeStatus {
  name: string;
  ok: boolean;
  optional?: boolean;
  detail: string;
  metrics?: Record<string, number | string | boolean>;
}

export interface DoctorReport {
  platform: string;
  checkedAt: string;
  dataDirectory: string;
  databasePath: string;
  probes: ProbeStatus[];
}

interface CommandOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

async function runWithTimeout(
  command: string[],
  timeoutMs = 8000,
): Promise<CommandOutput> {
  let subprocess: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    subprocess = Bun.spawn(command, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    return {
      exitCode: null,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
      timedOut: false,
    };
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    subprocess.kill();
  }, timeoutMs);

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      new Response(subprocess.stderr).text(),
      subprocess.exited,
    ]);
    return { exitCode, stdout, stderr, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

function defaultGuardBinaryPath(): string {
  const executableName =
    process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
  return join(
    import.meta.dir,
    "../../../native/batten-exec/target/release",
    executableName,
  );
}

async function probeAgy(): Promise<ProbeStatus> {
  const executable = resolveExecutablePath("agy");
  if (!executable) {
    return { name: "agy", ok: false, optional: true, detail: "not installed" };
  }
  const versionOutput = await runWithTimeout([executable, "--version"], 5000);
  const modelsOutput = await runWithTimeout([executable, "models"], 10000);
  const combined = `${modelsOutput.stdout}\n${modelsOutput.stderr}`;
  const modelLines = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.includes("\t"));
  const versionText = versionOutput.stdout.trim() || "unknown";
  return {
    name: "agy",
    ok: versionOutput.exitCode === 0,
    optional: true,
    detail: `${versionText}, ${modelLines.length} models`,
    metrics: {
      modelsCount: modelLines.length,
    },
  };
}

async function probeCodexModels(executable: string): Promise<number> {
  const client = new JsonRpcStdioClient({
    command: [executable, "app-server", "--listen", "stdio://"],
    includeJsonRpcHeader: true,
    defaultTimeoutMs: 6000,
  });
  try {
    await client.request(
      "initialize",
      { clientInfo: { name: "batten-doctor", version: "0.1.0" }, capabilities: {} },
      6000,
    );
    client.notify("initialized", {});
    const response = (await client.request("model/list", {}, 6000)) as {
      data?: unknown[];
    };
    return Array.isArray(response?.data) ? response.data.length : 0;
  } catch {
    return 0;
  } finally {
    await client.dispose();
  }
}

async function probeCodex(): Promise<ProbeStatus> {
  const executable = resolveExecutablePath("codex");
  if (!executable) {
    return { name: "codex", ok: false, optional: true, detail: "not installed" };
  }
  const [versionOutput, featuresOutput, modelsCount] = await Promise.all([
    runWithTimeout([executable, "--version"], 5000),
    runWithTimeout([executable, "features", "list"], 6000),
    probeCodexModels(executable),
  ]);
  const hooksLine = `${featuresOutput.stdout}\n${featuresOutput.stderr}`
    .split(/\r?\n/)
    .find((line) => /\bhooks\b/i.test(line));
  const hooksEnabled = Boolean(hooksLine && /true|stable/i.test(hooksLine));
  const versionText = versionOutput.stdout.trim() || "unknown";
  return {
    name: "codex",
    ok: versionOutput.exitCode === 0,
    optional: true,
    detail: `${versionText}, ${modelsCount} models, hooks=${hooksEnabled ? "enabled" : "unknown"}`,
    metrics: {
      modelsCount,
      hooksEnabled,
    },
  };
}

async function probeClaude(): Promise<ProbeStatus> {
  const executable = resolveExecutablePath("claude");
  if (!executable) {
    return {
      name: "claude",
      ok: false,
      optional: true,
      detail: "not installed (optional)",
    };
  }
  const versionOutput = await runWithTimeout([executable, "--version"], 5000);
  return {
    name: "claude",
    ok: versionOutput.exitCode === 0,
    optional: true,
    detail: versionOutput.stdout.trim() || "unknown",
  };
}

async function probeBattenExec(): Promise<ProbeStatus> {
  const binaryPath = defaultGuardBinaryPath();
  if (!existsSync(binaryPath)) {
    return {
      name: "batten-exec",
      ok: false,
      detail: `missing release binary at ${binaryPath}`,
    };
  }

  const versionOutput = await runWithTimeout([binaryPath, "--version"], 4000);
  const guardsOutput = await runWithTimeout([binaryPath, "guards"], 4000);
  let guardNames: string[] = [];
  try {
    guardNames = JSON.parse(guardsOutput.stdout.trim()) as string[];
  } catch {
    guardNames = [];
  }

  const guardClient = new GuardClient(binaryPath);
  try {
    await guardClient.check({ tool: "bash", command: "echo warmup" });
    const blockedCheck = await guardClient.check({
      tool: "bash",
      command: "python test.py",
    });
    const ok =
      versionOutput.exitCode === 0 &&
      blockedCheck.available &&
      blockedCheck.action === "deny" &&
      blockedCheck.rule === "bare_python";
    return {
      name: "batten-exec",
      ok,
      detail: `${versionOutput.stdout.trim()}, ${guardNames.length} guards, warm ${blockedCheck.roundTripMs} ms (${blockedCheck.durationUs} us eval)`,
      metrics: {
        guardsCount: guardNames.length,
        roundTripMs: blockedCheck.roundTripMs,
        evalDurationUs: blockedCheck.durationUs,
      },
    };
  } finally {
    await guardClient.dispose();
  }
}

export async function runDoctor(
  options: RunDoctorOptions = {},
): Promise<DoctorReport> {
  const dataDirectory = resolve(
    options.dataDirectory ?? join(homedir(), ".batten"),
  );
  const explicitDatabase = Boolean(options.databasePath);
  const databasePath = resolve(
    options.databasePath ?? join(dataDirectory, "sessions.sqlite"),
  );
  const gitOutput = await runWithTimeout(["git", "--version"], 4000);
  const providerDirectories = [
    join(import.meta.dir, "../../../templates/providers"),
    join(dataDirectory, "providers"),
  ];
  const providerResult = loadProviderProfiles(providerDirectories);
  const dataDirExists = existsSync(dataDirectory);
  const dbExists = existsSync(databasePath);
  let dbBytes = 0;
  if (dbExists) {
    try {
      dbBytes = statSync(databasePath).size;
    } catch {
      dbBytes = 0;
    }
  }

  const [agyStatus, codexStatus, claudeStatus, battenExecStatus] =
    await Promise.all([
      probeAgy(),
      probeCodex(),
      probeClaude(),
      probeBattenExec(),
    ]);

  const probes: ProbeStatus[] = [
    { name: "bun", ok: true, detail: Bun.version },
    {
      name: "git",
      ok: gitOutput.exitCode === 0,
      detail: gitOutput.stdout.trim() || "missing",
    },
    battenExecStatus,
    {
      name: "data-dir",
      ok: dataDirExists,
      optional: true,
      detail: dataDirExists
        ? dataDirectory
        : `${dataDirectory} (not created yet)`,
      metrics: {
        path: dataDirectory,
        exists: dataDirExists,
      },
    },
    {
      name: "database",
      ok: explicitDatabase ? dbExists : true,
      optional: !explicitDatabase,
      detail: dbExists
        ? `${databasePath} (${dbBytes} bytes)`
        : `${databasePath} (${explicitDatabase ? "missing" : "not initialized yet"})`,
      metrics: {
        path: databasePath,
        exists: dbExists,
        bytes: dbBytes,
      },
    },
    {
      name: "providers",
      ok: providerResult.errors.length === 0 && providerResult.profiles.length > 0,
      detail: `${providerResult.profiles.length} loaded, ${providerResult.errors.length} error(s)`,
      metrics: {
        loadedCount: providerResult.profiles.length,
        errorCount: providerResult.errors.length,
      },
    },
    agyStatus,
    codexStatus,
    claudeStatus,
  ];

  return {
    platform: `${process.platform}-${process.arch}`,
    checkedAt: new Date().toISOString(),
    dataDirectory,
    databasePath,
    probes,
  };
}

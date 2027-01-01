import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { ReasoningEffortSchema, type CommandOutcome, type StaticCheckFinding } from "@batten/protocol";
import { parseStaticCheckOutput } from "./audit/static-checks";
import type { TraceBus } from "./trace-bus";

export const VerifyCheckConfigSchema = z.object({
  name: z.string().min(1),
  command: z.array(z.string().min(1)).min(1),
  cwd: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().max(600_000).default(60_000),
  required: z.boolean().default(true),
});

export type VerifyCheckConfig = z.infer<typeof VerifyCheckConfigSchema>;

export const VerifyCriticConfigSchema = z.object({
  enabled: z.boolean().default(false),
  profile: z.string().min(1).default("agy-main"),
  model: z.string().min(1).default("gemini-helium"),
  effort: ReasoningEffortSchema.default("low"),
  mode: z.enum(["static", "tools"]).default("static"),
});

export type VerifyCriticConfig = z.infer<typeof VerifyCriticConfigSchema>;

export const VerifyConfigSchema = z.object({
  checks: z.array(VerifyCheckConfigSchema).default([]),
  critic: VerifyCriticConfigSchema.optional(),
});

export type VerifyConfig = z.infer<typeof VerifyConfigSchema>;

export interface VerifyCheckResult {
  name: string;
  command: string[];
  required: boolean;
  passed: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  outputTail: string;
  findings: StaticCheckFinding[];
}

export interface VerifyGateReport {
  passed: boolean;
  configFound: boolean;
  configPath: string;
  source?: "config" | "auto_detected" | "none";
  detectedChecks?: VerifyCheckConfig[];
  criticConfig?: VerifyCriticConfig;
  results: VerifyCheckResult[];
  commandOutcomes: CommandOutcome[];
  totalDurationMs: number;
  error?: string;
}

export interface RunVerifyGateInput {
  workingDirectory: string;
  configPath?: string;
  autoDetect?: boolean;
  traceBus?: TraceBus | null;
  threadId?: string;
  branchId?: string;
}

const MAX_OUTPUT_TAIL_CHARS = 2000;
const decoder = new TextDecoder();

function tailOutput(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_OUTPUT_TAIL_CHARS) {
    return trimmed;
  }
  return trimmed.slice(trimmed.length - MAX_OUTPUT_TAIL_CHARS);
}

export function detectDefaultVerifyChecks(workingDirectory: string): VerifyCheckConfig[] {
  const rootDir = resolve(workingDirectory);
  const checks: VerifyCheckConfig[] = [];

  const packageJsonPath = join(rootDir, "package.json");
  if (existsSync(packageJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
        scripts?: Record<string, string>;
        packageManager?: string;
      };
      const scripts = parsed.scripts ?? {};
      const useBun =
        existsSync(join(rootDir, "bun.lock")) ||
        existsSync(join(rootDir, "bun.lockb")) ||
        Object.values(scripts).some((value) => /\bbun\b/.test(value));
      const usePnpm =
        !useBun &&
        (existsSync(join(rootDir, "pnpm-lock.yaml")) ||
          (parsed.packageManager ?? "").startsWith("pnpm"));
      const runner = useBun ? "bun" : usePnpm ? "pnpm" : "npm";
      if (typeof scripts["typecheck"] === "string" && scripts["typecheck"].trim().length > 0) {
        checks.push({
          name: "typecheck",
          command: [runner, "run", "typecheck"],
          timeoutMs: 60_000,
          required: true,
        });
      }
      if (typeof scripts["lint"] === "string" && scripts["lint"].trim().length > 0) {
        checks.push({
          name: "lint",
          command: [runner, "run", "lint"],
          timeoutMs: 60_000,
          required: false,
        });
      }
      if (
        typeof scripts["test"] === "string" &&
        scripts["test"].trim().length > 0 &&
        !/no test specified/i.test(scripts["test"])
      ) {
        checks.push({
          name: "test",
          command: useBun ? ["bun", "test"] : [runner, "test"],
          timeoutMs: 120_000,
          required: true,
        });
      }
    } catch {
      // Ignore malformed package.json during safe detection.
    }
  }

  if (checks.length < 3 && existsSync(join(rootDir, "Cargo.toml"))) {
    checks.push({
      name: "cargo-test",
      command: ["cargo", "test"],
      timeoutMs: 120_000,
      required: true,
    });
  }

  if (checks.length < 3) {
    const pyprojectPath = join(rootDir, "pyproject.toml");
    if (existsSync(pyprojectPath)) {
      try {
        const raw = readFileSync(pyprojectPath, "utf8");
        if (/\bpytest\b/i.test(raw)) {
          checks.push({
            name: "pytest",
            command: ["uv", "run", "--no-project", "pytest"],
            timeoutMs: 120_000,
            required: true,
          });
        }
      } catch {
        // Ignore unreadable pyproject.toml.
      }
    }
  }

  return checks.slice(0, 3);
}

export function writeDefaultVerifyConfig(
  workingDirectory: string,
  checks: VerifyCheckConfig[],
): string {
  const configPath = join(resolve(workingDirectory), ".batten", "verify.toml");
  mkdirSync(dirname(configPath), { recursive: true });
  const lines: string[] = [
    "# Auto-generated by batten. Customize checks or timeouts as needed.",
    "",
  ];
  for (const check of checks) {
    const commandLiteral = check.command.map((part) => JSON.stringify(part)).join(", ");
    lines.push("[[checks]]");
    lines.push(`name = ${JSON.stringify(check.name)}`);
    lines.push(`command = [${commandLiteral}]`);
    lines.push(`timeoutMs = ${check.timeoutMs}`);
    lines.push(`required = ${check.required ? "true" : "false"}`);
    if (check.cwd) {
      lines.push(`cwd = ${JSON.stringify(check.cwd)}`);
    }
    lines.push("");
  }
  writeFileSync(configPath, `${lines.join("\n").trimEnd()}\n`, "utf8");
  return configPath;
}

export function loadVerifyConfig(
  workingDirectory: string,
  explicitConfigPath?: string,
): { found: true; configPath: string; config: VerifyConfig } | { found: false; configPath: string } {
  const configPath = explicitConfigPath ?? join(resolve(workingDirectory), ".batten", "verify.toml");
  if (!existsSync(configPath)) {
    return { found: false, configPath };
  }
  const rawToml = readFileSync(configPath, "utf8");
  const parsed = Bun.TOML.parse(rawToml);
  const config = VerifyConfigSchema.parse(parsed);
  return { found: true, configPath, config };
}

async function runSingleCheck(
  check: VerifyCheckConfig,
  workingDirectory: string,
): Promise<VerifyCheckResult> {
  const workspaceRoot = resolve(workingDirectory);
  const checkCwd = check.cwd ? resolve(workspaceRoot, check.cwd) : workspaceRoot;
  const startedAt = performance.now();
  let timedOut = false;

  const subprocess = Bun.spawn(check.command, {
    cwd: checkCwd,
    stdout: "pipe",
    stderr: "pipe",
  });

  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    try {
      subprocess.kill();
    } catch {
      // Ignore already-exited subprocess.
    }
  }, check.timeoutMs);

  try {
    const [exitCode, stdoutBytes, stderrBytes] = await Promise.all([
      subprocess.exited,
      new Response(subprocess.stdout).arrayBuffer(),
      new Response(subprocess.stderr).arrayBuffer(),
    ]);
    const stdoutText = decoder.decode(stdoutBytes);
    const stderrText = decoder.decode(stderrBytes);
    const combinedOutput = [stdoutText, stderrText].filter((part) => part.trim().length > 0).join("\n");
    const passed = !timedOut && exitCode === 0;
    const findings = parseStaticCheckOutput(check.name, combinedOutput, checkCwd, workspaceRoot);
    return {
      name: check.name,
      command: check.command,
      required: check.required,
      passed,
      exitCode: timedOut ? null : exitCode,
      timedOut,
      durationMs: Number((performance.now() - startedAt).toFixed(3)),
      outputTail: tailOutput(combinedOutput),
      findings,
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}

export async function runVerifyChecks(
  checks: VerifyCheckConfig[],
  workingDirectory: string,
): Promise<VerifyCheckResult[]> {
  const results: VerifyCheckResult[] = [];
  for (const check of checks) {
    results.push(await runSingleCheck(check, workingDirectory));
  }
  return results;
}

export async function runVerifyGate(input: RunVerifyGateInput): Promise<VerifyGateReport> {
  const totalStartedAt = performance.now();
  const resolvedDir = resolve(input.workingDirectory);
  let directoryExists = false;
  try {
    directoryExists = existsSync(resolvedDir) && statSync(resolvedDir).isDirectory();
  } catch {
    directoryExists = false;
  }
  if (!directoryExists) {
    const errorMessage = `Directory not found: ${resolvedDir}`;
    const configPath = input.configPath ?? join(resolvedDir, ".batten", "verify.toml");
    input.traceBus?.emit({
      kind: "verify_gate",
      threadId: input.threadId,
      branchId: input.branchId,
      durationMs: 0,
      outcome: "error",
      detail: errorMessage,
      error: errorMessage,
    });
    return {
      passed: false,
      configFound: false,
      configPath,
      source: "none",
      results: [],
      commandOutcomes: [],
      totalDurationMs: 0,
      error: errorMessage,
    };
  }

  const loaded = loadVerifyConfig(resolvedDir, input.configPath);
  if (!loaded.found) {
    const detected = detectDefaultVerifyChecks(input.workingDirectory);
    if (!input.autoDetect || detected.length === 0) {
      input.traceBus?.emit({
        kind: "verify_gate",
        threadId: input.threadId,
        branchId: input.branchId,
        durationMs: 0,
        outcome: "skipped",
        detail: "missing .batten/verify.toml",
      });
      return {
        passed: true,
        configFound: false,
        configPath: loaded.configPath,
        source: "none",
        detectedChecks: detected,
        results: [],
        commandOutcomes: [],
        totalDurationMs: 0,
      };
    }

    const detectedResults: VerifyCheckResult[] = [];
    for (const check of detected) {
      const result = await runSingleCheck(check, input.workingDirectory);
      detectedResults.push(result);
    }
    const detectedOutcomes: CommandOutcome[] = detectedResults.map((result) => ({
      command: result.command.join(" "),
      status: result.passed ? "pass" : "fail",
      summary: result.timedOut
        ? `${result.name}: timed out`
        : `${result.name}: exit ${result.exitCode ?? "unknown"}`,
    }));
    const detectedPassed = detectedResults.every((result) => !result.required || result.passed);
    const detectedDurationMs = Number((performance.now() - totalStartedAt).toFixed(3));
    input.traceBus?.emit({
      kind: "verify_gate",
      threadId: input.threadId,
      branchId: input.branchId,
      durationMs: detectedDurationMs,
      outcome: detectedPassed ? "pass" : "fail",
      detail: `auto-detected ${detectedResults.filter((entry) => entry.passed).length}/${detectedResults.length} passed`,
    });
    return {
      passed: detectedPassed,
      configFound: false,
      configPath: loaded.configPath,
      source: "auto_detected",
      detectedChecks: detected,
      results: detectedResults,
      commandOutcomes: detectedOutcomes,
      totalDurationMs: detectedDurationMs,
    };
  }

  const results: VerifyCheckResult[] = [];
  for (const check of loaded.config.checks) {
    const result = await runSingleCheck(check, input.workingDirectory);
    results.push(result);
  }

  const commandOutcomes: CommandOutcome[] = results.map((result) => ({
    command: result.command.join(" "),
    status: result.passed ? "pass" : "fail",
    summary: result.timedOut
      ? `${result.name}: timed out`
      : `${result.name}: exit ${result.exitCode ?? "unknown"}`,
  }));

  const passed = results.every((result) => !result.required || result.passed);
  const totalDurationMs = Number((performance.now() - totalStartedAt).toFixed(3));

  input.traceBus?.emit({
    kind: "verify_gate",
    threadId: input.threadId,
    branchId: input.branchId,
    durationMs: totalDurationMs,
    outcome: passed ? "pass" : "fail",
    detail: `${results.filter((entry) => entry.passed).length}/${results.length} passed`,
  });

  return {
    passed,
    configFound: true,
    configPath: loaded.configPath,
    source: "config",
    criticConfig: loaded.config.critic,
    results,
    commandOutcomes,
    totalDurationMs,
  };
}

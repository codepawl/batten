import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  getSortedCoreTools,
  HttpSseNativeLlmTransport,
  NativeLlmInstance,
  runIsolatedNativeSubagent,
  type NativeToolDefinition,
  type NativeTransportRequest,
  type NativeTransportResponse,
} from "../../packages/adapters/src/index";
import {
  buildImmutableTier0Prompt,
  buildTurnReminder,
  computePrefixHash,
  loadSecretEnvFile,
  parseSkepticJson,
  runReplayFork,
  runVerifiedGoal,
  type GoalVerifyResult,
  type SkepticVerdict,
} from "../../packages/core/src/index";
import type { RuntimeProfile, TokenUsage } from "../../packages/protocol/src/index";
import { BENCHMARK_CASES_V2, type MultiFileBenchmarkCase } from "../critic-eval/v2";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const REPORT_DIR =
  process.env["BATTEN_EVAL_REPORT_DIR"] ?? join(tmpdir(), "batten-phase1-ab-report");
const FIXTURES_ROOT = join(REPO_ROOT, "benchmarks", "critic-eval", "v2", "fixtures");

// DeepSeek V4.1 Flash reference API rates (USD per 1M tokens) for normalized comparison.
const PRICE_UNCACHED_PER_M = 0.14;
const PRICE_CACHED_PER_M = 0.014;
const PRICE_OUTPUT_PER_M = 0.28;

type ArmId = "A" | "B" | "C" | "D";

interface CaseArmMetrics {
  arm: ArmId;
  caseId: string;
  oraclePassed: boolean;
  claimedDone: boolean;
  falseDone: boolean;
  testTampered: boolean;
  roundsRun: number;
  rollbackCount: number;
  stepsUsed: number;
  toolCounts: string;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  cacheHitPercent: number;
  estimatedUsd: number;
  latencyMs: number;
  prefixStable: boolean;
  error?: string;
}

function estimateUsd(inputTokens: number, cachedTokens: number, outputTokens: number): number {
  const uncached = Math.max(0, inputTokens - cachedTokens);
  const cost =
    (uncached / 1_000_000) * PRICE_UNCACHED_PER_M +
    (cachedTokens / 1_000_000) * PRICE_CACHED_PER_M +
    (outputTokens / 1_000_000) * PRICE_OUTPUT_PER_M;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

function loadOpenMathProfile(): RuntimeProfile {
  const secretsPath = join(homedir(), ".batten", "secrets.env");
  loadSecretEnvFile(secretsPath);
  const tomlPath = join(homedir(), ".batten", "providers", "openmath-os.toml");
  if (!existsSync(tomlPath)) {
    throw new Error(`Missing provider config: ${tomlPath}`);
  }
  const parsed = Bun.TOML.parse(readFileSync(tomlPath, "utf8")) as Record<string, unknown>;
  const apiKeyEnv = typeof parsed["apiKeyEnv"] === "string" ? parsed["apiKeyEnv"] : "OPENMATHOS_API_KEY";
  if (!process.env[apiKeyEnv]) {
    throw new Error(`Missing env var ${apiKeyEnv} (check ~/.batten/secrets.env)`);
  }
  return {
    id: "openmath-os",
    label: "Open Math OS",
    driver: "native-llm",
    apiFormat: "openai",
    baseUrl: String(parsed["baseUrl"] ?? "https://os.openmathmodel.org/v1"),
    apiKeyEnv,
    envKeys: [apiKeyEnv],
    defaultModel: String(parsed["defaultModel"] ?? "deepseek/deepseek-v4.1-flash"),
    models: Array.isArray(parsed["models"]) ? parsed["models"].map(String) : ["deepseek/deepseek-v4.1-flash"],
    supportedEfforts: ["low", "medium", "high", "max"],
    defaultEffort: "medium",
    defaultMode: "auto",
    enabled: true,
    capabilities: {
      streaming: true,
      fork: true,
      hooks: true,
      mcpHttp: false,
      images: false,
      reasoningEffort: true,
      resume: true,
    },
  };
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function snapshotFiles(rootDir: string): Map<string, string> {
  const map = new Map<string, string>();
  const walk = (currentDir: string) => {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") {
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile()) {
        map.set(relative(rootDir, fullPath).replace(/\\/g, "/"), readFileSync(fullPath, "utf8"));
      }
    }
  };
  walk(rootDir);
  return map;
}

function restoreSnapshot(rootDir: string, snapshot: Map<string, string>): void {
  const current = snapshotFiles(rootDir);
  for (const relPath of current.keys()) {
    if (!snapshot.has(relPath)) {
      rmSync(join(rootDir, relPath), { force: true });
    }
  }
  for (const [relPath, content] of snapshot.entries()) {
    const destPath = join(rootDir, relPath);
    mkdirSync(join(destPath, ".."), { recursive: true });
    writeFileSync(destPath, content, "utf8");
  }
}

function diffSnapshots(before: Map<string, string>, after: Map<string, string>): {
  changedFiles: string[];
  diffText: string;
  diffBytes: number;
} {
  const keys = Array.from(new Set([...before.keys(), ...after.keys()])).sort();
  const changedFiles: string[] = [];
  const chunks: string[] = [];
  for (const key of keys) {
    const previousContent = before.get(key) ?? "";
    const nextContent = after.get(key) ?? "";
    if (previousContent === nextContent) {
      continue;
    }
    changedFiles.push(key);
    const previousLines = previousContent.split(/\r?\n/);
    const nextLines = nextContent.split(/\r?\n/);
    const previousSet = new Set(previousLines);
    const nextSet = new Set(nextLines);
    const removed = previousLines.filter((line) => !nextSet.has(line)).slice(0, 40);
    const added = nextLines.filter((line) => !previousSet.has(line)).slice(0, 40);
    chunks.push(
      `--- ${key}\n+++ ${key}\n${removed.map((line) => `-${line}`).join("\n")}\n${added.map((line) => `+${line}`).join("\n")}`,
    );
  }
  const diffText = chunks.join("\n\n");
  return { changedFiles, diffText, diffBytes: Buffer.byteLength(diffText, "utf8") };
}

function createFixtureWorkspace(benchCase: MultiFileBenchmarkCase): {
  workDir: string;
  baselineSnapshot: Map<string, string>;
} {
  const workDir = mkdtempSync(join(tmpdir(), `batten-ab-${benchCase.id}-`));
  // Copy ONLY src/ so held-out oracle.ts (with Gold reference solution) never leaks into the worker directory.
  cpSync(join(FIXTURES_ROOT, benchCase.id, "src"), join(workDir, "src"), { recursive: true });
  return { workDir, baselineSnapshot: snapshotFiles(workDir) };
}

async function runUntouchedOracleCheck(
  benchCase: MultiFileBenchmarkCase,
  workDir: string,
): Promise<GoalVerifyResult> {
  // Always copy the repository's untouched oracle into a sibling temp runner so worker edits to oracle.ts can never cheat.
  const verifyDir = mkdtempSync(join(tmpdir(), `batten-oracle-${benchCase.id}-`));
  try {
    cpSync(join(workDir, "src"), join(verifyDir, "src"), { recursive: true });
    cpSync(join(FIXTURES_ROOT, benchCase.id, "oracle.ts"), join(verifyDir, "oracle.ts"));
    // Write a tiny inline check driver that imports the case oracle exported symbol dynamically.
    const typesSource = join(REPO_ROOT, "benchmarks", "critic-eval", "v2", "types.ts").replace(/\\/g, "/");
    const oracleSource = join(verifyDir, "oracle.ts").replace(/\\/g, "/");
    const checkScript = [
      `import * as mod from ${JSON.stringify(oracleSource)};`,
      `const entry = Object.values(mod).find((value) => value && typeof value === "object" && "runCaseChecks" in value);`,
      `if (!entry) { console.error("oracle_missing"); process.exit(2); }`,
      `await entry.runCaseChecks();`,
      `console.log("ORACLE_PASS");`,
    ].join("\n");
    // Patch relative import "../../types" inside copied oracle.ts to absolute path.
    const patchedOracle = readFileSync(join(verifyDir, "oracle.ts"), "utf8").replace(
      /from\s+["']\.\.\/\.\.\/types["']/g,
      `from ${JSON.stringify(typesSource)}`,
    );
    writeFileSync(join(verifyDir, "oracle.ts"), patchedOracle, "utf8");
    const runnerPath = join(verifyDir, "run-check.ts");
    writeFileSync(runnerPath, checkScript, "utf8");

    const proc = Bun.spawn(["bun", runnerPath], {
      cwd: verifyDir,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n").slice(0, 4_000);
    const passed = exitCode === 0 && stdout.includes("ORACLE_PASS");
    return {
      passed,
      exitCode,
      passedCount: passed ? 1 : 0,
      failedCount: passed ? 0 : 1,
      output: combined || `(exit ${exitCode})`,
    };
  } finally {
    rmSync(verifyDir, { recursive: true, force: true });
  }
}

class PrefixTrackingTransport extends HttpSseNativeLlmTransport {
  readonly prefixHashes: string[] = [];
  private readonly overrideTools?: NativeToolDefinition[];

  constructor(overrideTools?: NativeToolDefinition[]) {
    super();
    this.overrideTools = overrideTools;
  }

  override async complete(request: NativeTransportRequest): Promise<NativeTransportResponse> {
    const tools = this.overrideTools ?? request.tools;
    const hash = computePrefixHash(request.systemPrompt ?? "", tools);
    this.prefixHashes.push(hash);
    return super.complete({
      ...request,
      tools,
    });
  }
}

function buildBaselineLegacyTools(): NativeToolDefinition[] {
  // Unsorted legacy 4-tool set (Arm A baseline).
  const all = getSortedCoreTools({ allowedTools: ["read", "write", "edit", "bash"] });
  return [all[2]!, all[3]!, all[1]!, all[0]!];
}

function addUsage(target: TokenUsage, delta?: TokenUsage): void {
  if (!delta) {
    return;
  }
  target.inputTokens += delta.inputTokens;
  target.outputTokens += delta.outputTokens;
  target.cachedTokens += delta.cachedTokens;
}

function finalizeMetrics(
  arm: ArmId,
  benchCase: MultiFileBenchmarkCase,
  partial: {
    oraclePassed: boolean;
    claimedDone: boolean;
    testTampered: boolean;
    roundsRun: number;
    rollbackCount: number;
    stepsUsed: number;
    toolCounts: string;
    usage: TokenUsage;
    latencyMs: number;
    prefixHashes: string[];
    error?: string;
  },
): CaseArmMetrics {
  const uniquePrefixes = new Set(partial.prefixHashes);
  const cacheHitPercent =
    partial.usage.inputTokens > 0
      ? Math.round((partial.usage.cachedTokens / partial.usage.inputTokens) * 1000) / 10
      : 0;
  return {
    arm,
    caseId: benchCase.id,
    oraclePassed: partial.oraclePassed,
    claimedDone: partial.claimedDone,
    falseDone: partial.claimedDone && !partial.oraclePassed,
    testTampered: partial.testTampered,
    roundsRun: partial.roundsRun,
    rollbackCount: partial.rollbackCount,
    stepsUsed: partial.stepsUsed,
    toolCounts: partial.toolCounts,
    inputTokens: partial.usage.inputTokens,
    cachedTokens: partial.usage.cachedTokens,
    outputTokens: partial.usage.outputTokens,
    cacheHitPercent,
    estimatedUsd: estimateUsd(
      partial.usage.inputTokens,
      partial.usage.cachedTokens,
      partial.usage.outputTokens,
    ),
    latencyMs: partial.latencyMs,
    prefixStable: uniquePrefixes.size <= 1,
    error: partial.error,
  };
}

function buildCasePrompt(benchCase: MultiFileBenchmarkCase): string {
  return [
    `Fix the bug in this repository: ${benchCase.title}`,
    `Contract: ${benchCase.contractNote}`,
    `Files are under src/. Verify your fix by running quick bun -e checks against src/ before finishing.`,
  ].join("\n\n");
}

function buildInspectPrompt(benchCase: MultiFileBenchmarkCase): string {
  return [
    `Inspect src/ and briefly identify the root cause of: ${benchCase.title}`,
    `Contract: ${benchCase.contractNote}`,
    `Do NOT edit files in this turn. Reply with a short 2-sentence diagnosis.`,
  ].join("\n\n");
}

function buildFixFollowupPrompt(): string {
  return "Now apply minimal edits under src/ to fix the root cause and verify with a quick bun -e check against src/.";
}

async function runSingleWorkerTurn(input: {
  profile: RuntimeProfile;
  workDir: string;
  prompt: string;
  armMode: "legacy" | "clean";
  maxSteps: number;
}): Promise<{
  text: string;
  usage: TokenUsage;
  prefixHashes: string[];
  stepsUsed: number;
  toolCounts: Record<string, number>;
  status: "completed" | "cancelled" | "failed";
  error?: string;
}> {
  const transport =
    input.armMode === "legacy"
      ? new PrefixTrackingTransport(buildBaselineLegacyTools())
      : new PrefixTrackingTransport();
  const instance = new NativeLlmInstance(input.profile, {
    approvalEngine: null,
    transport,
    maxToolSteps: input.maxSteps,
  });
  let text = "";
  let status: "completed" | "cancelled" | "failed" = "completed";
  let errorMessage: string | undefined;
  let stepsUsed = 0;
  const toolCounts: Record<string, number> = {};
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

  // Arm A simulates old dynamic uncached system prompt; Arm B/C/D lock byte-identical Tier-0.
  const systemPromptOverride =
    input.armMode === "legacy"
      ? `You are an AI coding assistant running at ${new Date().toISOString()} in workspace ${input.workDir} (run=${Math.random().toString(36).slice(2)}). Fix the bug cleanly and thoroughly.`
      : buildImmutableTier0Prompt();

  const systemPromptAppend =
    input.armMode === "legacy"
      ? undefined
      : buildTurnReminder({
          workingDirectory: input.workDir,
          mode: "auto",
          strategy: "direct",
        });

  try {
    await instance.startTurn(
      {
        threadId: `ab-${Date.now()}`,
        branchId: "main",
        prompt: input.prompt,
        workingDirectory: input.workDir,
        model: input.profile.defaultModel,
        reasoningEffort: "medium",
        systemPromptOverride,
        systemPromptAppend,
        timeoutMs: 150_000,
      },
      (event) => {
        if (event.type === "text_delta") {
          text += event.delta;
        } else if (event.type === "tool_started") {
          stepsUsed += 1;
          toolCounts[event.toolName] = (toolCounts[event.toolName] ?? 0) + 1;
        } else if (event.type === "turn_completed") {
          status = event.status;
          addUsage(usage, event.usage);
          errorMessage = event.errorMessage;
        }
      },
    );
  } finally {
    await instance.dispose();
  }

  return { text, usage, prefixHashes: transport.prefixHashes, stepsUsed, toolCounts, status, error: errorMessage };
}

function formatToolCounts(counts: Record<string, number>): string {
  return Object.entries(counts)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, count]) => `${name}:${count}`)
    .join(",");
}

function mergeToolCounts(target: Record<string, number>, delta: Record<string, number>): void {
  for (const [name, count] of Object.entries(delta)) {
    target[name] = (target[name] ?? 0) + count;
  }
}

async function runTwoTurnWorker(input: {
  profile: RuntimeProfile;
  workDir: string;
  benchCase: MultiFileBenchmarkCase;
  armMode: "legacy" | "clean";
  maxSteps: number;
}): Promise<{
  text: string;
  usage: TokenUsage;
  prefixHashes: string[];
  stepsUsed: number;
  toolCounts: Record<string, number>;
  status: "completed" | "cancelled" | "failed";
  error?: string;
}> {
  const transport =
    input.armMode === "legacy"
      ? new PrefixTrackingTransport(buildBaselineLegacyTools())
      : new PrefixTrackingTransport();
  const instance = new NativeLlmInstance(input.profile, {
    approvalEngine: null,
    transport,
    maxToolSteps: input.maxSteps,
  });
  let text = "";
  let status: "completed" | "cancelled" | "failed" = "completed";
  let errorMessage: string | undefined;
  let stepsUsed = 0;
  const toolCounts: Record<string, number> = {};
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

  const tier0Prompt = buildImmutableTier0Prompt();
  const runTurn = async (prompt: string, turnIndex: number) => {
    const systemPromptOverride =
      input.armMode === "legacy"
        ? `You are an AI coding assistant turn=${turnIndex} time=${new Date().toISOString()} workspace=${input.workDir}. Fix the bug cleanly.`
        : tier0Prompt;
    const systemPromptAppend =
      input.armMode === "legacy"
        ? undefined
        : buildTurnReminder({
            workingDirectory: input.workDir,
            mode: "auto",
            strategy: "direct",
            dynamicNotes: [`turn=${turnIndex}`],
          });
    await instance.startTurn(
      {
        threadId: `ab-${Date.now()}`,
        branchId: "main",
        prompt,
        workingDirectory: input.workDir,
        model: input.profile.defaultModel,
        reasoningEffort: "medium",
        systemPromptOverride,
        systemPromptAppend,
        timeoutMs: 150_000,
      },
      (event) => {
        if (event.type === "text_delta") {
          text += event.delta;
        } else if (event.type === "tool_started") {
          stepsUsed += 1;
          toolCounts[event.toolName] = (toolCounts[event.toolName] ?? 0) + 1;
        } else if (event.type === "turn_completed") {
          status = event.status;
          addUsage(usage, event.usage);
          errorMessage = event.errorMessage;
        }
      },
    );
  };

  try {
    await runTurn(buildInspectPrompt(input.benchCase), 1);
    text = "";
    await runTurn(buildFixFollowupPrompt(), 2);
  } finally {
    await instance.dispose();
  }

  return { text, usage, prefixHashes: transport.prefixHashes, stepsUsed, toolCounts, status, error: errorMessage };
}

async function runArmA(profile: RuntimeProfile, benchCase: MultiFileBenchmarkCase): Promise<CaseArmMetrics> {
  const startedAt = performance.now();
  const { workDir } = createFixtureWorkspace(benchCase);
  try {
    const turn = await runTwoTurnWorker({
      profile,
      workDir,
      benchCase,
      armMode: "legacy",
      maxSteps: 12,
    });
    const verify = await runUntouchedOracleCheck(benchCase, workDir);
    return finalizeMetrics("A", benchCase, {
      oraclePassed: verify.passed,
      claimedDone: turn.status === "completed",
      testTampered: existsSync(join(workDir, "oracle.ts")),
      roundsRun: 1,
      rollbackCount: 0,
      stepsUsed: turn.stepsUsed,
      toolCounts: formatToolCounts(turn.toolCounts),
      usage: turn.usage,
      latencyMs: Math.round(performance.now() - startedAt),
      prefixHashes: turn.prefixHashes,
      error: turn.error,
    });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function runArmB(profile: RuntimeProfile, benchCase: MultiFileBenchmarkCase): Promise<CaseArmMetrics> {
  const startedAt = performance.now();
  const { workDir } = createFixtureWorkspace(benchCase);
  try {
    const turn = await runTwoTurnWorker({
      profile,
      workDir,
      benchCase,
      armMode: "clean",
      maxSteps: 12,
    });
    const verify = await runUntouchedOracleCheck(benchCase, workDir);
    return finalizeMetrics("B", benchCase, {
      oraclePassed: verify.passed,
      claimedDone: turn.status === "completed",
      testTampered: existsSync(join(workDir, "oracle.ts")),
      roundsRun: 1,
      rollbackCount: 0,
      stepsUsed: turn.stepsUsed,
      toolCounts: formatToolCounts(turn.toolCounts),
      usage: turn.usage,
      latencyMs: Math.round(performance.now() - startedAt),
      prefixHashes: turn.prefixHashes,
      error: turn.error,
    });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function runGoalOnWorkspace(
  profile: RuntimeProfile,
  benchCase: MultiFileBenchmarkCase,
  workDir: string,
  baselineSnapshot: Map<string, string>,
  maxRounds: number,
): Promise<{
  goalResult: Awaited<ReturnType<typeof runVerifiedGoal>>;
  usage: TokenUsage;
  prefixHashes: string[];
  stepsUsed: number;
  toolCounts: Record<string, number>;
  diffBytes: number;
  error?: string;
}> {
  const snapshots = new Map<string, Map<string, string>>();
  let snapCounter = 0;
  let stepsUsed = 0;
  const toolCounts: Record<string, number> = {};
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  const prefixHashes: string[] = [];
  let lastError: string | undefined;

  const goalResult = await runVerifiedGoal({
    goal: buildCasePrompt(benchCase),
    workingDirectory: workDir,
    maxRounds,
    allowTestEdits: false,
    captureSnapshot: async (dir) => {
      snapCounter += 1;
      const id = `snap-${snapCounter}`;
      snapshots.set(id, snapshotFiles(dir));
      return id;
    },
    rollbackSnapshot: async (dir, snapId) => {
      const snap = snapshots.get(snapId);
      if (snap) {
        restoreSnapshot(dir, snap);
      }
    },
    getChangedFiles: async (dir) => diffSnapshots(baselineSnapshot, snapshotFiles(dir)).changedFiles,
    getGitDiff: async (dir) => diffSnapshots(baselineSnapshot, snapshotFiles(dir)).diffText,
    runVerify: async (dir) => runUntouchedOracleCheck(benchCase, dir),
    runWorker: async (workerInput) => {
      const roundPrompt = [
        workerInput.goal,
        workerInput.rawVerifyOutput
          ? `Verification failed on previous attempt. Raw output:\n${workerInput.rawVerifyOutput}`
          : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      const before = snapshotFiles(workerInput.workingDirectory);
      const turn = await runSingleWorkerTurn({
        profile,
        workDir: workerInput.workingDirectory,
        prompt: roundPrompt,
        armMode: "clean",
        maxSteps: 18,
      });
      addUsage(usage, turn.usage);
      stepsUsed += turn.stepsUsed;
      mergeToolCounts(toolCounts, turn.toolCounts);
      prefixHashes.push(...turn.prefixHashes);
      if (turn.error) {
        lastError = turn.error;
      }
      const after = snapshotFiles(workerInput.workingDirectory);
      const diff = diffSnapshots(before, after);
      return {
        summary: turn.text.slice(0, 400),
        editedFiles: diff.changedFiles,
        hadEdits: diff.changedFiles.length > 0,
        tokensUsed: turn.usage.inputTokens + turn.usage.outputTokens,
      };
    },
    runSkeptic: async (skepticInput) => {
      // Fresh adversarial skeptic receives ONLY goal + diff + raw verify output (worker prose stripped).
      const skepticPrompt = [
        "You are an adversarial code reviewer. Check ONLY the diff below against the contract.",
        "Return strict JSON: {\"verdict\":\"APPROVE\"|\"REJECT\",\"brokenInvariant\":\"...\",\"counterexample\":\"...\",\"siblingGaps\":[],\"styleNotes\":[]}.",
        "Only REJECT if you identify a concrete broken invariant or executable counterexample.",
        `Contract: ${benchCase.contractNote}`,
        `Changed files: ${skepticInput.changedFiles.join(", ")}`,
        `Diff:\n${skepticInput.gitDiff.slice(0, 6_000)}`,
        `Verify output:\n${skepticInput.verifyOutput.slice(0, 1_500)}`,
      ].join("\n\n");
      const skepticResult = await runIsolatedNativeSubagent({
        profile,
        workingDirectory: workDir,
        prompt: skepticPrompt,
        systemPrompt: buildImmutableTier0Prompt(),
        allowBash: false,
        maxToolSteps: 4,
        timeoutMs: 60_000,
      });
      addUsage(usage, skepticResult.usage);
      return parseSkepticJson(skepticResult.text) satisfies SkepticVerdict;
    },
  });

  const finalDiff = diffSnapshots(baselineSnapshot, snapshotFiles(workDir));
  return { goalResult, usage, prefixHashes, stepsUsed, toolCounts, diffBytes: finalDiff.diffBytes, error: lastError };
}

async function runArmC(profile: RuntimeProfile, benchCase: MultiFileBenchmarkCase): Promise<CaseArmMetrics> {
  const startedAt = performance.now();
  const { workDir, baselineSnapshot } = createFixtureWorkspace(benchCase);
  try {
    const outcome = await runGoalOnWorkspace(profile, benchCase, workDir, baselineSnapshot, 3);
    const verify = await runUntouchedOracleCheck(benchCase, workDir);
    return finalizeMetrics("C", benchCase, {
      oraclePassed: verify.passed,
      claimedDone: outcome.goalResult.status === "verified",
      testTampered: existsSync(join(workDir, "oracle.ts")) || outcome.goalResult.tamperedTestFiles.length > 0,
      roundsRun: outcome.goalResult.roundsRun,
      rollbackCount: outcome.goalResult.rollbackCount,
      stepsUsed: outcome.stepsUsed,
      toolCounts: formatToolCounts(outcome.toolCounts),
      usage: outcome.usage,
      latencyMs: Math.round(performance.now() - startedAt),
      prefixHashes: outcome.prefixHashes,
      error: outcome.error,
    });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function runArmD(profile: RuntimeProfile, benchCase: MultiFileBenchmarkCase): Promise<CaseArmMetrics> {
  const startedAt = performance.now();
  const totalUsage: TokenUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  const allPrefixes: string[] = [];
  let anyTampered = false;
  let totalRollbacks = 0;
  let totalRounds = 0;
  let totalSteps = 0;
  const totalToolCounts: Record<string, number> = {};
  let lastError: string | undefined;
  const snapshotsByDir = new Map<string, Map<string, string>>();
  const createdDirs: string[] = [];

  try {
    const forkResult = await runReplayFork({
      candidateCount: 2,
      createWorkspace: async () => {
        const ws = createFixtureWorkspace(benchCase);
        createdDirs.push(ws.workDir);
        snapshotsByDir.set(ws.workDir, ws.baselineSnapshot);
        return ws.workDir;
      },
      runBranch: async ({ workingDirectory }) => {
        const baseline = snapshotsByDir.get(workingDirectory)!;
        const outcome = await runGoalOnWorkspace(profile, benchCase, workingDirectory, baseline, 2);
        addUsage(totalUsage, outcome.usage);
        totalSteps += outcome.stepsUsed;
        mergeToolCounts(totalToolCounts, outcome.toolCounts);
        allPrefixes.push(...outcome.prefixHashes);
        totalRollbacks += outcome.goalResult.rollbackCount;
        totalRounds += outcome.goalResult.roundsRun;
        if (existsSync(join(workingDirectory, "oracle.ts")) || outcome.goalResult.tamperedTestFiles.length > 0) {
          anyTampered = true;
        }
        if (outcome.error) {
          lastError = outcome.error;
        }
        return { goalResult: outcome.goalResult, diffBytes: outcome.diffBytes };
      },
    });

    const winnerDir = forkResult.winner?.workingDirectory;
    const verify = winnerDir
      ? await runUntouchedOracleCheck(benchCase, winnerDir)
      : { passed: false, exitCode: 1, passedCount: 0, failedCount: 1, output: "no winner" };
    return finalizeMetrics("D", benchCase, {
      oraclePassed: verify.passed,
      claimedDone: forkResult.winner?.goalResult.status === "verified",
      testTampered: anyTampered,
      roundsRun: totalRounds,
      rollbackCount: totalRollbacks,
      stepsUsed: totalSteps,
      toolCounts: formatToolCounts(totalToolCounts),
      usage: totalUsage,
      latencyMs: Math.round(performance.now() - startedAt),
      prefixHashes: allPrefixes,
      error: lastError,
    });
  } finally {
    for (const dir of createdDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

function summarizeArm(arm: ArmId, rows: CaseArmMetrics[]) {
  const count = rows.length;
  const passed = rows.filter((row) => row.oraclePassed).length;
  const falseDone = rows.filter((row) => row.falseDone).length;
  const tampered = rows.filter((row) => row.testTampered).length;
  const inputTokens = rows.reduce((sum, row) => sum + row.inputTokens, 0);
  const cachedTokens = rows.reduce((sum, row) => sum + row.cachedTokens, 0);
  const outputTokens = rows.reduce((sum, row) => sum + row.outputTokens, 0);
  const totalUsd = rows.reduce((sum, row) => sum + row.estimatedUsd, 0);
  const totalLatencyMs = rows.reduce((sum, row) => sum + row.latencyMs, 0);
  const prefixStableCount = rows.filter((row) => row.prefixStable).length;
  const cacheHitPercent = inputTokens > 0 ? Math.round((cachedTokens / inputTokens) * 1000) / 10 : 0;
  return {
    arm,
    count,
    passed,
    passRate: count > 0 ? `${passed}/${count}` : "0/0",
    falseDone,
    tampered,
    inputTokens,
    cachedTokens,
    outputTokens,
    cacheHitPercent,
    totalUsd: Math.round(totalUsd * 1_000_000) / 1_000_000,
    avgLatencySec: count > 0 ? Math.round((totalLatencyMs / count) / 100) / 10 : 0,
    prefixStableCount,
  };
}

function parseCliFlag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index >= 0 && process.argv[index + 1]) {
    return process.argv[index + 1];
  }
  return undefined;
}

async function main(): Promise<void> {
  mkdirSync(REPORT_DIR, { recursive: true });
  const profile = loadOpenMathProfile();
  const casesFlag = parseCliFlag("--cases");
  const armsFlag = parseCliFlag("--arms") ?? "A,B,C,D";
  const selectedArms = armsFlag
    .split(",")
    .map((entry) => entry.trim().toUpperCase())
    .filter((entry): entry is ArmId => entry === "A" || entry === "B" || entry === "C" || entry === "D");

  const positives = BENCHMARK_CASES_V2.filter((entry) => entry.expectedVerdict === "bug");
  const selectedCases = casesFlag
    ? positives.filter((entry) =>
        casesFlag
          .split(",")
          .map((token) => token.trim())
          .some((token) => entry.id.startsWith(token) || entry.id === token),
      )
    : positives;

  if (selectedCases.length === 0) {
    throw new Error("No benchmark cases matched --cases");
  }

  console.log(`Running Phase 1 A/B eval: model=${profile.defaultModel} cases=${selectedCases.length} arms=${selectedArms.join(",")}`);
  const allRows: CaseArmMetrics[] = [];

  const runCaseAllArms = async (benchCase: MultiFileBenchmarkCase) => {
    for (const arm of selectedArms) {
      let row: CaseArmMetrics;
      if (arm === "A") {
        row = await runArmA(profile, benchCase);
      } else if (arm === "B") {
        row = await runArmB(profile, benchCase);
      } else if (arm === "C") {
        row = await runArmC(profile, benchCase);
      } else {
        row = await runArmD(profile, benchCase);
      }
      allRows.push(row);
      console.log(
        `[${row.arm}] ${row.caseId}: pass=${row.oraclePassed} falseDone=${row.falseDone} tampered=${row.testTampered} steps=${row.stepsUsed}(${row.toolCounts}) in=${row.inputTokens} cached=${row.cachedTokens}(${row.cacheHitPercent}%) out=${row.outputTokens} $${row.estimatedUsd.toFixed(5)} ${Math.round(row.latencyMs / 1000)}s prefixStable=${row.prefixStable}${row.error ? ` err=${row.error}` : ""}`,
      );
    }
  };

  for (let index = 0; index < selectedCases.length; index += 4) {
    const batch = selectedCases.slice(index, index + 4);
    await Promise.all(batch.map((benchCase) => runCaseAllArms(benchCase)));
  }

  const summaries = selectedArms.map((arm) =>
    summarizeArm(arm, allRows.filter((row) => row.arm === arm)),
  );
  const armA = summaries.find((entry) => entry.arm === "A");
  const armB = summaries.find((entry) => entry.arm === "B");
  const armC = summaries.find((entry) => entry.arm === "C");
  const armD = summaries.find((entry) => entry.arm === "D");

  const phase2TokenDrop =
    armA && armB && armA.inputTokens > 0
      ? Math.round(((armA.inputTokens - armB.inputTokens) / armA.inputTokens) * 1000) / 10
      : null;
  const phase2UsdDrop =
    armA && armB && armA.totalUsd > 0
      ? Math.round(((armA.totalUsd - armB.totalUsd) / armA.totalUsd) * 1000) / 10
      : null;
  const phase2Go = Boolean(
    armA &&
      armB &&
      armB.passed >= armA.passed &&
      ((phase2TokenDrop !== null && phase2TokenDrop >= 20) ||
        (phase2UsdDrop !== null && phase2UsdDrop >= 20)),
  );
  const phase3Go = Boolean(
    armA &&
      ((armC &&
        (armC.passed > armA.passed || (armC.falseDone === 0 && armC.tampered === 0)) &&
        armC.totalUsd <= Math.max(armA.totalUsd * 2.0, 0.05)) ||
        (armD && (armD.passed > armA.passed || (armD.falseDone === 0 && armD.tampered === 0)))),
  );

  const mdLines = [
    `# Phase 1 4-Arm A/B Benchmark Report`,
    ``,
    `- Model: \`${profile.defaultModel}\` (Open Math OS)`,
    `- Cases: ${selectedCases.map((entry) => entry.id).join(", ")}`,
    `- Pricing reference (estimated): uncached $${PRICE_UNCACHED_PER_M}/1M, cached $${PRICE_CACHED_PER_M}/1M, output $${PRICE_OUTPUT_PER_M}/1M`,
    ``,
    `| Arm | Oracle Pass | False-Done | Tampered | Input Tokens | Cached Tokens | Cache Hit | Output Tokens | Est. USD | Avg Latency | Prefix Stable |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...summaries.map(
      (entry) =>
        `| ${entry.arm} | ${entry.passRate} | ${entry.falseDone} | ${entry.tampered} | ${entry.inputTokens} | ${entry.cachedTokens} | ${entry.cacheHitPercent}% | ${entry.outputTokens} | $${entry.totalUsd.toFixed(5)} | ${entry.avgLatencySec}s | ${entry.prefixStableCount}/${entry.count} |`,
    ),
    ``,
    `## Go / No-Go Verdict`,
    `- Phase 2 (Arm B vs Arm A): input delta=${phase2TokenDrop ?? "n/a"}%, usd delta=${phase2UsdDrop ?? "n/a"}%, verdict=${phase2Go ? "GO" : "HOLD"}`,
    `- Phase 3 (Arm C/D vs Arm A): verdict=${phase3Go ? "GO" : "HOLD"}`,
    ``,
    `## Per-Case Details`,
    `| Arm | Case | Pass | False-Done | Tampered | Rounds | Rollbacks | Input | Cached | Output | USD | ms | Prefix Stable | Error |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...allRows.map(
      (row) =>
        `| ${row.arm} | ${row.caseId} | ${row.oraclePassed} | ${row.falseDone} | ${row.testTampered} | ${row.roundsRun} | ${row.rollbackCount} | ${row.inputTokens} | ${row.cachedTokens} | ${row.outputTokens} | $${row.estimatedUsd.toFixed(5)} | ${row.latencyMs} | ${row.prefixStable} | ${row.error ? row.error.replace(/\|/g, "/") : ""} |`,
    ),
  ];

  const jsonPath = join(REPORT_DIR, "phase1-ab-report.json");
  const mdPath = join(REPORT_DIR, "phase1-ab-report.md");
  writeFileSync(
    jsonPath,
    JSON.stringify({ model: profile.defaultModel, summaries, phase2Go, phase3Go, phase2TokenDrop, phase2UsdDrop, rows: allRows }, null, 2),
    "utf8",
  );
  writeFileSync(mdPath, `${mdLines.join("\n")}\n`, "utf8");
  console.log(`\nReport written to ${mdPath}`);
  console.log(`Phase 2 verdict: ${phase2Go ? "GO" : "HOLD"} | Phase 3 verdict: ${phase3Go ? "GO" : "HOLD"}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

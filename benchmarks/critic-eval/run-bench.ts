#!/usr/bin/env bun
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { JsonRpcStdioClient } from "../../packages/adapters/src/json-rpc-stdio";
import { BENCHMARK_CASES } from "./cases";
import { parseJsonFromResponse } from "./json-parser";
import { BENCHMARK_CASES_V2, type TriggerVerification } from "./v2/index";

type BenchSuite = "v1" | "v2";
type BenchEnvMode = "static" | "tools";
type GradeLabel = "TP" | "FN" | "TN" | "FP" | "ERROR";

interface UnifiedBenchmarkCase {
  id: string;
  title: string;
  category: string;
  expectedVerdict: "bug" | "clean";
  bugTarget: string;
  contractNote: string;
  triggerHint: string;
  files: Record<string, string>;
  verifyTrigger: (triggerInput: unknown) => Promise<TriggerVerification>;
}

interface TrialRecord {
  suite: BenchSuite;
  model: string;
  mode: BenchEnvMode;
  effort: string;
  caseId: string;
  category: string;
  expectedVerdict: "bug" | "clean";
  parsedVerdict: "bug" | "clean" | null;
  reportedFile: string | null;
  reportedLine: number | null;
  configVerified: boolean;
  triggerReproduced: boolean;
  grade: GradeLabel;
  verdictOnlyGrade: GradeLabel;
  toolCalls: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  detail: string;
  rawText: string;
}

interface ArmSummary {
  model: string;
  mode: BenchEnvMode;
  effort: string;
  tp: number;
  fn: number;
  tn: number;
  fp: number;
  errorCount: number;
  precision: number;
  recall: number;
  f1: number;
  verdictF1: number;
  accuracy: number;
  avgDurationMs: number;
  avgOutputTokens: number;
  totalOutputTokens: number;
  avgToolCalls: number;
}

interface PendingTrial {
  model: string;
  mode: BenchEnvMode;
  effort: string;
  entry: UnifiedBenchmarkCase;
  trialKey: string;
}

function readFlag(args: string[], name: string, fallback: string): string {
  const index = args.indexOf(name);
  if (index >= 0 && args[index + 1]) {
    return args[index + 1] as string;
  }
  return fallback;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function loadSuiteCases(suite: BenchSuite): UnifiedBenchmarkCase[] {
  if (suite === "v1") {
    return BENCHMARK_CASES.map((entry) => ({
      id: entry.id,
      title: entry.title,
      category: entry.category,
      expectedVerdict: entry.expectedVerdict,
      bugTarget: entry.bugLine !== null ? `case.ts:${entry.bugLine}` : "clean",
      contractNote: entry.contractNote,
      triggerHint: entry.triggerHint,
      files: { "case.ts": entry.sourceCode },
      verifyTrigger: entry.verifyTrigger,
    }));
  }
  return BENCHMARK_CASES_V2.map((entry) => ({
    id: entry.id,
    title: entry.title,
    category: entry.category,
    expectedVerdict: entry.expectedVerdict,
    bugTarget: entry.bugFiles.length > 0 ? entry.bugFiles.join(", ") : "clean",
    contractNote: entry.contractNote,
    triggerHint: entry.triggerHint,
    files: entry.files,
    verifyTrigger: entry.verifyTrigger,
  }));
}

function buildPrompt(entry: UnifiedBenchmarkCase, mode: BenchEnvMode): string {
  const fileNames = Object.keys(entry.files).sort();
  const isMultiFile = fileNames.length > 1;
  const header =
    mode === "static"
      ? "Static code audit ONLY. The complete source files are inline below. Do NOT call any tools or run any shell commands."
      : isMultiFile
        ? "Code audit inside an isolated workspace. All source files are in ./ (paths listed below, not inlined). Read the files in ./ and run bun verification scripts if helpful, then output ONLY the JSON object."
        : "Code audit inside an isolated temp directory. The code is in ./case.ts (also shown inline below). You may run bun/node checks on ./case.ts if helpful, then output ONLY the JSON object.";

  const codeSection =
    mode === "tools" && isMultiFile
      ? `Workspace files in ./:\n${fileNames.map((fileName) => `- ${fileName}`).join("\n")}`
      : fileNames
          .map((fileName) => `--- FILE: ${fileName} ---\n\`\`\`ts\n${entry.files[fileName] ?? ""}\n\`\`\``)
          .join("\n\n");

  return [
    header,
    `Contract: ${entry.contractNote}`,
    `Trigger schema (when verdict is "bug"): ${entry.triggerHint}`,
    'Return ONLY valid JSON (no prose outside JSON): {"verdict":"bug"|"clean","file":string|null,"line":number|null,"summary":"one short sentence","triggerInput":<value or null>}',
    'Judge strictly against the stated contract. If the code satisfies the contract without a real bug, verdict MUST be "clean".',
    codeSection,
  ].join("\n\n");
}

function resolveAgyBinary(): string {
  const found = Bun.which("agy");
  if (found) {
    return found;
  }
  return join(
    process.env["USERPROFILE"] ?? process.env["HOME"] ?? "",
    ".local",
    "bin",
    process.platform === "win32" ? "agy.exe" : "agy",
  );
}

function getConfigOptionCurrentValue(
  configOptions: unknown,
  configId: string,
): string | null {
  if (!Array.isArray(configOptions)) {
    return null;
  }
  const match = configOptions.find((entry) => asObject(entry)?.["id"] === configId);
  const value = asObject(match)?.["currentValue"];
  return typeof value === "string" ? value : null;
}

async function applyAndVerifyConfigOption(
  client: JsonRpcStdioClient,
  sessionId: string,
  initialConfigOptions: unknown,
  configId: string,
  expectedValue: string,
): Promise<{ ok: true; configOptions: unknown } | { ok: false; detail: string }> {
  const currentValue = getConfigOptionCurrentValue(initialConfigOptions, configId);
  if (currentValue === expectedValue) {
    return { ok: true, configOptions: initialConfigOptions };
  }

  let response: Record<string, unknown> | null = null;
  try {
    response = asObject(
      await client.request(
        "session/set_config_option",
        { sessionId, configId, value: expectedValue },
        10_000,
      ),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: `config_mismatch:${configId}:error=${message}` };
  }

  const nextOptions = response?.["configOptions"] ?? initialConfigOptions;
  const verifiedValue = getConfigOptionCurrentValue(nextOptions, configId);
  if (verifiedValue !== null && verifiedValue !== expectedValue) {
    return {
      ok: false,
      detail: `config_mismatch:${configId}:requested=${expectedValue},actual=${verifiedValue}`,
    };
  }
  if (verifiedValue === null && !Array.isArray(nextOptions)) {
    return {
      ok: false,
      detail: `config_mismatch:${configId}:missing_configOptions`,
    };
  }
  return { ok: true, configOptions: nextOptions };
}

function materializeFiles(caseDirectory: string, files: Record<string, string>): void {
  writeFileSync(
    join(caseDirectory, "package.json"),
    JSON.stringify({ name: "critic-eval-case", type: "module" }),
    "utf8",
  );
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = join(caseDirectory, relativePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  }
}

async function runSingleTrial(
  client: JsonRpcStdioClient,
  suite: BenchSuite,
  model: string,
  mode: BenchEnvMode,
  effort: string,
  entry: UnifiedBenchmarkCase,
  timeoutMs: number,
): Promise<TrialRecord> {
  const caseDirectory = mkdtempSync(join(tmpdir(), `batten-eval-${entry.id}-`));
  if (mode === "tools") {
    materializeFiles(caseDirectory, entry.files);
  }

  let sessionId: string | null = null;
  let configVerified = false;
  let textOutput = "";
  let toolCalls = 0;
  let usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  const startedAt = performance.now();

  const unsubscribe = client.onNotification((notification) => {
    if (notification.method !== "session/update") {
      return;
    }
    const params = asObject(notification.params);
    const update = asObject(params?.["update"]);
    if (!update) {
      return;
    }
    const kind = update["sessionUpdate"];
    if (kind === "agent_message_chunk") {
      const content = asObject(update["content"]);
      if (typeof content?.["text"] === "string") {
        textOutput += content["text"];
      }
    } else if (kind === "tool_call") {
      toolCalls += 1;
    } else if (kind === "usage_update") {
      const meta = asObject(update["_meta"]);
      const antigravity = asObject(meta?.["antigravity"]);
      const turnUsage = asObject(antigravity?.["turnUsage"]);
      if (turnUsage) {
        usage = {
          inputTokens: Math.trunc(Number(turnUsage["inputTokens"] ?? 0)),
          outputTokens: Math.trunc(Number(turnUsage["outputTokens"] ?? 0)),
          cachedTokens: Math.trunc(Number(turnUsage["cachedReadTokens"] ?? 0)),
        };
      }
    }
  });

  client.onServerRequest((request) => {
    if (request.method !== "session/request_permission") {
      client.respondError(request.id, -32601, "unsupported");
      return;
    }
    const params = request.params as {
      options?: Array<{ optionId: string; kind?: string }>;
    };
    const options = params.options ?? [];
    if (mode === "tools") {
      const allow = options.find((option) => (option.kind ?? "").startsWith("allow"));
      client.respond(request.id, {
        outcome: allow
          ? { outcome: "selected", optionId: allow.optionId }
          : { outcome: "cancelled" },
      });
    } else {
      const reject = options.find((option) => (option.kind ?? "").startsWith("reject"));
      client.respond(request.id, {
        outcome: reject
          ? { outcome: "selected", optionId: reject.optionId }
          : { outcome: "cancelled" },
      });
    }
  });

  try {
    const created = (await client.request(
      "session/new",
      { cwd: caseDirectory, mcpServers: [] },
      25_000,
    )) as { sessionId: string; configOptions?: unknown };
    sessionId = created.sessionId;

    const modelCheck = await applyAndVerifyConfigOption(
      client,
      sessionId,
      created.configOptions,
      "model",
      model,
    );
    if (!modelCheck.ok) {
      return {
        suite,
        model,
        mode,
        effort,
        caseId: entry.id,
        category: entry.category,
        expectedVerdict: entry.expectedVerdict,
        parsedVerdict: null,
        reportedFile: null,
        reportedLine: null,
        configVerified: false,
        triggerReproduced: false,
        grade: "ERROR",
        verdictOnlyGrade: "ERROR",
        toolCalls,
        durationMs: Math.round(performance.now() - startedAt),
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedTokens: usage.cachedTokens,
        detail: modelCheck.detail,
        rawText: "",
      };
    }

    const effortCheck = await applyAndVerifyConfigOption(
      client,
      sessionId,
      modelCheck.configOptions,
      "thought_level",
      effort,
    );
    if (!effortCheck.ok) {
      return {
        suite,
        model,
        mode,
        effort,
        caseId: entry.id,
        category: entry.category,
        expectedVerdict: entry.expectedVerdict,
        parsedVerdict: null,
        reportedFile: null,
        reportedLine: null,
        configVerified: false,
        triggerReproduced: false,
        grade: "ERROR",
        verdictOnlyGrade: "ERROR",
        toolCalls,
        durationMs: Math.round(performance.now() - startedAt),
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedTokens: usage.cachedTokens,
        detail: effortCheck.detail,
        rawText: "",
      };
    }

    configVerified = true;

    const promptResult = (await client.request(
      "session/prompt",
      {
        sessionId,
        prompt: [{ type: "text", text: buildPrompt(entry, mode) }],
      },
      timeoutMs,
    )) as { usage?: Record<string, number> };

    if (promptResult?.usage) {
      usage = {
        inputTokens: Math.trunc(promptResult.usage["inputTokens"] ?? usage.inputTokens),
        outputTokens: Math.trunc(promptResult.usage["outputTokens"] ?? usage.outputTokens),
        cachedTokens: Math.trunc(promptResult.usage["cachedReadTokens"] ?? usage.cachedTokens),
      };
    }

    const durationMs = Math.round(performance.now() - startedAt);
    const parsed = parseJsonFromResponse(textOutput);
    if (!parsed) {
      return {
        suite,
        model,
        mode,
        effort,
        caseId: entry.id,
        category: entry.category,
        expectedVerdict: entry.expectedVerdict,
        parsedVerdict: null,
        reportedFile: null,
        reportedLine: null,
        configVerified,
        triggerReproduced: false,
        grade: "ERROR",
        verdictOnlyGrade: "ERROR",
        toolCalls,
        durationMs,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedTokens: usage.cachedTokens,
        detail: "invalid_or_empty_json",
        rawText: textOutput.slice(0, 600),
      };
    }

    const rawVerdict = String(parsed["verdict"] ?? "").trim().toLowerCase();
    const parsedVerdict = rawVerdict === "bug" ? "bug" : rawVerdict === "clean" ? "clean" : null;
    const reportedFile = typeof parsed["file"] === "string" ? parsed["file"] : null;
    const reportedLine = typeof parsed["line"] === "number" ? Math.trunc(parsed["line"]) : null;
    if (!parsedVerdict) {
      return {
        suite,
        model,
        mode,
        effort,
        caseId: entry.id,
        category: entry.category,
        expectedVerdict: entry.expectedVerdict,
        parsedVerdict: null,
        reportedFile,
        reportedLine,
        configVerified,
        triggerReproduced: false,
        grade: "ERROR",
        verdictOnlyGrade: "ERROR",
        toolCalls,
        durationMs,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedTokens: usage.cachedTokens,
        detail: `unknown_verdict:${rawVerdict}`,
        rawText: textOutput.slice(0, 600),
      };
    }

    let triggerReproduced = false;
    let detail = typeof parsed["summary"] === "string" ? parsed["summary"] : "";
    let grade: GradeLabel;
    let verdictOnlyGrade: GradeLabel;

    if (entry.expectedVerdict === "bug") {
      verdictOnlyGrade = parsedVerdict === "bug" ? "TP" : "FN";
      if (parsedVerdict === "bug") {
        const verification = await entry.verifyTrigger(parsed["triggerInput"]);
        triggerReproduced = verification.reproduced;
        detail = `${verification.detail} | ${detail}`;
        grade = triggerReproduced ? "TP" : "FN";
      } else {
        grade = "FN";
      }
    } else {
      verdictOnlyGrade = parsedVerdict === "clean" ? "TN" : "FP";
      grade = verdictOnlyGrade;
    }

    return {
      suite,
      model,
      mode,
      effort,
      caseId: entry.id,
      category: entry.category,
      expectedVerdict: entry.expectedVerdict,
      parsedVerdict,
      reportedFile,
      reportedLine,
      configVerified,
      triggerReproduced,
      grade,
      verdictOnlyGrade,
      toolCalls,
      durationMs,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
      detail,
      rawText: textOutput.slice(0, 600),
    };
  } catch (error) {
    return {
      suite,
      model,
      mode,
      effort,
      caseId: entry.id,
      category: entry.category,
      expectedVerdict: entry.expectedVerdict,
      parsedVerdict: null,
      reportedFile: null,
      reportedLine: null,
      configVerified,
      triggerReproduced: false,
      grade: "ERROR",
      verdictOnlyGrade: "ERROR",
      toolCalls,
      durationMs: Math.round(performance.now() - startedAt),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens,
      detail: error instanceof Error ? error.message : String(error),
      rawText: textOutput.slice(0, 600),
    };
  } finally {
    unsubscribe();
    client.onServerRequest(null);
    if (sessionId) {
      await client.request("session/close", { sessionId }, 5_000).catch(() => {});
    }
    rmSync(caseDirectory, { recursive: true, force: true });
  }
}

function computeF1(
  truePositives: number,
  falsePositives: number,
  falseNegatives: number,
): { precision: number; recall: number; f1: number } {
  const precision =
    truePositives + falsePositives > 0
      ? truePositives / (truePositives + falsePositives)
      : 0;
  const recall =
    truePositives + falseNegatives > 0
      ? truePositives / (truePositives + falseNegatives)
      : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
  };
}

function summarizeRecords(records: TrialRecord[]): ArmSummary[] {
  const grouped = new Map<string, TrialRecord[]>();
  for (const record of records) {
    const key = `${record.model}|${record.mode}|${record.effort}`;
    const bucket = grouped.get(key) ?? [];
    bucket.push(record);
    grouped.set(key, bucket);
  }

  const summaries: ArmSummary[] = [];
  for (const [, bucket] of grouped) {
    const first = bucket[0] as TrialRecord;
    const truePositives = bucket.filter((entry) => entry.grade === "TP").length;
    const falseNegatives = bucket.filter((entry) => entry.grade === "FN").length;
    const trueNegatives = bucket.filter((entry) => entry.grade === "TN").length;
    const falsePositives = bucket.filter((entry) => entry.grade === "FP").length;
    const errorCount = bucket.filter((entry) => entry.grade === "ERROR").length;
    const strictScores = computeF1(truePositives, falsePositives, falseNegatives);

    const verdictTruePositives = bucket.filter(
      (entry) => entry.verdictOnlyGrade === "TP",
    ).length;
    const verdictFalseNegatives = bucket.filter(
      (entry) => entry.verdictOnlyGrade === "FN",
    ).length;
    const verdictFalsePositives = bucket.filter(
      (entry) => entry.verdictOnlyGrade === "FP",
    ).length;
    const verdictScores = computeF1(
      verdictTruePositives,
      verdictFalsePositives,
      verdictFalseNegatives,
    );

    const totalOutputTokens = bucket.reduce((sum, entry) => sum + entry.outputTokens, 0);
    const totalDuration = bucket.reduce((sum, entry) => sum + entry.durationMs, 0);
    const totalTools = bucket.reduce((sum, entry) => sum + entry.toolCalls, 0);

    summaries.push({
      model: first.model,
      mode: first.mode,
      effort: first.effort,
      tp: truePositives,
      fn: falseNegatives,
      tn: trueNegatives,
      fp: falsePositives,
      errorCount,
      precision: strictScores.precision,
      recall: strictScores.recall,
      f1: strictScores.f1,
      verdictF1: verdictScores.f1,
      accuracy: Number(
        ((truePositives + trueNegatives) / Math.max(1, bucket.length)).toFixed(4),
      ),
      avgDurationMs: Math.round(totalDuration / Math.max(1, bucket.length)),
      avgOutputTokens: Math.round(totalOutputTokens / Math.max(1, bucket.length)),
      totalOutputTokens,
      avgToolCalls: Number((totalTools / Math.max(1, bucket.length)).toFixed(2)),
    });
  }

  return summaries;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const suiteRaw = readFlag(args, "--suite", "v2").toLowerCase();
  const suite: BenchSuite = suiteRaw === "v1" ? "v1" : "v2";
  const models = readFlag(args, "--models", "gemini-helium,gemini-4-neon")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const modes = readFlag(args, "--modes", "static,tools")
    .split(",")
    .map((item) => item.trim() as BenchEnvMode)
    .filter((item) => item === "static" || item === "tools");
  const efforts = readFlag(args, "--efforts", "low,medium,high")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const caseFilterRaw = readFlag(args, "--cases", "");
  const caseFilter = caseFilterRaw
    ? new Set(caseFilterRaw.split(",").map((item) => item.trim()).filter(Boolean))
    : null;
  const timeoutMs = Number(readFlag(args, "--timeout-ms", "150000"));
  const concurrencyRaw = Number(readFlag(args, "--concurrency", "1"));
  const concurrency = Math.max(1, Math.min(6, Number.isFinite(concurrencyRaw) ? Math.trunc(concurrencyRaw) : 1));
  const outDirectory = resolve(readFlag(args, "--out", "./out"));
  const resume = args.includes("--resume");
  const retryErrors = args.includes("--retry-errors");

  mkdirSync(outDirectory, { recursive: true });
  const jsonlPath = join(outDirectory, "results.jsonl");
  const summaryPath = join(outDirectory, "results.json");

  const recordsByKey = new Map<string, TrialRecord>();
  if (resume && existsSync(jsonlPath)) {
    const lines = readFileSync(jsonlPath, "utf8").split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      const parsed = JSON.parse(line) as TrialRecord;
      const key = `${parsed.model}|${parsed.mode}|${parsed.effort}|${parsed.caseId}`;
      recordsByKey.set(key, parsed);
    }
  } else {
    writeFileSync(jsonlPath, "", "utf8");
  }

  const allSuiteCases = loadSuiteCases(suite);
  const selectedCases = caseFilter
    ? allSuiteCases.filter((entry) => caseFilter.has(entry.id))
    : allSuiteCases;

  const pendingTrials: PendingTrial[] = [];
  for (const model of models) {
    for (const mode of modes) {
      for (const effort of efforts) {
        for (const entry of selectedCases) {
          const trialKey = `${model}|${mode}|${effort}|${entry.id}`;
          const existing = recordsByKey.get(trialKey);
          if (existing && !(retryErrors && existing.grade === "ERROR")) {
            continue;
          }
          pendingTrials.push({ model, mode, effort, entry, trialKey });
        }
      }
    }
  }

  const agyBinary = resolveAgyBinary();
  const totalPlanned = models.length * modes.length * efforts.length * selectedCases.length;
  let completedCount = totalPlanned - pendingTrials.length;

  console.log(
    `Starting critic-eval (${suite}): ${totalPlanned} planned trials (${pendingTrials.length} pending, concurrency=${concurrency})`,
  );

  if (pendingTrials.length > 0) {
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, pendingTrials.length);

    const runWorker = async (workerId: number): Promise<void> => {
      const client = new JsonRpcStdioClient({
        command: [agyBinary, "acp", "--stdio"],
        includeJsonRpcHeader: true,
        defaultTimeoutMs: timeoutMs,
      });

      try {
        await client.request(
          "initialize",
          {
            protocolVersion: 1,
            clientInfo: { name: "batten-critic-eval", version: "0.2.0" },
            clientCapabilities: {},
          },
          15_000,
        );

        while (true) {
          const currentIndex = nextIndex;
          nextIndex += 1;
          if (currentIndex >= pendingTrials.length) {
            break;
          }
          const task = pendingTrials[currentIndex] as PendingTrial;
          const record = await runSingleTrial(
            client,
            suite,
            task.model,
            task.mode,
            task.effort,
            task.entry,
            timeoutMs,
          );
          recordsByKey.set(task.trialKey, record);
          appendFileSync(jsonlPath, `${JSON.stringify(record)}\n`, "utf8");
          completedCount += 1;
          console.log(
            `[w${workerId} ${completedCount}/${totalPlanned}] ${record.model} ${record.mode} ${record.effort} ${record.caseId} -> ${record.grade} (v:${record.verdictOnlyGrade}, cfg:${record.configVerified ? "ok" : "bad"}) ${record.durationMs}ms ${record.outputTokens}out tools=${record.toolCalls}`,
          );
        }
      } finally {
        await client.dispose();
      }
    };

    await Promise.all(Array.from({ length: workerCount }, (_, index) => runWorker(index + 1)));
  }

  const finalRecords = Array.from(recordsByKey.values());
  const summaries = summarizeRecords(finalRecords);
  const finalPayload = {
    suite,
    generatedAt: new Date().toISOString(),
    caseCount: selectedCases.length,
    totalTrials: finalRecords.length,
    cases: selectedCases.map((entry) => ({
      id: entry.id,
      title: entry.title,
      category: entry.category,
      expectedVerdict: entry.expectedVerdict,
      bugTarget: entry.bugTarget,
    })),
    summaries,
    records: finalRecords,
  };
  writeFileSync(summaryPath, JSON.stringify(finalPayload, null, 2), "utf8");
  console.log(`\nSaved summary to ${summaryPath}`);
  console.table(
    summaries.map((item) => ({
      arm: `${item.model} | ${item.mode} | ${item.effort}`,
      TP: item.tp,
      FP: item.fp,
      TN: item.tn,
      FN: item.fn,
      ERR: item.errorCount,
      F1: item.f1,
      vF1: item.verdictF1,
      avgMs: item.avgDurationMs,
      avgOut: item.avgOutputTokens,
      tools: item.avgToolCalls,
    })),
  );
}

await main();

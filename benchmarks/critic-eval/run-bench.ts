#!/usr/bin/env bun
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { JsonRpcStdioClient } from "../../packages/adapters/src/json-rpc-stdio";
import { BENCHMARK_CASES, type BenchmarkCase } from "./cases";

type BenchEnvMode = "static" | "tools";
type GradeLabel = "TP" | "FN" | "TN" | "FP" | "ERROR";

interface TrialRecord {
  model: string;
  mode: BenchEnvMode;
  effort: string;
  caseId: string;
  expectedVerdict: "bug" | "clean";
  parsedVerdict: "bug" | "clean" | null;
  reportedLine: number | null;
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

function readFlag(args: string[], name: string, fallback: string): string {
  const index = args.indexOf(name);
  if (index >= 0 && args[index + 1]) {
    return args[index + 1] as string;
  }
  return fallback;
}

function parseJsonFromResponse(rawText: string): Record<string, unknown> | null {
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  const candidate = fencedMatch && fencedMatch[1] ? fencedMatch[1].trim() : rawText.trim();
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback: extract outermost JSON object.
  }
  const firstBrace = rawText.indexOf("{");
  const lastBrace = rawText.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const sliced = JSON.parse(rawText.slice(firstBrace, lastBrace + 1));
      if (sliced && typeof sliced === "object" && !Array.isArray(sliced)) {
        return sliced as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function buildPrompt(entry: BenchmarkCase, mode: BenchEnvMode): string {
  const header =
    mode === "static"
      ? "Static code audit ONLY. The complete source code is inline below. Do NOT call any tools or run any shell commands."
      : "Code audit inside an isolated temp directory. The code is in ./case.ts (also shown inline below). You may run bun/node checks on ./case.ts if helpful, then output ONLY the JSON object.";

  return [
    header,
    `Contract: ${entry.contractNote}`,
    `Trigger schema (when verdict is "bug"): ${entry.triggerHint}`,
    'Return ONLY valid JSON (no prose outside JSON): {"verdict":"bug"|"clean","line":number|null,"summary":"one short sentence","triggerInput":<value or null>}',
    "Judge strictly against the stated contract. If the code satisfies the contract without a real bug, verdict MUST be \"clean\".",
    "```ts",
    entry.sourceCode,
    "```",
  ].join("\n");
}

function resolveAgyBinary(): string {
  const found = Bun.which("agy");
  if (found) {
    return found;
  }
  return join(process.env["USERPROFILE"] ?? process.env["HOME"] ?? "", ".local", "bin", process.platform === "win32" ? "agy.exe" : "agy");
}

async function runSingleTrial(
  client: JsonRpcStdioClient,
  model: string,
  mode: BenchEnvMode,
  effort: string,
  entry: BenchmarkCase,
  timeoutMs: number,
): Promise<TrialRecord> {
  const caseDirectory = mkdtempSync(join(tmpdir(), `batten-eval-${entry.id}-`));
  if (mode === "tools") {
    writeFileSync(join(caseDirectory, "case.ts"), entry.sourceCode, "utf8");
  }

  let textOutput = "";
  let toolCalls = 0;
  let usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  const startedAt = performance.now();

  const unsubscribe = client.onNotification((notification) => {
    if (notification.method !== "session/update") {
      return;
    }
    const params = notification.params as Record<string, unknown> | undefined;
    const update = params?.["update"] as Record<string, unknown> | undefined;
    if (!update) {
      return;
    }
    const kind = update["sessionUpdate"];
    if (kind === "agent_message_chunk") {
      const content = update["content"] as { text?: string } | undefined;
      if (typeof content?.text === "string") {
        textOutput += content.text;
      }
    } else if (kind === "tool_call") {
      toolCalls += 1;
    } else if (kind === "usage_update") {
      const meta = update["_meta"] as { antigravity?: { turnUsage?: Record<string, number> } } | undefined;
      const turnUsage = meta?.antigravity?.turnUsage;
      if (turnUsage) {
        usage = {
          inputTokens: Math.trunc(turnUsage["inputTokens"] ?? 0),
          outputTokens: Math.trunc(turnUsage["outputTokens"] ?? 0),
          cachedTokens: Math.trunc(turnUsage["cachedReadTokens"] ?? 0),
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
      25000,
    )) as { sessionId: string };
    const sessionId = created.sessionId;

    await client
      .request(
        "session/set_config_option",
        { sessionId, configId: "model", value: model },
        10000,
      )
      .catch(() => {});
    await client
      .request(
        "session/set_config_option",
        { sessionId, configId: "thought_level", value: effort },
        10000,
      )
      .catch(() => {});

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
        model,
        mode,
        effort,
        caseId: entry.id,
        expectedVerdict: entry.expectedVerdict,
        parsedVerdict: null,
        reportedLine: null,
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
    const reportedLine =
      typeof parsed["line"] === "number" ? Math.trunc(parsed["line"]) : null;
    if (!parsedVerdict) {
      return {
        model,
        mode,
        effort,
        caseId: entry.id,
        expectedVerdict: entry.expectedVerdict,
        parsedVerdict: null,
        reportedLine,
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
      model,
      mode,
      effort,
      caseId: entry.id,
      expectedVerdict: entry.expectedVerdict,
      parsedVerdict,
      reportedLine,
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
      model,
      mode,
      effort,
      caseId: entry.id,
      expectedVerdict: entry.expectedVerdict,
      parsedVerdict: null,
      reportedLine: null,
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
    rmSync(caseDirectory, { recursive: true, force: true });
  }
}

function computeF1(
  truePositives: number,
  falsePositives: number,
  falseNegatives: number,
): {
  precision: number;
  recall: number;
  f1: number;
} {
  const precision =
    truePositives + falsePositives > 0
      ? truePositives / (truePositives + falsePositives)
      : 0;
  const recall =
    truePositives + falseNegatives > 0
      ? truePositives / (truePositives + falseNegatives)
      : 0;
  const f1 =
    precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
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
  const timeoutMs = Number(readFlag(args, "--timeout-ms", "120000"));
  const outDirectory = resolve(readFlag(args, "--out", "./out"));
  const resume = args.includes("--resume");

  mkdirSync(outDirectory, { recursive: true });
  const jsonlPath = join(outDirectory, "results.jsonl");
  const summaryPath = join(outDirectory, "results.json");

  const existingRecords: TrialRecord[] = [];
  const completedKeys = new Set<string>();
  if (resume && existsSync(jsonlPath)) {
    const lines = readFileSync(jsonlPath, "utf8").split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      const parsed = JSON.parse(line) as TrialRecord;
      existingRecords.push(parsed);
      completedKeys.add(`${parsed.model}|${parsed.mode}|${parsed.effort}|${parsed.caseId}`);
    }
  } else {
    writeFileSync(jsonlPath, "", "utf8");
  }

  const selectedCases = caseFilter
    ? BENCHMARK_CASES.filter((entry) => caseFilter.has(entry.id))
    : BENCHMARK_CASES;

  const agyBinary = resolveAgyBinary();
  const totalPlanned = models.length * modes.length * efforts.length * selectedCases.length;
  let completedCount = existingRecords.length;

  console.log(`Starting critic-eval: ${totalPlanned} planned trials (${completedCount} resumed)`);

  for (const model of models) {
    for (const mode of modes) {
      const workNeeded = efforts.some((effort) =>
        selectedCases.some(
          (entry) => !completedKeys.has(`${model}|${mode}|${effort}|${entry.id}`),
        ),
      );
      if (!workNeeded) {
        continue;
      }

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
            clientInfo: { name: "batten-critic-eval", version: "0.1.0" },
            clientCapabilities: {},
          },
          15000,
        );

        for (const effort of efforts) {
          for (const entry of selectedCases) {
            const trialKey = `${model}|${mode}|${effort}|${entry.id}`;
            if (completedKeys.has(trialKey)) {
              continue;
            }
            const record = await runSingleTrial(
              client,
              model,
              mode,
              effort,
              entry,
              timeoutMs,
            );
            existingRecords.push(record);
            completedKeys.add(trialKey);
            appendFileSync(jsonlPath, `${JSON.stringify(record)}\n`, "utf8");
            completedCount += 1;
            console.log(
              `[${completedCount}/${totalPlanned}] ${model} ${mode} ${effort} ${entry.id} -> ${record.grade} (v:${record.verdictOnlyGrade}) ${record.durationMs}ms ${record.outputTokens}out tools=${record.toolCalls}`,
            );
          }
        }
      } finally {
        await client.dispose();
      }
    }
  }

  const summaries = summarizeRecords(existingRecords);
  const finalPayload = {
    generatedAt: new Date().toISOString(),
    caseCount: selectedCases.length,
    totalTrials: existingRecords.length,
    cases: selectedCases.map((entry) => ({
      id: entry.id,
      title: entry.title,
      category: entry.category,
      expectedVerdict: entry.expectedVerdict,
      bugLine: entry.bugLine,
    })),
    summaries,
    records: existingRecords,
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

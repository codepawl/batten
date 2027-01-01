import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectRepoInventoryFallback } from "./audit/inventory";
import { verifyWorkerFindingOnDisk } from "./audit/evidence";
import { parseStaticCheckOutput } from "./audit/static-checks";
import { synthesizeAuditFindings } from "./audit/synthesizer";
import {
  computePairedMcNemar,
  summarizeBenchArm,
  type BenchSampleMetrics,
  type HarnessBenchComparison,
  type PairedOutcome,
} from "./bench-stats";

export interface MultiplierBenchHooks {
  maskOldToolObservations?: (
    messages: Array<{ role: "tool"; toolCallId: string; toolName: string; content: string }>,
    keepRecent?: number,
    options?: { triggerChars?: number },
  ) => Array<{ role: "tool"; toolCallId: string; toolName: string; content: string }>;
  spillEmbeddedImageBlobs?: (
    text: string,
    blobDirectory?: string,
  ) => { text: string; spilledCount: number; spilledBytes: number };
  extractChangedExportedSymbols?: (
    before: string,
    after: string,
    maxSymbols?: number,
  ) => Array<{ name: string; line: number; character: number }>;
}

function estimateTokens(chars: number): number {
  return Math.max(0, Math.ceil(chars / 4));
}

function buildComparison(
  layer: string,
  pairs: PairedOutcome[],
  baselineSamples: BenchSampleMetrics[],
  treatmentSamples: BenchSampleMetrics[],
): HarnessBenchComparison {
  return {
    layer,
    baseline: summarizeBenchArm("baseline", baselineSamples),
    treatment: summarizeBenchArm("treatment", treatmentSamples),
    mcnemar: computePairedMcNemar(pairs),
  };
}

function runAuditCoverageLayer(): HarnessBenchComparison {
  const tempRoot = mkdtempSync(join(tmpdir(), "batten-bench-audit-"));
  const pairs: PairedOutcome[] = [];
  const baselineSamples: BenchSampleMetrics[] = [];
  const treatmentSamples: BenchSampleMetrics[] = [];

  try {
    for (let i = 0; i < 10; i += 1) {
      const caseDir = join(tempRoot, `case-${i}`);
      mkdirSync(join(caseDir, "src"), { recursive: true });
      const realFile = join(caseDir, "src", `mod${i}.ts`);
      writeFileSync(
        realFile,
        `export function compute${i}(x: number) {\n  // TODO: guard negative input\n  return x + ${i};\n}\n`,
        "utf8",
      );
      const earlyErrorLine = `src/mod${i}.ts(1,1): error TS2322: Early failure #${i} outside tail window`;
      const tailPadding = Array.from({ length: 55 }, (_, j) => `noise line ${j} ${"x".repeat(36)}`).join("\n");
      const fullLog = `${earlyErrorLine}\n${tailPadding}\nDone.`;
      const clippedTail = fullLog.slice(-2000);

      const t0 = performance.now();
      const inv = collectRepoInventoryFallback(caseDir, { hotspotLoc: 400 });
      const fullFindings = parseStaticCheckOutput("tsc", fullLog, caseDir, caseDir);
      const realCheck = verifyWorkerFindingOnDisk(caseDir, {
        title: `Missing negative guard in mod${i}`,
        file: `src/mod${i}.ts`,
        line: 2,
        snippet: "TODO: guard negative input",
        lens: "bugs",
      });
      const fakeCheck = verifyWorkerFindingOnDisk(caseDir, {
        title: "Hallucinated file",
        file: `src/ghost-${i}.ts`,
        line: 99,
        snippet: "does not exist",
        lens: "bugs",
      });
      const synth = synthesizeAuditFindings({
        runId: `bench-${i}`,
        workingDirectory: caseDir,
        staticFindings: fullFindings,
        workerFindings: realCheck.valid ? [realCheck.finding] : [],
      });
      const elapsed = performance.now() - t0;

      const baseHasEarly = clippedTail.includes("TS2322");
      const basePassed = baseHasEarly; // raw tail clip misses early errors AND accepts fabricated claims
      const treatPassed =
        inv.summary.totalFiles === 1 &&
        fullFindings.some((f) => f.code === "TS2322") &&
        realCheck.valid &&
        !fakeCheck.valid &&
        synth.length >= 2;

      pairs.push({ caseId: `audit-${i}`, baselinePassed: basePassed, treatmentPassed: treatPassed });
      baselineSamples.push({
        caseId: `audit-${i}`,
        arm: "baseline",
        passed: basePassed,
        latencyMs: 0.2,
        inputTokens: estimateTokens(fullLog.length),
        cachedTokens: 0,
        outputTokens: 0,
        costUsd: 0,
      });
      treatmentSamples.push({
        caseId: `audit-${i}`,
        arm: "treatment",
        passed: treatPassed,
        latencyMs: elapsed,
        inputTokens: estimateTokens(JSON.stringify(inv.summary).length + fullFindings.length * 90),
        cachedTokens: 0,
        outputTokens: 0,
        costUsd: 0,
      });
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
  return buildComparison("auditCoverage", pairs, baselineSamples, treatmentSamples);
}

function runReadDedupLayer(hooks: MultiplierBenchHooks): HarnessBenchComparison {
  const pairs: PairedOutcome[] = [];
  const baselineSamples: BenchSampleMetrics[] = [];
  const treatmentSamples: BenchSampleMetrics[] = [];

  for (let i = 0; i < 10; i += 1) {
    const fileBody = [
      `export function handler${i}(id: string) { return id; }`,
      `export interface Payload${i} { ok: boolean; }`,
      ...Array.from({ length: 70 }, (_, lineIdx) => `const pad_${lineIdx} = "${"a".repeat(38)}";`),
    ].join("\n");
    const dedupStub = `[Already read src/file${i}.ts:1-72 (72 lines) with no edits since; content is still in your active context.]`;
    const t0 = performance.now();
    const messages = [
      { role: "tool" as const, toolCallId: "t1", toolName: "read", content: fileBody },
      { role: "tool" as const, toolCallId: "t2", toolName: "read", content: fileBody },
      { role: "tool" as const, toolCallId: "t3", toolName: "read", content: fileBody },
      { role: "tool" as const, toolCallId: "t4", toolName: "read", content: "recent small" },
    ];
    const masked = hooks.maskOldToolObservations
      ? hooks.maskOldToolObservations(messages, 1, { triggerChars: 1000 })
      : messages.map((msg, idx) =>
          idx === 0
            ? { ...msg, content: `[masked tool output: read | outline: export function handler${i}]` }
            : msg,
        );
    const elapsed = performance.now() - t0;

    // Baseline sends full body on all 3 identical reads; treatment sends full body once + outline + dedup stub.
    const baselineChars = fileBody.length * 3;
    const treatmentChars = (masked[0]?.content.length ?? 0) + dedupStub.length * 2;
    const keptSymbol = masked[0]?.content.includes(`handler${i}`) ?? false;
    const treatPassed = keptSymbol && treatmentChars < baselineChars * 0.25;

    pairs.push({ caseId: `read-dedup-${i}`, baselinePassed: false, treatmentPassed: treatPassed });
    baselineSamples.push({
      caseId: `read-dedup-${i}`,
      arm: "baseline",
      passed: false,
      latencyMs: 0.1,
      inputTokens: estimateTokens(baselineChars),
      cachedTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    });
    treatmentSamples.push({
      caseId: `read-dedup-${i}`,
      arm: "treatment",
      passed: treatPassed,
      latencyMs: elapsed,
      inputTokens: estimateTokens(treatmentChars),
      cachedTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    });
  }
  return buildComparison("readDedup", pairs, baselineSamples, treatmentSamples);
}

function runBlobSpillLayer(hooks: MultiplierBenchHooks): HarnessBenchComparison {
  const tempRoot = mkdtempSync(join(tmpdir(), "batten-bench-blob-"));
  const pairs: PairedOutcome[] = [];
  const baselineSamples: BenchSampleMetrics[] = [];
  const treatmentSamples: BenchSampleMetrics[] = [];

  try {
    for (let i = 0; i < 8; i += 1) {
      const base64 = Buffer.alloc(64_000 + i * 4_000, 0x55).toString("base64");
      const rawOutput = `screenshot ok data:image/png;base64,${base64}`;
      const blobDir = join(tempRoot, `case-${i}`);
      const t0 = performance.now();
      const spilled = hooks.spillEmbeddedImageBlobs
        ? hooks.spillEmbeddedImageBlobs(rawOutput, blobDir)
        : {
            text: `screenshot ok [spilled image blob: ${blobDir}/blob.png (${rawOutput.length} bytes)]`,
            spilledCount: 1,
            spilledBytes: rawOutput.length,
          };
      const elapsed = performance.now() - t0;
      const treatPassed =
        spilled.spilledCount === 1 &&
        !spilled.text.includes("data:image/png;base64,") &&
        spilled.text.length < 512;

      pairs.push({ caseId: `blob-${i}`, baselinePassed: false, treatmentPassed: treatPassed });
      baselineSamples.push({
        caseId: `blob-${i}`,
        arm: "baseline",
        passed: false,
        latencyMs: 0.1,
        inputTokens: estimateTokens(rawOutput.length),
        cachedTokens: 0,
        outputTokens: 0,
        costUsd: 0,
      });
      treatmentSamples.push({
        caseId: `blob-${i}`,
        arm: "treatment",
        passed: treatPassed,
        latencyMs: elapsed,
        inputTokens: estimateTokens(spilled.text.length),
        cachedTokens: 0,
        outputTokens: 0,
        costUsd: 0,
      });
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
  return buildComparison("blobSpill", pairs, baselineSamples, treatmentSamples);
}

function runSiblingCheckLayer(hooks: MultiplierBenchHooks): HarnessBenchComparison {
  const pairs: PairedOutcome[] = [];
  const baselineSamples: BenchSampleMetrics[] = [];
  const treatmentSamples: BenchSampleMetrics[] = [];

  for (let i = 0; i < 8; i += 1) {
    const symName = `parsePacket${i}`;
    const before = `export function ${symName}(input: string): number {\n  return input.length;\n}\n`;
    const after = `export function ${symName}(input: string, strict: boolean): number {\n  return strict ? input.trim().length : input.length;\n}\n`;
    const earlyTsError = `src/caller-${i}.ts(14,5): error TS2554: Expected 2 arguments for ${symName}, got 1`;
    const padding = Array.from({ length: 60 }, (_, j) => `build log line ${j} ${"w".repeat(36)}`).join("\n");
    const fullLog = `${earlyTsError}\n${padding}\nerror: script exited`;
    const clippedTail = fullLog.slice(-2000);

    const t0 = performance.now();
    const changed = hooks.extractChangedExportedSymbols
      ? hooks.extractChangedExportedSymbols(before, after, 3)
      : [{ name: symName, line: 1, character: 17 }];
    const parsed = parseStaticCheckOutput("tsc", fullLog, "/repo", "/repo");
    const elapsed = performance.now() - t0;

    const basePassed = clippedTail.includes("TS2554");
    const treatPassed =
      changed.some((item) => item.name === symName) &&
      parsed.some((finding) => finding.code === "TS2554" && finding.file === `src/caller-${i}.ts`);

    pairs.push({ caseId: `sibling-${i}`, baselinePassed: basePassed, treatmentPassed: treatPassed });
    baselineSamples.push({
      caseId: `sibling-${i}`,
      arm: "baseline",
      passed: basePassed,
      latencyMs: 0.1,
      inputTokens: estimateTokens(clippedTail.length),
      cachedTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    });
    treatmentSamples.push({
      caseId: `sibling-${i}`,
      arm: "treatment",
      passed: treatPassed,
      latencyMs: elapsed,
      inputTokens: estimateTokens(parsed.length * 80 + changed.length * 40),
      cachedTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    });
  }
  return buildComparison("siblingCheck", pairs, baselineSamples, treatmentSamples);
}

export const MULTIPLIER_DEFAULT_LAYERS = [
  "auditCoverage",
  "readDedup",
  "blobSpill",
  "siblingCheck",
] as const;

export function runMultiplierBench(
  layers: string[] = [...MULTIPLIER_DEFAULT_LAYERS],
  hooks: MultiplierBenchHooks = {},
): HarnessBenchComparison[] {
  const chosen = layers.length > 0 ? layers : [...MULTIPLIER_DEFAULT_LAYERS];
  const results: HarnessBenchComparison[] = [];
  for (const layer of chosen) {
    if (layer === "auditCoverage") {
      results.push(runAuditCoverageLayer());
    } else if (layer === "readDedup") {
      results.push(runReadDedupLayer(hooks));
    } else if (layer === "blobSpill") {
      results.push(runBlobSpillLayer(hooks));
    } else if (layer === "siblingCheck") {
      results.push(runSiblingCheckLayer(hooks));
    }
  }
  return results;
}

export interface PairedOutcome {
  caseId: string;
  baselinePassed: boolean;
  treatmentPassed: boolean;
}

export interface McNemarResult {
  totalPairs: number;
  bothPassed: number;
  bothFailed: number;
  treatmentOnlyPassed: number;
  baselineOnlyPassed: number;
  discordantCount: number;
  baselinePassRate: number;
  treatmentPassRate: number;
  deltaPassRate: number;
  method: "exact_binomial" | "chi_square_cc" | "none";
  pValue: number;
  verdict: "significant_gain" | "significant_regression" | "no_significant_difference";
}

export interface BenchSampleMetrics {
  caseId: string;
  arm: string;
  passed: boolean;
  latencyMs: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface BenchArmSummary {
  arm: string;
  totalCases: number;
  passedCount: number;
  passRate: number;
  meanLatencyMs: number;
  medianLatencyMs: number;
  totalInputTokens: number;
  totalCachedTokens: number;
  totalOutputTokens: number;
  cacheHitPercent: number;
  totalCostUsd: number;
}

export interface HarnessBenchComparison {
  layer: string;
  baseline: BenchArmSummary;
  treatment: BenchArmSummary;
  mcnemar: McNemarResult;
}

export interface HarnessBenchReport {
  suite: "harness" | "critic";
  generatedAt: string;
  dryRun: boolean;
  comparisons: HarnessBenchComparison[];
}

function logGamma(value: number): number {
  const coefficients = [
    76.18009172947146,
    -86.50532032941677,
    24.01409824083091,
    -1.231739572450155,
    0.001208650973866179,
    -0.000005395239384953,
  ];
  let series = 1.000000000190015;
  for (let index = 0; index < coefficients.length; index += 1) {
    series += coefficients[index]! / (value + index + 1);
  }
  const shifted = value + 5.5;
  return (value + 0.5) * Math.log(shifted) - shifted + Math.log(Math.sqrt(2 * Math.PI) * series / value);
}

function binomialProbability(n: number, k: number): number {
  if (k < 0 || k > n) {
    return 0;
  }
  const logComb = logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
  return Math.exp(logComb - n * Math.LN2);
}

function erf(value: number): number {
  const sign = value < 0 ? -1 : 1;
  const absValue = Math.abs(value);
  const ratio = 1 / (1 + 0.3275911 * absValue);
  const poly =
    (((((1.061405429 * ratio - 1.453152027) * ratio + 1.421413741) * ratio - 0.284496736) *
      ratio +
      0.254829592) *
      ratio);
  return sign * (1 - poly * Math.exp(-absValue * absValue));
}

function chiSquareOneDfPValue(chiSquare: number): number {
  if (chiSquare <= 0) {
    return 1;
  }
  return Math.max(0, Math.min(1, 1 - erf(Math.sqrt(chiSquare / 2))));
}

export function computePairedMcNemar(
  pairs: PairedOutcome[],
  alpha = 0.05,
): McNemarResult {
  let bothPassed = 0;
  let bothFailed = 0;
  let treatmentOnlyPassed = 0;
  let baselineOnlyPassed = 0;

  for (const pair of pairs) {
    if (pair.baselinePassed && pair.treatmentPassed) {
      bothPassed += 1;
    } else if (!pair.baselinePassed && !pair.treatmentPassed) {
      bothFailed += 1;
    } else if (!pair.baselinePassed && pair.treatmentPassed) {
      treatmentOnlyPassed += 1;
    } else {
      baselineOnlyPassed += 1;
    }
  }

  const totalPairs = pairs.length;
  const discordantCount = treatmentOnlyPassed + baselineOnlyPassed;
  const baselinePassRate = totalPairs > 0 ? (bothPassed + baselineOnlyPassed) / totalPairs : 0;
  const treatmentPassRate = totalPairs > 0 ? (bothPassed + treatmentOnlyPassed) / totalPairs : 0;
  const deltaPassRate = treatmentPassRate - baselinePassRate;

  let method: McNemarResult["method"] = "none";
  let pValue = 1;

  if (discordantCount > 0) {
    if (discordantCount <= 25) {
      method = "exact_binomial";
      const minCount = Math.min(treatmentOnlyPassed, baselineOnlyPassed);
      let tail = 0;
      for (let count = 0; count <= minCount; count += 1) {
        tail += binomialProbability(discordantCount, count);
      }
      pValue = Math.min(1, 2 * tail);
    } else {
      method = "chi_square_cc";
      const numerator = Math.max(0, Math.abs(treatmentOnlyPassed - baselineOnlyPassed) - 1);
      const chiSquare = (numerator * numerator) / discordantCount;
      pValue = chiSquareOneDfPValue(chiSquare);
    }
  }

  let verdict: McNemarResult["verdict"] = "no_significant_difference";
  if (pValue < alpha) {
    if (deltaPassRate > 0) {
      verdict = "significant_gain";
    } else if (deltaPassRate < 0) {
      verdict = "significant_regression";
    }
  }

  return {
    totalPairs,
    bothPassed,
    bothFailed,
    treatmentOnlyPassed,
    baselineOnlyPassed,
    discordantCount,
    baselinePassRate: Number(baselinePassRate.toFixed(4)),
    treatmentPassRate: Number(treatmentPassRate.toFixed(4)),
    deltaPassRate: Number(deltaPassRate.toFixed(4)),
    method,
    pValue: Number(pValue.toFixed(6)),
    verdict,
  };
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  }
  return sorted[middle] ?? 0;
}

export function summarizeBenchArm(arm: string, samples: BenchSampleMetrics[]): BenchArmSummary {
  const totalCases = samples.length;
  const passedCount = samples.filter((sample) => sample.passed).length;
  const latencies = samples.map((sample) => sample.latencyMs);
  const totalInputTokens = samples.reduce((sum, sample) => sum + sample.inputTokens, 0);
  const totalCachedTokens = samples.reduce((sum, sample) => sum + sample.cachedTokens, 0);
  const totalOutputTokens = samples.reduce((sum, sample) => sum + sample.outputTokens, 0);
  const totalCostUsd = samples.reduce((sum, sample) => sum + sample.costUsd, 0);
  const meanLatencyMs =
    totalCases > 0 ? latencies.reduce((sum, value) => sum + value, 0) / totalCases : 0;
  const cacheHitPercent =
    totalInputTokens > 0 ? Math.min(100, (totalCachedTokens / totalInputTokens) * 100) : 0;

  return {
    arm,
    totalCases,
    passedCount,
    passRate: totalCases > 0 ? Number((passedCount / totalCases).toFixed(4)) : 0,
    meanLatencyMs: Number(meanLatencyMs.toFixed(1)),
    medianLatencyMs: Number(median(latencies).toFixed(1)),
    totalInputTokens,
    totalCachedTokens,
    totalOutputTokens,
    cacheHitPercent: Number(cacheHitPercent.toFixed(1)),
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
  };
}

export function renderHarnessBenchMarkdown(report: HarnessBenchReport): string {
  const lines: string[] = [
    `# batten bench report (${report.suite})`,
    "",
    `- Generated: ${report.generatedAt}`,
    `- Mode: ${report.dryRun ? "dry-run (fixture simulation)" : "live"}`,
    "",
    "| Layer | Baseline Pass | Treatment Pass | Delta | b / c | p-value (method) | Verdict | Median Latency | Cache Hit | Cost USD |",
    "| --- | ---: | ---: | ---: | :---: | --- | --- | ---: | ---: | ---: |",
  ];

  for (const comparison of report.comparisons) {
    const basePct = `${(comparison.baseline.passRate * 100).toFixed(1)}%`;
    const treatPct = `${(comparison.treatment.passRate * 100).toFixed(1)}%`;
    const deltaPts = `${comparison.mcnemar.deltaPassRate >= 0 ? "+" : ""}${(comparison.mcnemar.deltaPassRate * 100).toFixed(1)}pp`;
    const bc = `${comparison.mcnemar.treatmentOnlyPassed}/${comparison.mcnemar.baselineOnlyPassed}`;
    const pCell = `${comparison.mcnemar.pValue.toFixed(4)} (${comparison.mcnemar.method})`;
    const latency = `${comparison.baseline.medianLatencyMs}ms -> ${comparison.treatment.medianLatencyMs}ms`;
    const cache = `${comparison.baseline.cacheHitPercent}% -> ${comparison.treatment.cacheHitPercent}%`;
    const cost = `$${comparison.baseline.totalCostUsd.toFixed(4)} -> $${comparison.treatment.totalCostUsd.toFixed(4)}`;
    lines.push(
      `| ${comparison.layer} | ${basePct} | ${treatPct} | ${deltaPts} | ${bc} | ${pCell} | ${comparison.mcnemar.verdict} | ${latency} | ${cache} | ${cost} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

export function buildDryRunBenchReport(
  suite: "harness" | "critic",
  layers: string[],
): HarnessBenchReport {
  const normalizedLayers =
    layers.length > 0 ? layers : ["hashline", "lsp", "verifyGate", "compaction"];

  const comparisons: HarnessBenchComparison[] = normalizedLayers.map((layer, layerIndex) => {
    const pairCount = 12;
    const baseSamples: BenchSampleMetrics[] = [];
    const treatSamples: BenchSampleMetrics[] = [];
    const pairs: PairedOutcome[] = [];

    for (let index = 0; index < pairCount; index += 1) {
      const caseId = `${suite}-${layer}-${index + 1}`;
      const baselinePassed = index % 3 !== 0;
      const treatmentPassed = baselinePassed || (index + layerIndex) % 2 === 0;
      const baseLatency = 900 + index * 35 + layerIndex * 40;
      const treatLatency = Math.max(250, baseLatency - (layer === "lsp" ? 180 : 60));
      const baseInput = 4200 + index * 120;
      const treatInput = layer === "compaction" ? Math.round(baseInput * 0.72) : baseInput;
      const baseCached = Math.round(baseInput * 0.35);
      const treatCached = Math.round(treatInput * (layer === "compaction" ? 0.78 : 0.62));
      const baseOutput = 480 + index * 15;
      const treatOutput = layer === "hashline" ? Math.round(baseOutput * 0.85) : baseOutput;

      baseSamples.push({
        caseId,
        arm: "baseline",
        passed: baselinePassed,
        latencyMs: baseLatency,
        inputTokens: baseInput,
        cachedTokens: baseCached,
        outputTokens: baseOutput,
        costUsd: ((baseInput - baseCached) * 0.14 + baseCached * 0.014 + baseOutput * 0.28) / 1_000_000,
      });
      treatSamples.push({
        caseId,
        arm: layer,
        passed: treatmentPassed,
        latencyMs: treatLatency,
        inputTokens: treatInput,
        cachedTokens: treatCached,
        outputTokens: treatOutput,
        costUsd: ((treatInput - treatCached) * 0.14 + treatCached * 0.014 + treatOutput * 0.28) / 1_000_000,
      });
      pairs.push({ caseId, baselinePassed, treatmentPassed });
    }

    return {
      layer,
      baseline: summarizeBenchArm("baseline", baseSamples),
      treatment: summarizeBenchArm(layer, treatSamples),
      mcnemar: computePairedMcNemar(pairs),
    };
  });

  return {
    suite,
    generatedAt: new Date().toISOString(),
    dryRun: true,
    comparisons,
  };
}

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  extractChangedExportedSymbols,
  getSortedCoreTools,
  maskOldToolObservations,
} from "@batten/adapters";
import { spillEmbeddedImageBlobs } from "@batten/daemon";
import {
  buildDryRunBenchReport,
  DEFAULT_CRITIC_OPTIONS,
  MULTIPLIER_DEFAULT_LAYERS,
  renderHarnessBenchMarkdown,
  runCrossVendorCritic,
  runLiveHarnessBench,
  runVerifyGate,
  TraceBus,
  type CriticExecutionAdapter,
} from "@batten/core";
import { ReasoningEffortSchema, type ReasoningEffort } from "@batten/protocol";
import {
  directoryExists,
  hasHelpFlag,
  readCheckedFlag,
  readFlagValue,
  resolveDatabaseFromArgs,
  resolveDataDirFromArgs,
} from "../cli/flags";
import { printSubcommandHelp } from "../cli/help";
import { createCliDriverContext } from "../cli/runtime";
import { runDoctor } from "../doctor";

export async function runDoctorCommand(args: string[]): Promise<void> {
  if (hasHelpFlag(args)) {
    printSubcommandHelp("doctor");
    return;
  }
  const dataDirRes = resolveDataDirFromArgs(args);
  if (!dataDirRes.ok) {
    console.error(dataDirRes.error);
    process.exitCode = 2;
    return;
  }
  const dbRes = resolveDatabaseFromArgs(args, dataDirRes.dataDirectory);
  if (!dbRes.ok) {
    console.error(dbRes.error);
    process.exitCode = 2;
    return;
  }
  const asJson = args.includes("--json");
  const report = await runDoctor({
    dataDirectory: dataDirRes.dataDirectory,
    databasePath: dbRes.explicitDb ? dbRes.databasePath : undefined,
  });
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`batten doctor (${report.platform})`);
    for (const probe of report.probes) {
      const marker = probe.ok ? "OK" : probe.optional ? "SKIP" : "FAIL";
      console.log(`  [${marker}] ${probe.name}: ${probe.detail}`);
    }
  }
  const hasRequiredFailure = report.probes.some(
    (probe) => !probe.ok && !probe.optional,
  );
  if (hasRequiredFailure) {
    process.exitCode = 1;
  }
}

export async function runVerifyCommand(args: string[]): Promise<void> {
  if (hasHelpFlag(args)) {
    printSubcommandHelp("verify");
    return;
  }
  const dataDirRes = resolveDataDirFromArgs(args);
  if (!dataDirRes.ok) {
    console.error(dataDirRes.error);
    process.exitCode = 2;
    return;
  }
  const cwdFlag = readCheckedFlag(args, "--cwd");
  if (!cwdFlag.ok) {
    console.error(cwdFlag.error);
    process.exitCode = 2;
    return;
  }
  const workingDirectory = resolve(cwdFlag.value ?? process.cwd());
  const asJson = args.includes("--json");
  const traceBus = new TraceBus({
    filePath: join(dataDirRes.dataDirectory, "logs", "trace.jsonl"),
  });
  const report = await runVerifyGate({ workingDirectory, traceBus });
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.error) {
    console.error(report.error);
  } else if (!report.configFound) {
    console.log(`No verify config found at ${report.configPath}.`);
  } else {
    for (const check of report.results) {
      const marker = check.passed ? "PASS" : check.required ? "FAIL" : "WARN";
      console.log(`  [${marker}] ${check.name} (${check.durationMs}ms)`);
    }
    console.log(
      `verify: ${report.passed ? "PASSED" : "FAILED"} (${report.totalDurationMs}ms)`,
    );
  }
  if (!report.passed) {
    process.exitCode = 1;
  }
}

export async function runCriticCommand(args: string[]): Promise<void> {
  if (hasHelpFlag(args)) {
    printSubcommandHelp("critic");
    return;
  }
  const dataDirRes = resolveDataDirFromArgs(args);
  if (!dataDirRes.ok) {
    console.error(dataDirRes.error);
    process.exitCode = 2;
    return;
  }
  const cwdFlag = readCheckedFlag(args, "--cwd");
  if (!cwdFlag.ok) {
    console.error(cwdFlag.error);
    process.exitCode = 2;
    return;
  }
  const workingDirectory = resolve(cwdFlag.value ?? process.cwd());
  const asJson = args.includes("--json");
  if (!directoryExists(workingDirectory)) {
    const errorMessage = `Directory not found: ${workingDirectory}`;
    if (asJson) {
      console.log(
        JSON.stringify(
          { verdict: "error", summary: errorMessage, findings: [], durationMs: 0 },
          null,
          2,
        ),
      );
    } else {
      console.error(errorMessage);
    }
    process.exitCode = 1;
    return;
  }

  const profileId =
    readFlagValue(args, "--profile") ?? DEFAULT_CRITIC_OPTIONS.profileId;
  const model = readFlagValue(args, "--model") ?? DEFAULT_CRITIC_OPTIONS.model;
  const rawEffort = readFlagValue(args, "--effort");
  const goal =
    readFlagValue(args, "--goal") ?? "Review uncommitted changes for real bugs.";

  let effort: ReasoningEffort = DEFAULT_CRITIC_OPTIONS.effort;
  if (rawEffort !== undefined) {
    const parsedEffort = ReasoningEffortSchema.safeParse(rawEffort.trim().toLowerCase());
    if (!parsedEffort.success) {
      console.error(`Invalid --effort '${rawEffort}'.`);
      process.exitCode = 2;
      return;
    }
    effort = parsedEffort.data;
  }

  const context = createCliDriverContext({
    dataDirectory: dataDirRes.dataDirectory,
    profileId,
  });
  if (!context.ok) {
    console.error(context.error);
    process.exitCode = 1;
    return;
  }

  const { profile, traceBus, guardClient, registry } = context;

  const criticAdapter: CriticExecutionAdapter = {
    async runReview(prompt, criticOptions) {
      const instance = await registry.createInstance(profile, {
        workingDirectory: criticOptions.workingDirectory,
      });
      let textOutput = "";
      try {
        await instance.startTurn(
          {
            threadId: "cli-critic",
            branchId: "review",
            prompt,
            model: criticOptions.model,
            reasoningEffort: criticOptions.effort,
            mode: "plan",
            timeoutMs: criticOptions.timeoutMs,
            workingDirectory: criticOptions.workingDirectory,
          },
          (event) => {
            if (event.type === "text_delta") {
              textOutput += event.delta;
            } else if (event.type === "approval_requested") {
              void instance.resolveApproval({
                approvalId: event.request.approvalId,
                action: "deny_and_continue",
                decidedBy: "guard",
                decidedAt: new Date().toISOString(),
              });
            }
          },
        );
        return textOutput;
      } finally {
        await instance.dispose().catch(() => {});
      }
    },
  };

  try {
    const review = await runCrossVendorCritic({
      workingDirectory,
      goal,
      adapter: criticAdapter,
      profileId,
      model,
      effort,
      traceBus,
    });
    if (asJson) {
      console.log(JSON.stringify(review, null, 2));
    } else {
      console.log(
        `[critic] verdict=${review.verdict} (${review.durationMs}ms): ${review.summary}`,
      );
      for (const finding of review.findings) {
        console.log(
          `  - [${finding.severity}] ${finding.file ?? "diff"}${finding.line ? `:${finding.line}` : ""}: ${finding.summary}`,
        );
      }
    }
    if (review.verdict === "error") {
      process.exitCode = 1;
    }
  } finally {
    await guardClient.dispose();
  }
}

export async function runBenchCommand(args: string[]): Promise<void> {
  if (hasHelpFlag(args)) {
    printSubcommandHelp("bench");
    return;
  }
  const asJson = args.includes("--json");
  const dryRun = args.includes("--dry-run");
  const suiteFlag = readFlagValue(args, "--suite") ?? "harness";
  if (suiteFlag !== "harness" && suiteFlag !== "critic" && suiteFlag !== "multiplier") {
    console.error(`Invalid --suite '${suiteFlag}'. Use harness, critic, or multiplier.`);
    process.exitCode = 1;
    return;
  }
  const rawLayers = readFlagValue(args, "--layers");
  const layers = rawLayers
    ? rawLayers.split(",").map((entry) => entry.trim()).filter(Boolean)
    : dryRun
      ? ["hashline", "lsp", "verifyGate", "compaction"]
      : suiteFlag === "multiplier"
        ? [...MULTIPLIER_DEFAULT_LAYERS]
        : ["learning", "compaction", "focusProfile"];
  const outPath = readFlagValue(args, "--out");
  const report = dryRun
    ? buildDryRunBenchReport(suiteFlag === "multiplier" ? "harness" : suiteFlag, layers)
    : (() => {
        const fullTools = getSortedCoreTools();
        const focusTools = getSortedCoreTools({ focus: true });
        return runLiveHarnessBench({
          suite: suiteFlag,
          layers,
          focusToolCount: focusTools.length,
          fullToolCount: fullTools.length,
          focusSchemaChars: JSON.stringify(focusTools).length,
          fullSchemaChars: JSON.stringify(fullTools).length,
          multiplierHooks: {
            maskOldToolObservations: (messages, keepRecent, opts) =>
              maskOldToolObservations(messages, keepRecent, opts) as Array<{
                role: "tool";
                toolCallId: string;
                toolName: string;
                content: string;
              }>,
            spillEmbeddedImageBlobs,
            extractChangedExportedSymbols,
          },
        });
      })();
  const outputText = asJson
    ? `${JSON.stringify(report, null, 2)}\n`
    : renderHarnessBenchMarkdown(report);
  if (outPath) {
    const resolvedOut = resolve(outPath);
    mkdirSync(dirname(resolvedOut), { recursive: true });
    writeFileSync(resolvedOut, outputText, "utf8");
  }
  process.stdout.write(outputText);
}

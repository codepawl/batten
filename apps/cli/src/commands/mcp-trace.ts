import { join, resolve } from "node:path";
import {
  checkMcpDrift,
  detectDefaultMcpTargets,
  syncMcpTargets,
  TraceBus,
  type McpTargetSpec,
  type TraceKind,
} from "@batten/core";
import {
  hasHelpFlag,
  readCheckedFlag,
  readFlagValue,
  readRepeatedFlagValues,
  resolveDataDirFromArgs,
} from "../cli/flags";
import { printSubcommandHelp, SUBCOMMAND_HELP } from "../cli/help";

export async function runMcpCommand(args: string[]): Promise<void> {
  const subcommand = args[0];
  if (subcommand === "--help" || subcommand === "-h") {
    printSubcommandHelp("mcp");
    return;
  }
  if (subcommand !== "drift" && subcommand !== "sync") {
    if (hasHelpFlag(args)) {
      printSubcommandHelp("mcp");
      return;
    }
    console.error(SUBCOMMAND_HELP["mcp"]);
    process.exitCode = 2;
    return;
  }
  const subArgs = args.slice(1);
  if (hasHelpFlag(subArgs)) {
    printSubcommandHelp(`mcp ${subcommand}`);
    return;
  }
  const dataDirRes = resolveDataDirFromArgs(subArgs);
  if (!dataDirRes.ok) {
    console.error(dataDirRes.error);
    process.exitCode = 2;
    return;
  }
  const canonicalFlag = readCheckedFlag(subArgs, "--canonical");
  if (!canonicalFlag.ok) {
    console.error(canonicalFlag.error);
    process.exitCode = 2;
    return;
  }
  const canonicalPath = resolve(
    canonicalFlag.value ?? join(dataDirRes.dataDirectory, "mcp.json"),
  );
  const rawTargets = readRepeatedFlagValues(subArgs, "--target");
  const explicitTargets: McpTargetSpec[] = [];
  for (const rawEntry of rawTargets) {
    const separator = rawEntry.indexOf("=");
    if (separator <= 0 || separator === rawEntry.length - 1) {
      console.error(`Invalid --target '${rawEntry}'. Expected <id>=<path>.`);
      process.exitCode = 2;
      return;
    }
    explicitTargets.push({
      id: rawEntry.slice(0, separator).trim(),
      filePath: resolve(rawEntry.slice(separator + 1).trim()),
    });
  }
  let targets = explicitTargets;
  if (targets.length === 0 && !dataDirRes.isCustomDataDir) {
    targets = detectDefaultMcpTargets(canonicalPath);
  }

  const asJson = subArgs.includes("--json");
  const apply = subArgs.includes("--apply");
  const pruneExtra = subArgs.includes("--prune");
  const traceBus = new TraceBus({
    filePath: join(dataDirRes.dataDirectory, "logs", "trace.jsonl"),
  });

  if (subcommand === "drift") {
    const report = checkMcpDrift({ canonicalPath, targets, traceBus });
    const targetsChecked = report.targets.length;
    const note =
      targetsChecked === 0
        ? dataDirRes.isCustomDataDir
          ? "No targets configured under custom --data-dir; pass --target <id>=<path> to check external targets."
          : "No external MCP targets detected."
        : undefined;
    if (asJson) {
      console.log(
        JSON.stringify(
          { ...report, targetsChecked, ...(note ? { note } : {}) },
          null,
          2,
        ),
      );
    } else if (targetsChecked === 0) {
      console.log(
        `mcp drift: NO_TARGETS (targetsChecked=0, canonical=${report.canonicalCount})`,
      );
      if (note) {
        console.log(`  ${note}`);
      }
    } else {
      console.log(
        `mcp drift: ${report.allInSync ? "IN_SYNC" : "DRIFT"} (targetsChecked=${targetsChecked}, canonical=${report.canonicalCount})`,
      );
      for (const target of report.targets) {
        console.log(
          `  - ${target.id} (${target.filePath}): ${target.inSync ? "in_sync" : "drift"}`,
        );
      }
    }
    if (!report.allInSync) {
      process.exitCode = 1;
    }
    return;
  }

  const results = syncMcpTargets({
    canonicalPath,
    targets,
    dryRun: !apply,
    pruneExtra,
    traceBus,
  });
  const syncNote =
    targets.length === 0 && dataDirRes.isCustomDataDir
      ? "No targets configured under custom --data-dir; pass --target <id>=<path> to sync external targets."
      : undefined;
  if (asJson) {
    console.log(
      JSON.stringify(
        {
          dryRun: !apply,
          targetsChecked: targets.length,
          results,
          ...(syncNote ? { note: syncNote } : {}),
        },
        null,
        2,
      ),
    );
  } else if (results.length === 0) {
    console.log(syncNote ?? "No external MCP targets detected.");
  } else {
    for (const result of results) {
      console.log(
        `  [${result.applied ? "APPLIED" : "DRY-RUN"}] ${result.id}: +${result.added.length} ~${result.updated.length} -${result.pruned.length}`,
      );
    }
  }
}

export async function runTraceCommand(args: string[]): Promise<void> {
  if (hasHelpFlag(args)) {
    printSubcommandHelp("trace");
    return;
  }
  const dataDirRes = resolveDataDirFromArgs(args);
  if (!dataDirRes.ok) {
    console.error(dataDirRes.error);
    process.exitCode = 2;
    return;
  }
  const fileFlag = readCheckedFlag(args, "--file");
  if (!fileFlag.ok) {
    console.error(fileFlag.error);
    process.exitCode = 2;
    return;
  }
  const filePath = resolve(
    fileFlag.value ?? join(dataDirRes.dataDirectory, "logs", "trace.jsonl"),
  );
  const kind = readFlagValue(args, "--kind") as TraceKind | undefined;
  const threadId = readFlagValue(args, "--thread");

  const limitIndex = args.indexOf("--limit");
  let limit = 50;
  if (limitIndex >= 0) {
    const rawLimit = args[limitIndex + 1];
    const trimmed = rawLimit?.trim() ?? "";
    const parsedLimit = Number(trimmed);
    if (
      rawLimit === undefined ||
      !/^\d+$/.test(trimmed) ||
      !Number.isSafeInteger(parsedLimit) ||
      parsedLimit <= 0
    ) {
      console.error(
        `Invalid --limit '${rawLimit ?? ""}'. Expected a positive integer.`,
      );
      process.exitCode = 2;
      return;
    }
    limit = parsedLimit;
  }

  const asJson = args.includes("--json");
  const traces = TraceBus.readFromFile(filePath, { kind, threadId, limit });
  if (asJson) {
    console.log(JSON.stringify({ filePath, count: traces.length, traces }, null, 2));
  } else if (traces.length === 0) {
    console.log(`No trace events found in ${filePath}.`);
  } else {
    for (const entry of traces) {
      const timing = entry.durationMs !== undefined ? ` ${entry.durationMs}ms` : "";
      const rulePart = entry.rule ? ` rule=${entry.rule}` : "";
      const outcomePart = entry.outcome ? ` -> ${entry.outcome}` : "";
      const errorPart = entry.error ? ` err=${entry.error}` : "";
      const detailPart = entry.detail ? ` ${entry.detail}` : "";
      console.log(
        `${entry.timestamp.slice(0, 19)} [${entry.kind}]${detailPart}${outcomePart}${rulePart}${timing}${errorPart}`,
      );
    }
  }
}

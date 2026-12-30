import { existsSync } from "node:fs";
import { forkThreadWithBridge, SqliteSessionStore } from "@batten/core";
import {
  extractPositionalArgs,
  hasHelpFlag,
  readFlagValue,
  resolveDatabaseFromArgs,
  resolveDataDirFromArgs,
} from "../cli/flags";
import { printSubcommandHelp, SUBCOMMAND_HELP } from "../cli/help";

export async function runThreadsCommand(args: string[]): Promise<void> {
  if (hasHelpFlag(args)) {
    printSubcommandHelp("threads");
    return;
  }
  const asJson = args.includes("--json");
  const dataDirRes = resolveDataDirFromArgs(args);
  if (!dataDirRes.ok) {
    console.error(asJson ? JSON.stringify({ error: dataDirRes.error }) : dataDirRes.error);
    process.exitCode = 2;
    return;
  }
  const dbRes = resolveDatabaseFromArgs(args, dataDirRes.dataDirectory);
  if (!dbRes.ok) {
    console.error(asJson ? JSON.stringify({ error: dbRes.error }) : dbRes.error);
    process.exitCode = 2;
    return;
  }

  if (!existsSync(dbRes.databasePath)) {
    if (dbRes.explicitDb || dataDirRes.explicit) {
      const errorMessage = `Database file not found: ${dbRes.databasePath}`;
      console.error(asJson ? JSON.stringify({ error: errorMessage }) : errorMessage);
      process.exitCode = 1;
      return;
    }
    if (asJson) {
      console.log(
        JSON.stringify(
          { databasePath: dbRes.databasePath, count: 0, threads: [] },
          null,
          2,
        ),
      );
    } else {
      console.log("No saved threads.");
    }
    return;
  }

  const store = new SqliteSessionStore(dbRes.databasePath);
  try {
    const threads = store.listThreads();
    if (asJson) {
      console.log(
        JSON.stringify(
          { databasePath: dbRes.databasePath, count: threads.length, threads },
          null,
          2,
        ),
      );
    } else if (threads.length === 0) {
      console.log("No saved threads.");
    } else {
      for (const thread of threads) {
        console.log(
          `${thread.id}  ${thread.updatedAt.slice(0, 19)}  ${thread.title}`,
        );
      }
    }
  } finally {
    store.close();
  }
}

export async function runExportCommand(args: string[]): Promise<void> {
  if (hasHelpFlag(args)) {
    printSubcommandHelp("export");
    return;
  }
  const parsedArgs = extractPositionalArgs(
    args,
    new Set(["--format", "--db", "--data-dir", "--branch"]),
    new Set(["--help", "-h"]),
  );
  if (!parsedArgs.ok) {
    console.error(parsedArgs.error);
    console.error(SUBCOMMAND_HELP["export"]);
    process.exitCode = 2;
    return;
  }
  const threadId = parsedArgs.positionals[0];
  if (!threadId || threadId.startsWith("-") || parsedArgs.positionals.length > 1) {
    console.error(
      parsedArgs.positionals.length > 1
        ? `Unexpected positional arguments: ${parsedArgs.positionals.slice(1).join(" ")}`
        : "Missing <thread-id>.",
    );
    console.error(SUBCOMMAND_HELP["export"]);
    process.exitCode = 2;
    return;
  }

  const format = (readFlagValue(args, "--format") ?? "jsonl").toLowerCase();
  if (format !== "md" && format !== "markdown" && format !== "jsonl") {
    console.error(`Unsupported export format: ${format}. Use jsonl or md.`);
    process.exitCode = 2;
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
  if (!existsSync(dbRes.databasePath)) {
    console.error(`Database file not found: ${dbRes.databasePath}`);
    process.exitCode = 1;
    return;
  }
  const branchId = readFlagValue(args, "--branch");

  const store = new SqliteSessionStore(dbRes.databasePath);
  try {
    const thread = store.getThread(threadId);
    if (!thread) {
      console.error(`Thread '${threadId}' not found.`);
      process.exitCode = 1;
      return;
    }
    if (format === "md" || format === "markdown") {
      console.log(store.exportMarkdown(threadId, branchId));
    } else {
      console.log(store.exportJsonl(threadId, branchId));
    }
  } finally {
    store.close();
  }
}

export async function runForkCommand(args: string[]): Promise<void> {
  if (hasHelpFlag(args)) {
    printSubcommandHelp("fork");
    return;
  }
  const parsedArgs = extractPositionalArgs(
    args,
    new Set([
      "--to-profile",
      "--from-node",
      "--label",
      "--goal",
      "--db",
      "--data-dir",
    ]),
    new Set(["--json", "--help", "-h"]),
  );
  if (!parsedArgs.ok) {
    console.error(parsedArgs.error);
    console.error(SUBCOMMAND_HELP["fork"]);
    process.exitCode = 2;
    return;
  }
  const threadId = parsedArgs.positionals[0];
  const targetProfileId = readFlagValue(args, "--to-profile");
  if (!threadId || !targetProfileId) {
    console.error(SUBCOMMAND_HELP["fork"]);
    process.exitCode = 2;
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
  if (!existsSync(dbRes.databasePath)) {
    console.error(`Database file not found: ${dbRes.databasePath}`);
    process.exitCode = 1;
    return;
  }
  const explicitFromNodeId = readFlagValue(args, "--from-node");
  const explicitLabel = readFlagValue(args, "--label");
  const explicitGoal = readFlagValue(args, "--goal");
  const asJson = args.includes("--json");

  const store = new SqliteSessionStore(dbRes.databasePath);
  try {
    const thread = store.getThread(threadId);
    if (!thread) {
      console.error(`Thread '${threadId}' not found.`);
      process.exitCode = 1;
      return;
    }
    const nodes = store.getBranchNodes(threadId, thread.activeBranchId);
    const sourceNode = explicitFromNodeId
      ? nodes.find((node) => node.id === explicitFromNodeId)
      : nodes[nodes.length - 1];
    if (!sourceNode) {
      console.error(`No source node found on thread '${threadId}'.`);
      process.exitCode = 1;
      return;
    }
    const result = forkThreadWithBridge({
      store,
      threadId,
      fromNodeId: sourceNode.id,
      label: explicitLabel ?? `fork-${targetProfileId}`,
      sourceBranchId: thread.activeBranchId,
      sourceProfileId: sourceNode.profileId ?? "unknown",
      targetProfileId,
      workingDirectory: thread.workingDirectory,
      goal: explicitGoal,
      switchToNewBranch: true,
    });
    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Forked ${threadId} -> branch=${result.branch.id} checkpoint=${result.checkpointNode.id} (${result.bridgePacket.changedFiles.length} changed files)`,
      );
    }
  } finally {
    store.checkpoint();
    store.close();
  }
}

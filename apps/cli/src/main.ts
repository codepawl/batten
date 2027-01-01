#!/usr/bin/env bun
import { printHelp } from "./cli/help";
import { runAuditCommand } from "./commands/audit";
import {
  runBenchCommand,
  runCriticCommand,
  runDoctorCommand,
  runVerifyCommand,
} from "./commands/checks";
import { runDaemonCommand, runUpCommand } from "./commands/daemon";
import { runMcpCommand, runTraceCommand } from "./commands/mcp-trace";
import { runPromptCommand } from "./commands/run";
import { runSessionCommand } from "./commands/session";
import {
  runExportCommand,
  runForkCommand,
  runThreadsCommand,
} from "./commands/threads";

const COMMANDS: Record<string, (args: string[]) => Promise<void>> = {
  doctor: runDoctorCommand,
  up: runUpCommand,
  daemon: runDaemonCommand,
  run: runPromptCommand,
  threads: runThreadsCommand,
  session: runSessionCommand,
  export: runExportCommand,
  fork: runForkCommand,
  verify: runVerifyCommand,
  bench: runBenchCommand,
  critic: runCriticCommand,
  audit: runAuditCommand,
  mcp: runMcpCommand,
  trace: runTraceCommand,
};

export async function runCli(
  args: string[] = process.argv.slice(2),
): Promise<void> {
  const command = args[0];

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  const handler = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!handler) {
    console.error(`Unknown command: ${args.join(" ")}`);
    printHelp();
    process.exitCode = 2;
    return;
  }

  await handler(args.slice(1));
}

if (import.meta.main) {
  await runCli();
}

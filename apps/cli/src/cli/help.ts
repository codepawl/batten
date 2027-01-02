export const SUBCOMMAND_HELP: Record<string, string> = {
  doctor: `Usage: batten doctor [--data-dir <dir>] [--db <path>] [--json]

Inspect local Bun, Git, guard binary, provider profiles, database, and CLI tools.`,
  up: `Usage: batten up [--port 4710] [--bind 127.0.0.1] [--lan] [--data-dir ~/.batten] [--static-dir <dir>] [--no-open]

Start the authenticated batten daemon and web UI.`,
  daemon: `Usage: batten daemon start [--port 4710] [--bind 127.0.0.1] [--data-dir ~/.batten]

Start the headless batten HTTP/WebSocket daemon.`,
  "daemon start": `Usage: batten daemon start [--port 4710] [--bind 127.0.0.1] [--data-dir ~/.batten]

Start the headless batten HTTP/WebSocket daemon.`,
  run: `Usage: batten run --profile <id> [--cwd <dir>] [--model <id>] [--effort <low|medium|high|xhigh|max|ultra|persistent>] [--mode <auto|plan|ask|accept-edits>] [--system-append <text>] [--add-dir <path>] [--timeout <seconds>] [--data-dir <dir>] [--db <path>] [--no-save] [--thinking] [--events] [--non-interactive] "<prompt>"

Run a single prompt turn against a configured provider profile.`,
  threads: `Usage: batten threads [--data-dir <dir>] [--db <path>] [--json]

List saved conversation threads from the session SQLite database.`,
  export: `Usage: batten export <thread-id> [--format jsonl|md] [--data-dir <dir>] [--db <path>] [--branch <branch-id>]

Export a saved thread branch as JSONL or Markdown.`,
  fork: `Usage: batten fork <thread-id> --to-profile <id> [--from-node <id>] [--label <name>] [--goal <text>] [--data-dir <dir>] [--db <path>] [--json]

Fork a thread branch onto a different provider profile with a ContextBridge checkpoint.`,
  verify: `Usage: batten verify [--cwd <dir>] [--data-dir <dir>] [--json]

Run repository verification checks configured in .batten/verify.toml.`,
  critic: `Usage: batten critic [--cwd <dir>] [--profile <id>] [--model <id>] [--effort <level>] [--goal <text>] [--data-dir <dir>] [--json]

Run a cross-vendor AI review over uncommitted workspace changes.`,
  audit: `Usage: batten audit <run|graph|list|show|select|skip|fix> [...]

Whole-repo audit ledger and batch remediation:
  batten audit run [--cwd <dir>] [--profile <id>] [--model <id>] [--lenses <bugs,missing_features,security,perf_bloat>] [--hotspot-loc <n>] [--min-shard-files <n>] [--max-shard-files <n>] [--max-shard-loc <n>] [--static-only] [--architect] [--wait] [--fail-on <P0|P1|P2|P3>] [--standalone] [--data-dir <dir>] [--db <path>] [--json]
  batten audit graph [--cwd <dir>] [--hotspot-loc <n>] [--data-dir <dir>] [--json]
  batten audit list [--cwd <dir>] [--limit <n>] [--data-dir <dir>] [--db <path>] [--json]
  batten audit show <runId> [--status <s>] [--priority <p>] [--lens <l>] [--data-dir <dir>] [--db <path>] [--json]
  batten audit select <runId> <findingId...> [--data-dir <dir>] [--db <path>] [--json]
  batten audit skip <runId> <findingId...> [--data-dir <dir>] [--db <path>] [--json]
  batten audit fix <runId> [--findings <id1,id2>] [--thread <threadId>] [--preset guided|balanced|pro] [--waves] [--wait] [--data-dir <dir>] [--json]`,
  "audit run": `Usage: batten audit run [--cwd <dir>] [--profile <id>] [--model <id>] [--lenses <bugs,missing_features,security,perf_bloat>] [--hotspot-loc <n>] [--min-shard-files <n>] [--max-shard-files <n>] [--max-shard-loc <n>] [--static-only] [--architect] [--wait] [--fail-on <P0|P1|P2|P3>] [--standalone] [--data-dir <dir>] [--db <path>] [--json]

Run a whole-repo audit via the running daemon or --standalone in-process (add --architect for a cross-shard strategy pass).`,
  "audit graph": `Usage: batten audit graph [--cwd <dir>] [--hotspot-loc <n>] [--data-dir <dir>] [--json]

Build the deterministic static repo graph (orphan files, unused exports, unused deps, and route/setting wiring gaps).`,
  "audit list": `Usage: batten audit list [--cwd <dir>] [--limit <n>] [--data-dir <dir>] [--db <path>] [--json]

List persisted audit runs from the daemon or local SQLite database.`,
  "audit show": `Usage: batten audit show <runId> [--status <s>] [--priority <p>] [--lens <l>] [--data-dir <dir>] [--db <path>] [--json]

Inspect an audit run and its verified findings.`,
  "audit select": `Usage: batten audit select <runId> <findingId...> [--data-dir <dir>] [--db <path>] [--json]

Mark findings as selected (open) for remediation.`,
  "audit skip": `Usage: batten audit skip <runId> <findingId...> [--data-dir <dir>] [--db <path>] [--json]

Mark findings as skipped in the audit ledger.`,
  "audit fix": `Usage: batten audit fix <runId> [--findings <id1,id2>] [--thread <threadId>] [--preset guided|balanced|pro] [--waves] [--wait] [--data-dir <dir>] [--json]

Dispatch selected findings to Swarm remediation (or --waves for Layer 4 wave remediation) via the running daemon.`,
  mcp: `Usage: batten mcp <drift|sync> [--data-dir <dir>] [--canonical <path>] [--target <id>=<path>] [--apply] [--prune] [--json]

Check MCP configuration drift or sync canonical MCP servers to target clients.`,
  "mcp drift": `Usage: batten mcp drift [--data-dir <dir>] [--canonical <path>] [--target <id>=<path>] [--json]

Compare canonical <data-dir>/mcp.json against target MCP configs.`,
  "mcp sync": `Usage: batten mcp sync [--data-dir <dir>] [--canonical <path>] [--target <id>=<path>] [--apply] [--prune] [--json]

Preview or apply canonical <data-dir>/mcp.json entries to target MCP configs.`,
  trace: `Usage: batten trace [--kind <kind>] [--thread <id>] [--limit <n>] [--data-dir <dir>] [--file <path>] [--json]

Read structured trace events from <data-dir>/logs/trace.jsonl.`,
  bench: `Usage: batten bench [--suite harness|critic|multiplier] [--layers <a,b>] [--out <path>] [--json] [--dry-run]

Run paired A/B harness evaluations with exact/chi-square McNemar statistics and export Markdown or JSON.`,
  session: `Usage: batten session <list|read|message|operate> [...]

Cross-session bridge for external CLI drivers and scripts:
  batten session list [--query <q>] [--project <p>] [--limit <n>] [--data-dir <dir>] [--json]
  batten session read <threadId> [--include messages|diffs|tasks|all] [--limit <n>] [--before <idx>] [--search <q>] [--branch <id>] [--data-dir <dir>] [--json]
  batten session message <threadId> <message> [--from <threadId>] [--mode send|interrupt|note] [--wait] [--notify] [--timeout <sec>] [--data-dir <dir>] [--json]
  batten session operate <threadId> <status|cancel|fork|sync_context|copy_tasks> [--from <threadId>] [--label <l>] [--direction pull|push] [--data-dir <dir>] [--json]`,
};

export function printSubcommandHelp(subcommand: string): void {
  const usage = SUBCOMMAND_HELP[subcommand];
  if (usage) {
    console.log(usage);
    return;
  }
  printHelp();
}

export function printHelp(): void {
  console.log(`batten CLI

Usage:
  batten doctor [--data-dir <dir>] [--db <path>] [--json]
  batten up [--port 4710] [--bind 127.0.0.1] [--lan] [--data-dir ~/.batten] [--static-dir <dir>] [--no-open]
  batten daemon start [--port 4710] [--bind 127.0.0.1] [--data-dir ~/.batten]
  batten run --profile <id> [--cwd <dir>] [--model <id>] [--effort <low|medium|high|xhigh|max|ultra|persistent>] [--mode <auto|plan|ask|accept-edits>] [--system-append <text>] [--add-dir <path>] [--timeout <seconds>] [--data-dir <dir>] [--db <path>] [--no-save] [--thinking] [--events] [--non-interactive] "<prompt>"
  batten threads [--data-dir <dir>] [--db <path>] [--json]
  batten session <list|read|message|operate> [...] [--data-dir <dir>] [--json]
  batten export <thread-id> [--format jsonl|md] [--data-dir <dir>] [--db <path>] [--branch <branch-id>]
  batten fork <thread-id> --to-profile <id> [--from-node <id>] [--label <name>] [--goal <text>] [--data-dir <dir>] [--db <path>] [--json]
  batten verify [--cwd <dir>] [--data-dir <dir>] [--json]
  batten bench [--suite harness|critic|multiplier] [--layers <a,b>] [--out <path>] [--json] [--dry-run]
  batten critic [--cwd <dir>] [--profile <id>] [--model <id>] [--effort <level>] [--goal <text>] [--data-dir <dir>] [--json]
  batten audit <run|graph|list|show|select|skip|fix> [...] [--data-dir <dir>] [--db <path>] [--json]
  batten mcp <drift|sync> [--data-dir <dir>] [--canonical <path>] [--target <id>=<path>] [--apply] [--prune] [--json]
  batten trace [--kind <kind>] [--thread <id>] [--limit <n>] [--data-dir <dir>] [--file <path>] [--json]
`);
}

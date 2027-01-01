# batten

Most coding agents read six files, forget the first four, miss half the bugs, and claim "done" before tests pass.

**batten** is a local agent harness that makes Claude, Codex, Gemini, API, and local models catch more bugs, remember long tasks, and waste fewer tokens.

Built by [CodePawl](https://codepawl.com).

## What batten fixes

### Audit the whole repo without missing half of it

Most agents scan a repo by grepping until their context fills up and quietly skipping the rest. batten maps the repo first with `batten-exec inventory` at zero token cost, then splits the code into bounded shards across four lenses: bugs, missing features, security, and bloat.

Every finding must cite a real file and line verified on disk. Duplicate reports are merged by root cause into one selectable table. Tick the items you want and dispatch parallel fixes in isolated Git worktrees.

### Proof before "done", instant undo when edits break

Saying "all tests pass" means nothing without real output. Every turn with tool activity records a `TurnReceipt` listing files read, files edited, and commands run with real exit codes.

`VerifyGate` runs typechecks, lint, and tests, blocks unauthorized edits to protected test files, and rolls back regressions. A second model from another provider reviews the raw diff blindly before you ship. Atomic `/undo` reverts files and chat turns together without touching your real Git index or stash.

### Stop re-explaining on long tasks or model switches

Long debugging sessions break when plans and bug lists scroll out of chat history. batten stores the audit ledger, task checklist, receipts, and project notes in a local SQLite database and files outside the chat thread.

Switch mid-thread between Claude, Codex, Gemini, API keys, or local models without starting over. batten hands off a compact context checkpoint and the live Git diff automatically.

### Use the models you already pay for, and burn fewer tokens

Run your existing Claude Code, Codex, Gemini, OpenAI or Anthropic API keys, Ollama, and `llama.cpp` models in one desktop app and CLI.

Line-hash edit anchors and automatic LSP type diagnostics help cheaper or local models edit cleanly on the first try. Smart routing keeps routine steps on fast models and consults a stronger model only when stuck. Active-window read deduplication, distilled tool-output masking, disk-spilled image blobs, and frozen session prefixes cut wasted tokens and keep prompt caches warm.

## Try a whole-repo audit

1. Install dependencies, link the CLI, and check your local setup.

```bash
bun install
bun link --cwd apps/cli
batten doctor
```

2. Run a sharded whole-repo audit and wait for the verified finding ledger.

```bash
batten audit run --cwd . --wait
batten audit list
```

3. Fix selected findings in disjoint waves with verification gates enabled.

```bash
batten audit fix <run-id> --waves --wait
```

Run `batten up` to open the desktop web workbench and use the selectable Audit tab instead of the CLI.

## Also built in

- **OS sandbox and safety guard**: `batten-exec` isolates commands with Win32 Job Objects, macOS Seatbelt, or Linux `bwrap`, blocks destructive patterns, and scans for secret leaks before edits or pushes.
- **Three UI levels**: Switch between `Guided`, `Builder`, and `Pro` layouts and wording without hiding saved data or locking features.
- **Workbench tools**: Split and unified diffs with per-hunk revert and inline comments, ConPTY/POSIX PTY `@xterm/xterm` terminal drawer, zero-key web search routing, MCP config sync, hot-reload `.ts` extensions, `/loop` background schedules, loopback Chrome `browser_check`, and optional LAN or Tailscale pairing with QR codes.
- **Optional inspectable memory**: Memory Graph, Simulate preview, AutoDream consolidation with one-click undo, a 17-tool rule importer, and secret-scrubbed `.batten` memory packs.

## Quick Start

### Desktop installer (tagged releases)

Download the Windows x64 installer or macOS ARM64 DMG from [GitHub Releases](https://github.com/codepawl/batten/releases) (built automatically via [`.github/workflows/release.yml`](.github/workflows/release.yml) with SHA-256 checksums and bundled `batten-exec` + `batten-cli`).

### Run from source

```bash
bun install
bun test
bun run typecheck
bun run web:build
bun run desktop:build
bun run desktop:dev
```

## Benchmark (`batten bench`)

Measured directly with the deterministic local multiplier suite (`bun run apps/cli/src/main.ts bench --suite multiplier`, `2027-01-01`):

| Layer | Baseline Pass | Treatment Pass | Delta | b / c | p-value (method) | Verdict | Input Tokens (total) |
| --- | ---: | ---: | ---: | :---: | --- | --- | ---: |
| `auditCoverage` | 0.0% | 100.0% | +100.0pp | 10/0 | 0.0020 (`exact_binomial`) | `significant_gain` | 7,180 -> 580 (-91.9%) |
| `readDedup` | 0.0% | 100.0% | +100.0pp | 10/0 | 0.0020 (`exact_binomial`) | `significant_gain` | 30,560 -> 970 (-96.8%) |
| `blobSpill` | 0.0% | 100.0% | +100.0pp | 8/0 | 0.0078 (`exact_binomial`) | `significant_gain` | 208,075 -> 272 (-99.9%) |
| `siblingCheck` | 0.0% | 100.0% | +100.0pp | 8/0 | 0.0078 (`exact_binomial`) | `significant_gain` | 4,000 -> 240 (-94.0%) |

> **Scope note**: `batten bench --suite multiplier` runs deterministic local mechanism checks over production `@batten/core`, `@batten/adapters`, and `@batten/daemon` helpers (full-output static parsing + disk evidence rejection, distilled outline masking + active-window read dedup, embedded base64 image spilling, and changed exported symbol detection). Run `bun run apps/cli/src/main.ts bench --suite harness` for the earlier `learning`/`compaction`/`focusProfile` checks. End-to-end multi-model benchmarks (`benchmarks/critic-eval/v2`) live under `benchmarks/`.

## Under the Hood

Under the hood, batten unifies four runtime drivers (`acp`, `codex-rpc`, `stream-cli`, `native-llm`) under one Zod protocol, a SQLite WAL session DAG, and the Rust `batten-exec` guard, search, and sandbox binary.

- `packages/protocol`: Zod schemas and TypeScript contracts.
- `packages/core`: `SqliteSessionStore`, `FrozenMemoryStore`, `LearningEngine`, `learning-health`, `memory-importer`, `memory-pack`, `SkillManager`, `LspHub`, `AutoApprovalEngine`, `WorkspaceManager`, `SchedulerEngine`, `BackgroundTaskRegistry`, `TurnReceiptCollector`, `verified-goal`, `runCrossVendorSwarm`, `audit` (inventory, shards, synthesizer, remediation), `web-tools`, and `TraceBus`.
- `packages/adapters`: `DriverRegistry`, `AcpDriver`, `CodexRpcDriver`, `StreamCliDriver`, `NativeLlmDriver`, and `McpRuntimeManager`.
- `packages/daemon`: Authenticated Bun HTTP/WS daemon, `GuardClient`, turn orchestration, audit routes, memory/import/pack routes, and static SPA serving.
- `native/batten-exec`: Rust binary for Job Object containment, OS sandboxing, parallel `glob`/`grep`/`inventory`, and persistent NDJSON `guard-server`.
- `apps/cli`: `batten` CLI (`up`, `doctor`, `daemon`, `run`, `fork`, `verify`, `critic`, `audit`, `bench`, `session`, `mcp`, `trace`, `export`).
- `apps/web`: SolidJS, Vite, and Tailwind v4 UI (code-split boot chunk ~412 KB).
- `apps/desktop`: Single-renderer Electron shell with tray flush, V8 compile cache, `powerSaveBlocker`, and cross-OS packaging.

<!-- CODEPAWL-SPONSORS:START -->
## Sponsors

CodePawl open-source tools and datasets stay free under permissive licenses. Sponsors fund GPU compute, hardware testing, and engineering time across GitHub, Hugging Face, and web.

<p align="center">
  <a href="https://codepawl.com/sponsorship-deck.pdf">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/codepawl/.github/main/sponsors/ecosystem-sponsors-dark.svg">
      <img alt="CodePawl Ecosystem Sponsors" src="https://raw.githubusercontent.com/codepawl/.github/main/sponsors/ecosystem-sponsors.svg" width="840">
    </picture>
  </a>
</p>

Company sponsorships start at $100/month across all active CodePawl repos and 30 Hugging Face datasets. [View the sponsorship deck (PDF)](https://codepawl.com/sponsorship-deck.pdf) or [sponsor on GitHub](https://github.com/sponsors/codepawl).
<!-- CODEPAWL-SPONSORS:END -->

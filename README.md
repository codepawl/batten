# batten

Stop re-teaching your coding agents. **batten** gives every model and CLI runtime (`acp`, `codex-rpc`, `stream-cli`, `native-llm`) one inspectable, verified memory graph you can simulate, audit for conflicts, roll back, and carry across providers.

Built by [CodePawl](https://codepawl.com).

## Why batten

Most agent memory tools act like a black box: rules go in silently, rot over time, bust prompt caching mid-session, or vanish the moment you switch models.

- **One shared brain across every driver**: Frozen `MEMORY.md` and `USER.md` snapshots travel across `native-llm`, `acp`, `codex-rpc`, and `stream-cli` without double-injection or mid-session cache busting.
- **Verified before remembered**: Web-sourced content is blocked from persistent memory. Verified fixes require confirmation before promotion, and every assistant turn records a tamper-proof `TurnReceipt` (`filesRead`, `filesEdited`, `commandsRun` with exit codes, verify status, and recalled memory rules).
- **Live memory feedback right in chat**: Each turn receipt shows which rules were injected and how many new lessons were captured, with 1-click **Helpful**, **Wrong**, **Forget**, and **Open in Graph** controls.
- **Visual Memory Graph + Simulate**: Pan/zoom the context pipeline (`MEMORY.md`, `USER.md`, `Active Lessons`, `Pending`, `AutoDream`, `Skills`, `Extensions`, `Next Turn`), click any node to inspect/edit in a docked sidepanel, and run **Simulate** on a sample prompt before sending it.
- **Anti-memory-rot suite**: Detects missing repo paths/scripts, stale rules (> 30 days unused), harmful feedback ratios, and opposing directives across active rules and `MEMORY.md`. AutoDream produces a before/after diff with 1-click **Undo Dream Batch**.
- **Ecosystem Brain Importer & Portable Packs**: Scan and import rules from 17+ tools (Claude Code, Codex CLI, Cursor, Gemini, Copilot, Windsurf, Cline, Roo Code, OpenCode, Aider, Continue, Zed, Junie, Amazon Q, Kiro, Hermes, and `AGENTS.md`) plus detected repo stack scripts, with secret/injection gating and SHA-256 deduplication. Export/import secret-scrubbed `.batten` memory packs (`batten-memory-pack/v1`).

## Core Workbench

| Area | What ships |
| --- | --- |
| **Multi-driver runtime** | `acp`, `codex-rpc`, `stream-cli`, and `native-llm` (API + Ollama/llama.cpp/`swage`) with automatic `ContextBridge` handoffs mid-thread. |
| **Verified `/goal` & `/swarm`** | Bounded `/goal` loops with `VerifyGate`, test-tampering detection, skeptic review, and snapshot rollbacks; parallel isolated Git worktree `/swarm` across distinct providers. |
| **Whole-repo `/audit` & Batch Remediation** | `batten-exec inventory` zero-token repo snapshot, full-output static check parsing, driver-agnostic sharded read-only map-reduce audit across 4 lenses (`bugs`, `missing_features`, `security`, `perf_bloat`) with disk `file:line` validation, persistent SQLite Finding Ledger + root-cause Synthesizer, selectable Audit tab UI & `batten audit` CLI, Swarm handoff, and disjoint-`ownedPaths` wave remediation. |
| **Atomic `/undo` & `/redo`** | Git-tree snapshots via temporary `GIT_INDEX_FILE` roll back files and timeline turns together without touching your real index or stash. |
| **Rust guard & sandbox (`batten-exec`)** | Persistent stdio `guard-server` for parallel `.gitignore`-aware `glob`/`grep`, Win32 Job Object containment, and `--sandbox off|read-only|workspace-write|network-off`. |
| **3-tier UX (`Guided`, `Builder`, `Pro`)** | One unified engine adapts wording, defaults, and progressive disclosure across chat, composer, sidebar, and settings without locking out features. |
| **Workbench ergonomics** | Auto-LSP (`LspHub`), smart split/unified diffs with per-hunk revert and inline comments, ConPTY/POSIX PTY `@xterm/xterm` terminal drawer, zero-key web search routing, MCP CRUD, hot-reload `.ts` extensions, loopback CDP `browser_check`, and opt-in LAN/Tailscale QR pairing. |

## Benchmark (`batten bench`)

Measured directly with the deterministic local ablation suite (`bun run apps/cli/src/main.ts bench --layers learning,compaction,focusProfile`, `2026-12-30`):

| Layer | Baseline Pass | Treatment Pass | Delta | b / c | p-value (method) | Verdict | Input Tokens |
| --- | ---: | ---: | ---: | :---: | --- | --- | ---: |
| `learning` | 0.0% | 100.0% | +100.0pp | 12/0 | 0.0005 (`exact_binomial`) | `significant_gain` | 0 -> 399 |
| `compaction` | 100.0% | 100.0% | +0.0pp | 0/0 | 1.0000 (`none`) | `no_significant_difference` | 9,440 -> 1,920 (-79.7%) |
| `focusProfile` | 0.0% | 100.0% | +100.0pp | 1/0 | 1.0000 (`exact_binomial`) | `no_significant_difference` | 5,306 -> 357 (-93.3%) |

> **Scope note**: `batten bench` above tests deterministic local harness mechanisms (FTS5 recall of verified lessons, context compaction retention ratio, and read-only focus tool schema reduction). Run `bun run apps/cli/src/main.ts bench --help` for options. End-to-end multi-model benchmarks (`benchmarks/critic-eval/v2`) are documented separately under `benchmarks/`.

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

CLI mode:

```bash
bun link --cwd apps/cli
batten doctor
batten up
```

## Workspace Layout

- `packages/protocol`: Zod schemas and TypeScript contracts.
- `packages/core`: `SqliteSessionStore`, `FrozenMemoryStore`, `LearningEngine`, `learning-health`, `memory-importer`, `memory-pack`, `SkillManager`, `LspHub`, `AutoApprovalEngine`, `WorkspaceManager`, `SchedulerEngine`, `BackgroundTaskRegistry`, `TurnReceiptCollector`, `verified-goal`, `runCrossVendorSwarm`, `audit` (inventory/shards/synthesizer/remediation), `web-tools`, and `TraceBus`.
- `packages/adapters`: `DriverRegistry`, `AcpDriver`, `CodexRpcDriver`, `StreamCliDriver`, `NativeLlmDriver`, and `McpRuntimeManager`.
- `packages/daemon`: Authenticated Bun HTTP/WS daemon, `GuardClient`, turn orchestration, memory/import/pack routes, and static SPA serving.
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

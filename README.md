# batten

Local-first AI agent harness built by [CodePawl](https://codepawl.com). Connects existing agent runtimes (`acp`, `codex-rpc`, `stream-cli`, `native-llm`) under one open protocol, SQLite WAL session DAG, persistent Rust guard/job server, authenticated local daemon, SolidJS web UI, and Electron desktop shell.

## Key capabilities

- **Multi-driver runtime**: Run `acp`, `codex-rpc`, `stream-cli`, and `native-llm` providers (OpenAI, Anthropic, Google, Open Math OS, Ollama, llama.cpp, `swage`) under one unified thread protocol with automatic `ContextBridge` handoffs when switching models mid-thread.
- **Verified `/goal` loop and Turn Receipts**: Execute bounded `/goal` loops (up to 3 rounds, optional `--fork` 2-branch replay) with `verify-gate`, test-tampering detection, skeptic review, and real snapshot rollbacks. Every assistant turn records a tamper-proof `TurnReceipt` straight from real tool and guard events (`filesRead`, `filesEdited`, `commandsRun` with exit codes, verify status).
- **3-tier experience profiles (`Guided`, `Builder`, `Pro`)**: One unified engine adapts wording, defaults, and progressive UI disclosure across a 3-step Getting Started wizard, `NewThreadView`, `PromptComposer`, `SettingsView`, `Sidebar`, and `ChatCanvas` without locking out features or removing saved data.
- **Native tool loop and Auto-LSP (`LspHub`)**: Parallel read-only tool calls, background `bash` (`bash_output`, `bash_kill`) with `>30 KiB` stdout spill, automatic `LspHub` discovery (`typescript-language-server`, `basedpyright`/`pyright`, `rust-analyzer`, `gopls`), 4 LSP tools (`lsp_definition`, `lsp_diagnostics`, `lsp_references`, `lsp_symbols`), instant post-edit diagnostics with CLI fallback, and native `ask_user` routed directly to `AskingPanel`.
- **Parallel Rust search and OS workspace sandbox (`batten-exec`)**: Multi-threaded `.gitignore`-aware `glob` and `grep` inside the persistent stdio `guard-server` (zero per-call spawn overhead, transparent TS fallback), plus `--sandbox off|read-only|workspace-write|network-off` (`macos-seatbelt`, `linux-bwrap`, `windows-restricted-job` with Win32 `JobObjectBasicUIRestrictions`).
- **Cross-Vendor Swarm (`/swarm`)**: Orchestrate a Planner, parallel isolated Git worktree Workers, `VerifyGate`, and an independent Cross-Vendor Verifier with hard merge gates across distinct providers, live `swarm_update` broadcasts, and the 3-tier `SwarmBoardCard` UI.
- **Background Runtime v2 and cross-session bridge**: Bimodal cron schedules, auto-expiring `/loop` checks (72h default TTL), utility model override, durable wakeups, goal pause/resume, drag-to-mention sessions with `list_sessions`/`read_session`/`message_session`/`operate_session`, and the `batten session` CLI bridge.
- **Git Ship and smart diff review**: Live diffs with automatic full-width 1-column rendering for pure new/deleted files in Split mode, auto-unified narrowing below 560px, common-indent dedent when wrapping, balanced hunk edge padding, hatched empty split cells, per-hunk revert, inline line comments attached to the composer, and commit/push/PR via `gh`.
- **Interactive PTY terminal and code blocks**: Native `Bun.spawn({ terminal })` ConPTY/POSIX PTY backend paired with a lazy-loaded theme-matched `@xterm/xterm` drawer, plus top-header `Run`/`Copy` actions on shell fences with Shiki grammars and semantic CLI syntax highlighting (`powershell`, `bat`, `yaml`, `sql`, `go`).
- **Compact Trace inspector**: Expandable turn trace list with `All`/`Slow`/`Issues` filters, status colors, log-scale duration bars, and labeled `Auto-judge` model summaries.
- **Atomic time-travel `/undo` and `/redo`**: Snapshot Git tree objects via a temporary `GIT_INDEX_FILE` before and after each turn (without touching your real index or stash). `/undo` rolls back files and timeline turns together and restores the prompt into the composer.
- **Context compaction**: Run `/compact` manually or let background pre-compaction build a checkpoint once context crosses 75%, keeping the most recent ~15k tokens verbatim.
- **Zero-key web search and MCP**: 3-engine free web router (Brave HTML, DuckDuckGo, Bing RSS) with cooldown failover, auto `/llms.txt` docs probes, structured fast-paths (`arXiv`, `PyPI`, `Stack Exchange`, MDN, npm, crates.io, GitHub code search via `gh`), optional Desktop `net.fetch`/SPA bridge, and canonical MCP CRUD with live reload.
- **Hooks and `hashline` editing**: Declarative `.batten/hooks.toml` (`pre_tool`, `post_edit`, `turn_end`, `goal_gate`) with one-time SHA-256 project trust, plus `hashline` edit anchors enabled automatically for local and small models (`editFormat: "auto"`).
- **Frozen memory, self-learning, extensions, and browser visual QA**: Capped `MEMORY.md`/`USER.md` snapshots (`FrozenMemoryStore`) with LRU `PromptCacheBoundaryRegistry` and Anthropic `cache_control` breakpoints, `LearningEngine` (`learning_entries`, `learning_entries_fts`, `learning_ledger` with ACE helpful/harmful feedback, `/goal` and `/swarm` hooks, and AutoDream consolidation every 10 turns), `SkillManager` (`skill_manage` tool with rollback ledger and SHA-256 human-edit protection), zero-LLM FTS5 `session_search`, `focus` read-only tool profile (`["glob", "grep", "read"]`), automatic playbook suggestions, `CLAUDE.md`/`.claude/skills` discovery, hot-reload `.batten/extensions/*.ts` tools, loopback CDP `browser_check`, Mobile PWA manifest, RFC 6598 Tailscale IPv4 auto-detection, and the `Settings > Memory & Learning` control panel.
- **Reproducible benchmarking (`batten bench`)**: Live A/B comparisons (`runLiveHarnessBench` for `learning`, `compaction`, and `focusProfile`) with paired McNemar significance testing, A/A CV stability check, markdown/JSON report export, and `--dry-run` preview mode.
- **Remote LAN / Tailscale pairing and interactive shell**: Opt-in `batten up --lan` with 2-minute single-use QR pairing codes, plus a resizable interactive terminal drawer over WebSocket.
- **Desktop ergonomics**: Custom frameless Electron shell with live zoom (`Ctrl+`/`Ctrl-`), panel resize-to-collapse, `Prevent sleep while turns run` (`powerSaveBlocker`), cached provider quotas, and inline 2-option Fork (`Current Folder` or `New Git Worktree`).

## Workspace layout

- `packages/protocol`: Zod schemas and TypeScript contracts (`DriverKind`, `RuntimeProfile`, `ThreadEvent`, `SessionNode`, `AppSettings`, `RuntimeDriver`).
- `packages/core`: `SqliteSessionStore` (`bun:sqlite` WAL, FTS5, zstd compression, `turn_checkpoints`), `AutoApprovalEngine`, `LspHub`, `FrozenMemoryStore`, `LearningEngine`, `SkillManager`, `PromptCacheBoundaryRegistry`, `ExtensionManager`, `runBrowserCheck`, `bench-stats`, `runLiveHarnessBench`, `runCrossVendorSwarm`, `WorkspaceManager` (worktrees, live diff, Git Ship, hunk revert, turn snapshots), `SchedulerEngine`, `BackgroundTaskRegistry`, `TurnReceiptCollector`, `verified-goal`, `context-compaction`, `ContextBridge`, `McpHub`, `VerifyGate`, `CrossVendorCritic`, `delete-inspector`, `secret-leak-gate`, `web-tools`, and `TraceBus`.
- `packages/adapters`: `DriverRegistry`, `AcpDriver`, `CodexRpcDriver`, `StreamCliDriver`, `NativeLlmDriver`, and `McpRuntimeManager`.
- `packages/daemon`: `Bun.serve` HTTP and WebSocket daemon with CSWSH Origin protection, signed HttpOnly session cookies, single-use WS tickets, `GuardClient` persistent stdio search and policy bridge, `/api/threads/:id/goal/*`, `/api/threads/:id/swarm/*`, `/api/threads/:id/git/*`, `/api/threads/:id/time-travel/*`, `/api/threads/:id/compact`, and static SPA serving.
- `native/batten-exec`: Rust binary for Win32 Job Object containment, OS sandbox flags (`sandbox-status`, `--sandbox`), parallel single-open `glob`/`grep`, and persistent stdio NDJSON `guard-server`.
- `apps/cli`: `batten up`, `doctor`, `daemon start`, `run`, `fork`, `verify`, `critic`, `bench`, `session`, `mcp`, `trace`, and `export`.
- `apps/web`: SolidJS, Vite, and Tailwind v4 frontend (`ChatCanvas`, `InspectorPane`, `DiffViewer`, `SwarmBoardCard`, `GoalAndTasksPanel`, `PromptComposer`, `AskingPanel`, `SettingsView`, `TerminalDrawer`).
- `apps/desktop`: Single-renderer Electron shell with tray memory flush, V8 compile cache, `powerSaveBlocker`, sandboxed preload, bundled standalone `batten-cli`, and `electron-builder` packaging for Windows x64 and macOS ARM64.
- `templates/`: Starter TOML provider definitions under `templates/providers/`.

## Quick commands

```bash
bun install
bun test
bun run typecheck
bun run web:build
bun run desktop:build
bun run desktop:dev
bun run desktop:pack:win
bun run desktop:pack:mac
bun run doctor
bun run apps/cli/src/main.ts up
```

To invoke `batten` directly from any directory, link the CLI package globally (ensure Bun's global bin directory, such as `~/.bun/bin`, is on your `PATH`):

```bash
bun link --cwd apps/cli
batten --help
```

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

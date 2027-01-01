# Changelog

All notable changes to `batten` are documented in this file.

## Unreleased

### Added
- **Wave 7 (Retention, Read Dedup, Blob Spill, Research Tools, LSP & CLI Dossier) + Hygiene Fixes**: Fixed empty snapshot dir leaks (`captureTurnSnapshot` checks Git repo before `mkdirSync` and removes empty dirs in `finally`; daemon passes `dataDirectory/tmp/snapshots`) and deduplicated `GET /api/mcp/drift` `mcp_sync` trace spam. Added distilled outline masking in `maskOldToolObservations`, active-window read dedup (`force: true` override, edit/bash invalidation), failure-signature oscillation breaker (nudge at 3, stop at 6), embedded `data:image/` base64 blob spilling to disk (`blob-spill.ts`), direct `maxToolOutputChars` capping, `repo_inventory` and `spawn_reader` read-only tools, `LspHub.getWorkspaceDiagnostics` (when `lsp_diagnostics` omits `path`), post-edit sibling reference hints for changed exported symbols, and cold-turn compact `inventory` dossiers for external CLIs (`acp`, `codex-rpc`, `stream-cli`).
- **Wave 8 (`batten bench --suite multiplier`)**: Added `runMultiplierBench` (`packages/core/src/bench-multiplier.ts`) measuring 4 real deterministic paired suites (`auditCoverage`, `readDedup`, `blobSpill`, `siblingCheck`) wired directly to production `@batten/core`, `@batten/adapters`, and `@batten/daemon` helpers with exact binomial McNemar stats.
- **Whole-repo `/audit` & Batch Remediation (Layers 1-4)**: Added `batten-exec inventory` (`native/batten-exec/src/inventory.rs` + TS fallback) for zero-token repo snapshots (tree, LOC, hotspots, symbols, TODO/FIXME), full-output stdout+stderr static check parsing before the 2,000-character tail clip (`packages/core/src/audit/static-checks.ts`), driver-agnostic sharded read-only map-reduce `/audit` across 4 lenses (`bugs`, `missing_features`, `security`, `perf_bloat`) with disk `file:line` validation across `acp`/`codex-rpc`/`stream-cli`/`native-llm`, SQLite `SCHEMA_VERSION = 2` persistence (`audit_runs`, `audit_findings`) with root-cause Synthesizer (`P0`-`P3`, `ownedPaths`), selectable `InspectorAuditTab` + `/audit` slash command, `batten audit <run|list|show|select|skip|fix>` CLI, `POST /api/audit/:runId/handoff-swarm`, and `POST /api/audit/:runId/remediate` for disjoint-`ownedPaths` wave remediation with `VerifyGate`, `CrossVendorCritic`, and final snapshot re-verification.
- **Memory, Self-Learning, `session_search` & `Focus` profile**: Added `LearningEngine` (`learning_entries`, `learning_entries_fts`, `learning_ledger` with ACE helpful/harmful counters, PMPA provenance gating, control-tag sanitization, and AutoDream consolidation every 10 completed turns), `SkillManager` (trust-gated `SKILL.md` create/patch/rollback ledger with SHA-256 human-edit protection), zero-LLM FTS5 `session_search` tool (`bm25` ranking, workspace/thread scoping, undo/redo FTS sync, secret scrubbing), `focus` stripped tool profile (`["glob", "grep", "read"]` for >60% schema reduction), fixed `FrozenMemoryStore` injection on `native-llm` turns by removing `systemPromptOverride`, registered stable reminder prefixes via `PromptCacheBoundaryRegistry`, and exposed authenticated routes (`GET /api/learning`, `POST /api/learning/dream`, `POST /api/learning/:id/promote`, `POST /api/learning/:id/archive`, `POST /api/learning/rollback/:ledgerId`, `GET /api/skills/ledger`, `POST /api/skills/:slug/rollback`).
- **Live `batten bench` ablation runner**: Added `runLiveHarnessBench` (real A/B comparisons with paired McNemar verdict and A/A CV stability check) and unlocked `batten bench` live execution by default (`--dry-run` keeps synthetic preview mode).
- **3-tier experience profiles (`Guided`, `Builder`, `Pro`)**: 3-step Getting Started setup wizard, one-click profile switching in Settings, progressive UI disclosure across composer/sidebar/settings/chat, and compact single-line `Always-allow approvals` labels.
- **Background Runtime v2**: Process-tree management, durable wakeups, goal pause/resume, bimodal cron schedules, auto-expiring `/loop` checks (72h default TTL), utility model override, and live control center UI.
- **Cross-session drag-to-mention and CLI bridge**: Drag sessions into the composer to reference them, cross-session `list_sessions`/`read_session`/`message_session`/`operate_session` tools, `daemon.info.json` discovery, and `batten session list|read|message|operate`.
- **Workspace OS sandbox and parallel Rust search (`batten-exec`)**: Added `sandbox-status` and `--sandbox off|read-only|workspace-write|network-off` (`macos-seatbelt`, `linux-bwrap`, `windows-restricted-job` applying Win32 `JobObjectBasicUIRestrictions` when sandbox is enabled), plus multi-threaded single-open `glob` and `grep` inside the persistent stdio `guard-server` with transparent TS fallback.
- **Auto-LSP (`LspHub`)**: Lazy-starts installed language servers (`typescript-language-server`, `basedpyright`/`pyright`, `rust-analyzer`, `gopls`) with UTF-8 byte-accurate JSON-RPC framing, monotonic diagnostic sequencing, 4 read-only `lsp_*` tools, automatic post-edit diagnostics, and `Settings > Environments` status reporting.
- **Cross-Vendor Swarm (`/swarm`)**: Parallel isolated Git worktree workers orchestrated by Planner -> Workers -> `VerifyGate` -> Cross-Vendor Verifier with hard merge gates, daemon `/api/threads/:id/swarm/*` routes, WS `swarm_update` broadcasts, and the 3-tier `SwarmBoardCard` UI.
- **Wave 4A (Frozen memory & cache boundaries)**: Added `FrozenMemoryStore` (`MEMORY.md` 2200 chars, `USER.md` 1375 chars, atomic writes, secret/injection guard, immutable session snapshot), `PromptCacheBoundaryRegistry` (LRU 32 entries / 4 MiB, Anthropic `cache_control: { type: "ephemeral" }`), `memory` tool, and `GET/PUT /api/memory`.
- **Wave 4B (`batten bench` & McNemar stats)**: Added `bench-stats.ts` (exact two-sided binomial McNemar for `<= 25` discordant pairs, continuity-corrected chi-square above 25) and the `batten bench` CLI subcommand (`--suite`, `--layers`, `--out`, `--json`, `--dry-run`).
- **Wave 4C (`CLAUDE.md`/`SKILL.md` & hot-reload TS extensions)**: Extended repo instruction discovery to `CLAUDE.md`/`.claude/CLAUDE.md` and `.claude/skills`, and added `ExtensionManager` (content-hashed hot-reload via `Bun.Transpiler` + `data:` module URLs, project-trust gated, wired into `tool_search`/`mcp_call` as `extension:<name>` and `GET /api/extensions`).
- **Wave 4D (CDP `browser_check`, PWA & Tailscale)**: Added zero-dep loopback CDP `browser_check` tool (title, console/page errors, desktop/mobile overflow), Mobile PWA `manifest.webmanifest` + theme-color meta, and RFC 6598 (`100.64.0.0/10`) `tailscaleUrl` detection in `/api/network/status`.
- **Repo `AGENTS.md`**: Added concise architecture overview, decision tie-breakers, and exact verification commands per subsystem.

### Changed
- **Modular diff engine**: Split `smart-diff.ts` into `smart-diff-types.ts`, `smart-diff-parser.ts`, `smart-diff-moves.ts`, and `smart-diff-split.ts` (with thin re-export barrel) and split `DiffViewer.tsx` into `DiffToolbar.tsx`, `DiffHunkView.tsx`, and `DiffViewer.tsx`.

### Fixed
- **Balanced markdown table columns**: Added responsive `min-width` (`10.5rem` desktop, `7.5rem` mobile) on first-column cells in multi-column prose tables so long right-column text no longer squeezes short left-column filenames.
- **Smart Split diff for one-sided files**: Pure added or deleted files automatically render full-width 1-column even in Split mode with subtle `New file`/`Deleted` labels, empty split cells show a subtle diagonal hatch, and the center divider stays continuous across empty rows.
- **Cross-OS CI tests**: Updated `widget-acceptance.test.ts` read-only tool assertions to match the current sorted `CORE_TOOLS` list, and made `GuardClient` persistent search tests verify graceful fallback when `batten-exec` release binary is not built in CI.

## v0.1.0

First public release of `batten`, a local-first AI agent harness unifying existing coding CLIs and native LLM APIs under one protocol, SQLite WAL session DAG, Rust guard server, web UI, and Electron desktop shell.

### Added
- **Multi-driver runtime**: Unified `acp`, `codex-rpc`, `stream-cli`, and `native-llm` drivers (OpenAI, Anthropic, Google, Open Math OS, Ollama, llama.cpp, `swage`) with automatic `ContextBridge` handoffs on mid-thread provider switches.
- **Verified `/goal` loop and Goal Ledger**: Bounded verification loops (up to 3 rounds, optional `--fork` 2-branch replay) with `verify-gate`, test-tampering detection, skeptic review, real `git-tree` snapshot rollbacks, and live progress in the `Tasks` tab.
- **Tamper-proof Turn Receipts**: Every turn with tool activity attaches an expandable audit receipt collected directly from real tool and guard events (`filesRead`, `filesEdited`, `commandsRun` with exit codes, and verify status).
- **Native tool loop upgrades**: Parallel read-only tool calls, background `bash` (`bash_output`, `bash_kill`) with `>30 KiB` stdout spill to log files, fast 4-second post-edit diagnostics, and native `ask_user` wired to `AskingPanel`.
- **Git Ship and diff review**: Compact Commit/Push/Create PR bar in the Diff tab, per-hunk `Revert hunk` (`git apply --reverse --unidiff-zero`), and click-line inline diff comments attached directly to the prompt composer.
- **Atomic time-travel `/undo` and `/redo`**: Snapshot Git tree objects through a temporary `GIT_INDEX_FILE` before and after turns without modifying your real index or stash. `/undo` rolls back files and turns together and restores the prompt into the composer.
- **Context compaction**: Manual `/compact` command and optional background pre-compaction at 75% context usage, keeping the most recent ~15k tokens verbatim.
- **Declarative lifecycle hooks (`.batten/hooks.toml`)**: Support for `pre_tool`, `post_edit`, `turn_end`, and `goal_gate` hooks with SHA-256 one-time project workspace trust.
- **Hashline edit mode**: Deterministic 4-character line-hash anchors for safer edits on local and small models (`editFormat: "auto"` defaults to `hashline` for local runtimes and `search_replace` for frontier cloud models).
- **Zero-key web search fast-paths**: 3-engine free router (Brave HTML, DuckDuckGo, Bing RSS) with cooldown failover, auto `/llms.txt` probes for documentation roots, structured fast-paths for MDN, HN, Wikipedia, npm, crates.io, arXiv, PyPI, Stack Exchange, and read-only GitHub code search via `gh auth token`, plus an optional Electron `net.fetch`/SPA bridge.
- **Remote LAN / Tailscale pairing (`batten up --lan`)**: Opt-in local network binding with single-use 2-minute pairing codes and built-in pure-TypeScript QR SVG generation (no master tokens exposed in QR codes).
- **Interactive terminal drawer**: Persistent shell mode (`Interactive` toggle, live stdin/stdout, `Ctrl+C`, clear, resizable drawer height) alongside the existing one-shot command runner.
- **Desktop shell**: Frameless Electron app with live UI zoom (`Ctrl+`/`Ctrl-`), side-panel resize-to-collapse, `Prevent sleep while turns run` (`powerSaveBlocker`), cached provider quotas, tray memory flush, and Windows/macOS packaging.

### Changed
- Replaced the legacy Fork dialog with an inline 2-option Fork menu (`Fork in Current Folder` and `Fork in New Git Worktree`).
- Refreshed `README.md` and `docs/architecture/m4a-interaction-contract.md` to match the implemented endpoints and UI.

### Fixed
- Prevented sticky open-state hover styling on menu and popover triggers.
- Fixed solidJS `<Show>` truthiness and CSS `uiZoom` viewport clipping issues across dialogs, popovers, and sidebar footer notices.
- Fixed ACP capital `Path` / `CommandLine` arguments not recording in Turn Receipts.
- Ensured `/goal` cancellation aborts in-flight worker instances and awaits cleanup before shutdown.

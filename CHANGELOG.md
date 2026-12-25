# Changelog

All notable changes to `batten` are documented in this file.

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

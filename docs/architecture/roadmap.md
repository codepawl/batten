# batten Product Differentiation & Roadmap

## Positioning

`batten` is a local agent harness engineered so the same model catches more bugs, forgets less on long tasks, wastes fewer tokens, and proves every fix before shipping, across Claude, Codex, Gemini, API, and local models.

## Core Principles

1. **Whole-repo coverage without missed sites**: zero-token repo inventory, sharded read-only `/audit` across 4 lenses, disk `file:line` validation, and disjoint-`ownedPaths` wave fixes.
2. **Structured state outside chat**: audit ledger, task state, turn receipts, and project notes live in SQLite and files rather than drifting out of chat history.
3. **Proof before "done" with instant undo**: real `VerifyGate` checks, test-tampering rollback, blinded `CrossVendorCritic` diff review, `TurnReceipt`, and atomic Git-tree `/undo`.
4. **Token discipline across any model**: run models you already pay for, keep KV prompt caches warm, guide smaller/local models with `hashline` + Auto-LSP, and escalate only when stuck.

## Competitive Landscape

| Tool | Primary strength | Gap `batten` targets |
| --- | --- | --- |
| Claude Code | Deep autonomous loop, hooks, tight Anthropic tuning | Anthropic-only, terminal-first |
| Codex (App + CLI) | Fast Rust binary, OS kernel sandbox, default worktrees | OpenAI-only |
| Capy (Captains) | Cloud microVMs, persistent Captain coordinators, Slack/Linear digest | Single-model harness depth, blinded cross-vendor verification, zero cloud VM cost, local + Tailscale ownership |
| Antigravity | `/swarm` message board, `/browser`, MCP Apps, remote agents | Closed ecosystem, harder to bring open or local models |
| BYOS control planes | Polished desktop/web/mobile wrappers over CLIs | Thin wrapper over CLIs without a native loop, `TurnReceipt`, or verification gates |
| OpenCode | Broad provider catalog, TUI and desktop, automatic LSP | Limited cross-harness orchestration and tamper-proof verification gates |
| Pi | Minimal 4-tool core, session tree, hot-reload TypeScript extensions | Terminal DIY without a full workbench, visual diff, scheduler, or receipts |

What `batten` already owns today:
- Hybrid multi-driver runtime (`acp`, `codex-rpc`, `stream-cli`, `native-llm`) with automatic `ContextBridge` handoffs when switching models mid-thread.
- Verified `/goal` loops, `TurnReceipt` evidence, `VerifyGate`, `CrossVendorCritic`, and atomic Git-tree `/undo` and `/redo`.
- Multi-layer safety funnel (`batten-exec`, `delete-inspector`, `secret-leak-gate`, `safety-judge`) with live telemetry.
- `hashline` editing anchors for smaller or local models, zero-key web search routing, Background Runtime v2 (bimodal cron, `/loop` 72h TTL, utility model override), and cross-session drag-to-mention with CLI bridge.

## 3-Tier Experience Architecture (Zero Lockout)

Every feature ships on one unified engine and adapts presentation, wording, and recommended defaults based on `experienceProfile`. Switching levels never deletes data or locks capabilities.

| Surface | Guided (`guided`) | Builder (`builder`) | Pro (`pro`) |
| --- | --- | --- | --- |
| Audience | Non-coders, founders, designers, students | Indie hackers, junior and mid developers | Senior engineers, harness builders, OSS maintainers |
| Language & framing | Plain outcomes ("checks passed", "undo last step") | Balanced (`Diff`, `Checks`, `Worktree`, `/goal`) | Full telemetry (`Receipt`, `Trace`, `MCP`, `USD`, `exit code`) |
| New thread view | 4 clickable starter cards plus plain placeholder | Clean project bar plus composer | Full model, effort, worktree, and quick-tool controls |
| Slash menu (empty `/`) | `/undo`, `/checks`, `/new`, `/clear`, `/settings` | Core workflow actions | Full catalog (typing any command name still works in all modes) |
| Safety defaults | Auto-verify on, Secret Leak Gate on, `balanced` approvals | Auto-verify on, `balanced` approvals | Full choice of `cautious`, `balanced`, `autonomous`, judge backend, guard rules |
| Settings navigation | Essential tabs plus "Show all settings" escape hatch | Standard tabs plus "Show all settings" escape hatch | All 11 tabs visible immediately |
| Agent prompt tone | Plain everyday wording, minimal jargon | Standard balanced tone | Terse and technical with exact paths, diffs, and exit codes |

## 4-Wave Execution Roadmap

### Wave 1: Experience Profiles, Getting Started Wizard & Progressive UI (shipped `9b6deff`, `abd7107`)
- Add `experienceProfile` (`guided`, `builder`, `pro`) and `onboardingCompleted` to `AppSettings`.
- Upgrade the first-run guide into a 3-step Getting Started wizard (level, provider check, workspace folder).
- Apply progressive disclosure across `NewThreadView`, `PromptComposer`, `SettingsView`, `Sidebar`, and `ChatCanvas`.
- Prompt users inline when switching profiles in Settings: keep current safety settings or apply recommended defaults.
- **Done when:** fresh setups open the wizard, existing users are never interrupted, switching levels updates UI cleanly with zero lockout, and unit, build, lint, and live Chrome checks pass.

### Wave 2: OS-Level Sandbox, Persistent Search & Auto-LSP Code Intelligence (shipped `3faa659` + Wave 2B)
- **OS Sandbox in `native/batten-exec`:** add `--sandbox workspace-write|read-only|network-off` using macOS `sandbox-exec`, Linux Landlock or `bwrap`, and Windows Restricted Token / AppContainer containment.
  - Guided: enabled behind a single "Safe Mode (this folder only)" toggle to cut approval popups sharply.
  - Builder: shows `Sandboxed` indicator and only prompts for network pushes or paths outside the repo.
  - Pro: granular sandbox mode flags and audit log inspection.
- **Auto-LSP (`LspHub` in `packages/core`):** lazy-start installed language servers (`typescript-language-server`, `basedpyright`/`pyright`, `rust-analyzer`, `gopls`), expose `lsp_definition`, `lsp_references`, and `lsp_diagnostics`, and inject instant post-edit diagnostics.
  - Guided: runs invisibly so smaller/local models produce fewer broken edits.
  - Builder: surfaces live type errors right after edits.
  - Pro: exposes full LSP tools and server latency stats in `Settings > Environments`.
- **Done when:** OS sandbox tests prove out-of-workspace writes are blocked by the kernel while workspace edits succeed without prompts, and LSP A/B tests show fewer search calls and post-edit type errors.

### Wave 3: Cross-Vendor Swarm (`/swarm`) (shipped)
- Orchestrate Planner, parallel Git worktree Workers, `VerifyGate`, and an independent Cross-Vendor Verifier across distinct providers on top of `DriverRegistry`, `WorkspaceManager`, and `runCrossVendorSwarm` (`packages/core/src/swarm-orchestrator.ts`).
- Daemon routes: `GET /api/threads/:threadId/swarm`, `POST /api/threads/:threadId/swarm/run`, `POST /api/threads/:threadId/swarm/:swarmId/cancel` with WS `swarm_update` broadcasts.
- 3-tier `SwarmBoardCard` UI (`apps/web/src/components/SwarmBoardCard.tsx`): `Deep check and build` for Guided, worker/verify cards for Builder, explicit Planner/Worker/Verifier routing, branch names, and cost USD for Pro.
- **Done when:** a multi-file task completes across 2+ isolated worktrees using at least 2 distinct providers, and failing tests or verifier `fail` verdicts block automatic merge.

## Hermes Agent Takeaways (for Wave 4)

Verified directly from `NousResearch/hermes-agent` (`tools/memory_tool.py`, `tools/skill_manager_tool.py`, `agent/prompt_cache_boundary.py`):
- **Frozen memory snapshot at session start:** inject tightly capped `MEMORY.md` (~2.2 KB) and `USER.md` (~1.4 KB) once at session startup so mid-session disk writes never break KV prefix caching.
- **Declarative vs procedural split:** keep broad facts in `MEMORY.md`/`USER.md` and narrow reusable workflows in `SKILL.md` files (with optional auto-drafting after multi-step successes, gated by review).
- **Explicit stable prompt cache boundaries:** register large static scaffolds (skills, cron headers) via an LRU prefix boundary table instead of fragile delimiter re-parsing.
- **What to skip:** Hermes scatters 200+ modules across `tools/` and `agent/` with sprawling gateways, UI bloat, and unverified auto-edits. Keep `batten` focused on strict verification gates, clean 3-tier UX, and bounded Rust + Bun primitives.

### Wave 4: Public Harness Eval Suite, Frozen Memory, Extensions & Visual QA (shipped `796ac0b`, `b24d2ab`, `6deba10`, `42b21ba`, `5857940`)
- **Wave 4A (Frozen memory & cache boundaries):** `FrozenMemoryStore` (`MEMORY.md` 2200 chars, `USER.md` 1375 chars, secret/injection guard, immutable session snapshot), `PromptCacheBoundaryRegistry` (LRU 32 / 4 MiB, Anthropic `cache_control: { type: "ephemeral" }`), `memory` tool, and `GET/PUT /api/memory`.
- **Wave 4B (`batten bench` & McNemar stats):** `bench-stats.ts` paired McNemar testing (exact binomial `<= 25` discordant pairs, continuity-corrected chi-square `> 25`) and `batten bench` CLI (`--suite`, `--layers`, `--out`, `--json`, `--dry-run`).
- **Wave 4C (`CLAUDE.md`/`SKILL.md` & hot-reload TS extensions):** `CLAUDE.md`/`.claude/CLAUDE.md` and `.claude/skills` discovery plus `ExtensionManager` (content-hashed hot-reload via `Bun.Transpiler` + `data:` module URLs, gated by project trust, wired into `tool_search`/`mcp_call` and `GET /api/extensions`).
- **Wave 4D (`browser_check`, Mobile PWA & Tailscale):** zero-dep loopback CDP `browser_check` tool (title, console/page errors, desktop/mobile overflow), `manifest.webmanifest` + theme-color meta, and RFC 6598 (`100.64.0.0/10`) `tailscaleUrl` detection.
- **Done when:** one command produces a statistically checked A/B benchmark report, a sample `.ts` extension hot-reloads a custom tool, and the browser check reports console errors and captures localhost screenshots.

### Wave 5: Verified Self-Learning, PTY Terminal & Inspector Polish (shipped)
- **Self-learning memory and skills:** `LearningEngine` (`learning_entries`, `learning_entries_fts`, `learning_ledger`, ACE `helpful`/`harmful` counters, PMPA provenance gating, `/goal` and `/swarm` hooks, and AutoDream consolidation every 10 completed turns), `SkillManager` wired to the `skill_manage` tool with SHA-256 human-edit preservation and rollback ledger, zero-LLM FTS5 `session_search`, `focus` read-only tool profile (`["glob", "grep", "read"]`) for planner/verifier/skeptic turns, and automatic playbook suggestions in `buildTurnSystemPromptAppend`.
- **Live benchmark runner:** `runLiveHarnessBench` executes real A/B ablations (`learning`, `compaction`, `focusProfile`) with paired McNemar stats and A/A stability check; `batten bench` runs live by default (`--dry-run` keeps synthetic preview).
- **`Settings > Memory & Learning` UI:** Full management surface over `/api/memory`, `/api/learning/*`, `/api/skills/ledger`, `/api/skills/:slug/rollback`, and `/api/extensions`, gated behind 3-tier experience visibility (`builder`/`pro` default, `guided` via "Show all settings").
- **Workbench polish:** Native Bun ConPTY/POSIX PTY `@xterm/xterm` terminal drawer, code block top-header `Run`/`Copy` with Shiki grammars and semantic CLI highlighting, auto-unify Split diffs below 560px with common-indent dedent and balanced hunk edge padding, and compact expandable Trace panel labeling `Auto-judge`.

### Wave 6: Whole-Repo Audit & Batch Remediation (shipped)
- **Deterministic snapshot & static checks (Layer 1):** `batten-exec inventory` emits zero-token repo tree, per-file LOC, hotspot detection, symbol/export outlines, and TODO/FIXME markers (with TS fallback), and `verify-gate` parses full stdout+stderr into structured `file:line` findings before clipping the 2,000-character tail.
- **Sharded read-only map-reduce audit (Layer 2):** Daemon-level `/audit` partitions multi-module repos into bounded 10-25 file shards across 4 lenses (`bugs`, `missing_features`, `security`, `perf_bloat`), enforces `readOnly: true` across all 4 drivers (`acp`, `codex-rpc`, `stream-cli`, `native-llm`), and verifies cited `file:line` evidence on disk before accepting findings.
- **Persistent ledger, Synthesizer, Web UI & CLI (Layer 3):** SQLite `SCHEMA_VERSION = 2` adds `audit_runs` and `audit_findings`, root-cause Synthesizer deduplicates findings with `P0`-`P3` priorities and `ownedPaths`, `InspectorAuditTab` + `/audit` expose the selectable ledger table, and `batten audit <run|list|show|select|skip|fix>` brings the workflow to the CLI.
- **Swarm handoff & wave remediation (Layer 4):** `POST /api/audit/:runId/handoff-swarm` ("Fix selected in Swarm") and `POST /api/audit/:runId/remediate` run disjoint-`ownedPaths` waves through `VerifyGate` and `CrossVendorCritic` with ledger status transitions (`open|reopened -> fixing -> verified|reopened`) and a final deterministic verification snapshot.

## Next Waves

### Wave 7: Kill Mid-Turn Amnesia, Re-Reads, Bloat & Missed Siblings (shipped)
- **Measured local baselines (2027-01-01 audit over 1,176 AGY transcripts, 101 Codex sessions / 2.46 GB, and `~/.batten`):** 20.20% true blind `read_file` re-reads (9,646 / 47,755), 1,118 3x `read_file` streaks, Codex 972.81 MB max session (60.5% `custom_tool_call_output`, 1,061.06 MB containing `data:image/` base64), 1,694 empty orphaned dirs in `~/.batten/tmp/snapshots/`, and `mcp_sync` emitting 1,900 / 2,772 trace events (1,305 `drift`).
- **Shipped hygiene fixes:** `captureTurnSnapshot` checks for a Git repo before `mkdirSync` and removes empty snapshot dirs in `finally` (daemon passes `dataDirectory/tmp/snapshots`), and `GET /api/mcp/drift` emits `mcp_sync` traces only when drift state changes.
- **Shipped Wave 7A (retention, dedup, oscillation breaker):** `maskOldToolObservations` preserves compact distilled outlines (symbols, paths, error tails) with a 32 KB default trigger in `NativeLlmInstance`; active-window read dedup prevents blind re-reads (invalidated on `edit`/`write`/`bash` or `force: true`); failure-signature oscillation breaker nudges at 3 and stops at 6 distinct failing calls hitting the same error signature.
- **Shipped Wave 7B (blob spill & output caps):** `persistTurnEvent` spills embedded `data:image/` base64 blobs (`>= 4 KB`) to disk under `dataDirectory/tmp/blobs` and enforces `maxToolOutputChars` on direct `tool_finished` outputs.
- **Shipped Wave 7C (normal-turn research tools):** exposed `repo_inventory` and `spawn_reader` (`runIsolatedNativeSubagent` with recursion blocked via `enableSpawnReader: false`) as parallel-safe read-only tools in `CORE_TOOLS` and `READ_ONLY_TOOLS` (`focus` stays minimal at `["glob", "grep", "read"]`).
- **Shipped Wave 7D (LSP workspace diagnostics, sibling hints, CLI dossier):** `LspHub.getWorkspaceDiagnostics` aggregates deduplicated diagnostics across active workspace sessions when `lsp_diagnostics` omits `path`; `handleEdit` appends sibling reference reminders when exported symbol signatures change; external CLIs (`acp`, `codex-rpc`, `stream-cli`) receive a compact zero-token `inventory` dossier on cold first turns for repos with >= 15 files.

### Wave 8: Model-Multiplier Benchmark (`batten bench --suite multiplier`, shipped)
- Added `runMultiplierBench` (`packages/core/src/bench-multiplier.ts`) and wired `--suite multiplier` into `batten bench`, exercising real production code paths across 4 deterministic paired suites (`auditCoverage`, `readDedup`, `blobSpill`, `siblingCheck`) with exact binomial McNemar testing.

### Wave 9: Local Persistent Coordinator & Live Digest
- Connect `/swarm`, `/audit`, `SchedulerEngine`, and `cross-session` into long-lived file/SQLite-backed coordinators that survive across days and sessions.
- Present a single "Only what needs you" Live Digest with 1-line steering across local and Tailscale-paired machines, backed by `/audit` and blinded cross-vendor verification.

# batten

Local-first AI agent harness built by CodePawl. Connects external coding runtimes (`acp`, `codex-rpc`, `stream-cli`) and direct API/local models (`native-llm`) under one protocol, SQLite WAL session DAG, Rust guard/search/sandbox binary (`native/batten-exec`), authenticated Bun daemon, SolidJS web UI, and Electron desktop shell.

## Layout

- `packages/protocol`: Zod schemas and TypeScript contracts (`RuntimeProfile`, `ThreadEvent`, `SessionNode`, `AppSettings`, `SandboxMode`, `SwarmRunRecord`).
- `packages/core`: pure runtime engines (`AutoApprovalEngine`, `LspHub`, `FrozenMemoryStore`, `LearningEngine`, `SkillManager`, `PromptCacheBoundaryRegistry`, `ExtensionManager`, `runBrowserCheck`, `bench-stats`, `runLiveHarnessBench`, `WorkspaceManager`, `SqliteSessionStore`, `SchedulerEngine`, `BackgroundTaskRegistry`, `VerifyGate`, `TurnReceiptCollector`, `runCrossVendorSwarm`, `runVerifiedGoal`, `runCrossVendorCritic`, `delete-inspector`, `secret-leak-gate`, `secret-scrubber`, `web-tools`, `hooks-engine`, `TraceBus`).
- `packages/adapters`: `DriverRegistry`, `AcpDriver`, `CodexRpcDriver`, `StreamCliDriver`, `NativeLlmDriver`, and `McpRuntimeManager`.
- `packages/daemon`: `Bun.serve` HTTP and WebSocket daemon, `GuardClient` (persistent stdio pipe to `batten-exec`), auth/origin/cookie/ticket gates, judge runner, and static SPA serving.
- `native/batten-exec`: Rust binary for Win32 Job Object containment, OS sandbox flags (`sandbox-status`, `--sandbox`), parallel single-open `glob`/`grep`/`inventory`, and persistent stdio NDJSON `guard-server`.
- `apps/cli`: `batten` CLI (`up`, `doctor`, `daemon`, `run`, `fork`, `verify`, `critic`, `audit`, `bench`, `session`, `mcp`, `trace`, `export`).
- `apps/web`: SolidJS, Vite, and Tailwind v4 frontend (`src/components/ui` holds `solidcn` + `@kobalte/core` primitives: `Button`, `Input`, `Textarea`, `Select`, `DropdownMenu`, `Dialog`, `Popover`, `Tooltip`, `Tabs`, `Switch`, plus `ChatCanvas`, `InspectorPane`, `InspectorAuditTab`, `DiffViewer`, `DiffToolbar`, `DiffHunkView`, `SwarmBoardCard`, `PromptComposer`, `AskingPanel`, `SettingsView`, `TerminalDrawer`).
- `apps/desktop`: single-renderer Electron shell with tray flush, V8 compile cache, `powerSaveBlocker`, sandboxed preload, and Windows/macOS packaging.
- `benchmarks`: critic eval fixtures and A/B harness evaluation scripts.

## Decision Tie-Breakers

1. **Zero-lockout 3-tier UX (`Guided`, `Builder`, `Pro`)**: one unified engine serves all levels. Experience level changes defaults, wording, and progressive disclosure, never hides saved data or breaks direct command entry.
2. **Verification before prose**: gate risky merges and `/goal` completions behind real `VerifyGate`, `TurnReceipt`, and cross-vendor checks. Never weaken tests or mock away production paths to get green checks. Prefer boundary record/replay integration tests over mock-heavy unit tests, and keep `/goal` and `VerifyGate` orchestration in deterministic typed state machines rather than prose instructions.
3. **Low-friction safety funnel**: block genuinely destructive actions, secret leaks, and out-of-workspace escapes via `batten-exec`, OS sandboxing, `delete-inspector`, and `secret-leak-gate`. Keep reversible in-workspace work smooth without redundant confirmation popups.
4. **Rust hot paths, Bun orchestration**: keep filesystem scanning, command containment, and deterministic policy checks in `native/batten-exec` over persistent stdio (`guard-server`). Keep runtime orchestration, protocol adapters, and UI logic in TypeScript/Bun with graceful fallback when the native binary is absent.
5. **Stable tool prefixes and synced permissions**: keep `CORE_TOOLS` strictly sorted alphabetically in `packages/adapters/src/native-llm-driver.ts` for KV prefix caching. Whenever a read-only tool is added or removed, update `READ_ONLY_TOOLS` in `packages/core/src/auto-approval.ts`, `PARALLEL_SAFE_TOOLS`, and `getSortedCoreTools({ readOnly: true })` assertions together.
6. **Semantic UI tokens and cross-theme parity**: prefer `apps/web/src/components/ui` (`solidcn`/Kobalte) over raw `<select>` or hand-rolled popups, use Tailwind/CSS semantic tokens (`bg-surface`, `text-fg`, `text-muted`, `text-ok`, `text-bad`, `border-line`) instead of literal hex values, keep light and dark modes clean, and verify rendered changes in headless Chrome with zero console errors and zero mobile overflow.

## Verification Commands

Run only the checks matching the subsystems you touched, and run full `bun test` before pushing cross-package changes:

- Full JS/TS tests: `bun test`
- TypeScript typecheck (base, web, desktop): `bun run typecheck`
- Web production build: `bun run --cwd apps/web build`
- Desktop build: `bun run desktop:build`
- Rust guard/search/sandbox tests: `cargo test --manifest-path native/batten-exec/Cargo.toml`
- Rust release build (stop running daemon first on Windows so `batten-exec.exe` is unlocked): `cargo build --release --manifest-path native/batten-exec/Cargo.toml`

## Repo Hygiene

- Public MIT repository: never commit local absolute paths, usernames, hostnames, private IPs, tokens, or personal notes.
- Keep `README.md`, `CHANGELOG.md`, and `docs/architecture/roadmap.md` aligned when capabilities, CLI subcommands, or tool lists change.
- Keep edits cohesive and scoped to the request. Avoid leaving scratch scripts or temporary screenshots inside the repo tree.

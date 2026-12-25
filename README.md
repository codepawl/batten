# batten

Local-first AI agent harness built by CodePawl. Connects existing agent runtimes (`acp`, `codex-rpc`, `stream-cli`, `native-llm`) under one open protocol, SQLite WAL session DAG, persistent Rust guard/job server, authenticated local daemon, and SolidJS web UI.

## Workspace layout

- `packages/protocol`: Zod schemas and TypeScript contracts (`DriverKind`, `RuntimeProfile`, `ThreadEvent`, `SessionNode`, `ContextBridgePacket`, `RuntimeDriver`).
- `packages/core`: `SqliteSessionStore` (`bun:sqlite` WAL, FTS5, zstd payload compression), `AutoApprovalEngine`, `WorkspaceManager` (direct, auto-worktree, undo-snapshot), `ContextBridge`, `McpHub`, `VerifyGate`, `CrossVendorCritic`, and `TraceBus`.
- `packages/adapters`: `DriverRegistry`, `AcpDriver`, `CodexRpcDriver`, `StreamCliDriver`, `NativeLlmDriver`, and lazy-spawning `McpRuntimeManager` for stdio MCP servers such as `planish`.
- `packages/daemon`: `Bun.serve` HTTP and WebSocket daemon with CSWSH Origin protection, signed persistent session cookies, single-use WS tickets, `/api/taste/*` MCP bridge, and static SPA serving.
- `native/batten-exec`: Rust binary for Win32 Job Object containment and persistent stdio NDJSON `guard-server`.
- `apps/cli`: `batten up`, `doctor`, `daemon start`, `run`, `fork`, `verify`, `critic`, `mcp`, `trace`, and `export`.
- `apps/web`: SolidJS, Vite, and Tailwind v4 UI with the `Sail Batten` mark, spinner-free AI motion (`BattenWaveMark`, shimmer text, GPU skeletons), `ProjectContextBar`, rich `PromptComposer` (`/` and `@` menus, colored entity chips, structured undo/redo), `CommandPalette` keyboard navigation, magnetic `TurnRail` with bookmarks, docked `AskingPanel`, native `<dialog>` `ConfirmModal` for destructive actions, Usage/Analytics SVG plots, and the `Taste` tab wired to `planish` MCP.
- `apps/desktop`: Single-renderer Electron shell with custom frameless window controls, Chromium memory/perf switches, V8 compile cache, Tray hide-to-release memory flush, sandboxed CJS preload, bundled standalone `batten-cli`, and `electron-builder` targets for Windows x64 (NSIS + portable `.exe`) and macOS ARM64 (`.dmg`).
- `templates/`: 8 starter TOML provider definitions under `templates/providers/` (including `openmath-os.toml` with local `~/.batten/secrets.env` key storage, live `/v1/models` discovery, and optional team quota bars) and role templates under `templates/agents/frontend-taste.toml`.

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

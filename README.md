# batten

Local-first AI agent harness built by CodePawl. Connects existing agent runtimes (`acp`, `codex-rpc`, `stream-cli`, `native-llm`) under one open protocol, SQLite WAL session DAG, persistent Rust guard/job server, authenticated local daemon, and SolidJS web UI.

## Workspace layout

- `packages/protocol`: Zod schemas and TypeScript contracts (`DriverKind`, `RuntimeProfile`, `ThreadEvent`, `SessionNode`, `ContextBridgePacket`, `RuntimeDriver`).
- `packages/core`: `SqliteSessionStore` (`bun:sqlite` WAL, FTS5, zstd payload compression), `AutoApprovalEngine`, `WorkspaceManager` (direct, auto-worktree, undo-snapshot), `ContextBridge`, `McpHub`, `VerifyGate`, `CrossVendorCritic`, and `TraceBus`.
- `packages/adapters`: `DriverRegistry`, `AcpDriver`, `CodexRpcDriver`, `StreamCliDriver`, `NativeLlmDriver`, and lazy-spawning `McpRuntimeManager` for stdio MCP servers such as `planish`.
- `packages/daemon`: `Bun.serve` HTTP and WebSocket daemon with CSWSH Origin protection, signed persistent session cookies, single-use WS tickets, `/api/taste/*` MCP bridge, and static SPA serving.
- `native/batten-exec`: Rust binary for Win32 Job Object containment and persistent stdio NDJSON `guard-server`.
- `apps/cli`: `batten up`, `doctor`, `daemon start`, `run`, `fork`, `verify`, `critic`, `mcp`, `trace`, and `export`.
- `apps/web`: SolidJS, Vite, and Tailwind v4 UI with `ProjectContextBar`, rich `PromptComposer` (`/` and `@` menus, colored entity chips, attachments), magnetic `TurnRail` with bookmarks, docked `AskingPanel`, Usage/Analytics SVG plots, and the `Taste` tab wired to `planish` MCP.
- `templates/`: Starter TOML definitions under `templates/providers/` and role templates under `templates/agents/frontend-taste.toml`.

## Quick commands

```bash
bun install
bun test
bun run typecheck
bun run web:build
bun run doctor
bun run apps/cli/src/main.ts up
```

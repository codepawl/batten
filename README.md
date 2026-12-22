# batten

Local-first AI agent harness built by CodePawl. Connects existing agent runtimes (`acp`, `codex-rpc`, `stream-cli`, `native-llm`) under one open protocol, SQLite WAL session DAG, persistent Rust guard/job server, and authenticated local daemon.

## Workspace layout

- `packages/protocol`: Zod schemas and TypeScript contracts (`DriverKind`, `RuntimeProfile`, `ThreadEvent`, `SessionNode`, `ContextBridgePacket`, `RuntimeDriver`).
- `packages/core`: `SqliteSessionStore` (`bun:sqlite` WAL + FTS5 + zstd payload compression) and TOML provider loader.
- `packages/daemon`: `Bun.serve` HTTP and WebSocket daemon with CSWSH Origin protection, cookie auth, and single-use WS tickets.
- `native/batten-exec`: Rust binary for Win32 Job Object containment and persistent stdio NDJSON `guard-server`.
- `apps/cli`: `batten doctor`, `batten daemon start`, and `batten export`.
- `templates/providers`: Starter TOML provider definitions for `~/.batten/providers/`.

## Quick commands

```bash
bun install
bun test
bun run doctor
```

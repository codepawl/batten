# M4A Interaction & API Contract

Status: Locked against the 5 Stitch desktop screens (`1440x900`).

This contract maps every user-visible surface in `apps/web` to exact `@batten/daemon` HTTP and WebSocket endpoints, payloads, keyboard shortcuts, and fallback states.

## 1. Unified 44px Topbar

| Control | Shortcut | Action / API | Empty / Error State |
| --- | --- | --- | --- |
| Sidebar toggle | `Cmd/Ctrl+B` | Toggle left rail visibility (client state) | Persisted in `localStorage` |
| Back / Forward | `Alt+Left` / `Alt+Right` | Navigate internal view history (`new-thread`, `thread`, `settings`) | Buttons dimmed when stack empty |
| Session Omnibox | `Cmd/Ctrl+K` | Open native `<dialog>` Command Palette | Shows `project / worktree | title` or `Settings | <tab>` |
| Open folder | None | `POST /api/threads/:id/open-external` `{ target: "folder" }` | If `403 local_host_only` (remote browser), copy `workingDirectory` and show toast |
| Terminal toggle | ``Cmd/Ctrl+` `` | Toggle docked dark In-App Terminal drawer | Shows empty prompt ready for input |
| More menu | None | Popover with `Export Markdown` (`GET /api/threads/:id/export?format=md`), `Export JSONL` (`?format=jsonl`), `Fork thread` | Disabled actions dimmed when on `new-thread` |
| Inspector toggle | `Cmd/Ctrl+Shift+I` | Toggle right Inspector pane (`Diff`, `Checks`, `Trace`) | Defaults closed on `new-thread` and `settings` |

## 2. Left Sidebar (254px, contextual)

### Thread Mode (`view !== "settings"`)

- `+ New thread` (`Cmd/Ctrl+N`): switch to `new-thread` empty state.
- `Projects`: threads grouped by project folder basename (`GET /api/threads` returns `{ threads, branchesByThread }`), pinned first, collapsible folder rows.
  - Thread status icon: amber triangle (pending approval in thread), spinner arc (active turn), green check (idle/completed).
  - Expandable child branch toggle (`▾ N` / `▸ N`): lists non-primary branches; click calls `POST /api/threads/:id/branches/switch` `{ branchId }`.
  - Right-click Thread -> Thread Context Menu (`Pin`, `Rename`, `Copy`, `Fork`, `Open folder / worktree`, `Move to project`, `Archive`, `Delete`).
  - Right-click Project -> Project Context Menu (`New thread here`, `Project settings`, `Open terminal here`).
- `Recents`: flat list of recent unarchived threads across projects.
- Bottom `Settings` (`Cmd/Ctrl+,`): opens full-page Settings view (no bottom Settings row inside Settings itself).

### Settings Mode (`view === "settings"`)

- Hides thread lists and has zero search bar.
- Top item: `Back to chats` (returns to previous view).
- 3 groups, 10 pages with 16px monochrome outline icons:
  - `AI & Tools`: `Providers`, `MCP & Tools`, `Checks`, `Approvals`.
  - `App`: `General`, `Appearance`, `Notifications`, `Keyboard shortcuts`.
  - `System`: `Connections`, `Storage & Export`.

## 3. Center Canvas

### New Thread Empty State

- Heading `What are we working on?` vertically centered above Composer (no eyebrow pill).
- Composer bottom-left holds `project / Worktree` picker (`direct` / `auto-worktree` / `undo-snapshot`) and `+` Quick Add/MCP button.
- Dashed `No AI connected yet` notice appears below Composer only when zero providers report `ready: true`, linking straight to Settings -> Providers.
- Submitting creates a thread (`POST /api/threads`) and immediately starts Turn 1 (`POST /api/threads/:id/turns`).

### Active Thread Timeline

- Virtualized via `@tanstack/solid-virtual` (`< 300` DOM nodes, `contain: layout style paint`), paired with left scroll-tick minimap.
- `handoff_checkpoint` node: collapsible `Continued from <Provider>` summary bar showing goal, changed files, and live diff snippet.
- `user_message` bubble: hover footer with timestamp, `Copy`, `Edit` (loads text into Composer to branch/resend).
- Assistant turn group:
  - Collapsible `Worked for Xs` reasoning/duration header.
  - Collapsible `N tool calls` list (`tool_call` / `tool_result` + live `tool_output`).
  - Inline warm-amber Approval card when a request is pending: `Allow once`, `Allow task`, `Deny & continue`, `Stop` -> `POST /api/approvals/:approvalId/resolve`.
  - Markdown body rendered off-main-thread via Web Worker (`marked` + `shiki` CSS-variables theme) with frozen-block caching and `safeSetHTML` sanitization (`Element.setHTML()` with lazy `DOMPurify` fallback).
  - Inline `Edited N files` summary card with `Undo` (`POST /api/threads/:id/undo`) and `View changes` (opens Inspector `Diff` tab).
  - Hover action footer: `Copy`, `Retry`, `Fork here` (opens Fork Modal anchored at node), `More` (`Export MD`, `Inspect trace`), plus `<HumanModelName>, <Time>`.
- Floating `Jump to bottom` (`↓`) overlay shown when scrolled above tail.
- Runtime banners above Composer:
  - Disconnected / reconnecting banner (`Disconnected from host | Reconnecting (Xs)...`).
  - Queued prompt + `Stop streaming` (`■`) bar (`POST /api/threads/:id/cancel`).
- Composer:
  - Slash commands (`/checks`, `/review`, `/fork`) and `@file` autocomplete (`GET /api/threads/:id/files?q=...`).
  - `+` opens Quick Add & MCP popover (`Files and folders`, `Fork thread`, `Plan`, `Code review`, `MCP & Tools` monochrome switches persisted via `PATCH /api/settings`).
  - Model pill opens Model, Effort & Permissions popover (AI switcher rows, 4-step effort slider `Low`/`Medium`/`High`/`Max` + reset, folded Permissions: `Plan (read-only)`, `Ask for approval`, `Approve for me`, `Full access`).
  - Switching `profileId` in-place on the same branch automatically triggers a silent `ContextBridge` checkpoint in the daemon on the next turn.

## 4. Right Inspector Pane (412px)

- Quiet underline tabs: `Diff (N)`, `Checks`, `Trace`.
- `Diff`: polls/refreshes from `GET /api/threads/:id/diff`. Summary strip with `N files +A -D`, `Collapse all`, `Merge worktree` (`POST /api/threads/:id/workspace/merge`), `Discard` (`POST /api/threads/:id/workspace/discard`), and `Undo snapshot` (`POST /api/threads/:id/undo`). Each file card collapses/expands and offers per-file `Undo` (`POST /api/threads/:id/undo` `{ filePath }`).
- `Checks`: displays latest auto-verify report (`verify_completed` WS event or `system_note`) and latest critic review (`critic_completed`). Provides manual `Run checks` (`POST /api/threads/:id/verify`) and `Run code review` (`POST /api/threads/:id/critic`).
- `Trace`: live feed from `GET /api/debug/traces?threadId=...&limit=100` plus daemon health summary.

## 5. Modals, Context Menus & Terminal Drawer

- **Command Palette (`Cmd/Ctrl+K`)**: native `<dialog>` Light Liquid Glass modal searching Threads & Messages (FTS5 via `GET /api/search?q=...`), Projects, and Commands. `Esc` or backdrop click dismisses.
- **Fork Thread Modal**: native `<dialog>` modal triggered from hover footer, `+` menu, Context Menu, or `Cmd/Ctrl+Shift+F`. Picks target AI (optional switch), toggles included context, optional note, calls `POST /api/threads/:id/fork`.
- **In-App Terminal Drawer**: docked dark surface (`--dark-surface`), runs commands via `POST /api/threads/:id/terminal/exec`, streams `terminal_output` / `terminal_exit` WS frames into a `2,000`-line ring buffer, `Stop` calls `POST /api/threads/:id/terminal/kill`, `External` calls `POST /api/threads/:id/open-external` `{ target: "terminal" }`.

### Near-Term vs Long-Term Terminal Seam

- **M4A (near-term, ships now)**: scoped command execution through `batten-exec run --parent-pid` with live stdout/stderr streaming over WebSocket and a `2,000`-line ring buffer. Fast, zero native node-pty build issues across Windows/macOS.
- **M4B (long-term upgrade path)**: behind the same `/terminal/exec` + WS stream contract, swap in a full PTY backend (ConPTY / Unix PTY inside Electron main) when interactive TUI programs (`vim`, `htop`, interactive prompts) are required.

## 6. Settings API & Auto-Behavior

- `GET /api/settings` / `PATCH /api/settings` backed by `<dataDirectory>/settings.json`, validated by `AppSettingsSchema`.
- `autoVerifyAfterEdit` defaults to `true`. When a turn finishes with `status: "completed"` and modified files, the daemon runs `.batten/verify.toml` automatically and broadcasts `verify_completed`.
- `theme` supports `system` (default), `light`, and `dark`, mirrored to `localStorage["batten-theme"]` and `<meta name="color-scheme">` to prevent FOUC.

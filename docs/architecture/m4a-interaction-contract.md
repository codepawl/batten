# Interaction and API Contract

This contract maps the live surfaces in `apps/web` to `@batten/daemon` HTTP and WebSocket endpoints, keyboard shortcuts, and desktop IPC hooks.

## 1. Unified 44px Topbar

| Control | Shortcut | Action / API |
| --- | --- | --- |
| Sidebar toggle | `Cmd/Ctrl+B` | Toggle left sidebar visibility (persisted in `localStorage`) |
| Back / Forward | `Alt+Left` / `Alt+Right` or mouse side buttons | Navigate view history (`new-thread`, `thread`, `settings`) |
| Session Omnibox | `Cmd/Ctrl+K` | Native `<dialog>` Command Palette centered over the chat column |
| Open folder | None | `POST /api/threads/:id/open-external` `{ target: "folder" }` |
| Terminal toggle | ``Cmd/Ctrl+` `` | Toggle docked dark In-App Terminal drawer |
| More menu | None | Popover with Export Markdown/JSONL and inline actions |
| Inspector toggle | `Cmd/Ctrl+Shift+I` | Toggle right Inspector pane (left sidebar collapses first on `< 1024px`) |

## 2. Left Sidebar

- **Thread mode**: `+ New thread`, separate `Projects` and `Conversations` sections with inline sort controls matching header labels, thread drag/reorder, collapsible child branches, and footer notice stack (`AppNoticeStack`) docked above `Settings`.
- **Inline Fork (2 options)**: Thread context menu `Fork >` and message action popover offer `Fork in Current Folder` and `Fork in New Git Worktree` (backed by `POST /api/threads/:id/fork` with `workspaceMode: "current" | "auto-worktree"`).
- **Settings mode**: Master-detail dialogs for `Add/Edit provider` and `Add/Edit MCP server`, plus `AI & Tools`, `App`, and `System` groups including `Auto-compact long sessions`, `Compaction model`, and `Prevent sleep while turns run`.

## 3. Center Canvas

- **Timeline**: Virtualized via `@tanstack/solid-virtual` with left `TurnRail` bookmarks.
- **Turn Receipt**: Every assistant turn with tool activity attaches a tamper-proof `receipt` collected from real tool and guard events (`filesRead`, `filesEdited`, `commandsRun`, `verifyStatus`). Clicking expands the full audit list.
- **Native `ask_user` and `AskingPanel`**: When `NativeLlmDriver` invokes `ask_user`, daemon broadcasts `user_question_requested` and waits on `POST /api/threads/:id/questions/:questionId/answer` (auto-proceeding during unattended `/goal`).
- **Time-Travel `/undo` and `/redo`**: `POST /api/threads/:id/time-travel/undo` restores files from `git-tree` snapshot, marks affected turn nodes undone, and restores `promptText` into `PromptComposer`. `POST /api/threads/:id/time-travel/redo` restores both files and turn nodes. Also available via `/undo`, `/redo`, and the message `Undo turn` action.
- **Composer**: Slash commands (`/research`, `/code`, `/goal [--fork]`, `/undo`, `/redo`, `/compact`, `/tasks`, `/checks`, `/review`, `/fork`, `/new`, `/settings`, `/connect`, `/clear`), `@` mentions, removable inline diff comment chips, and attachment/annotation previews.

## 4. Right Inspector Pane

Tabs: `Diff`, `Tasks`, `Trace`, `Taste` (plus file/subagent views).

- **Diff**:
  - Compact **Git Ship** bar (`Commit` popover with suggested message, `Push`, `Create PR` via `gh` CLI) backed by `GET /api/threads/:id/git/status`, `POST /api/threads/:id/git/commit`, and `POST /api/threads/:id/git/pr`.
  - Per-hunk `Revert hunk` button calling `POST /api/threads/:id/diff/revert-hunk` (`git apply --reverse --unidiff-zero`).
  - Click any diff line to attach an **Inline Diff Comment** chip to `PromptComposer`.
  - Worktree `Merge` / `Discard` and per-file `Undo` actions.
  - Auto-verify `Checks` card and cross-vendor `Code review` card.
- **Tasks**:
  - **Goal Ledger** card hydrated from `goal_ledger` nodes and live `goal_round_updated` WS events (`POST /api/threads/:id/goal/run` and `/goal/cancel`), showing round progress, rollback counts, tampered-test warnings, `Stop Goal`, and clickable `siblingGaps`.
  - Truth strip (`Checks`, `Tasks`, `Diff`, `Cache`) and default-FAIL task checklist requiring evidence to pass.
- **Trace**: Live event feed from `GET /api/debug/traces` and daemon metrics.
- **Taste**: Visual scoring and brief panel backed by `/api/taste/*` MCP bridge.

## 5. Compaction and Desktop IPC

- `POST /api/threads/:id/compact` creates a `compaction_checkpoint` node keeping the most recent ~15k tokens verbatim. When `autoCompactEnabled` is true, background pre-compaction runs non-blockingly after turn completion once context crosses `compactThresholdRatio` (default `0.75`).
- Desktop IPC (`apps/desktop/src/preload.ts`): window chrome controls, `setZoomFactor`, `onAppNavigate`, `onMemoryRelease`, and `setPreventSleep` (`powerSaveBlocker.start("prevent-app-suspension")`).

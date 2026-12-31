import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { battenStore } from "../../state/store";
import { DiffViewer } from "../DiffViewer";
import { CollapseAllIcon } from "../Icons";
import { InspectorChecksSection } from "./InspectorChecksSection";

export function InspectorDiffTab(props: {
  active: boolean;
  isDiffInitialLoading: boolean;
  isChecksLoading: boolean;
  fileCount: number;
}) {
  const [collapsedFiles, setCollapsedFiles] = createSignal<Record<string, boolean>>({});

  createEffect(() => {
    void battenStore.state.activeThreadId;
    setCollapsedFiles({});
  });

  const diff = () => battenStore.state.liveDiff;
  const allCollapsed = createMemo(() => {
    const files = diff()?.files ?? [];
    return files.length > 0 && files.every((file) => Boolean(collapsedFiles()[file.filePath]));
  });

  const toggleAllFiles = () => {
    const files = diff()?.files ?? [];
    const nextValue = !allCollapsed();
    const map: Record<string, boolean> = {};
    for (const file of files) {
      map[file.filePath] = nextValue;
    }
    setCollapsedFiles(map);
  };

  const shouldPinChecksTop = createMemo(() => {
    const report = battenStore.state.latestVerify;
    return Boolean(report && report.results.length > 0 && !report.passed);
  });

  const isWorktree = () => diff()?.workspace?.mode === "auto-worktree";
  const snapshotCount = () => diff()?.workspace?.snapshotCount ?? 0;

  return (
    <div class={props.active ? "flex-1 min-h-0 flex flex-col" : "hidden"}>
      <div class="px-4 py-2 min-h-[44px] flex items-center justify-between gap-2 text-[12px] shrink-0">
        <Show
          when={!props.isDiffInitialLoading}
          fallback={
            <>
              <div class="flex items-center gap-2" aria-busy="true" aria-label="Loading diff summary">
                <div class="h-3 w-16 rounded-[4px] batten-skeleton-bar" />
                <div class="h-3 w-7 rounded-[4px] batten-skeleton-bar" />
                <div class="h-3 w-7 rounded-[4px] batten-skeleton-bar" />
              </div>
              <div class="h-6 w-20 rounded-pill batten-skeleton-bar shrink-0" />
            </>
          }
        >
          <div class="flex items-center gap-2 batten-fade-in">
            <span class="font-medium text-fg">
              {props.fileCount} {props.fileCount === 1 ? "file" : "files"}
            </span>
            <span class="font-mono text-ok">+{diff()?.totalAdditions ?? 0}</span>
            <span class="font-mono text-bad">-{diff()?.totalDeletions ?? 0}</span>
          </div>
          <div class="flex items-center gap-1.5 batten-fade-in">
            <Show when={props.fileCount > 0}>
              <button
                type="button"
                disabled={battenStore.state.criticRunning || !battenStore.state.activeThreadId}
                title="Run AI code review on current diff (uses provider quota)"
                onClick={() => {
                  if (battenStore.state.activeThreadId) {
                    void battenStore.triggerCritic(battenStore.state.activeThreadId);
                  }
                }}
                class={`rounded-pill disabled:opacity-50 px-2.5 py-1 text-[11.5px] font-medium transition-colors whitespace-nowrap ${
                  isWorktree()
                    ? "bg-surface-2 hover:bg-surface-hover text-fg"
                    : "bg-action text-action-fg hover:opacity-90"
                }`}
              >
                {battenStore.state.criticRunning ? "Reviewing..." : "Run review"}
              </button>
              <button
                type="button"
                aria-label="Collapse all"
                title={allCollapsed() ? "Expand all" : "Collapse all"}
                onClick={toggleAllFiles}
                class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
              >
                <CollapseAllIcon class="w-3.5 h-3.5" />
              </button>
            </Show>
            <Show when={isWorktree() && battenStore.state.activeThreadId}>
              <button
                type="button"
                disabled={props.fileCount === 0}
                title={
                  props.fileCount === 0
                    ? "No changes to merge"
                    : "Merge worktree changes into the main repository"
                }
                onClick={() => battenStore.confirmMergeWorktree(battenStore.state.activeThreadId!)}
                class="rounded-pill bg-action text-action-fg px-3 py-1 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed transition-opacity"
              >
                Merge
              </button>
              <button
                type="button"
                disabled={props.fileCount === 0}
                title={
                  props.fileCount === 0
                    ? "No changes to discard"
                    : "Discard worktree and all uncommitted changes"
                }
                onClick={() => battenStore.confirmDiscardWorktree(battenStore.state.activeThreadId!)}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-45 disabled:cursor-not-allowed px-2.5 py-1 text-[12px] font-medium text-bad transition-colors"
              >
                Discard
              </button>
            </Show>
            <Show when={!isWorktree() && snapshotCount() > 0 && battenStore.state.activeThreadId}>
              <button
                type="button"
                title="Revert all edits in this thread to pre-edit snapshot"
                onClick={() => battenStore.confirmUndoChanges(battenStore.state.activeThreadId!)}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3 py-1 text-[12px] font-medium text-fg transition-colors"
              >
                Undo ({snapshotCount()})
              </button>
            </Show>
          </div>
        </Show>
      </div>

      <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2.5 batten-scroll-contain select-text">
        <Show when={shouldPinChecksTop()}>
          <InspectorChecksSection isChecksLoading={props.isChecksLoading} />
        </Show>
        <Show
          when={!props.isDiffInitialLoading}
          fallback={
            <div class="shrink-0 flex flex-col gap-2.5" aria-busy="true" aria-label="Loading changes">
              <div class="shrink-0 rounded-card border border-line bg-surface overflow-hidden">
                <div class="px-3 py-2 bg-surface-2 flex items-center justify-between gap-2">
                  <span class="text-[12px] batten-shimmer-text">Loading changes</span>
                  <div class="h-2.5 w-10 rounded-[4px] batten-skeleton-bar" />
                </div>
                <div class="p-3 flex flex-col gap-2">
                  <div class="h-2.5 rounded-[4px] batten-skeleton-bar" style={{ width: "82%" }} />
                  <div class="h-2.5 rounded-[4px] batten-skeleton-bar ml-3" style={{ width: "64%" }} />
                  <div class="h-2.5 rounded-[4px] batten-skeleton-bar ml-3" style={{ width: "74%" }} />
                </div>
              </div>
              <div class="shrink-0 rounded-card border border-line bg-surface overflow-hidden">
                <div class="px-3 py-2 bg-surface-2 flex items-center justify-between gap-2">
                  <div class="h-2.5 w-32 rounded-[4px] batten-skeleton-bar" />
                  <div class="h-2.5 w-12 rounded-[4px] batten-skeleton-bar" />
                </div>
                <div class="p-3 flex flex-col gap-2">
                  <div class="h-2.5 rounded-[4px] batten-skeleton-bar" style={{ width: "72%" }} />
                  <div class="h-2.5 rounded-[4px] batten-skeleton-bar ml-3" style={{ width: "54%" }} />
                </div>
              </div>
            </div>
          }
        >
          <Show
            when={props.fileCount > 0}
            fallback={
              <div class="shrink-0 rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center batten-fade-in">
                No file changes yet
              </div>
            }
          >
            <DiffViewer
              files={diff()?.files ?? []}
              collapsedFiles={collapsedFiles()}
              diffComments={battenStore.state.diffComments}
              workingDirectory={
                battenStore.state.threads.find(
                  (entry) => entry.id === battenStore.state.activeThreadId,
                )?.workingDirectory ?? null
              }
              onToggleFileCollapse={(filePath) =>
                setCollapsedFiles((previous) => ({
                  ...previous,
                  [filePath]: !previous[filePath],
                }))
              }
              onExpandFile={(filePath) =>
                setCollapsedFiles((previous) => ({
                  ...previous,
                  [filePath]: false,
                }))
              }
              onUndoFile={(filePath) => {
                if (battenStore.state.activeThreadId) {
                  battenStore.confirmUndoChanges(battenStore.state.activeThreadId, filePath);
                }
              }}
              onRevertHunk={(filePath, rawHunkPatch) => {
                if (battenStore.state.activeThreadId) {
                  battenStore.confirmRevertDiffHunk(
                    battenStore.state.activeThreadId,
                    filePath,
                    rawHunkPatch,
                  );
                }
              }}
              onAddDiffComment={(comment) => battenStore.addDiffComment(comment)}
              onRemoveDiffComment={(commentId) => battenStore.removeDiffComment(commentId)}
              onQuoteSelection={(snippet) => battenStore.addQuotedSnippet(snippet)}
            />
          </Show>
        </Show>
        <Show when={!shouldPinChecksTop()}>
          <InspectorChecksSection isChecksLoading={props.isChecksLoading} />
        </Show>
      </div>
    </div>
  );
}

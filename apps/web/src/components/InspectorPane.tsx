import { createMemo, createSignal, For, Show } from "solid-js";
import { battenStore } from "../state/store";
import {
  ActivityIcon,
  CheckCircleIcon,
  CloseIcon,
  CollapseAllIcon,
  DiffIcon,
  FileIcon,
  FileOpenIcon,
  SparkleIcon,
  UndoIcon,
} from "./Icons";
import { TastePanel } from "./TastePanel";
import { LatencyPlot } from "./UsageChart";

export function InspectorPane() {
  const [collapsedFiles, setCollapsedFiles] = createSignal<Record<string, boolean>>({});

  const diff = () => battenStore.state.liveDiff;
  const fileCount = createMemo(() => diff()?.files.length ?? 0);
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

  const checksSummary = createMemo(() => {
    const report = battenStore.state.latestVerify;
    if (!report || !report.configFound) {
      return "Checks";
    }
    const passed = report.results.filter((entry) => entry.passed).length;
    return `Checks (${passed}/${report.results.length})`;
  });

  const isWorktree = () => diff()?.workspace?.mode === "auto-worktree";
  const snapshotCount = () => diff()?.workspace?.snapshotCount ?? 0;

  return (
    <Show when={battenStore.state.inspectorOpen}>
      <aside class="flex-1 lg:flex-none lg:w-[412px] shrink-0 bg-surface rounded-viewport border border-line flex flex-col overflow-hidden shadow-viewport min-w-0">
        <div class="px-2.5 sm:px-3 pt-1.5 bg-surface-2/40 flex items-center gap-1 sm:gap-2 text-[12.5px] sm:text-[13px] shrink-0">
          <button
            type="button"
            onClick={() => battenStore.setState("inspectorTab", "diff")}
            class={`px-2 pt-2 pb-2.5 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
              battenStore.state.inspectorTab === "diff"
                ? "border-fg font-medium text-fg"
                : "border-transparent text-muted hover:text-fg"
            }`}
          >
            <DiffIcon class="w-3.5 h-3.5 shrink-0" />
            <span>Diff ({fileCount()})</span>
          </button>
          <button
            type="button"
            onClick={() => battenStore.setState("inspectorTab", "checks")}
            class={`px-2 pt-2 pb-2.5 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
              battenStore.state.inspectorTab === "checks"
                ? "border-fg font-medium text-fg"
                : battenStore.state.latestVerify?.passed
                  ? "border-transparent text-ok font-medium hover:opacity-80"
                  : "border-transparent text-muted hover:text-fg"
            }`}
          >
            <CheckCircleIcon class="w-3.5 h-3.5 shrink-0" />
            <span>{checksSummary()}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              battenStore.setState("inspectorTab", "trace");
              void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined);
            }}
            class={`px-2 pt-2 pb-2.5 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
              battenStore.state.inspectorTab === "trace"
                ? "border-fg font-medium text-fg"
                : "border-transparent text-muted hover:text-fg"
            }`}
          >
            <ActivityIcon class="w-3.5 h-3.5 shrink-0" />
            <span>Trace</span>
          </button>
          <button
            type="button"
            onClick={() => battenStore.setState("inspectorTab", "taste")}
            class={`px-2 pt-2 pb-2.5 flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
              battenStore.state.inspectorTab === "taste"
                ? "border-fg font-medium text-fg"
                : "border-transparent text-muted hover:text-fg"
            }`}
          >
            <SparkleIcon class="w-3.5 h-3.5 shrink-0" />
            <span>Taste</span>
          </button>
          <button
            type="button"
            aria-label="Close inspector"
            onClick={() => battenStore.setState("inspectorOpen", false)}
            class="lg:hidden ml-auto w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <Show when={battenStore.state.inspectorTab === "diff"}>
          <div class="px-4 py-2.5 flex items-center justify-between gap-2 text-[12px] shrink-0">
            <div class="flex items-center gap-2">
              <span class="font-medium text-fg">
                {fileCount()} {fileCount() === 1 ? "file" : "files"}
              </span>
              <span class="font-mono text-ok">+{diff()?.totalAdditions ?? 0}</span>
              <span class="font-mono text-bad">-{diff()?.totalDeletions ?? 0}</span>
            </div>
            <div class="flex items-center gap-1.5">
              <Show when={fileCount() > 0}>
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
                  onClick={() => void battenStore.handleMergeWorktree(battenStore.state.activeThreadId!)}
                  class="rounded-pill bg-action text-action-fg px-3 py-1 text-[12px] font-medium hover:opacity-90 transition-opacity"
                >
                  Merge
                </button>
                <button
                  type="button"
                  onClick={() => void battenStore.handleDiscardWorktree(battenStore.state.activeThreadId!)}
                  class="rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 py-1 text-[12px] font-medium text-bad transition-colors"
                >
                  Discard
                </button>
              </Show>
              <Show when={!isWorktree() && snapshotCount() > 0 && battenStore.state.activeThreadId}>
                <button
                  type="button"
                  onClick={() => void battenStore.undoThreadOrFile(battenStore.state.activeThreadId!)}
                  class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3 py-1 text-[12px] font-medium text-fg transition-colors"
                >
                  Undo ({snapshotCount()})
                </button>
              </Show>
            </div>
          </div>

          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2.5 batten-scroll-contain">
            <Show
              when={fileCount() > 0}
              fallback={
                <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center">
                  No file changes yet
                </div>
              }
            >
              <For each={diff()?.files ?? []}>
                {(file) => {
                  const isCollapsed = () => Boolean(collapsedFiles()[file.filePath]);
                  return (
                    <div class="rounded-card border border-line bg-surface overflow-hidden">
                      <div class="px-3 py-2 bg-surface-2 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          aria-expanded={!isCollapsed()}
                          onClick={() =>
                            setCollapsedFiles((previous) => ({
                              ...previous,
                              [file.filePath]: !previous[file.filePath],
                            }))
                          }
                          class="flex items-center gap-1.5 min-w-0 flex-1 text-left"
                        >
                          <Show
                            when={!isCollapsed()}
                            fallback={<FileIcon class="w-3.5 h-3.5 text-muted shrink-0" />}
                          >
                            <FileOpenIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                          </Show>
                          <span class="font-mono text-[11.5px] font-medium text-fg truncate">
                            {file.filePath}
                          </span>
                        </button>
                        <div class="flex items-center gap-2 shrink-0">
                          <span class="font-mono text-[11px] text-ok">+{file.additions}</span>
                          <span class={`font-mono text-[11px] ${file.deletions > 0 ? "text-bad" : "text-muted"}`}>
                            -{file.deletions}
                          </span>
                          <button
                            type="button"
                            aria-label={`Undo ${file.filePath}`}
                            onClick={() => {
                              if (battenStore.state.activeThreadId) {
                                void battenStore.undoThreadOrFile(battenStore.state.activeThreadId, file.filePath);
                              }
                            }}
                            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                          >
                            <UndoIcon class="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <Show when={!isCollapsed()}>
                        <div class="font-mono text-[11px] leading-relaxed bg-code-bg py-1.5 overflow-x-auto">
                          <For each={file.patch.split(/\r?\n/).slice(0, 200)}>
                            {(line) => {
                              const isMeta = line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("---") || line.startsWith("+++");
                              if (isMeta) {
                                return null;
                              }
                              const isHunk = line.startsWith("@@");
                              const isAdd = line.startsWith("+");
                              const isDel = line.startsWith("-");
                              return (
                                <div
                                  class={`px-3 whitespace-pre ${
                                    isHunk
                                      ? "text-subtle"
                                      : isAdd
                                        ? "bg-ok/[0.08] text-fg"
                                        : isDel
                                          ? "bg-bad/[0.08] text-bad"
                                          : "text-muted"
                                  }`}
                                >
                                  {line || " "}
                                </div>
                              );
                            }}
                          </For>
                        </div>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </Show>
          </div>
        </Show>

        <Show when={battenStore.state.inspectorTab === "checks"}>
          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-3">
            <div class="flex items-center gap-2">
              <button
                type="button"
                disabled={battenStore.state.verifyRunning || !battenStore.state.activeThreadId}
                onClick={() => {
                  if (battenStore.state.activeThreadId) {
                    void battenStore.triggerVerify(battenStore.state.activeThreadId);
                  }
                }}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 px-3.5 py-1.5 text-[12px] font-medium text-fg transition-colors"
              >
                {battenStore.state.verifyRunning ? "Running..." : "Run checks"}
              </button>
              <button
                type="button"
                disabled={battenStore.state.criticRunning || !battenStore.state.activeThreadId}
                onClick={() => {
                  if (battenStore.state.activeThreadId) {
                    void battenStore.triggerCritic(battenStore.state.activeThreadId);
                  }
                }}
                class="rounded-pill bg-action text-action-fg disabled:opacity-50 px-3.5 py-1.5 text-[12px] font-medium hover:opacity-90 transition-opacity"
              >
                {battenStore.state.criticRunning ? "Reviewing..." : "Run review"}
              </button>
            </div>

            <Show
              when={battenStore.state.latestVerify}
              fallback={
                <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle">
                  Checks run automatically after edits when <span class="font-mono text-fg">.batten/verify.toml</span> exists.
                </div>
              }
            >
              {(report) => (
                <div class="flex flex-col gap-2">
                  <div class="text-[12px] font-medium text-muted">Latest check results</div>
                  <Show
                    when={report().configFound}
                    fallback={<div class="text-[12px] text-subtle">No .batten/verify.toml found in this workspace.</div>}
                  >
                    <For each={report().results}>
                      {(check) => (
                        <div class="rounded-card border border-line bg-surface p-2.5 flex flex-col gap-1">
                          <div class="flex items-center justify-between text-[12.5px]">
                            <span class="font-medium text-fg">{check.name}</span>
                            <span class={`font-mono text-[11.5px] ${check.passed ? "text-ok" : "text-bad"}`}>
                              {check.passed ? "pass" : "fail"} ({Math.round(check.durationMs)}ms)
                            </span>
                          </div>
                          <Show when={!check.passed && check.outputTail}>
                            <pre class="font-mono text-[11px] bg-code-bg rounded-control p-2 overflow-x-auto max-h-32 text-fg whitespace-pre-wrap">
                              {check.outputTail}
                            </pre>
                          </Show>
                        </div>
                      )}
                    </For>
                  </Show>
                </div>
              )}
            </Show>

            <Show when={battenStore.state.latestCritic}>
              {(review) => (
                <div class="flex flex-col gap-2">
                  <div class="text-[12px] font-medium text-muted">Latest review ({review().status})</div>
                  <div class="rounded-card border border-line bg-surface p-3 text-[12.5px] text-fg flex flex-col gap-2">
                    <p>{review().summary}</p>
                    <For each={review().findings}>
                      {(finding) => (
                        <div class="rounded-control bg-code-bg p-2 text-[11.5px] font-mono">
                          <Show when={finding.file}>
                            <div class="text-muted">
                              {finding.file}
                              {finding.line ? `:${finding.line}` : ""}
                            </div>
                          </Show>
                          <div class="text-fg font-sans">{finding.summary}</div>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              )}
            </Show>
          </div>
        </Show>

        <Show when={battenStore.state.inspectorTab === "trace"}>
          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-1.5">
            <LatencyPlot traces={battenStore.state.traces} />
            <Show
              when={battenStore.state.traces.length > 0}
              fallback={<div class="text-[12.5px] text-subtle p-2">No trace events yet</div>}
            >
              {(() => {
                const visibleTraces = createMemo(() =>
                  [...battenStore.state.traces].reverse().slice(0, 60),
                );
                const maxTraceMs = createMemo(() =>
                  Math.max(
                    1,
                    ...visibleTraces().map((trace) =>
                      typeof trace.durationMs === "number" ? trace.durationMs : 0,
                    ),
                  ),
                );
                return (
                  <For each={visibleTraces()}>
                    {(entry) => (
                      <div class="rounded-control bg-code-bg px-2.5 py-1.5 font-mono text-[11px] flex flex-col gap-1">
                        <div class="flex items-center justify-between gap-2">
                          <span class="text-fg font-medium">{entry.kind}</span>
                          <span class="text-subtle tabular-nums">
                            {entry.durationMs !== undefined ? `${entry.durationMs}ms` : ""}
                          </span>
                        </div>
                        <Show when={entry.durationMs !== undefined && entry.durationMs > 0}>
                          <div class="h-1 w-full rounded-pill bg-surface-2 overflow-hidden">
                            <div
                              class="h-full rounded-pill bg-fg/25"
                              style={{
                                width: `${Math.max(4, Math.min(100, (entry.durationMs! / maxTraceMs()) * 100))}%`,
                              }}
                            />
                          </div>
                        </Show>
                        <div class="text-muted truncate">
                          {[entry.outcome, entry.rule, entry.detail, entry.error]
                            .filter(Boolean)
                            .join(" | ")}
                        </div>
                      </div>
                    )}
                  </For>
                );
              })()}
            </Show>
          </div>
        </Show>
        <Show when={battenStore.state.inspectorTab === "taste"}>
          <TastePanel />
        </Show>
      </aside>
    </Show>
  );
}

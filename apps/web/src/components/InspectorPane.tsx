import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { formatModelDisplayName } from "@batten/protocol";
import { inferCodeFenceLang, formatWorkedDuration } from "../lib/timeline-groups";
import type { SubagentRunRecord } from "../lib/types";
import { battenStore } from "../state/store";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircleIcon,
  ChecklistIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CollapseAllIcon,
  DiffIcon,
  FileIcon,
  PlusIcon,
  RetryIcon,
  SparkleIcon,
  StopCircleIcon,
  SubagentIcon,
  TerminalIcon,
  UndoIcon,
} from "./Icons";
import { FileTypeIcon } from "./FileTypeIcon";
import { GoalAndTasksPanel } from "./GoalAndTasksPanel";
import { MarkdownBlock } from "./MarkdownBlock";
import { TastePanel } from "./TastePanel";
import { LatencyPlot } from "./UsageChart";
import { WorkbenchNewTabHub } from "./WorkbenchNewTabHub";

function formatCriticVerdict(review: { verdict?: string; status?: string }): string {
  const raw = review.verdict ?? review.status ?? "error";
  if (raw === "clean") {
    return "Clean";
  }
  if (raw === "bug" || raw === "bugs_found") {
    return "Issues found";
  }
  if (raw === "skipped") {
    return "Skipped";
  }
  return "Error";
}

function criticVerdictTone(review: { verdict?: string; status?: string }): string {
  const raw = review.verdict ?? review.status ?? "error";
  if (raw === "clean") {
    return "text-ok";
  }
  if (raw === "bug" || raw === "bugs_found" || raw === "error") {
    return "text-bad";
  }
  return "text-muted";
}

export function InspectorPane() {
  const [collapsedFiles, setCollapsedFiles] = createSignal<Record<string, boolean>>({});
  const [commitPopoverOpen, setCommitPopoverOpen] = createSignal(false);
  const [commitMessageDraft, setCommitMessageDraft] = createSignal("");
  const [commentTarget, setCommentTarget] = createSignal<{
    filePath: string;
    lineNumber: number;
    codeLine: string;
  } | null>(null);
  const [commentDraft, setCommentDraft] = createSignal("");

  createEffect(() => {
    const threadId = battenStore.state.activeThreadId;
    setCollapsedFiles({});
    setCommitPopoverOpen(false);
    setCommentTarget(null);
    if (threadId && battenStore.state.inspectorOpen && battenStore.state.inspectorTab === "diff") {
      void battenStore.refreshGitShipStatus(threadId);
    }
  });

  const parseDiffHunks = (patch: string): Array<{ header: string; rawLines: string[]; startLine: number }> => {
    const lines = patch.split(/\r?\n/).slice(0, 220);
    const hunks: Array<{ header: string; rawLines: string[]; startLine: number }> = [];
    let current: { header: string; rawLines: string[]; startLine: number } | null = null;
    for (const line of lines) {
      if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("---") || line.startsWith("+++")) {
        continue;
      }
      if (line.startsWith("@@")) {
        const match = /\+(\d+)/.exec(line);
        const startLine = match ? Number.parseInt(match[1] ?? "1", 10) : 1;
        current = { header: line, rawLines: [line], startLine };
        hunks.push(current);
        continue;
      }
      if (!current) {
        current = { header: "", rawLines: [], startLine: 1 };
        hunks.push(current);
      }
      current.rawLines.push(line);
    }
    return hunks;
  };

  const diff = () => battenStore.state.liveDiff;
  const fileCount = createMemo(() => diff()?.files.length ?? 0);
  const isDiffInitialLoading = createMemo(
    () => (battenStore.state.diffLoading || battenStore.state.threadLoading) && !diff(),
  );
  const isChecksLoading = createMemo(
    () =>
      battenStore.state.threadLoading &&
      !battenStore.state.latestVerify &&
      !battenStore.state.latestCritic,
  );
  const isTraceInitialLoading = createMemo(
    () => battenStore.state.tracesLoading && battenStore.state.traces.length === 0,
  );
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

  const checksStatusLabel = createMemo(() => {
    const report = battenStore.state.latestVerify;
    if (!report) {
      return "Auto-runs after edits";
    }
    if (report.results.length === 0) {
      return "No checks detected";
    }
    const passed = report.results.filter((entry) => entry.passed).length;
    if (passed === report.results.length) {
      return `${passed}/${report.results.length} passed`;
    }
    return `${report.results.length - passed} of ${report.results.length} failed`;
  });

  const shouldPinChecksTop = createMemo(() => {
    const report = battenStore.state.latestVerify;
    return Boolean(report && report.results.length > 0 && !report.passed);
  });

  const renderChecksSkeleton = () => (
    <div
      class="shrink-0 rounded-card border border-line bg-surface p-3 flex flex-col gap-2"
      aria-busy="true"
      aria-label="Loading checks"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <div class="w-3.5 h-3.5 rounded-full batten-skeleton-bar shrink-0" />
          <div class="h-3 w-14 rounded-[4px] batten-skeleton-bar" />
          <div class="h-2.5 w-24 rounded-[4px] batten-skeleton-bar" />
        </div>
        <div class="h-6 w-[72px] rounded-pill batten-skeleton-bar shrink-0" />
      </div>
      <div class="h-2.5 w-3/4 rounded-[4px] batten-skeleton-bar" />
    </div>
  );

  const renderChecksAndReviewSection = () => (
    <div class="shrink-0 flex flex-col gap-2.5">
      <Show when={!isChecksLoading()} fallback={renderChecksSkeleton()}>
      <div class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2 batten-fade-in">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <Show
              when={
                battenStore.state.latestVerify &&
                battenStore.state.latestVerify.results.length > 0 &&
                !battenStore.state.latestVerify.passed
              }
              fallback={
                <CheckCircleIcon
                  class={`w-3.5 h-3.5 shrink-0 ${
                    battenStore.state.latestVerify &&
                    battenStore.state.latestVerify.results.length > 0 &&
                    battenStore.state.latestVerify.passed
                      ? "text-ok"
                      : "text-muted"
                  }`}
                />
              }
            >
              <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0 text-bad" />
            </Show>
            <span class="text-[12px] font-medium text-fg">Checks</span>
            <span class="text-[11.5px] text-muted truncate">{checksStatusLabel()}</span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <Show
              when={
                battenStore.state.latestVerify?.source === "auto_detected" &&
                battenStore.state.latestVerify.results.length > 0 &&
                battenStore.state.activeThreadId
              }
            >
              <button
                type="button"
                onClick={() => {
                  if (battenStore.state.activeThreadId) {
                    void battenStore.saveDetectedVerifyConfig(battenStore.state.activeThreadId);
                  }
                }}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 py-1 text-[11px] font-medium text-fg transition-colors whitespace-nowrap"
              >
                Save verify.toml
              </button>
            </Show>
            <button
              type="button"
              disabled={battenStore.state.verifyRunning || !battenStore.state.activeThreadId}
              onClick={() => {
                if (battenStore.state.activeThreadId) {
                  void battenStore.triggerVerify(battenStore.state.activeThreadId);
                }
              }}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 px-2.5 py-1 text-[11px] font-medium text-fg transition-colors whitespace-nowrap"
            >
              {battenStore.state.verifyRunning ? "Running..." : "Run checks"}
            </button>
          </div>
        </div>

        <Show
          when={battenStore.state.latestVerify}
          fallback={
            <div class="text-[12px] text-subtle">
              Runs automatically after edits, or click <span class="font-medium text-fg">Run checks</span> now.
            </div>
          }
        >
          {(report) => (
            <Show
              when={report().results.length > 0}
              fallback={
                <div class="text-[12px] text-subtle">
                  No <span class="font-mono text-fg">.batten/verify.toml</span> or runnable scripts detected in this folder.
                </div>
              }
            >
              <div class="flex flex-col gap-1.5">
                <For each={report().results}>
                  {(check) => (
                    <div class="rounded-control border border-line bg-surface-2/40 p-2 flex flex-col gap-1">
                      <div class="flex items-center justify-between text-[12px]">
                        <span class="font-medium text-fg">{check.name}</span>
                        <span class={`font-mono text-[11px] ${check.passed ? "text-ok" : "text-bad"}`}>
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
              </div>
            </Show>
          )}
        </Show>
      </div>

      <Show when={battenStore.state.latestCritic}>
        {(review) => (
          <div class="rounded-card border border-line bg-surface p-3 text-[12px] text-fg flex flex-col gap-2 batten-fade-in">
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium text-fg">Code review</span>
              <span class={`font-medium text-[11.5px] ${criticVerdictTone(review())}`}>
                {formatCriticVerdict(review())}
              </span>
            </div>
            <p class="text-muted">{review().summary}</p>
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
        )}
      </Show>
      </Show>
    </div>
  );

  const isWorktree = () => diff()?.workspace?.mode === "auto-worktree";
  const snapshotCount = () => diff()?.workspace?.snapshotCount ?? 0;

  const subagentRuns = createMemo<SubagentRunRecord[]>(() => {
    const records: SubagentRunRecord[] = [];
    for (const node of battenStore.state.nodes) {
      if (node.kind === "system_note" && node.payload["subtype"] === "subagent_run") {
        records.push({
          subagentId: String(node.payload["subagentId"] ?? node.id),
          role: String(node.payload["role"] ?? "Subagent"),
          model: typeof node.payload["model"] === "string" ? node.payload["model"] : null,
          effort: typeof node.payload["effort"] === "string" ? node.payload["effort"] : null,
          status: node.payload["status"] === "failed" ? "failed" : "completed",
          text: String(node.payload["text"] ?? ""),
          durationMs: typeof node.payload["durationMs"] === "number" ? node.payload["durationMs"] : null,
          createdAt: node.createdAt,
        });
      }
    }
    const streaming = battenStore.state.streamingTurn;
    if (streaming && streaming.threadId === battenStore.state.activeThreadId) {
      for (const liveRun of streaming.subagents) {
        if (!records.some((entry) => entry.subagentId === liveRun.subagentId)) {
          records.push(liveRun);
        }
      }
    }
    return records;
  });

  const isSubagentsLoading = createMemo(
    () => battenStore.state.threadLoading && subagentRuns().length === 0,
  );

  const selectedSubagent = createMemo<SubagentRunRecord | null>(() => {
    const targetId = battenStore.state.activeSubagentId;
    const runs = subagentRuns();
    if (!targetId) {
      return null;
    }
    return runs.find((entry) => entry.subagentId === targetId) ?? null;
  });

  return (
    <Show
      when={
        battenStore.state.inspectorOpen &&
        battenStore.state.view === "thread" &&
        Boolean(battenStore.state.activeThreadId)
      }
    >
      <aside
        style={{ "--batten-inspector-width": `${battenStore.state.inspectorWidth}px` }}
        class={`flex-1 md:flex-none md:w-[var(--batten-inspector-width,448px)] shrink-0 bg-surface rounded-viewport border border-line flex flex-col overflow-hidden shadow-viewport min-w-0 transition-[opacity,transform] duration-150 ${
          battenStore.state.inspectorWillCollapse ? "opacity-45 translate-x-1" : ""
        }`}
      >
        <div class="px-2 sm:px-2.5 pt-1.5 bg-surface-2/40 flex items-center gap-0.5 sm:gap-1 text-[12px] shrink-0 overflow-x-auto batten-scroll-strip">
          <button
            type="button"
            onClick={() => battenStore.setState("inspectorTab", "diff")}
            class={`px-1.5 pt-2 pb-2 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
              battenStore.state.inspectorTab === "diff"
                ? "border-fg font-medium text-fg"
                : "border-transparent text-muted hover:text-fg"
            }`}
          >
            <DiffIcon class="w-3.5 h-3.5 shrink-0" />
            <span>{isDiffInitialLoading() ? "Diff" : `Diff (${fileCount()})`}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              battenStore.setState("inspectorTab", "trace");
              void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined);
            }}
            class={`px-1.5 pt-2 pb-2 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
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
            class={`px-1.5 pt-2 pb-2 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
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
            onClick={() => {
              battenStore.setState("inspectorTab", "tasks");
              if (battenStore.state.activeThreadId) {
                void battenStore.refreshThreadTasks(battenStore.state.activeThreadId);
              }
            }}
            class={`px-1.5 pt-2 pb-2 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
              battenStore.state.inspectorTab === "tasks"
                ? "border-fg font-medium text-fg"
                : "border-transparent text-muted hover:text-fg"
            }`}
          >
            <ChecklistIcon class="w-3.5 h-3.5 shrink-0" />
            <span>
              {battenStore.state.threadTasks.length > 0
                ? `Tasks (${battenStore.state.threadTasks.length})`
                : "Tasks"}
            </span>
          </button>
          <Show when={subagentRuns().length > 0 || battenStore.state.inspectorTab === "subagents"}>
            <button
              type="button"
              onClick={() => battenStore.setState("inspectorTab", "subagents")}
              class={`px-1.5 pt-2 pb-2 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                battenStore.state.inspectorTab === "subagents"
                  ? "border-fg font-medium text-fg"
                  : "border-transparent text-muted hover:text-fg"
              }`}
            >
              <SubagentIcon class="w-3.5 h-3.5 shrink-0 text-info" />
              <span>Subagents</span>
            </button>
          </Show>
          <Show when={battenStore.state.inspectorTab === "file" || battenStore.state.activeFileView}>
            <button
              type="button"
              onClick={() => battenStore.setState("inspectorTab", "file")}
              class={`px-1.5 pt-2 pb-2 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                battenStore.state.inspectorTab === "file"
                  ? "border-fg font-medium text-fg"
                  : "border-transparent text-muted hover:text-fg"
              }`}
            >
              <FileIcon class="w-3.5 h-3.5 shrink-0" />
              <span>File</span>
            </button>
          </Show>
          <Show when={battenStore.state.inspectorTab === "artifact" || battenStore.state.activeArtifactView}>
            <button
              type="button"
              onClick={() => battenStore.setState("inspectorTab", "artifact")}
              class={`px-1.5 pt-2 pb-2 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                battenStore.state.inspectorTab === "artifact"
                  ? "border-fg font-medium text-fg"
                  : "border-transparent text-muted hover:text-fg"
              }`}
            >
              <FileIcon class="w-3.5 h-3.5 shrink-0 text-info" />
              <span>Artifact</span>
            </button>
          </Show>
          <Show when={battenStore.state.inspectorTab === "background" || battenStore.state.backgroundTasks.length > 0}>
            <button
              type="button"
              onClick={() => {
                battenStore.setState("inspectorTab", "background");
                void battenStore.refreshBackgroundTasks();
              }}
              class={`px-1.5 pt-2 pb-2 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                battenStore.state.inspectorTab === "background"
                  ? "border-fg font-medium text-fg"
                  : "border-transparent text-muted hover:text-fg"
              }`}
            >
              <TerminalIcon class="w-3.5 h-3.5 shrink-0" />
              <span>Live</span>
            </button>
          </Show>
          <button
            type="button"
            aria-label="New workbench tab"
            title="New tab (Ctrl+T)"
            onClick={() => battenStore.setState("inspectorTab", "new-tab")}
            class={`ml-0.5 w-6 h-6 rounded-pill flex items-center justify-center shrink-0 transition-colors ${
              battenStore.state.inspectorTab === "new-tab"
                ? "bg-surface-hover text-fg"
                : "text-muted hover:text-fg hover:bg-surface-2"
            }`}
          >
            <PlusIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Close inspector"
            onClick={() => battenStore.setState("inspectorOpen", false)}
            class="md:hidden ml-auto w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <Show when={battenStore.state.inspectorTab === "diff"}>
          <div class="px-4 py-2 min-h-[44px] flex items-center justify-between gap-2 text-[12px] shrink-0">
            <Show
              when={!isDiffInitialLoading()}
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
                  {fileCount()} {fileCount() === 1 ? "file" : "files"}
                </span>
                <span class="font-mono text-ok">+{diff()?.totalAdditions ?? 0}</span>
                <span class="font-mono text-bad">-{diff()?.totalDeletions ?? 0}</span>
              </div>
              <div class="flex items-center gap-1.5 batten-fade-in">
              <Show when={fileCount() > 0}>
                <button
                  type="button"
                  disabled={battenStore.state.criticRunning || !battenStore.state.activeThreadId}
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
                  onClick={() => battenStore.confirmMergeWorktree(battenStore.state.activeThreadId!)}
                  class="rounded-pill bg-action text-action-fg px-3 py-1 text-[12px] font-medium hover:opacity-90 transition-opacity"
                >
                  Merge
                </button>
                <button
                  type="button"
                  onClick={() => battenStore.confirmDiscardWorktree(battenStore.state.activeThreadId!)}
                  class="rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 py-1 text-[12px] font-medium text-bad transition-colors"
                >
                  Discard
                </button>
              </Show>
              <Show when={!isWorktree() && snapshotCount() > 0 && battenStore.state.activeThreadId}>
                <button
                  type="button"
                  onClick={() => battenStore.confirmUndoChanges(battenStore.state.activeThreadId!)}
                  class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3 py-1 text-[12px] font-medium text-fg transition-colors"
                >
                  Undo ({snapshotCount()})
                </button>
              </Show>
            </div>
            </Show>
          </div>

          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2.5 batten-scroll-contain">
            <Show when={battenStore.state.gitShipStatus?.isGitRepo && battenStore.state.activeThreadId}>
              {(() => {
                const ship = () => battenStore.state.gitShipStatus!;
                const threadId = () => battenStore.state.activeThreadId!;
                return (
                  <div class="shrink-0 rounded-card border border-line bg-surface p-2.5 flex flex-col gap-2">
                    <div class="flex items-center justify-between gap-2 flex-wrap">
                      <span class="font-mono text-[11.5px] text-muted truncate">
                        {ship().branch ?? "HEAD"}
                        {ship().ahead > 0 ? ` (+${ship().ahead})` : ""}
                      </span>
                      <div class="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={ship().changedCount === 0}
                          onClick={() => {
                            if (!commitPopoverOpen()) {
                              setCommitMessageDraft(ship().suggestedMessage || "chore: update workspace");
                            }
                            setCommitPopoverOpen(!commitPopoverOpen());
                          }}
                          class="h-6 px-2.5 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-40 text-[11px] font-medium text-fg transition-colors"
                        >
                          Commit
                        </button>
                        <button
                          type="button"
                          disabled={ship().ahead === 0}
                          onClick={() => void battenStore.handleGitPushPr(threadId(), { createPr: false })}
                          class="h-6 px-2.5 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-40 text-[11px] font-medium text-fg transition-colors"
                        >
                          Push
                        </button>
                        <button
                          type="button"
                          disabled={!ship().ghAvailable}
                          title={ship().ghAvailable ? "Push and open a GitHub PR" : "Install and authenticate gh CLI to create PRs"}
                          onClick={() =>
                            void battenStore.handleGitPushPr(threadId(), {
                              title: ship().suggestedMessage || ship().branch || "Update",
                              createPr: true,
                            })
                          }
                          class="h-6 px-2.5 rounded-pill bg-action text-action-fg hover:opacity-90 disabled:opacity-40 text-[11px] font-medium transition-opacity"
                        >
                          Create PR
                        </button>
                      </div>
                    </div>
                    <Show when={commitPopoverOpen()}>
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          const message = commitMessageDraft().trim();
                          if (!message) {
                            return;
                          }
                          void battenStore.handleGitCommit(threadId(), message).then((ok) => {
                            if (ok) {
                              setCommitPopoverOpen(false);
                              setCommitMessageDraft("");
                            }
                          });
                        }}
                        class="flex items-center gap-1.5"
                      >
                        <input
                          type="text"
                          value={commitMessageDraft()}
                          onInput={(event) => setCommitMessageDraft(event.currentTarget.value)}
                          placeholder="Commit message..."
                          class="flex-1 min-w-0 h-7 rounded-control border border-line bg-surface-2/50 px-2 text-[11.5px] text-fg outline-none focus:border-fg/40"
                        />
                        <button
                          type="submit"
                          disabled={!commitMessageDraft().trim()}
                          class="h-7 px-2.5 rounded-pill bg-action text-action-fg disabled:opacity-40 text-[11px] font-medium shrink-0"
                        >
                          Save
                        </button>
                      </form>
                    </Show>
                  </div>
                );
              })()}
            </Show>
            <Show when={shouldPinChecksTop()}>{renderChecksAndReviewSection()}</Show>
            <Show
              when={!isDiffInitialLoading()}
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
                when={fileCount() > 0}
                fallback={
                  <div class="shrink-0 rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center batten-fade-in">
                    No file changes yet
                  </div>
                }
              >
                <div class="shrink-0 flex flex-col gap-2.5 batten-fade-in">
                  <For each={diff()?.files ?? []}>
                {(file) => {
                  const isCollapsed = () => Boolean(collapsedFiles()[file.filePath]);
                  return (
                    <div class="shrink-0 rounded-card border border-line bg-surface overflow-hidden">
                      <div class="px-3 py-2 bg-surface-2 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          aria-expanded={!isCollapsed()}
                          data-revealed={!isCollapsed() ? "true" : "false"}
                          onClick={() =>
                            setCollapsedFiles((previous) => ({
                              ...previous,
                              [file.filePath]: !previous[file.filePath],
                            }))
                          }
                          class="batten-reveal-host flex items-center gap-1.5 min-w-0 max-w-full text-left"
                        >
                          <FileTypeIcon path={file.filePath} class="w-3.5 h-3.5 shrink-0" />
                          <span class="font-mono text-[11.5px] font-medium text-fg truncate">
                            {file.filePath}
                          </span>
                          <Show
                            when={!isCollapsed()}
                            fallback={<ChevronRightIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle shrink-0" />}
                          >
                            <ChevronDownIcon class="batten-hover-reveal w-3.5 h-3.5 text-subtle shrink-0" />
                          </Show>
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
                                battenStore.confirmUndoChanges(battenStore.state.activeThreadId, file.filePath);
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
                          <For each={parseDiffHunks(file.patch)}>
                            {(hunk) => (
                              <div class="flex flex-col">
                                <Show when={hunk.header.startsWith("@@")}>
                                  <div class="px-3 py-0.5 flex items-center justify-between gap-2 bg-surface-2/40">
                                    <span class="text-subtle truncate">{hunk.header}</span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (battenStore.state.activeThreadId) {
                                          void battenStore.handleRevertDiffHunk(
                                            battenStore.state.activeThreadId,
                                            file.filePath,
                                            hunk.rawLines.join("\n"),
                                          );
                                        }
                                      }}
                                      class="text-[10.5px] font-sans font-medium text-muted hover:text-bad shrink-0 transition-colors"
                                    >
                                      Revert hunk
                                    </button>
                                  </div>
                                </Show>
                                <For each={hunk.rawLines.filter((line) => !line.startsWith("@@"))}>
                                  {(line, lineOffset) => {
                                    const isAdd = line.startsWith("+");
                                    const isDel = line.startsWith("-");
                                    const displayLineNumber = () => hunk.startLine + lineOffset();
                                    const isCommentingHere = () => {
                                      const target = commentTarget();
                                      return Boolean(
                                        target &&
                                          target.filePath === file.filePath &&
                                          target.lineNumber === displayLineNumber(),
                                      );
                                    };
                                    return (
                                      <>
                                        <div
                                          role="button"
                                          tabIndex={0}
                                          title="Click to add inline comment to composer"
                                          onClick={() => {
                                            setCommentTarget({
                                              filePath: file.filePath,
                                              lineNumber: displayLineNumber(),
                                              codeLine: line,
                                            });
                                            setCommentDraft("");
                                          }}
                                          onKeyDown={(event) => {
                                            if (event.key === "Enter") {
                                              setCommentTarget({
                                                filePath: file.filePath,
                                                lineNumber: displayLineNumber(),
                                                codeLine: line,
                                              });
                                              setCommentDraft("");
                                            }
                                          }}
                                          class={`px-3 whitespace-pre-wrap break-words cursor-pointer hover:brightness-95 ${
                                            isAdd
                                              ? "bg-ok/[0.08] text-fg"
                                              : isDel
                                                ? "bg-bad/[0.08] text-bad"
                                                : "text-muted"
                                          }`}
                                        >
                                          {line || " "}
                                        </div>
                                        <Show when={isCommentingHere()}>
                                          <form
                                            onSubmit={(event) => {
                                              event.preventDefault();
                                              const note = commentDraft().trim();
                                              if (!note) {
                                                return;
                                              }
                                              battenStore.addDiffComment({
                                                filePath: file.filePath,
                                                lineNumber: displayLineNumber(),
                                                codeLine: line,
                                                comment: note,
                                              });
                                              setCommentTarget(null);
                                              setCommentDraft("");
                                            }}
                                            class="px-3 py-1.5 bg-surface flex items-center gap-1.5 font-sans"
                                          >
                                            <input
                                              type="text"
                                              value={commentDraft()}
                                              onInput={(event) => setCommentDraft(event.currentTarget.value)}
                                              placeholder={`Comment on line ${displayLineNumber()}...`}
                                              class="flex-1 min-w-0 h-6 rounded-control border border-line bg-surface-2/50 px-2 text-[11px] text-fg outline-none focus:border-fg/40"
                                            />
                                            <button
                                              type="submit"
                                              disabled={!commentDraft().trim()}
                                              class="h-6 px-2 rounded-pill bg-action text-action-fg text-[10.5px] font-medium disabled:opacity-40"
                                            >
                                              Add
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setCommentTarget(null)}
                                              class="h-6 px-2 rounded-pill bg-surface-2 text-muted text-[10.5px]"
                                            >
                                              Cancel
                                            </button>
                                          </form>
                                        </Show>
                                      </>
                                    );
                                  }}
                                </For>
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>
                    </div>
                  );
                }}
              </For>
                </div>
              </Show>
            </Show>
            <Show when={!shouldPinChecksTop()}>{renderChecksAndReviewSection()}</Show>
          </div>
        </Show>

        <Show when={battenStore.state.inspectorTab === "trace"}>
          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2 batten-scroll-contain min-h-0">
            <div class="flex items-center justify-between gap-2 shrink-0">
              <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/80">
                <button
                  type="button"
                  aria-pressed={battenStore.state.traceScope === "thread"}
                  onClick={() => battenStore.setTraceScope("thread")}
                  class={`px-2.5 py-1 rounded-pill text-[11.5px] font-medium transition-colors whitespace-nowrap ${
                    battenStore.state.traceScope === "thread"
                      ? "bg-surface text-fg shadow-viewport"
                      : "text-muted hover:text-fg"
                  }`}
                >
                  This thread
                </button>
                <button
                  type="button"
                  aria-pressed={battenStore.state.traceScope === "all"}
                  onClick={() => battenStore.setTraceScope("all")}
                  class={`px-2.5 py-1 rounded-pill text-[11.5px] font-medium transition-colors whitespace-nowrap ${
                    battenStore.state.traceScope === "all"
                      ? "bg-surface text-fg shadow-viewport"
                      : "text-muted hover:text-fg"
                  }`}
                >
                  All
                </button>
              </div>
              <button
                type="button"
                aria-label="Refresh traces"
                title="Refresh traces"
                onClick={() => void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined)}
                class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
              >
                <RetryIcon class={`w-3.5 h-3.5 ${battenStore.state.tracesLoading ? "animate-spin" : ""}`} />
              </button>
            </div>
            <Show
              when={!isTraceInitialLoading()}
              fallback={
                <div class="flex flex-col gap-2" aria-busy="true" aria-label="Loading traces">
                  <div class="h-14 rounded-card batten-skeleton-bar shrink-0" />
                  <For each={["58%", "74%", "48%", "66%"]}>
                    {(nameWidth) => (
                      <div class="rounded-control bg-code-bg px-2.5 py-2 flex flex-col gap-1.5">
                        <div class="flex items-center justify-between gap-3">
                          <div class="h-2.5 rounded-[4px] batten-skeleton-bar" style={{ width: nameWidth }} />
                          <div class="h-2.5 w-9 rounded-[4px] batten-skeleton-bar shrink-0" />
                        </div>
                        <div class="h-1 w-full rounded-pill batten-skeleton-bar" />
                      </div>
                    )}
                  </For>
                </div>
              }
            >
              <div class="flex flex-col gap-2 batten-fade-in">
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
                                  class="h-full rounded-pill bg-fg/35"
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
          </div>
        </Show>
        <Show when={battenStore.state.inspectorTab === "taste"}>
          <TastePanel />
        </Show>
        <Show when={battenStore.state.inspectorTab === "tasks"}>
          <GoalAndTasksPanel />
        </Show>
        <Show when={battenStore.state.inspectorTab === "new-tab"}>
          <WorkbenchNewTabHub subagents={subagentRuns()} />
        </Show>
        <Show when={battenStore.state.inspectorTab === "file"}>
          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2 batten-scroll-contain min-h-0 batten-fade-in">
            <Show
              when={!battenStore.state.fileViewLoading}
              fallback={
                <div class="flex flex-col gap-2" aria-busy="true" aria-label="Loading file">
                  <div class="h-3 w-40 rounded-[4px] batten-skeleton-bar" />
                  <div class="h-3 w-full rounded-[4px] batten-skeleton-bar" />
                  <div class="h-3 w-3/4 rounded-[4px] batten-skeleton-bar" />
                </div>
              }
            >
              <Show
                when={battenStore.state.activeFileView}
                fallback={
                  <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center">
                    Pick a file from the + New Tab hub to inspect it here.
                  </div>
                }
              >
                {(fileView) => (
                  <>
                    <div class="flex items-center justify-between gap-2 text-[12px]">
                      <div class="flex items-center gap-2 min-w-0">
                        <FileTypeIcon path={fileView().path} class="w-3.5 h-3.5 shrink-0" />
                        <span class="font-mono text-[12px] text-fg truncate" title={fileView().path}>
                          {fileView().path}
                        </span>
                      </div>
                      <Show when={fileView().truncated}>
                        <span class="text-[11px] text-subtle shrink-0">First 64 KB</span>
                      </Show>
                    </div>
                    <MarkdownBlock
                      markdown={`\`\`\`${inferCodeFenceLang(fileView().path)}\n${fileView().content}\n\`\`\``}
                    />
                  </>
                )}
              </Show>
            </Show>
          </div>
        </Show>
        <Show when={battenStore.state.inspectorTab === "artifact"}>
          <div class="flex-1 overflow-y-auto p-3.5 flex flex-col gap-3 batten-scroll-contain min-h-0 batten-fade-in">
            <Show
              when={battenStore.state.activeArtifactView}
              fallback={
                <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center">
                  Select an artifact from the + New Tab hub to view it.
                </div>
              }
            >
              {(artifact) => (
                <>
                  <div class="flex items-center gap-2 text-[13px] font-medium text-fg">
                    <FileIcon class="w-4 h-4 text-info shrink-0" />
                    <span class="truncate">{artifact().title}</span>
                  </div>
                  <MarkdownBlock markdown={artifact().markdown} />
                </>
              )}
            </Show>
          </div>
        </Show>
        <Show when={battenStore.state.inspectorTab === "background"}>
          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2.5 batten-scroll-contain min-h-0 batten-fade-in">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[12.5px] font-medium text-fg">Background tasks</span>
              <button
                type="button"
                aria-label="Refresh background tasks"
                onClick={() => void battenStore.refreshBackgroundTasks()}
                class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
              >
                <RetryIcon class="w-3.5 h-3.5" />
              </button>
            </div>
            <Show
              when={battenStore.state.backgroundTasks.length > 0}
              fallback={
                <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center">
                  No active background turns or terminals right now.
                </div>
              }
            >
              <For each={battenStore.state.backgroundTasks}>
                {(task) => (
                  <div class="rounded-card border border-line bg-surface px-3 py-2 flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0">
                      <TerminalIcon class="w-3.5 h-3.5 text-info shrink-0" />
                      <div class="flex flex-col min-w-0">
                        <span class="text-[12.5px] font-medium text-fg truncate">{task.label}</span>
                        <span class="text-[11px] text-subtle font-mono">{task.kind}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void battenStore.stopBackgroundTask(task.id)}
                      class="rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 py-1 text-[11.5px] font-medium text-bad inline-flex items-center gap-1 shrink-0 transition-colors"
                    >
                      <StopCircleIcon class="w-3 h-3" />
                      <span>Stop</span>
                    </button>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </Show>
        <Show when={battenStore.state.inspectorTab === "subagents"}>
          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-3 batten-scroll-contain min-h-0">
            <Show
              when={selectedSubagent()}
              fallback={
                <Show
                  when={!isSubagentsLoading()}
                  fallback={
                    <div class="flex flex-col gap-2.5" aria-busy="true" aria-label="Loading subagents">
                      <span class="text-[12px] batten-shimmer-text self-start">Loading subagents</span>
                      <For each={["62%", "48%"]}>
                        {(roleWidth) => (
                          <div class="w-full rounded-card border border-line bg-surface px-3 py-2.5 flex items-center justify-between gap-2">
                            <div class="flex items-center gap-2 min-w-0 flex-1">
                              <div class="w-4 h-4 rounded-full batten-skeleton-bar shrink-0" />
                              <div class="h-3 rounded-[4px] batten-skeleton-bar" style={{ width: roleWidth }} />
                            </div>
                            <div class="h-2.5 w-10 rounded-[4px] batten-skeleton-bar shrink-0" />
                          </div>
                        )}
                      </For>
                    </div>
                  }
                >
                  <Show
                    when={subagentRuns().length > 0}
                    fallback={
                      <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center batten-fade-in">
                        No subagents ran in this thread yet.
                      </div>
                    }
                  >
                    <div class="flex flex-col gap-2.5 batten-fade-in">
                      <For each={subagentRuns()}>
                        {(run) => (
                          <button
                            type="button"
                            onClick={() => battenStore.setState("activeSubagentId", run.subagentId)}
                            class="w-full rounded-card border border-line bg-surface hover:border-fg/30 px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-colors"
                          >
                            <span class="flex items-center gap-2 min-w-0">
                              <SubagentIcon class="w-4 h-4 text-info shrink-0" />
                              <span class="text-[13px] font-medium text-fg truncate">{run.role}</span>
                            </span>
                            <span
                              class={`text-[11.5px] font-mono shrink-0 ${
                                run.status === "failed" ? "text-bad" : run.status === "started" ? "text-info" : "text-muted"
                              }`}
                            >
                              {run.status === "started"
                                ? "working"
                                : run.status === "failed"
                                  ? "failed"
                                  : (formatWorkedDuration(run.durationMs)?.replace("Worked for ", "") ?? "done")}
                            </span>
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </Show>
              }
            >
              {(run) => (
                <div class="flex flex-col gap-3">
                  <div class="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => battenStore.setState("activeSubagentId", null)}
                      class="flex items-center gap-2 min-w-0 text-left text-fg hover:opacity-80 transition-opacity"
                    >
                      <ArrowLeftIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                      <SubagentIcon class="w-4 h-4 text-info shrink-0" />
                      <span class="text-[13.5px] font-medium truncate">{run().role}</span>
                    </button>
                    <Show when={run().model}>
                      <span class="text-[11.5px] text-muted truncate shrink-0">
                        {formatModelDisplayName(run().model!)}
                        {run().effort ? `, ${run().effort}` : ""}
                      </span>
                    </Show>
                  </div>
                  <Show when={formatWorkedDuration(run().durationMs)}>
                    {(worked) => <span class="text-[12px] text-subtle">{worked()}</span>}
                  </Show>
                  <Show
                    when={run().text.trim().length > 0}
                    fallback={
                      <div class="rounded-control bg-surface-2/60 px-3 py-2 text-[12px] text-muted">
                        {run().status === "started" ? "Working..." : "No output returned."}
                      </div>
                    }
                  >
                    <MarkdownBlock markdown={run().text} />
                  </Show>
                </div>
              )}
            </Show>
          </div>
        </Show>
      </aside>
    </Show>
  );
}

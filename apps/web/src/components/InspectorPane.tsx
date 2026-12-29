import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { formatModelDisplayName } from "@batten/protocol";
import {
  canMoveTab,
  isFileTabId,
  NEW_TAB_ID,
  orderInspectorTabs,
  tabKindFromId,
} from "../lib/inspector-tabs";
import { formatWorkedDuration } from "../lib/timeline-groups";
import type { InspectorTab, SubagentRunRecord } from "../lib/types";
import { buildWidgetScopeKey } from "../lib/widget-state";
import { basenameOfPath, battenStore } from "../state/store";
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
  LayersIcon,
  PinIcon,
  PlusIcon,
  RetryIcon,
  StopCircleIcon,
  SubagentIcon,
  TerminalIcon,
  UndoIcon,
} from "./Icons";
import { ChatWidgetHost } from "./ChatWidgetHost";
import { FileTypeIcon } from "./FileTypeIcon";
import { FileViewerPanel } from "./FileViewerPanel";
import { DiffViewer } from "./DiffViewer";
import { GoalAndTasksPanel } from "./GoalAndTasksPanel";
import { MarkdownBlock } from "./MarkdownBlock";
import { LatencyPlot } from "./UsageChart";
import { WorkbenchNewTabHub } from "./WorkbenchNewTabHub";

function formatUsdCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return "$0";
  }
  if (value < 0.001) {
    return "<$0.001";
  }
  if (value < 0.1) {
    return `$${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  }
  return `$${value.toFixed(2)}`;
}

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
  let tabStripRef: HTMLDivElement | undefined;
  const [stripFadeLeft, setStripFadeLeft] = createSignal(false);
  const [stripFadeRight, setStripFadeRight] = createSignal(false);
  const [draggingTabId, setDraggingTabId] = createSignal<string | null>(null);
  const [tabDropIndicator, setTabDropIndicator] = createSignal<{
    tabId: string;
    position: "before" | "after";
  } | null>(null);

  const clearTabDragState = () => {
    setDraggingTabId(null);
    setTabDropIndicator(null);
  };

  const computeHorizontalInsertPosition = (event: DragEvent): "before" | "after" => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    return event.clientX < rect.left + rect.width / 2 ? "before" : "after";
  };

  const updateTabStripFades = () => {
    const strip = tabStripRef;
    if (!strip) {
      setStripFadeLeft(false);
      setStripFadeRight(false);
      return;
    }
    setStripFadeLeft(strip.scrollLeft > 2);
    setStripFadeRight(strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 2);
  };

  createEffect(() => {
    void battenStore.state.activeThreadId;
    setCollapsedFiles({});
  });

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

  const [checksDetailsExpanded, setChecksDetailsExpanded] = createSignal(false);

  const checksStatusLabel = createMemo(() => {
    const report = battenStore.state.latestVerify;
    if (battenStore.state.verifyRunning) {
      return "Running...";
    }
    if (!report) {
      return "";
    }
    if (report.results.length === 0) {
      return "None detected";
    }
    const passed = report.results.filter((entry) => entry.passed).length;
    if (passed === report.results.length) {
      return `${passed}/${report.results.length} passed`;
    }
    return `${report.results.length - passed} of ${report.results.length} failed`;
  });

  const handleFixFailedChecks = () => {
    const report = battenStore.state.latestVerify;
    if (!report) {
      return;
    }
    const failed = report.results.filter((entry) => !entry.passed);
    if (failed.length === 0) {
      return;
    }
    const summary = failed
      .map((entry) => {
        const tail = entry.outputTail?.trim() ?? "";
        const clipped = tail.length > 1200 ? tail.slice(-1200) : tail;
        return clipped
          ? `### ${entry.name}\n\`\`\`\n${clipped}\n\`\`\``
          : `### ${entry.name}`;
      })
      .join("\n\n");
    void battenStore.submitPrompt(
      `Fix the failing verification checks below and re-run checks:\n\n${summary}`,
    );
  };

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

  const hasFailedChecks = () => {
    const report = battenStore.state.latestVerify;
    return Boolean(report && report.results.length > 0 && !report.passed);
  };

  const renderChecksAndReviewSection = () => (
    <div class="shrink-0 flex flex-col gap-2">
      <Show when={!isChecksLoading()} fallback={renderChecksSkeleton()}>
      <div
        class={
          hasFailedChecks()
            ? "rounded-card border border-line bg-surface p-3 flex flex-col gap-2 batten-fade-in"
            : "flex flex-col gap-1.5 batten-fade-in"
        }
      >
        <div
          class={`flex items-center justify-between gap-2 flex-wrap ${
            hasFailedChecks() ? "" : "px-1 py-0.5"
          }`}
        >
          <button
            type="button"
            disabled={!battenStore.state.latestVerify || battenStore.state.latestVerify.results.length === 0 || hasFailedChecks()}
            onClick={() => setChecksDetailsExpanded((previous) => !previous)}
            title={
              battenStore.state.latestVerify?.results.length === 0
                ? "Add .batten/verify.toml or runnable scripts to configure checks"
                : battenStore.state.latestVerify && !hasFailedChecks()
                  ? "Show or hide check results"
                  : "Verification checks run automatically after edits"
            }
            class="flex items-center flex-wrap gap-x-1.5 gap-y-0.5 min-w-0 text-left disabled:cursor-default"
          >
            <Show
              when={hasFailedChecks()}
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
            <Show when={checksStatusLabel()}>
              <span class={`text-[11.5px] leading-snug ${hasFailedChecks() ? "text-bad" : "text-muted"}`}>
                {checksStatusLabel()}
              </span>
            </Show>
          </button>
          <div class="flex items-center gap-1.5 shrink-0">
            <Show when={hasFailedChecks()}>
              <button
                type="button"
                disabled={Boolean(battenStore.state.streamingTurn)}
                title="Send failing check output to the agent to fix"
                onClick={handleFixFailedChecks}
                class="rounded-pill bg-action text-action-fg hover:opacity-90 disabled:opacity-50 px-2.5 py-1 text-[11px] font-medium transition-opacity whitespace-nowrap"
              >
                Fix failures
              </button>
            </Show>
            <Show
              when={
                battenStore.state.latestVerify?.source === "auto_detected" &&
                battenStore.state.latestVerify.results.length > 0 &&
                battenStore.state.activeThreadId
              }
            >
              <button
                type="button"
                title="Save auto-detected checks to .batten/verify.toml"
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
              title="Run workspace verification checks (auto-runs after edits)"
              onClick={() => {
                if (battenStore.state.activeThreadId) {
                  void battenStore.triggerVerify(battenStore.state.activeThreadId);
                }
              }}
              class="rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 px-2.5 py-1 text-[11px] font-medium text-fg transition-colors whitespace-nowrap"
            >
              {battenStore.state.verifyRunning
                ? "Running..."
                : hasFailedChecks()
                  ? "Re-run"
                  : "Run checks"}
            </button>
          </div>
        </div>

        <Show
          when={
            battenStore.state.latestVerify &&
            battenStore.state.latestVerify.results.length > 0 &&
            (hasFailedChecks() || checksDetailsExpanded())
          }
        >
          <div class="flex flex-col gap-1.5">
            <For each={battenStore.state.latestVerify?.results ?? []}>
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

  const widgetScopeKey = createMemo(() =>
    buildWidgetScopeKey(
      battenStore.state.activeThreadId,
      battenStore.state.activeBranchId,
    ),
  );

  const escalatedWidgets = createMemo(
    () => battenStore.state.escalatedWidgetsByScope[widgetScopeKey()] ?? [],
  );

  const activeEscalatedWidget = createMemo(() => {
    const list = escalatedWidgets();
    if (list.length === 0) {
      return null;
    }
    const activeId = battenStore.state.activeWidgetIdByScope[widgetScopeKey()];
    return (
      (activeId ? list.find((entry) => entry.widgetId === activeId) : null) ??
      list[list.length - 1] ??
      null
    );
  });

  const visibleInspectorTabIds = createMemo(() => {
    const dismissed = new Set(battenStore.state.dismissedInspectorTabIds);
    const merged: string[] = [...battenStore.state.openInspectorTabIds];
    const autoShow: Array<{ id: string; show: boolean }> = [
      {
        id: "tasks",
        show:
          battenStore.state.threadTasks.length > 0 ||
          Boolean(battenStore.state.goalLedger) ||
          battenStore.state.goalRunning,
      },
      { id: "widget", show: escalatedWidgets().length > 0 },
      { id: "subagents", show: subagentRuns().length > 0 },
      { id: "artifact", show: Boolean(battenStore.state.activeArtifactView) },
      { id: "background", show: battenStore.state.backgroundTasks.length > 0 },
    ];
    for (const candidate of autoShow) {
      if (candidate.show && !dismissed.has(candidate.id) && !merged.includes(candidate.id)) {
        merged.push(candidate.id);
      }
    }
    return orderInspectorTabs(
      merged,
      battenStore.state.openInspectorTabIds,
      battenStore.state.pinnedInspectorTabIds,
    );
  });

  const describeInspectorTab = (
    tabId: string,
  ): {
    id: string;
    kind: InspectorTab;
    label: string;
    title: string;
    filePath?: string;
    pinned: boolean;
  } => {
    const kind = tabKindFromId(tabId);
    const pinned = battenStore.state.pinnedInspectorTabIds.includes(tabId);
    if (kind === "file") {
      const view = battenStore.state.openFileViews[tabId];
      const filePath = view?.fullPath || view?.path || tabId.slice("file:".length);
      const label = view?.name || basenameOfPath(filePath) || "File";
      return { id: tabId, kind, label, title: filePath, filePath, pinned };
    }
    switch (kind) {
      case "diff":
        return {
          id: tabId,
          kind,
          label: isDiffInitialLoading() ? "Diff" : `Diff (${fileCount()})`,
          title: "View file changes and checks",
          pinned,
        };
      case "trace":
        return {
          id: tabId,
          kind,
          label: "Trace",
          title: "View daemon trace and latency events",
          pinned,
        };
      case "tasks":
        return {
          id: tabId,
          kind,
          label:
            battenStore.state.threadTasks.length > 0
              ? `Tasks (${battenStore.state.threadTasks.length})`
              : "Tasks",
          title: "View thread tasks and goal ledger",
          pinned,
        };
      case "widget":
        return {
          id: tabId,
          kind,
          label:
            escalatedWidgets().length > 1
              ? `Widget (${escalatedWidgets().length})`
              : "Widget",
          title: "View escalated interactive widgets",
          pinned,
        };
      case "subagents":
        return {
          id: tabId,
          kind,
          label: "Subagents",
          title: "View subagent runs",
          pinned,
        };
      case "artifact":
        return {
          id: tabId,
          kind,
          label: "Artifact",
          title: "View structured artifact",
          pinned,
        };
      case "background":
        return {
          id: tabId,
          kind,
          label: "Live",
          title: "View live background turns and terminals",
          pinned,
        };
      case "new-tab":
      default:
        return {
          id: tabId,
          kind: "new-tab",
          label: "New Tab",
          title: "New workbench tab",
          pinned: false,
        };
    }
  };

  createEffect(() => {
    const activeId = battenStore.state.activeInspectorTabId;
    void visibleInspectorTabIds();
    queueMicrotask(() => {
      const strip = tabStripRef;
      if (!strip) {
        return;
      }
      const activeTabElement = strip.querySelector<HTMLElement>(
        `[data-inspector-tab-id="${CSS.escape(activeId)}"]`,
      );
      if (activeTabElement) {
        activeTabElement.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      updateTabStripFades();
    });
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
        <div
          role="tablist"
          aria-label="Inspector views"
          onContextMenu={(event) => {
            if ((event.target as HTMLElement | null)?.closest('[role="tab"]')) {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            battenStore.openInspectorTabContextMenu({
              x: event.clientX,
              y: event.clientY,
              emptyStrip: true,
            });
          }}
          class="px-2 sm:px-2.5 pt-1.5 bg-surface-2/40 flex items-center gap-1 text-[12px] shrink-0"
        >
          <div
            ref={tabStripRef}
            onScroll={updateTabStripFades}
            data-fade-left={stripFadeLeft() ? "true" : "false"}
            data-fade-right={stripFadeRight() ? "true" : "false"}
            class="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto batten-scroll-strip"
          >
            <For each={visibleInspectorTabIds()}>
              {(tabId) => {
                const meta = createMemo(() => describeInspectorTab(tabId));
                const isActive = () => battenStore.state.activeInspectorTabId === tabId;
                const handleContextMenu = (event: MouseEvent) => {
                  event.preventDefault();
                  event.stopPropagation();
                  const ordered = visibleInspectorTabIds();
                  const pinnedList = battenStore.state.pinnedInspectorTabIds;
                  const currentIndex = ordered.indexOf(tabId);
                  const canCloseOthers = ordered.some(
                    (id) => id !== tabId && !pinnedList.includes(id),
                  );
                  const canCloseRight =
                    currentIndex >= 0 &&
                    ordered.slice(currentIndex + 1).some((id) => !pinnedList.includes(id));
                  battenStore.openInspectorTabContextMenu({
                    x: event.clientX,
                    y: event.clientY,
                    tabId,
                    tabKind: meta().kind,
                    tabLabel: meta().label,
                    tabPinned: meta().pinned,
                    tabFilePath: meta().filePath,
                    canCloseOthers,
                    canCloseRight,
                    canMoveLeft: canMoveTab(ordered, tabId, pinnedList, -1),
                    canMoveRight: canMoveTab(ordered, tabId, pinnedList, 1),
                  });
                };

                const isDragging = () => draggingTabId() === tabId;
                const dropSide = () => {
                  const indicator = tabDropIndicator();
                  return indicator && indicator.tabId === tabId ? indicator.position : null;
                };
                const canDragTab = tabId !== NEW_TAB_ID;

                return (
                  <div
                    role="tab"
                    tabindex={isActive() ? 0 : -1}
                    aria-selected={isActive()}
                    data-inspector-tab-id={tabId}
                    data-inspector-tab-pinned={meta().pinned ? "true" : "false"}
                    draggable={canDragTab}
                    title={meta().title}
                    onDragStart={(event) => {
                      if (!canDragTab) {
                        event.preventDefault();
                        return;
                      }
                      setDraggingTabId(tabId);
                      event.dataTransfer?.setData("text/plain", tabId);
                      if (event.dataTransfer) {
                        event.dataTransfer.effectAllowed = "move";
                      }
                    }}
                    onDragEnd={clearTabDragState}
                    onDragOver={(event) => {
                      const sourceId = draggingTabId();
                      if (!sourceId || sourceId === tabId || !canDragTab) {
                        return;
                      }
                      const pinnedSet = new Set(battenStore.state.pinnedInspectorTabIds);
                      if (pinnedSet.has(sourceId) !== pinnedSet.has(tabId)) {
                        return;
                      }
                      event.preventDefault();
                      if (event.dataTransfer) {
                        event.dataTransfer.dropEffect = "move";
                      }
                      setTabDropIndicator({
                        tabId,
                        position: computeHorizontalInsertPosition(event),
                      });
                    }}
                    onDragLeave={(event) => {
                      const related = event.relatedTarget as Node | null;
                      if (related && event.currentTarget.contains(related)) {
                        return;
                      }
                      const indicator = tabDropIndicator();
                      if (indicator?.tabId === tabId) {
                        setTabDropIndicator(null);
                      }
                    }}
                    onDrop={(event) => {
                      const sourceId = draggingTabId();
                      if (!sourceId || sourceId === tabId || !canDragTab) {
                        clearTabDragState();
                        return;
                      }
                      event.preventDefault();
                      event.stopPropagation();
                      const position = computeHorizontalInsertPosition(event);
                      const ordered = visibleInspectorTabIds();
                      clearTabDragState();
                      battenStore.reorderInspectorTab(sourceId, tabId, position, ordered);
                      queueMicrotask(updateTabStripFades);
                    }}
                    onClick={() => battenStore.selectInspectorTab(tabId)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        battenStore.selectInspectorTab(tabId);
                      }
                    }}
                    onMouseDown={(event) => {
                      if (event.button === 1) {
                        event.preventDefault();
                      }
                    }}
                    onAuxClick={(event) => {
                      if (event.button === 1) {
                        event.preventDefault();
                        event.stopPropagation();
                        battenStore.closeInspectorTab(tabId, visibleInspectorTabIds());
                      }
                    }}
                    onContextMenu={handleContextMenu}
                    class={`group relative px-1.5 pt-2 pb-2 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 border-b-2 cursor-pointer select-none ${
                      isDragging() ? "opacity-40" : ""
                    } ${
                      isActive()
                        ? "border-fg font-medium text-fg"
                        : "border-transparent text-muted hover:text-fg"
                    }`}
                  >
                    <Show when={dropSide() === "before"}>
                      <span
                        aria-hidden="true"
                        class="pointer-events-none absolute inset-y-1.5 left-0 w-[2px] rounded-pill bg-fg/70 z-10"
                      />
                    </Show>
                    <Show when={dropSide() === "after"}>
                      <span
                        aria-hidden="true"
                        class="pointer-events-none absolute inset-y-1.5 right-0 w-[2px] rounded-pill bg-fg/70 z-10"
                      />
                    </Show>
                    <Show when={meta().kind === "diff"}>
                      <DiffIcon class="w-3.5 h-3.5 shrink-0" />
                    </Show>
                    <Show when={meta().kind === "trace"}>
                      <ActivityIcon class="w-3.5 h-3.5 shrink-0" />
                    </Show>
                    <Show when={meta().kind === "tasks"}>
                      <ChecklistIcon class="w-3.5 h-3.5 shrink-0" />
                    </Show>
                    <Show when={meta().kind === "widget"}>
                      <LayersIcon class="w-3.5 h-3.5 shrink-0" />
                    </Show>
                    <Show when={meta().kind === "subagents"}>
                      <SubagentIcon class="w-3.5 h-3.5 shrink-0 text-info" />
                    </Show>
                    <Show when={meta().kind === "file"}>
                      <FileTypeIcon path={meta().filePath || meta().label} class="w-3.5 h-3.5 shrink-0" />
                    </Show>
                    <Show when={meta().kind === "artifact"}>
                      <FileIcon class="w-3.5 h-3.5 shrink-0 text-info" />
                    </Show>
                    <Show when={meta().kind === "background"}>
                      <TerminalIcon class="w-3.5 h-3.5 shrink-0" />
                    </Show>
                    <Show when={meta().kind === "new-tab"}>
                      <PlusIcon class="w-3.5 h-3.5 shrink-0" />
                    </Show>
                    <span class={isFileTabId(tabId) ? "max-w-[100px] truncate" : ""}>
                      {meta().label}
                    </span>
                    <Show
                      when={!meta().pinned}
                      fallback={
                        <PinIcon class="w-3 h-3 text-fg/70 shrink-0 ml-0.5" />
                      }
                    >
                      <button
                        type="button"
                        aria-label={`Close ${meta().label}`}
                        title="Close tab"
                        onClick={(event) => {
                          event.stopPropagation();
                          battenStore.closeInspectorTab(tabId, visibleInspectorTabIds());
                        }}
                        class={`h-4 rounded-[4px] flex items-center justify-center shrink-0 transition-[width,opacity] duration-150 hover:bg-surface-hover text-muted hover:text-fg overflow-hidden ${
                          isActive()
                            ? "w-4 ml-0.5 opacity-80 hover:opacity-100"
                            : "w-0 opacity-0 group-hover:w-4 group-hover:ml-0.5 group-hover:opacity-80 hover:!opacity-100"
                        }`}
                      >
                        <CloseIcon class="w-3 h-3 shrink-0" />
                      </button>
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
          <button
            type="button"
            aria-label="New workbench tab"
            title="New tab (Ctrl+T)"
            onClick={() => battenStore.openInspectorNewTab()}
            class={`ml-0.5 w-7 h-7 rounded-pill flex items-center justify-center shrink-0 transition-colors ${
              battenStore.state.activeInspectorTabId === NEW_TAB_ID
                ? "bg-surface-hover text-fg"
                : "text-muted hover:text-fg hover:bg-surface-2"
            }`}
          >
            <PlusIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Close inspector"
            title="Close inspector"
            onClick={() => battenStore.setState("inspectorOpen", false)}
            class="md:hidden w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <div
          class={
            battenStore.state.inspectorTab === "diff"
              ? "flex-1 min-h-0 flex flex-col"
              : "hidden"
          }
        >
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
                  disabled={fileCount() === 0}
                  title={
                    fileCount() === 0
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
                  disabled={fileCount() === 0}
                  title={
                    fileCount() === 0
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
                />
              </Show>
            </Show>
            <Show when={!shouldPinChecksTop()}>{renderChecksAndReviewSection()}</Show>
          </div>
        </div>

        <Show when={battenStore.state.inspectorTab === "trace"}>
          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2 batten-scroll-contain min-h-0 select-text">
            <div class="flex items-center justify-between gap-2 shrink-0">
              <div class="flex items-center gap-0.5 p-0.5 rounded-pill bg-surface-2/80">
                <button
                  type="button"
                  aria-pressed={battenStore.state.traceScope === "thread"}
                  title="Show traces for the current thread only"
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
                  title="Show traces across all threads"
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
                <Show
                  when={
                    battenStore.state.traceSummary &&
                    (battenStore.state.traceSummary.totalDecisions > 0 ||
                      battenStore.state.traceSummary.judge.calls > 0)
                  }
                >
                  {(() => {
                    const summary = () => battenStore.state.traceSummary!;
                    const total = () => Math.max(1, summary().totalDecisions);
                    const pct = (count: number) => `${(count / total()) * 100}%`;
                    return (
                      <div class="rounded-card border border-line bg-surface p-2.5 flex flex-col gap-2">
                        <div class="flex items-center justify-between gap-2">
                          <span class="text-[12px] font-medium text-fg">Safety funnel</span>
                          <span class="text-[11.5px] font-mono tabular-nums text-ok">
                            {summary().autoHandledPercent}% auto
                          </span>
                        </div>
                        <div class="grid grid-cols-4 gap-1.5">
                          <div class="rounded-control bg-surface-2/60 px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
                            <span class="text-[10.5px] text-muted truncate">L1 fast</span>
                            <span class="text-[13px] font-semibold font-mono tabular-nums text-fg leading-none">
                              {summary().layer1Count}
                            </span>
                            <span class="text-[10px] font-mono tabular-nums text-subtle">
                              {summary().avgLayer1Ms !== null ? `${summary().avgLayer1Ms}ms` : "0ms"}
                            </span>
                          </div>
                          <div class="rounded-control bg-surface-2/60 px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
                            <span class="text-[10.5px] text-muted truncate">L2 nudge</span>
                            <span class="text-[13px] font-semibold font-mono tabular-nums text-fg leading-none">
                              {summary().layer2Count}
                            </span>
                            <span class="text-[10px] font-mono tabular-nums text-subtle">self-fix</span>
                          </div>
                          <div class="rounded-control bg-surface-2/60 px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
                            <span class="text-[10.5px] text-muted truncate">Judge</span>
                            <span class="text-[13px] font-semibold font-mono tabular-nums text-fg leading-none">
                              {summary().judge.calls}
                            </span>
                            <span class="text-[10px] font-mono tabular-nums text-subtle truncate">
                              {summary().judge.cacheHits > 0
                                ? `${summary().judge.cacheHits} cached`
                                : summary().judge.avgLatencyMs !== null
                                  ? `${summary().judge.avgLatencyMs}ms`
                                  : "idle"}
                            </span>
                          </div>
                          <div class="rounded-control bg-surface-2/60 px-2 py-1.5 flex flex-col gap-0.5 min-w-0">
                            <span class="text-[10.5px] text-muted truncate">Manual</span>
                            <span class="text-[13px] font-semibold font-mono tabular-nums text-fg leading-none">
                              {summary().layer3ManualCount}
                            </span>
                            <span class="text-[10px] font-mono tabular-nums text-subtle">asked</span>
                          </div>
                        </div>
                        <Show when={summary().totalDecisions > 0}>
                          <div class="h-1.5 w-full rounded-pill bg-surface-2 overflow-hidden flex">
                            <div
                              class="h-full bg-ok/75"
                              style={{ width: pct(summary().layer1Count) }}
                            />
                            <div
                              class="h-full bg-warn/75"
                              style={{ width: pct(summary().layer2Count) }}
                            />
                            <div
                              class="h-full bg-fg/45"
                              style={{ width: pct(summary().layer3JudgeCount) }}
                            />
                            <div
                              class="h-full bg-bad/65"
                              style={{ width: pct(summary().layer3ManualCount) }}
                            />
                          </div>
                        </Show>
                        <Show when={summary().judge.calls > 0}>
                          <div class="flex items-center justify-between gap-2 text-[10.5px] text-muted font-mono tabular-nums">
                            <span class="truncate">
                              {summary().judge.lastModelLabel ?? "Safety judge"}
                            </span>
                            <span class="shrink-0">
                              {summary().judge.inputTokens + summary().judge.outputTokens} tok
                              {", "}
                              {summary().judge.apiCalls > 0
                                ? formatUsdCompact(summary().judge.estimatedCostUsd)
                                : "local $0"}
                              {summary().judge.errors > 0 ? `, ${summary().judge.errors} err` : ""}
                            </span>
                          </div>
                        </Show>
                      </div>
                    );
                  })()}
                </Show>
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
        <Show when={battenStore.state.inspectorTab === "tasks"}>
          <GoalAndTasksPanel />
        </Show>
        <Show when={battenStore.state.inspectorTab === "widget"}>
          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-3 batten-scroll-contain min-h-0 select-text">
            <Show when={escalatedWidgets().length > 1}>
              <div
                role="group"
                aria-label="Escalated widgets"
                class="shrink-0 flex items-center gap-1.5 overflow-x-auto batten-scroll-strip pb-0.5"
              >
                <For each={escalatedWidgets()}>
                  {(entry) => {
                    const isSelected = () =>
                      activeEscalatedWidget()?.widgetId === entry.widgetId;
                    return (
                      <button
                        type="button"
                        aria-pressed={isSelected()}
                        onClick={() => battenStore.setActiveWidgetId(entry.widgetId)}
                        class={`px-2.5 py-1 rounded-pill text-[11.5px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                          isSelected()
                            ? "bg-action text-action-fg"
                            : "bg-surface-2 text-muted hover:text-fg hover:bg-surface-hover"
                        }`}
                      >
                        {entry.widget.title}
                      </button>
                    );
                  }}
                </For>
              </div>
            </Show>
            <Show
              when={activeEscalatedWidget()}
              fallback={
                <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle text-center batten-fade-in">
                  No escalated widgets in this thread yet.
                </div>
              }
            >
              {(entry) => (
                <div class="batten-fade-in flex flex-col gap-2">
                  <ChatWidgetHost
                    widget={entry().widget}
                    mode="inspector"
                    surroundingText={entry().surroundingText ?? null}
                    onActionPrompt={(promptText) => void battenStore.submitPrompt(promptText)}
                  />
                </div>
              )}
            </Show>
          </div>
        </Show>
        <Show when={battenStore.state.inspectorTab === "new-tab"}>
          <WorkbenchNewTabHub subagents={subagentRuns()} />
        </Show>
        <Show when={battenStore.state.inspectorTab === "file"}>
          <FileViewerPanel />
        </Show>
        <Show when={battenStore.state.inspectorTab === "artifact"}>
          <div class="flex-1 overflow-y-auto p-3.5 flex flex-col gap-3 batten-scroll-contain min-h-0 batten-fade-in select-text">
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
          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-2.5 batten-scroll-contain min-h-0 batten-fade-in select-text">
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
          <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-3 batten-scroll-contain min-h-0 select-text">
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

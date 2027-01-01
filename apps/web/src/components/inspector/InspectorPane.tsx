import { createMemo, lazy, Show, Suspense } from "solid-js";
import { orderInspectorTabs } from "../../lib/inspector-tabs";
import type { SubagentRunRecord } from "../../lib/types";
import { buildWidgetScopeKey } from "../../lib/widget-state";
import { battenStore } from "../../state/store";
import { FileViewerPanel } from "../FileViewerPanel";
import { GoalAndTasksPanel } from "../GoalAndTasksPanel";
import { TracePanel } from "../TracePanel";
import { WorkbenchNewTabHub } from "../WorkbenchNewTabHub";
import { InspectorAuditTab } from "./InspectorAuditTab";
import { InspectorDiffTab } from "./InspectorDiffTab";
import {
  InspectorArtifactTab,
  InspectorBackgroundTab,
  InspectorWidgetTab,
} from "./InspectorSecondaryTabs";
import { InspectorSubagentsTab } from "./InspectorSubagentsTab";
import { InspectorTabBar } from "./InspectorTabBar";

const TerminalDrawer = lazy(() =>
  import("../TerminalDrawer").then((mod) => ({ default: mod.TerminalDrawer })),
);

export function InspectorPane() {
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

  const activeAuditRun = createMemo(() => battenStore.getActiveAuditRun());
  const auditRunExists = createMemo(() => battenStore.getActiveThreadAuditRuns().length > 0);
  const auditFindingCount = createMemo(() => activeAuditRun()?.counts.total ?? 0);

  const visibleInspectorTabIds = createMemo(() => {
    const dismissed = new Set(battenStore.state.dismissedInspectorTabIds);
    const merged: string[] = [...battenStore.state.openInspectorTabIds];
    const autoShow: Array<{ id: string; show: boolean }> = [
      { id: "audit", show: auditRunExists() },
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
      { id: "terminal", show: battenStore.state.terminalOpen },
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
        <InspectorTabBar
          visibleTabIds={visibleInspectorTabIds()}
          isDiffInitialLoading={isDiffInitialLoading()}
          fileCount={fileCount()}
          auditFindingCount={auditFindingCount()}
          escalatedWidgetCount={escalatedWidgets().length}
        />

        <InspectorDiffTab
          active={battenStore.state.inspectorTab === "diff"}
          isDiffInitialLoading={isDiffInitialLoading()}
          isChecksLoading={isChecksLoading()}
          fileCount={fileCount()}
        />

        <Show when={battenStore.state.inspectorTab === "audit"}>
          <InspectorAuditTab />
        </Show>

        <Show when={battenStore.state.inspectorTab === "trace"}>
          <TracePanel />
        </Show>
        <Show when={battenStore.state.inspectorTab === "tasks"}>
          <GoalAndTasksPanel />
        </Show>
        <Show when={battenStore.state.inspectorTab === "widget"}>
          <InspectorWidgetTab
            widgets={escalatedWidgets()}
            activeWidget={activeEscalatedWidget()}
          />
        </Show>
        <Show when={battenStore.state.inspectorTab === "new-tab"}>
          <WorkbenchNewTabHub subagents={subagentRuns()} />
        </Show>
        <Show when={battenStore.state.inspectorTab === "file"}>
          <FileViewerPanel />
        </Show>
        <Show when={battenStore.state.inspectorTab === "artifact"}>
          <InspectorArtifactTab />
        </Show>
        <Show when={battenStore.state.inspectorTab === "background"}>
          <InspectorBackgroundTab />
        </Show>
        <Show when={battenStore.state.inspectorTab === "subagents"}>
          <InspectorSubagentsTab runs={subagentRuns()} loading={isSubagentsLoading()} />
        </Show>
        <Show
          when={
            battenStore.state.openInspectorTabIds.includes("terminal") ||
            battenStore.state.terminalOpen
          }
        >
          <Suspense fallback={null}>
            <TerminalDrawer active={battenStore.state.inspectorTab === "terminal"} />
          </Suspense>
        </Show>
      </aside>
    </Show>
  );
}

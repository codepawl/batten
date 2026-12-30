import { For, Show } from "solid-js";
import type { MemoryGraphNodeId } from "../../lib/memory-graph";
import type {
  AutoDreamResponse,
  LearningEntryItem,
  LearningLedgerItem,
  MemoryHealthIssueKind,
  MemoryHealthReport,
} from "../../lib/types";
import { AlertTriangleIcon, ArchiveIcon, CheckCircleIcon, EyeIcon, SparkleIcon, UndoIcon } from "../Icons";
import { LearningEntryCard, type LearningEntryCardProps } from "../MemoryInspectorEntryCard";

export function formatShortTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  const diffMinutes = Math.max(0, Math.floor((Date.now() - parsed) / 60_000));
  if (diffMinutes < 1) return "just now";
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${Math.floor(diffHours / 24)}d ago`;
}

const HEALTH_KIND_LABELS: Record<MemoryHealthIssueKind, string> = {
  stale_reference: "Stale reference",
  stale_age: "Stale age",
  harmful_ratio: "Harmful ratio",
  conflict: "Conflict",
};

const HEALTH_KINDS: MemoryHealthIssueKind[] = [
  "stale_reference",
  "stale_age",
  "harmful_ratio",
  "conflict",
];

function dreamActionTone(action: string): string {
  const normalized = action.toLowerCase();
  if (normalized.includes("archive")) return "bg-warn/15 text-warn";
  if (normalized.includes("merge")) return "bg-info/15 text-info";
  if (normalized.includes("promote") || normalized.includes("restore")) return "bg-ok/15 text-ok";
  return "bg-surface text-muted";
}

export interface MemoryHealthAndDreamSectionProps {
  archivedEntries: LearningEntryItem[];
  ledger: LearningLedgerItem[];
  healthReport?: MemoryHealthReport | null;
  lastDreamReport?: AutoDreamResponse | null;
  busyId: string | null;
  dreaming: boolean;
  onRunDream: () => void;
  onRollbackLedger: (ledgerId: string) => void;
  onRollbackBatch?: (ledgerIds: string[]) => void;
  onSelectNode: (id: MemoryGraphNodeId) => void;
  onUpdateEntry: LearningEntryCardProps["onUpdate"];
  onPromote: (entryId: string) => void;
  onArchive: (entryId: string) => void;
}

export function MemoryHealthAndDreamSection(props: MemoryHealthAndDreamSectionProps) {
  const dreamChangesReport = () => {
    const report = props.lastDreamReport;
    return report && report.changes.length > 0 ? report : null;
  };

  const dreamArchivedCount = () => {
    const report = props.lastDreamReport;
    if (!report) return 0;
    return report.archivedStaleCount + report.archivedHarmfulCount + report.archivedOverflowCount;
  };

  const nonZeroHealthKinds = () => {
    const report = props.healthReport;
    if (!report) return [];
    return HEALTH_KINDS.filter((kind) => (report.countsByKind[kind] ?? 0) > 0).map((kind) => ({
      kind,
      label: HEALTH_KIND_LABELS[kind],
      count: report.countsByKind[kind],
    }));
  };

  return (
    <div class="flex flex-col gap-3.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-[12px] text-muted">
          {props.archivedEntries.length} archived lesson(s), {props.ledger.length} ledger event(s).
        </span>
        <button
          type="button"
          disabled={props.dreaming}
          onClick={() => props.onRunDream()}
          class="h-7 rounded-pill bg-action text-action-fg px-3 text-[12px] font-medium flex items-center gap-1 disabled:opacity-50"
        >
          <SparkleIcon class="w-3.5 h-3.5" />
          <span>{props.dreaming ? "Running..." : "Run AutoDream now"}</span>
        </button>
      </div>

      <Show when={dreamChangesReport()}>
        {(report) => (
          <div class="rounded-control border border-line bg-surface-2/40 p-3 flex flex-col gap-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-col gap-0.5 min-w-0">
                <span class="text-[12.5px] font-medium text-fg">Before / After Dream Diff</span>
                <span class="text-[11px] text-muted font-mono tabular-nums">
                  {report().mergedCount} merged, {dreamArchivedCount()} archived, {report().activeRemaining} active
                </span>
              </div>
              <Show when={props.onRollbackBatch && report().ledgerIds.length > 0}>
                <button
                  type="button"
                  disabled={props.busyId === "dream-batch"}
                  onClick={() => props.onRollbackBatch?.(report().ledgerIds)}
                  class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[11.5px] font-medium text-fg flex items-center gap-1 disabled:opacity-40 transition-colors shrink-0"
                >
                  <UndoIcon class="w-3 h-3" />
                  <span>{props.busyId === "dream-batch" ? "Undoing..." : "Undo Dream Batch"}</span>
                </button>
              </Show>
            </div>
            <div class="flex flex-col gap-1.5">
              <For each={report().changes}>
                {(change) => (
                  <div class="rounded-control bg-surface border border-line/70 px-2.5 py-2 flex flex-col gap-1">
                    <div class="flex flex-wrap items-center justify-between gap-1.5">
                      <div class="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span
                          class={`rounded-pill px-2 py-0.5 text-[10.5px] font-mono font-medium shrink-0 ${dreamActionTone(change.action)}`}
                        >
                          {change.action}
                        </span>
                        <span class="text-[12px] font-medium text-fg break-words">
                          {change.title}
                        </span>
                      </div>
                      <Show when={change.beforeStatus || change.afterStatus}>
                        <span class="text-[10.5px] font-mono text-subtle shrink-0">
                          {change.beforeStatus ?? "none"} -&gt; {change.afterStatus ?? "none"}
                        </span>
                      </Show>
                    </div>
                    <p class="text-[11px] text-muted leading-snug break-words">{change.reason}</p>
                  </div>
                )}
              </For>
            </div>
          </div>
        )}
      </Show>

      <Show when={props.healthReport}>
        {(report) => (
          <div class="flex flex-col gap-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="text-[12px] font-medium text-fg flex items-center gap-1.5">
                <Show
                  when={report().issues.length > 0}
                  fallback={<CheckCircleIcon class="w-3.5 h-3.5 text-ok shrink-0" />}
                >
                  <AlertTriangleIcon class="w-3.5 h-3.5 text-warn shrink-0" />
                </Show>
                <span>Memory health</span>
              </h3>
              <span class="text-[11px] text-muted font-mono tabular-nums">
                {report().issues.length} {report().issues.length === 1 ? "issue" : "issues"}
              </span>
            </div>

            <Show when={nonZeroHealthKinds().length > 0}>
              <div class="flex flex-wrap items-center gap-1.5">
                <For each={nonZeroHealthKinds()}>
                  {(item) => (
                    <span class="rounded-pill bg-surface-2 px-2 py-0.5 text-[10.5px] font-mono text-muted">
                      {item.label}: {item.count}
                    </span>
                  )}
                </For>
              </div>
            </Show>

            <Show
              when={report().issues.length > 0}
              fallback={
                <div class="rounded-control bg-surface-2/40 px-3 py-2.5 text-[12px] text-muted">
                  No stale references, age warnings, harmful ratios, or conflicts across{" "}
                  {report().activeEntries} active lesson(s).
                </div>
              }
            >
              <div class="flex flex-col gap-2">
                <For each={report().issues}>
                  {(issue) => (
                    <div
                      class={`rounded-control border px-3 py-2.5 flex flex-col gap-1.5 ${
                        issue.severity === "warn"
                          ? "border-warn/30 bg-warn/5"
                          : "border-line bg-surface-2/35"
                      }`}
                    >
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span
                            class={`rounded-pill px-2 py-0.5 text-[10.5px] font-medium uppercase tracking-wide shrink-0 ${
                              issue.severity === "warn"
                                ? "bg-warn/15 text-warn"
                                : "bg-info/15 text-info"
                            }`}
                          >
                            {issue.severity}
                          </span>
                          <span class="text-[11px] font-mono text-subtle">
                            {HEALTH_KIND_LABELS[issue.kind] ?? issue.kind}
                          </span>
                        </div>
                        <span class="text-[10.5px] font-mono text-subtle">{issue.source}</span>
                      </div>

                      <p class="text-[12.5px] font-medium text-fg break-words">{issue.title}</p>
                      <p class="text-[11.5px] text-muted leading-snug break-words">{issue.message}</p>

                      <Show when={issue.evidence}>
                        <pre class="rounded-control bg-surface border border-line/70 px-2 py-1.5 font-mono text-[10.5px] text-muted whitespace-pre-wrap break-words max-h-20 overflow-y-auto">
                          {issue.evidence}
                        </pre>
                      </Show>

                      <Show when={issue.suggestedAction}>
                        <p class="text-[11px] text-subtle break-words">
                          Suggested: {issue.suggestedAction}
                        </p>
                      </Show>

                      <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <Show when={issue.entryId}>
                          <button
                            type="button"
                            disabled={props.busyId === issue.entryId}
                            onClick={() => props.onArchive(issue.entryId!)}
                            class="h-6 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[11px] font-medium text-muted hover:text-fg flex items-center gap-1 disabled:opacity-40 transition-colors"
                          >
                            <ArchiveIcon class="w-3 h-3" />
                            <span>Archive</span>
                          </button>
                        </Show>
                        <button
                          type="button"
                          onClick={() =>
                            props.onSelectNode(
                              issue.entryId ? `entry:${issue.entryId}` : "frozen-memory",
                            )
                          }
                          class="h-6 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[11px] font-medium text-fg flex items-center gap-1 transition-colors"
                        >
                          <EyeIcon class="w-3 h-3" />
                          <span>Inspect</span>
                        </button>
                      </div>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
        )}
      </Show>

      <Show when={props.archivedEntries.length > 0}>
        <div class="flex flex-col gap-2">
          <h3 class="text-[12px] font-medium text-fg">Archived lessons</h3>
          <For each={props.archivedEntries}>
            {(entry) => (
              <LearningEntryCard
                entry={entry}
                busyId={props.busyId}
                onUpdate={props.onUpdateEntry}
                onPromote={props.onPromote}
                onArchive={props.onArchive}
              />
            )}
          </For>
        </div>
      </Show>

      <Show when={props.ledger.length > 0}>
        <div class="flex flex-col gap-1.5">
          <h3 class="text-[12px] font-medium text-fg">Recent ledger</h3>
          <For each={props.ledger.slice(0, 15)}>
            {(row) => (
              <div class="flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface-2/45 px-2.5 py-2 text-[11.5px]">
                <div class="flex flex-wrap items-center gap-2 min-w-0">
                  <span class="font-mono text-fg">{row.action}</span>
                  <span class="text-muted truncate">{row.reason}</span>
                  <span class="text-subtle">{formatShortTime(row.createdAt)}</span>
                </div>
                <Show when={row.beforeJson}>
                  <button
                    type="button"
                    disabled={props.busyId === row.id}
                    onClick={() => props.onRollbackLedger(row.id)}
                    class="h-6 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[11px] font-medium text-fg flex items-center gap-1 disabled:opacity-40"
                  >
                    <UndoIcon class="w-3 h-3" />
                    <span>Rollback</span>
                  </button>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import {
  archiveLearningEntry,
  fetchExtensions,
  fetchLearningState,
  fetchMemoryState,
  fetchSkillLedger,
  promoteLearningEntry,
  rollbackLearningLedger,
  rollbackSkill,
  runAutoDream,
  updateMemoryContent,
} from "../lib/api";
import type {
  ExtensionsResponse,
  LearningEntryItem,
  LearningLedgerItem,
  MemoryStateResponse,
  SkillLedgerItem,
} from "../lib/types";
import { battenStore } from "../state/store";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  RetryIcon,
  SparkleIcon,
  UndoIcon,
} from "./Icons";
import {
  formatShortRelativeTime,
  FrozenMemorySection,
  SkillAndExtensionsSections,
} from "./MemoryLearningSections";

export interface MemoryLearningSettingsTabProps {
  activeProjectDirectory: string;
}

type StatusFilter = "all" | "active" | "candidate" | "archived";

function statusBadgeClass(status: LearningEntryItem["status"]): string {
  if (status === "active") {
    return "bg-ok/15 text-ok";
  }
  if (status === "candidate") {
    return "bg-info/15 text-info";
  }
  return "bg-surface-2 text-muted";
}

export function MemoryLearningSettingsTab(props: MemoryLearningSettingsTabProps) {
  const [loading, setLoading] = createSignal(true);
  const [memoryState, setMemoryState] = createSignal<MemoryStateResponse | null>(null);
  const [memoryTarget, setMemoryTarget] = createSignal<"memory" | "user">("memory");
  const [memoryDraft, setMemoryDraft] = createSignal("");
  const [savingMemory, setSavingMemory] = createSignal(false);
  const [entries, setEntries] = createSignal<LearningEntryItem[]>([]);
  const [ledger, setLedger] = createSignal<LearningLedgerItem[]>([]);
  const [statusFilter, setStatusFilter] = createSignal<StatusFilter>("all");
  const [dreaming, setDreaming] = createSignal(false);
  const [ledgerExpanded, setLedgerExpanded] = createSignal(false);
  const [busyId, setBusyId] = createSignal<string | null>(null);
  const [skillLedger, setSkillLedger] = createSignal<SkillLedgerItem[]>([]);
  const [extensions, setExtensions] = createSignal<ExtensionsResponse | null>(null);

  const syncDraft = (state: MemoryStateResponse | null, target: "memory" | "user") => {
    setMemoryDraft(state ? (target === "user" ? state.userText : state.memoryText) : "");
  };

  const refreshAll = async () => {
    setLoading(true);
    try {
      const [memRes, learnRes, skillsRes, extRes] = await Promise.all([
        fetchMemoryState(),
        fetchLearningState({ limit: 100 }),
        fetchSkillLedger(40),
        fetchExtensions(props.activeProjectDirectory || undefined),
      ]);
      setMemoryState(memRes);
      syncDraft(memRes, memoryTarget());
      setEntries(learnRes.entries);
      setLedger(learnRes.ledger);
      setSkillLedger(skillsRes.entries);
      setExtensions(extRes);
    } catch (error) {
      battenStore.showToast(
        error instanceof Error ? error.message : "Failed to load memory and learning state",
      );
    } finally {
      setLoading(false);
    }
  };

  onMount(() => {
    void refreshAll();
  });

  const charLimit = createMemo(() => {
    const state = memoryState();
    return state
      ? memoryTarget() === "user" ? state.userCharLimit : state.memoryCharLimit
      : memoryTarget() === "user" ? 1375 : 2200;
  });

  const memoryDirty = createMemo(() => {
    const state = memoryState();
    const original = state ? (memoryTarget() === "user" ? state.userText : state.memoryText) : "";
    return memoryDraft() !== original;
  });

  const memoryOverCap = createMemo(() => memoryDraft().trim().length > charLimit());

  const filteredEntries = createMemo(() => {
    const filter = statusFilter();
    return filter === "all" ? entries() : entries().filter((item) => item.status === filter);
  });

  const statusCounts = createMemo(() => {
    const counts = { all: entries().length, active: 0, candidate: 0, archived: 0 };
    for (const item of entries()) {
      counts[item.status] += 1;
    }
    return counts;
  });

  const handleSaveMemory = async () => {
    if (savingMemory() || memoryOverCap()) return;
    setSavingMemory(true);
    try {
      const target = memoryTarget();
      const result = await updateMemoryContent(target, memoryDraft());
      if (!result.ok) {
        battenStore.showToast(result.message || "Could not save memory");
        return;
      }
      const nextState = await fetchMemoryState();
      setMemoryState(nextState);
      syncDraft(nextState, target);
      battenStore.showToast(`Saved ${target === "user" ? "USER.md" : "MEMORY.md"}`);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to save memory");
    } finally {
      setSavingMemory(false);
    }
  };

  const runAction = async (id: string, fn: () => Promise<string>, fallbackError: string) => {
    setBusyId(id);
    try {
      const message = await fn();
      battenStore.showToast(message);
      await refreshAll();
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : fallbackError);
    } finally {
      setBusyId(null);
    }
  };

  const handleRunDream = async () => {
    if (dreaming()) return;
    setDreaming(true);
    try {
      const report = await runAutoDream();
      const archived =
        report.archivedStaleCount + report.archivedHarmfulCount + report.archivedOverflowCount;
      battenStore.showToast(
        `AutoDream done: ${report.mergedCount} merged, ${archived} archived, ${report.activeRemaining} active`,
      );
      await refreshAll();
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "AutoDream failed");
    } finally {
      setDreaming(false);
    }
  };

  return (
    <div class="flex flex-col gap-6 min-w-0">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="flex flex-col gap-1 min-w-0 flex-1">
          <h1 class="text-[22px] font-medium tracking-tight text-fg">Memory & Learning</h1>
          <p class="text-[13px] text-muted">
            Manage frozen session notes, verified lessons, AutoDream consolidation, skill patches,
            and workspace extensions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshAll()}
          class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-2 text-[13px] font-medium flex items-center gap-1.5 transition-colors shrink-0"
        >
          <RetryIcon class="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      <Show
        when={!loading()}
        fallback={
          <div class="flex flex-col gap-3" aria-busy="true">
            <div class="h-32 rounded-card batten-skeleton-bar" />
            <div class="h-24 rounded-card batten-skeleton-bar" />
          </div>
        }
      >
        <FrozenMemorySection
          memoryState={memoryState()}
          target={memoryTarget()}
          draft={memoryDraft()}
          charLimit={charLimit()}
          dirty={memoryDirty()}
          overCap={memoryOverCap()}
          saving={savingMemory()}
          onSwitchTarget={(next) => {
            setMemoryTarget(next);
            syncDraft(memoryState(), next);
          }}
          onInput={setMemoryDraft}
          onDiscard={() => syncDraft(memoryState(), memoryTarget())}
          onSave={() => void handleSaveMemory()}
        />

        <section class="flex flex-col gap-3 min-w-0">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-col gap-0.5">
              <h2 class="text-[14px] font-medium text-fg">Verified Learning</h2>
              <p class="text-[12px] text-muted">
                Auto-records verified fixes. Promotes to active after 2 distinct verified sessions.
              </p>
            </div>
            <button
              type="button"
              disabled={dreaming()}
              onClick={() => void handleRunDream()}
              class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 text-[12px] font-medium text-fg flex items-center gap-1.5 disabled:opacity-50 transition-colors shrink-0"
            >
              <SparkleIcon class="w-3.5 h-3.5" />
              <span>{dreaming() ? "Running..." : "Run AutoDream"}</span>
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <For each={["all", "active", "candidate", "archived"] as StatusFilter[]}>
              {(status) => (
                <button
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  class={`h-7 px-3 rounded-pill text-[12px] font-medium transition-colors ${
                    statusFilter() === status
                      ? "bg-action text-action-fg"
                      : "bg-surface-2 text-muted hover:text-fg"
                  }`}
                >
                  {status[0]!.toUpperCase() + status.slice(1)} ({statusCounts()[status]})
                </button>
              )}
            </For>
          </div>

          <Show
            when={filteredEntries().length > 0}
            fallback={
              <div class="rounded-card border border-line bg-surface p-4 text-[12.5px] text-muted">
                No learning entries in this view yet. Verified fixes appear here automatically.
              </div>
            }
          >
            <div class="flex flex-col gap-2">
              <For each={filteredEntries()}>
                {(entry) => (
                  <div class="rounded-card border border-line bg-surface p-3.5 flex flex-col gap-2 min-w-0">
                    <div class="flex flex-wrap items-start justify-between gap-2">
                      <div class="flex flex-col gap-1 min-w-0 flex-1">
                        <div class="flex flex-wrap items-center gap-1.5">
                          <span class={`px-2 py-0.5 rounded-chip text-[11px] font-medium ${statusBadgeClass(entry.status)}`}>
                            {entry.status}
                          </span>
                          <span class="px-2 py-0.5 rounded-chip bg-surface-2 text-[11px] text-muted">
                            {entry.kind}
                          </span>
                          <span class="text-[11px] text-subtle font-mono">{entry.provenance}</span>
                          <span class="text-[11px] text-ok font-mono tabular-nums">+{entry.helpfulCount}</span>
                          <span class="text-[11px] text-bad font-mono tabular-nums">-{entry.harmfulCount}</span>
                        </div>
                        <p class="text-[13px] font-medium text-fg break-words">{entry.title}</p>
                        <p class="text-[12px] text-muted break-words">{entry.content}</p>
                      </div>
                      <div class="flex items-center gap-1.5 shrink-0">
                        <Show when={entry.status !== "active" && entry.provenance !== "web"}>
                          <button
                            type="button"
                            disabled={busyId() === entry.id}
                            onClick={() =>
                              void runAction(
                                entry.id,
                                async () => {
                                  await promoteLearningEntry(entry.id);
                                  return "Promoted lesson to active";
                                },
                                "Promote failed",
                              )
                            }
                            class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 text-[11.5px] font-medium text-fg flex items-center gap-1 disabled:opacity-40 transition-colors"
                          >
                            <CheckIcon class="w-3 h-3" />
                            <span>Promote</span>
                          </button>
                        </Show>
                        <Show when={entry.status !== "archived"}>
                          <button
                            type="button"
                            disabled={busyId() === entry.id}
                            onClick={() =>
                              void runAction(
                                entry.id,
                                async () => {
                                  await archiveLearningEntry(entry.id);
                                  return "Archived lesson";
                                },
                                "Archive failed",
                              )
                            }
                            class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 text-[11.5px] font-medium text-muted hover:text-fg flex items-center gap-1 disabled:opacity-40 transition-colors"
                          >
                            <ArchiveIcon class="w-3 h-3" />
                            <span>Archive</span>
                          </button>
                        </Show>
                      </div>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <Show when={ledger().length > 0}>
            <div class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setLedgerExpanded(!ledgerExpanded())}
                class="flex items-center gap-1.5 text-left text-[12.5px] font-medium text-fg"
              >
                <Show when={ledgerExpanded()} fallback={<ChevronRightIcon class="w-3.5 h-3.5 text-muted" />}>
                  <ChevronDownIcon class="w-3.5 h-3.5 text-muted" />
                </Show>
                <span>Recent learning ledger ({ledger().length})</span>
              </button>
              <Show when={ledgerExpanded()}>
                <div class="flex flex-col gap-1.5 pt-1">
                  <For each={ledger().slice(0, 20)}>
                    {(row) => (
                      <div class="flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface-2/50 px-2.5 py-2 text-[11.5px]">
                        <div class="flex flex-wrap items-center gap-2 min-w-0">
                          <span class="font-mono text-fg">{row.action}</span>
                          <span class="text-muted truncate">{row.reason}</span>
                          <span class="text-subtle">{formatShortRelativeTime(row.createdAt)}</span>
                        </div>
                        <Show when={row.beforeJson}>
                          <button
                            type="button"
                            disabled={busyId() === row.id}
                            onClick={() =>
                              void runAction(
                                row.id,
                                async () => {
                                  await rollbackLearningLedger(row.id);
                                  return "Rolled back learning change";
                                },
                                "Rollback failed",
                              )
                            }
                            class="h-6 rounded-pill bg-surface hover:bg-surface-hover px-2.5 text-[11px] font-medium text-fg flex items-center gap-1 disabled:opacity-40 transition-colors"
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
          </Show>
        </section>

        <SkillAndExtensionsSections
          skillLedger={skillLedger()}
          extensions={extensions()}
          busyId={busyId()}
          onRollbackSkill={(slug) =>
            void runAction(
              slug,
              async () => {
                const res = await rollbackSkill(slug);
                if (!res.ok) {
                  throw new Error(res.reason ?? "Could not roll back skill");
                }
                return `Rolled back skill ${slug}`;
              },
              "Skill rollback failed",
            )
          }
        />
      </Show>
    </div>
  );
}

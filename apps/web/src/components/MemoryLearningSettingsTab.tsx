import { createEffect, createMemo, createSignal, lazy, onCleanup, onMount, Show, Suspense } from "solid-js";
import {
  archiveLearningEntry,
  createLearningEntry,
  fetchExtensions,
  fetchLearningHealth,
  fetchLearningState,
  fetchMemoryState,
  fetchSkillLedger,
  manageSkillEntry,
  promoteLearningEntry,
  rollbackLearningBatch,
  rollbackLearningLedger,
  rollbackSkill,
  runAutoDream,
  updateLearningEntry,
  updateMemoryContent,
} from "../lib/api";
import {
  buildKnowledgeMapGraph,
  buildPromptXRay,
  buildSystemFlowGraph,
  type MemoryGraphMode,
  type MemoryGraphNodeId,
} from "../lib/memory-graph";
import type {
  AutoDreamResponse,
  ExtensionsResponse,
  LearningEntryItem,
  LearningLedgerItem,
  MemoryHealthReport,
  MemoryStateResponse,
  SkillLedgerItem,
} from "../lib/types";
import { battenStore } from "../state/store";
import { AlertTriangleIcon, LayersIcon, RetryIcon } from "./Icons";
import { MemoryGraphCanvas } from "./MemoryGraphCanvas";
import { MemoryNodeInspector } from "./MemoryNodeInspector";

const MemoryImportModal = lazy(() => import("./memory/MemoryImportModal").then((m) => ({ default: m.MemoryImportModal })));
const MemoryPackModal = lazy(() => import("./memory/MemoryPackModal").then((m) => ({ default: m.MemoryPackModal })));

export interface MemoryLearningSettingsTabProps {
  activeProjectDirectory: string;
  sidepanelMount?: HTMLDivElement;
  onSidepanelOpenChange?: (open: boolean) => void;
}

export function MemoryLearningSettingsTab(props: MemoryLearningSettingsTabProps) {
  const [loading, setLoading] = createSignal(true);
  const [mode, setMode] = createSignal<MemoryGraphMode>("flow");
  const [selectedId, setSelectedId] = createSignal<MemoryGraphNodeId>("prompt-assembly");
  const [panelOpen, setPanelOpen] = createSignal(false);
  const [showAddForm, setShowAddForm] = createSignal(false);
  const [importModalOpen, setImportModalOpen] = createSignal(false);
  const [packModalOpen, setPackModalOpen] = createSignal(false);

  const [memoryState, setMemoryState] = createSignal<MemoryStateResponse | null>(null);
  const [entries, setEntries] = createSignal<LearningEntryItem[]>([]);
  const [ledger, setLedger] = createSignal<LearningLedgerItem[]>([]);
  const [skillLedger, setSkillLedger] = createSignal<SkillLedgerItem[]>([]);
  const [extensions, setExtensions] = createSignal<ExtensionsResponse | null>(null);
  const [healthReport, setHealthReport] = createSignal<MemoryHealthReport | null>(null);
  const [lastDreamReport, setLastDreamReport] = createSignal<AutoDreamResponse | null>(null);

  const [savingMemory, setSavingMemory] = createSignal(false);
  const [dreaming, setDreaming] = createSignal(false);
  const [busyId, setBusyId] = createSignal<string | null>(null);

  const refreshAll = async () => {
    setLoading(true);
    try {
      const cwd = props.activeProjectDirectory || undefined;
      const [memRes, learnRes, skillsRes, extRes, healthRes] = await Promise.all([
        fetchMemoryState(),
        fetchLearningState({ limit: 100 }),
        fetchSkillLedger(40),
        fetchExtensions(cwd),
        fetchLearningHealth(cwd).catch(() => null),
      ]);
      setMemoryState(memRes);
      setEntries(learnRes.entries);
      setLedger(learnRes.ledger);
      setSkillLedger(skillsRes.entries);
      setExtensions(extRes);
      setHealthReport(healthRes);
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

  createEffect(() => {
    props.onSidepanelOpenChange?.(panelOpen());
  });

  onCleanup(() => {
    props.onSidepanelOpenChange?.(false);
  });

  const graphInput = createMemo(() => ({
    memoryState: memoryState(),
    entries: entries(),
    ledger: ledger(),
    skillLedger: skillLedger(),
    extensions: extensions(),
    healthReport: healthReport(),
  }));

  const graphModel = createMemo(() =>
    mode() === "flow"
      ? buildSystemFlowGraph(graphInput())
      : buildKnowledgeMapGraph(graphInput()),
  );

  const promptXRay = createMemo(() => buildPromptXRay(graphInput()));

  const runAction = async (id: string, fn: () => Promise<string>, fallbackError: string) => {
    setBusyId(id);
    try {
      const message = await fn();
      battenStore.showToast(message);
      await refreshAll();
      return true;
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : fallbackError);
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveMemory = async (target: "memory" | "user", content: string) => {
    if (savingMemory()) return;
    setSavingMemory(true);
    try {
      const result = await updateMemoryContent(target, content);
      if (!result.ok) {
        battenStore.showToast(result.message || "Could not save memory");
        return;
      }
      battenStore.showToast(`Saved ${target === "user" ? "USER.md" : "MEMORY.md"}`);
      await refreshAll();
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to save memory");
    } finally {
      setSavingMemory(false);
    }
  };

  const handleRunDream = async () => {
    if (dreaming()) return;
    setDreaming(true);
    try {
      const report = await runAutoDream();
      setLastDreamReport(report);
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

  const handleRollbackBatch = async (ledgerIds: string[]) => {
    if (ledgerIds.length === 0) return;
    await runAction("dream-batch", async () => {
      const res = await rollbackLearningBatch(ledgerIds);
      setLastDreamReport(null);
      return `Undid AutoDream batch (${res.rolledBackCount} restored)`;
    }, "Dream batch rollback failed");
  };

  const openNode = (id: MemoryGraphNodeId, addForm = false) => {
    setSelectedId(id);
    setShowAddForm(addForm);
    setPanelOpen(true);
  };
  const handleAddRuleClick = () => openNode("learning-active", true);

  const frozenTokens = createMemo(() => promptXRay()[0]?.tokens ?? 0);
  const activeCount = createMemo(() => entries().filter((item) => item.status === "active").length);
  const healthIssueCount = createMemo(() => healthReport()?.issueCount ?? 0);
  const onDemandCount = createMemo(
    () => new Set(skillLedger().map((item) => item.slug)).size + (extensions()?.tools.length ?? 0),
  );

  return (
    <div class="flex flex-col gap-5 pb-6 min-w-0">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="flex flex-col gap-1 min-w-0 flex-1">
          <h1 class="text-[22px] font-medium tracking-tight text-fg">Memory & Learning</h1>
          <p class="text-[13px] text-muted">
            Visual map of how rules, verified lessons, AutoDream, skills, and extensions feed into every turn.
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
            <div class="h-72 rounded-card batten-skeleton-bar" />
            <div class="h-44 rounded-card batten-skeleton-bar" />
          </div>
        }
      >
        <MemoryGraphCanvas
          mode={mode()}
          model={graphModel()}
          graphInput={graphInput()}
          selectedId={panelOpen() ? selectedId() : null}
          dreaming={dreaming()}
          onChangeMode={(next) => {
            setMode(next);
            const nextIds = new Set(
              (next === "flow"
                ? buildSystemFlowGraph(graphInput())
                : buildKnowledgeMapGraph(graphInput())
              ).nodes.map((node) => node.id),
            );
            if (!nextIds.has(selectedId())) {
              setSelectedId("prompt-assembly");
            }
          }}
          onSelectNode={(id) => openNode(id, false)}
          onAddRule={handleAddRuleClick}
          onRunDream={() => void handleRunDream()}
        />

        <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <span class="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-fg">
              <LayersIcon class="w-4 h-4 text-ok shrink-0" />
              <span>Next Turn</span>
            </span>
            <button
              type="button"
              onClick={() => openNode("frozen-memory", false)}
              class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 text-[11.5px] font-mono tabular-nums text-muted hover:text-fg transition-colors"
            >
              Frozen ~{frozenTokens()} tok
            </button>
            <button
              type="button"
              onClick={() => openNode("learning-active", false)}
              class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 text-[11.5px] font-mono tabular-nums text-muted hover:text-fg transition-colors"
            >
              Active {activeCount()} {activeCount() === 1 ? "rule" : "rules"}
            </button>
            <button
              type="button"
              onClick={() => openNode(skillLedger().length > 0 ? "skills" : "extensions", false)}
              class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 text-[11.5px] font-mono tabular-nums text-muted hover:text-fg transition-colors"
            >
              On-demand {onDemandCount()}
            </button>
            <Show when={healthIssueCount() > 0}>
              <button
                type="button"
                onClick={() => openNode("autodream", false)}
                class="h-7 rounded-pill bg-warn/15 hover:bg-warn/20 px-2.5 text-[11.5px] font-mono tabular-nums text-warn inline-flex items-center gap-1 transition-colors"
              >
                <AlertTriangleIcon class="w-3 h-3 shrink-0" />
                <span>
                  {healthIssueCount()} health {healthIssueCount() === 1 ? "issue" : "issues"}
                </span>
              </button>
            </Show>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setPackModalOpen(false);
                setImportModalOpen(true);
              }}
              class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
            >
              Import Brain
            </button>
            <button
              type="button"
              onClick={() => {
                setImportModalOpen(false);
                setPackModalOpen(true);
              }}
              class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
            >
              Memory Pack
            </button>
            <button
              type="button"
              onClick={() => openNode("prompt-assembly", false)}
              class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
            >
              Inspect X-Ray
            </button>
          </div>
        </div>

        <MemoryNodeInspector
          open={panelOpen()}
          mount={props.sidepanelMount}
          onClose={() => setPanelOpen(false)}
          selectedId={selectedId()}
          activeProjectDirectory={props.activeProjectDirectory}
          memoryState={memoryState()}
          entries={entries()}
          ledger={ledger()}
          skillLedger={skillLedger()}
          extensions={extensions()}
          promptXRay={promptXRay()}
          healthReport={healthReport()}
          lastDreamReport={lastDreamReport()}
          showAddForm={showAddForm()}
          busyId={busyId()}
          savingMemory={savingMemory()}
          dreaming={dreaming()}
          onToggleAddForm={setShowAddForm}
          onSelectNode={(id) => {
            setSelectedId(id);
            setShowAddForm(false);
          }}
          onSaveMemory={handleSaveMemory}
          onCreateEntry={(input) =>
            runAction("create", async () => {
              await createLearningEntry(input);
              setSelectedId("learning-active");
              return "Saved new active rule";
            }, "Failed to create rule")
          }
          onUpdateEntry={(entryId, patch) =>
            runAction(entryId, async () => {
              await updateLearningEntry(entryId, patch);
              return "Updated lesson";
            }, "Failed to update lesson")
          }
          onPromote={(entryId) =>
            void runAction(entryId, async () => {
              await promoteLearningEntry(entryId);
              return "Promoted lesson to active";
            }, "Promote failed")
          }
          onArchive={(entryId) =>
            void runAction(entryId, async () => {
              await archiveLearningEntry(entryId);
              return "Archived lesson";
            }, "Archive failed")
          }
          onRollbackLedger={(ledgerId) =>
            void runAction(ledgerId, async () => {
              await rollbackLearningLedger(ledgerId);
              return "Rolled back learning change";
            }, "Rollback failed")
          }
          onRollbackBatch={(ledgerIds) => void handleRollbackBatch(ledgerIds)}
          onRunDream={() => void handleRunDream()}
          onCreateSkill={(input) =>
            runAction(
              "create-skill",
              async () => {
                const res = await manageSkillEntry({
                  slug: input.slug,
                  scope: "project",
                  action: "create",
                  projectDirectory: props.activeProjectDirectory || undefined,
                  content: input.content,
                });
                if (!res.ok) {
                  throw new Error(res.reason ?? "Could not create skill");
                }
                return `Created project skill ${input.slug}`;
              },
              "Skill create failed",
            )
          }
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

        <Suspense fallback={null}>
          <Show when={importModalOpen()}>
            <MemoryImportModal
              open={importModalOpen()}
              workingDirectory={props.activeProjectDirectory || undefined}
              onClose={() => setImportModalOpen(false)}
              onImported={(appliedCount) => {
                if (appliedCount > 0) void refreshAll();
              }}
            />
          </Show>
          <Show when={packModalOpen()}>
            <MemoryPackModal
              open={packModalOpen()}
              workingDirectory={props.activeProjectDirectory || undefined}
              onClose={() => setPackModalOpen(false)}
              onApplied={() => void refreshAll()}
            />
          </Show>
        </Suspense>
      </Show>
    </div>
  );
}

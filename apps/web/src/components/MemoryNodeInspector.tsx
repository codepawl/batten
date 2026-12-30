import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { MemoryGraphNodeId, PromptXRaySection } from "../lib/memory-graph";
import type {
  ExtensionsResponse,
  LearningEntryItem,
  LearningLedgerItem,
  MemoryStateResponse,
  SkillLedgerItem,
} from "../lib/types";
import { AlertTriangleIcon, CloseIcon, PlusIcon, SparkleIcon, UndoIcon } from "./Icons";
import { renderMemoryNodeIcon } from "./MemoryGraphCanvas";
import { AddLearningRuleForm, LearningEntryCard } from "./MemoryInspectorEntryCard";

function formatShortTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  const diffMinutes = Math.max(0, Math.floor((Date.now() - parsed) / 60_000));
  if (diffMinutes < 1) return "just now";
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${Math.floor(diffHours / 24)}d ago`;
}

const FROZEN_TEMPLATES: Record<"memory" | "user", Array<{ label: string; snippet: string }>> = {
  memory: [
    { label: "+ Build & test rule", snippet: "- Run bun test and bun run typecheck before finishing edits." },
    { label: "+ Coding convention", snippet: "- Keep modules small and use semantic CSS tokens instead of literal hex." },
  ],
  user: [
    { label: "+ Concise answers", snippet: "- Answer directly on sentence 1 and avoid filler." },
    { label: "+ Verification first", snippet: "- Always verify real outputs before claiming a change is done." },
  ],
};

export interface MemoryNodeInspectorProps {
  open: boolean;
  onClose: () => void;
  selectedId: MemoryGraphNodeId;
  activeProjectDirectory: string;
  memoryState: MemoryStateResponse | null;
  entries: LearningEntryItem[];
  ledger: LearningLedgerItem[];
  skillLedger: SkillLedgerItem[];
  extensions: ExtensionsResponse | null;
  promptXRay: PromptXRaySection[];
  showAddForm: boolean;
  busyId: string | null;
  savingMemory: boolean;
  dreaming: boolean;
  onToggleAddForm: (open: boolean) => void;
  onSelectNode: (id: MemoryGraphNodeId) => void;
  onSaveMemory: (target: "memory" | "user", content: string) => Promise<void>;
  onCreateEntry: (input: {
    kind: "episode" | "rule" | "anti_pattern";
    title: string;
    content: string;
    failureSignature?: string;
    projectKey?: string;
  }) => Promise<boolean>;
  onUpdateEntry: (
    entryId: string,
    patch: {
      title: string;
      content: string;
      kind: "episode" | "rule" | "anti_pattern";
      failureSignature: string;
    },
  ) => Promise<boolean>;
  onPromote: (entryId: string) => void;
  onArchive: (entryId: string) => void;
  onRollbackLedger: (ledgerId: string) => void;
  onRunDream: () => void;
  onCreateSkill: (input: { slug: string; content: string }) => Promise<boolean>;
  onRollbackSkill: (slug: string) => void;
}

export function MemoryNodeInspector(props: MemoryNodeInspectorProps) {
  const memoryTarget = createMemo<"memory" | "user">(() =>
    props.selectedId === "frozen-user" ? "user" : "memory",
  );
  const [memoryDraft, setMemoryDraft] = createSignal("");
  const [showSkillForm, setShowSkillForm] = createSignal(false);
  const [skillSlug, setSkillSlug] = createSignal("");
  const [skillBody, setSkillBody] = createSignal(
    "---\nname: my-skill\ndescription: Short description\n---\n\nSteps here.\n",
  );

  createEffect(() => {
    const target = memoryTarget();
    const state = props.memoryState;
    setMemoryDraft(state ? (target === "user" ? state.userText : state.memoryText) : "");
  });

  const memoryLimit = createMemo(() => {
    const state = props.memoryState;
    return state
      ? memoryTarget() === "user" ? state.userCharLimit : state.memoryCharLimit
      : memoryTarget() === "user" ? 1375 : 2200;
  });
  const memoryOriginal = createMemo(() => {
    const state = props.memoryState;
    return state ? (memoryTarget() === "user" ? state.userText : state.memoryText) : "";
  });
  const memoryDirty = createMemo(() => memoryDraft() !== memoryOriginal());
  const memoryOverCap = createMemo(() => memoryDraft().trim().length > memoryLimit());
  const memoryRatio = createMemo(() =>
    Math.min(100, Math.round((memoryDraft().trim().length / Math.max(1, memoryLimit())) * 100)),
  );

  const selectedEntries = createMemo(() => {
    const id = props.selectedId;
    if (id.startsWith("entry:")) return props.entries.filter((e) => e.id === id.slice(6));
    if (id.startsWith("project:")) {
      const key = id.slice(8);
      return props.entries.filter((e) => (e.projectKey || "global") === key);
    }
    if (id === "learning-candidates") return props.entries.filter((e) => e.status === "candidate");
    if (id === "autodream") return props.entries.filter((e) => e.status === "archived");
    return props.entries.filter((e) => e.status === "active");
  });

  const headerMeta = createMemo(() => {
    const id = props.selectedId;
    if (id === "frozen-memory") {
      return {
        title: "MEMORY.md",
        role: "Session Start Cached",
        desc: "Loaded once per session so prompt caching stays stable across turns.",
      };
    }
    if (id === "frozen-user") {
      return {
        title: "USER.md",
        role: "Session Start Cached",
        desc: "Your durable preferences and response style injected once per session.",
      };
    }
    if (id === "learning-candidates") {
      return {
        title: "Pending Lessons",
        role: "Auto-promote Queue",
        desc: "Verified fixes waiting for a second session confirmation, or promote them now.",
      };
    }
    if (id === "learning-active" || id.startsWith("entry:") || id.startsWith("project:")) {
      return {
        title: id.startsWith("project:") ? `Workspace: ${id.slice(8)}` : "Active Lessons",
        role: "Recalled Per Turn",
        desc: "Top 3 matching rules inject into <batten-reminder>. Click Edit to refine any rule.",
      };
    }
    if (id === "autodream") {
      return {
        title: "AutoDream & Ledger",
        role: "Auto Maintenance",
        desc: "Runs every 10 completed turns: merges duplicates, archives harmful or stale rules, and caps at 30 active per project.",
      };
    }
    if (id === "skills" || id.startsWith("skill:")) {
      return {
        title: "Skills (SKILL.md)",
        role: "On-Demand Playbooks",
        desc: "Agent patches require a trusted workspace and never overwrite your manual edits (SHA-256 protected).",
      };
    }
    if (id === "extensions") {
      return {
        title: "Workspace Extensions",
        role: props.extensions?.projectTrusted ? "Trusted" : "Untrusted",
        desc: "Hot-reload TypeScript tools from global or trusted workspace extension folders.",
      };
    }
    return {
      title: "Next Turn Prompt (X-Ray)",
      role: "Live Preview",
      desc: "Exactly what gets assembled for the next model turn. Click any layer to jump and edit it.",
    };
  });

  const isMemoryView = () =>
    props.selectedId === "frozen-memory" || props.selectedId === "frozen-user";
  const isEntryView = () =>
    props.selectedId === "learning-active" ||
    props.selectedId === "learning-candidates" ||
    props.selectedId.startsWith("entry:") ||
    props.selectedId.startsWith("project:");
  const isSkillView = () =>
    props.selectedId === "skills" || props.selectedId.startsWith("skill:");

  createEffect(() => {
    if (!props.open || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown, true));
  });

  const activeHeaderIconSpec = createMemo(() => {
    const id = props.selectedId;
    if (id === "frozen-memory") return { id, kind: "memory" as const, tone: "info" as const };
    if (id === "frozen-user") return { id, kind: "memory" as const, tone: "info" as const };
    if (id === "learning-candidates") return { id, kind: "learning" as const, tone: "warn" as const };
    if (id === "autodream") return { id, kind: "automation" as const, tone: "neutral" as const };
    if (id === "skills" || id.startsWith("skill:")) return { id, kind: "skill" as const, tone: "info" as const };
    if (id === "extensions") {
      return { id, kind: "extension" as const, tone: props.extensions?.projectTrusted ? "ok" as const : "neutral" as const };
    }
    if (id.startsWith("project:")) return { id, kind: "project" as const, tone: "neutral" as const };
    if (id === "prompt-assembly") return { id, kind: "output" as const, tone: "ok" as const };
    return { id, kind: "entry" as const, tone: "ok" as const };
  });

  return (
    <Show when={props.open}>
      <Portal>
        <div
          class="sm:hidden fixed inset-0 z-40 bg-fg/20"
          aria-hidden="true"
          onClick={() => props.onClose()}
        />
        <aside
          role="dialog"
          aria-label={headerMeta().title}
          data-memory-sidepanel="true"
          class="fixed top-3 right-3 bottom-3 z-50 w-[440px] max-w-[calc(100vw-24px)] rounded-plate border border-line bg-surface shadow-glass flex flex-col overflow-hidden text-fg"
        >
          <div class="px-4 pt-4 pb-3 bg-surface-2/40 flex items-start justify-between gap-2.5 shrink-0">
            <div class="flex flex-col gap-1 min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                {renderMemoryNodeIcon(activeHeaderIconSpec())}
                <h2 class="text-[15px] font-medium text-fg truncate">{headerMeta().title}</h2>
                <span class="text-[11px] text-subtle">{headerMeta().role}</span>
              </div>
              <p class="text-[12px] text-muted leading-snug">{headerMeta().desc}</p>
            </div>
            <button
              type="button"
              aria-label="Close inspector panel"
              title="Close (Escape)"
              onClick={() => props.onClose()}
              class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors shrink-0"
            >
              <CloseIcon class="w-4 h-4" />
            </button>
          </div>

          <div class="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 flex flex-col gap-3.5">
            <Show when={isEntryView()}>
              <div class="flex justify-end">
                <button
                  type="button"
                  onClick={() => props.onToggleAddForm(!props.showAddForm)}
                  class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg flex items-center gap-1 shrink-0"
                >
                  <PlusIcon class="w-3.5 h-3.5" />
                  <span>{props.showAddForm ? "Hide form" : "New rule"}</span>
                </button>
              </div>
            </Show>

      <Show when={props.showAddForm && isEntryView()}>
        <AddLearningRuleForm
          activeProjectDirectory={props.activeProjectDirectory}
          busy={props.busyId === "create"}
          onCancel={() => props.onToggleAddForm(false)}
          onSubmit={props.onCreateEntry}
        />
      </Show>

      <Show when={isMemoryView()}>
        <div class="flex flex-col gap-2.5">
          <div class="flex flex-wrap items-center gap-1.5">
            <For each={FROZEN_TEMPLATES[memoryTarget()]}>
              {(tpl) => (
                <button
                  type="button"
                  onClick={() =>
                    setMemoryDraft((prev) =>
                      prev.trim() ? `${prev.trimEnd()}\n${tpl.snippet}` : tpl.snippet,
                    )
                  }
                  class="h-6 rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 text-[11px] font-medium text-muted hover:text-fg transition-colors"
                >
                  {tpl.label}
                </button>
              )}
            </For>
          </div>
          <textarea
            value={memoryDraft()}
            rows={6}
            onInput={(e) => setMemoryDraft(e.currentTarget.value)}
            placeholder={
              memoryTarget() === "user"
                ? "Stable preferences (tone, workflow, review style)..."
                : "Stable project rules and conventions kept across sessions..."
            }
            class="w-full rounded-control border border-line bg-surface-2/40 p-2.5 font-mono text-[12px] text-fg placeholder:text-subtle outline-none focus:border-fg/40 resize-y"
          />
          <div class="h-1 w-full rounded-pill bg-surface-2 overflow-hidden">
            <div
              class={`h-full transition-all ${memoryOverCap() ? "bg-bad" : "bg-info"}`}
              style={{ width: `${memoryRatio()}%` }}
            />
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class={`text-[11.5px] font-mono tabular-nums ${memoryOverCap() ? "text-bad" : "text-muted"}`}>
              {memoryDraft().trim().length} / {memoryLimit()} chars
            </span>
            <div class="flex items-center gap-2">
              <Show when={memoryDirty()}>
                <button
                  type="button"
                  onClick={() => setMemoryDraft(memoryOriginal())}
                  class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg"
                >
                  Discard
                </button>
              </Show>
              <button
                type="button"
                disabled={!memoryDirty() || memoryOverCap() || props.savingMemory}
                onClick={() => void props.onSaveMemory(memoryTarget(), memoryDraft())}
                class="h-8 rounded-pill bg-action text-action-fg px-4 text-[12px] font-medium hover:opacity-90 disabled:opacity-40"
              >
                {props.savingMemory ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      </Show>

      <Show when={isEntryView()}>
        <Show
          when={selectedEntries().length > 0}
          fallback={
            <div class="rounded-control bg-surface-2/40 px-3.5 py-4 text-[12.5px] text-muted">
              {props.selectedId === "learning-candidates"
                ? "No pending lessons waiting for confirmation."
                : "No active lessons here yet. Click New rule above or let verified runs teach batten automatically."}
            </div>
          }
        >
          <div class="flex flex-col gap-2">
            <For each={selectedEntries()}>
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
      </Show>

      <Show when={props.selectedId === "autodream"}>
        <div class="flex flex-col gap-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-[12px] text-muted">
              {selectedEntries().length} archived lesson(s), {props.ledger.length} ledger event(s).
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
          <Show when={selectedEntries().length > 0}>
            <div class="flex flex-col gap-2">
              <For each={selectedEntries()}>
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
      </Show>

      <Show when={isSkillView()}>
        <div class="flex flex-col gap-2.5">
          <div class="flex justify-end">
            <button
              type="button"
              onClick={() => setShowSkillForm(!showSkillForm())}
              class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[11.5px] font-medium text-fg flex items-center gap-1"
            >
              <PlusIcon class="w-3 h-3" />
              <span>{showSkillForm() ? "Hide form" : "New project skill"}</span>
            </button>
          </div>
          <Show when={showSkillForm()}>
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                const ok = await props.onCreateSkill({ slug: skillSlug().trim(), content: skillBody() });
                if (ok) {
                  setSkillSlug("");
                  setShowSkillForm(false);
                }
              }}
              class="rounded-control border border-line bg-surface-2/40 p-3 flex flex-col gap-2"
            >
              <input
                type="text"
                required
                value={skillSlug()}
                onInput={(e) => setSkillSlug(e.currentTarget.value)}
                placeholder="kebab-case-slug (e.g. deploy-check)"
                class="h-8 rounded-control border border-line bg-surface px-2.5 font-mono text-[12px] text-fg outline-none focus:border-fg/40"
              />
              <textarea
                rows={4}
                required
                value={skillBody()}
                onInput={(e) => setSkillBody(e.currentTarget.value)}
                class="w-full rounded-control border border-line bg-surface p-2 font-mono text-[11.5px] text-fg outline-none focus:border-fg/40 resize-y"
              />
              <div class="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowSkillForm(false)}
                  class="h-7 rounded-pill bg-surface border border-line px-3 text-[11.5px] text-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!skillSlug().trim()}
                  class="h-7 rounded-pill bg-action text-action-fg px-3 text-[11.5px] font-medium disabled:opacity-40"
                >
                  Create skill
                </button>
              </div>
            </form>
          </Show>
          <Show
            when={props.skillLedger.length > 0}
            fallback={
              <div class="rounded-control bg-surface-2/40 px-3.5 py-4 text-[12.5px] text-muted">
                No agent skill patches recorded yet.
              </div>
            }
          >
            <For each={props.skillLedger}>
              {(item) => (
                <div class="rounded-control border border-line bg-surface-2/35 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-2 min-w-0">
                    <span class="font-mono text-[12.5px] font-medium text-fg">{item.slug}</span>
                    <span class="text-[11px] text-muted">{item.action}</span>
                    <span class="text-[11px] text-subtle">{item.scope}</span>
                    <span class="text-[11px] text-subtle">{formatShortTime(item.createdAt)}</span>
                  </div>
                  <Show when={item.action === "patch" && item.previousContent !== null}>
                    <button
                      type="button"
                      disabled={props.busyId === item.slug}
                      onClick={() => props.onRollbackSkill(item.slug)}
                      class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[11.5px] font-medium text-fg flex items-center gap-1 disabled:opacity-40"
                    >
                      <UndoIcon class="w-3 h-3" />
                      <span>Rollback</span>
                    </button>
                  </Show>
                </div>
              )}
            </For>
          </Show>
        </div>
      </Show>

      <Show when={props.selectedId === "extensions"}>
        <Show
          when={props.extensions && (props.extensions.tools.length > 0 || props.extensions.errors.length > 0)}
          fallback={
            <div class="rounded-control bg-surface-2/40 px-3.5 py-4 text-[12.5px] text-muted">
              No TypeScript extensions discovered for the current workspace.
            </div>
          }
        >
          <div class="flex flex-col gap-2">
            <For each={props.extensions!.tools}>
              {(tool) => (
                <div class="rounded-control border border-line bg-surface-2/35 px-3 py-2 flex flex-col gap-0.5">
                  <span class="font-mono text-[12.5px] font-medium text-fg">{tool.name}</span>
                  <span class="text-[12px] text-muted">{tool.description}</span>
                </div>
              )}
            </For>
            <For each={props.extensions!.errors}>
              {(err) => (
                <div class="rounded-control border border-bad/30 bg-bad/5 px-3 py-2 flex items-start gap-2 text-[12px] text-bad">
                  <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span class="break-words">{err.message ?? err.error ?? err.path ?? err.file ?? "Extension load error"}</span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </Show>

      <Show when={props.selectedId === "prompt-assembly"}>
        <div class="flex flex-col gap-2.5">
          <For each={props.promptXRay}>
            {(section) => (
              <div class="rounded-control border border-line bg-surface-2/35 p-3 flex flex-col gap-2">
                <div class="flex flex-col gap-1">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[11px] font-medium text-subtle">{section.layer}</span>
                    <span class="text-[11px] font-mono tabular-nums text-fg">~{section.tokens} tok</span>
                  </div>
                  <p class="text-[13px] font-medium text-fg">{section.label}</p>
                  <p class="text-[11.5px] text-muted leading-snug">{section.summary}</p>
                  <pre class="mt-1 rounded-control bg-surface border border-line/70 px-2 py-1.5 font-mono text-[10.5px] text-muted whitespace-pre-wrap break-words max-h-24 overflow-y-auto">{section.preview}</pre>
                </div>
                <button
                  type="button"
                  onClick={() => props.onSelectNode(section.targetNodeId)}
                  class="self-start h-7 rounded-pill bg-surface border border-line hover:bg-surface-hover px-3 text-[11.5px] font-medium text-fg transition-colors"
                >
                  Inspect & edit
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
          </div>
        </aside>
      </Portal>
    </Show>
  );
}

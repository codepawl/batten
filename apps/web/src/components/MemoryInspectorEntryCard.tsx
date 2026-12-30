import { createSignal, Show } from "solid-js";
import type { LearningEntryItem } from "../lib/types";
import { ArchiveIcon, CheckIcon, EditIcon } from "./Icons";

function statusTextClass(status: LearningEntryItem["status"]): string {
  if (status === "active") return "text-ok";
  if (status === "candidate") return "text-info";
  return "text-muted";
}

export interface LearningEntryCardProps {
  entry: LearningEntryItem;
  busyId: string | null;
  onUpdate: (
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
}

export function LearningEntryCard(props: LearningEntryCardProps) {
  const [editing, setEditing] = createSignal(false);
  const [editTitle, setEditTitle] = createSignal("");
  const [editContent, setEditContent] = createSignal("");
  const [editKind, setEditKind] = createSignal<"rule" | "episode" | "anti_pattern">("rule");
  const [editSig, setEditSig] = createSignal("");

  const startEditing = () => {
    setEditTitle(props.entry.title);
    setEditContent(props.entry.content);
    setEditKind(props.entry.kind);
    setEditSig(props.entry.failureSignature);
    setEditing(true);
  };

  const handleSubmit = async (event: Event) => {
    event.preventDefault();
    const ok = await props.onUpdate(props.entry.id, {
      title: editTitle().trim(),
      content: editContent().trim(),
      kind: editKind(),
      failureSignature: editSig().trim(),
    });
    if (ok) {
      setEditing(false);
    }
  };

  return (
    <div class="rounded-control border border-line bg-surface-2/35 p-3 flex flex-col gap-2">
      <Show
        when={editing()}
        fallback={
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="flex flex-col gap-1 min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2 text-[11px]">
                <span class={`font-medium capitalize ${statusTextClass(props.entry.status)}`}>
                  {props.entry.status}
                </span>
                <span class="text-muted">{props.entry.kind}</span>
                <span class="font-mono text-subtle">{props.entry.provenance}</span>
                <span class="font-mono tabular-nums text-ok">+{props.entry.helpfulCount}</span>
                <span class="font-mono tabular-nums text-bad">-{props.entry.harmfulCount}</span>
              </div>
              <p class="text-[13px] font-medium text-fg break-words">{props.entry.title}</p>
              <p class="text-[12px] text-muted break-words">{props.entry.content}</p>
            </div>
            <div class="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={startEditing}
                class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[11.5px] font-medium text-fg flex items-center gap-1 transition-colors"
              >
                <EditIcon class="w-3 h-3" />
                <span>Edit</span>
              </button>
              <Show when={props.entry.status !== "active" && props.entry.provenance !== "web"}>
                <button
                  type="button"
                  disabled={props.busyId === props.entry.id}
                  onClick={() => props.onPromote(props.entry.id)}
                  class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[11.5px] font-medium text-fg flex items-center gap-1 disabled:opacity-40 transition-colors"
                >
                  <CheckIcon class="w-3 h-3" />
                  <span>{props.entry.status === "archived" ? "Restore" : "Promote"}</span>
                </button>
              </Show>
              <Show when={props.entry.status !== "archived"}>
                <button
                  type="button"
                  disabled={props.busyId === props.entry.id}
                  onClick={() => props.onArchive(props.entry.id)}
                  class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-hover px-2.5 text-[11.5px] font-medium text-muted hover:text-fg flex items-center gap-1 disabled:opacity-40 transition-colors"
                >
                  <ArchiveIcon class="w-3 h-3" />
                  <span>Archive</span>
                </button>
              </Show>
            </div>
          </div>
        }
      >
        <form onSubmit={(event) => void handleSubmit(event)} class="flex flex-col gap-2">
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              required
              value={editTitle()}
              onInput={(e) => setEditTitle(e.currentTarget.value)}
              placeholder="Rule title"
              class="sm:col-span-2 h-8 rounded-control border border-line bg-surface px-2.5 text-[12px] text-fg outline-none focus:border-fg/40"
            />
            <select
              value={editKind()}
              onChange={(e) => setEditKind(e.currentTarget.value as "rule" | "episode" | "anti_pattern")}
              class="h-8 rounded-control border border-line bg-surface px-2 text-[12px] text-fg outline-none focus:border-fg/40"
            >
              <option value="rule">rule</option>
              <option value="episode">episode</option>
              <option value="anti_pattern">anti_pattern</option>
            </select>
          </div>
          <textarea
            rows={3}
            required
            value={editContent()}
            onInput={(e) => setEditContent(e.currentTarget.value)}
            placeholder="Actionable guidance..."
            class="w-full rounded-control border border-line bg-surface p-2 text-[12px] text-fg outline-none focus:border-fg/40 resize-y"
          />
          <div class="flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={editSig()}
              onInput={(e) => setEditSig(e.currentTarget.value)}
              placeholder="Optional failure signature"
              class="flex-1 min-w-[160px] h-7 rounded-control border border-line bg-surface px-2.5 font-mono text-[11px] text-fg outline-none focus:border-fg/40"
            />
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setEditing(false)}
                class="h-7 rounded-pill bg-surface border border-line px-3 text-[11.5px] font-medium text-muted hover:text-fg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={props.busyId === props.entry.id || !editTitle().trim() || !editContent().trim()}
                class="h-7 rounded-pill bg-action text-action-fg px-3 text-[11.5px] font-medium disabled:opacity-40"
              >
                Save changes
              </button>
            </div>
          </div>
        </form>
      </Show>
    </div>
  );
}

export interface AddLearningRuleFormProps {
  activeProjectDirectory: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: {
    kind: "episode" | "rule" | "anti_pattern";
    title: string;
    content: string;
    failureSignature?: string;
    projectKey?: string;
  }) => Promise<boolean>;
}

export function AddLearningRuleForm(props: AddLearningRuleFormProps) {
  const [title, setTitle] = createSignal("");
  const [content, setContent] = createSignal("");
  const [kind, setKind] = createSignal<"rule" | "episode" | "anti_pattern">("rule");
  const [sig, setSig] = createSignal("");
  const [scope, setScope] = createSignal<"project" | "global">("project");

  const handleSubmit = async (event: Event) => {
    event.preventDefault();
    const ok = await props.onSubmit({
      kind: kind(),
      title: title().trim(),
      content: content().trim(),
      failureSignature: sig().trim() || undefined,
      projectKey:
        scope() === "project" && props.activeProjectDirectory
          ? props.activeProjectDirectory
          : "global",
    });
    if (ok) {
      setTitle("");
      setContent("");
      setSig("");
      props.onCancel();
    }
  };

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      class="rounded-control border border-line bg-surface-2/40 p-3 flex flex-col gap-2"
    >
      <div class="grid grid-cols-1 sm:grid-cols-4 gap-2">
        <input
          type="text"
          required
          value={title()}
          onInput={(e) => setTitle(e.currentTarget.value)}
          placeholder="Short rule title (e.g. Use bun test)"
          class="sm:col-span-2 h-8 rounded-control border border-line bg-surface px-2.5 text-[12px] text-fg outline-none focus:border-fg/40"
        />
        <select
          value={kind()}
          onChange={(e) => setKind(e.currentTarget.value as "rule" | "episode" | "anti_pattern")}
          class="h-8 rounded-control border border-line bg-surface px-2 text-[12px] text-fg outline-none focus:border-fg/40"
        >
          <option value="rule">rule</option>
          <option value="episode">episode</option>
          <option value="anti_pattern">anti_pattern</option>
        </select>
        <select
          value={scope()}
          onChange={(e) => setScope(e.currentTarget.value as "project" | "global")}
          class="h-8 rounded-control border border-line bg-surface px-2 text-[12px] text-fg outline-none focus:border-fg/40"
        >
          <option value="project">Current project</option>
          <option value="global">Global</option>
        </select>
      </div>
      <textarea
        rows={2}
        required
        value={content()}
        onInput={(e) => setContent(e.currentTarget.value)}
        placeholder="Describe what the agent should remember or avoid..."
        class="w-full rounded-control border border-line bg-surface p-2 text-[12px] text-fg outline-none focus:border-fg/40 resize-y"
      />
      <div class="flex flex-wrap items-center justify-between gap-2">
        <input
          type="text"
          value={sig()}
          onInput={(e) => setSig(e.currentTarget.value)}
          placeholder="Optional failure signature"
          class="flex-1 min-w-[160px] h-7 rounded-control border border-line bg-surface px-2.5 font-mono text-[11px] text-fg outline-none focus:border-fg/40"
        />
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => props.onCancel()}
            class="h-7 rounded-pill bg-surface border border-line px-3 text-[11.5px] font-medium text-muted hover:text-fg"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={props.busy || !title().trim() || !content().trim()}
            class="h-7 rounded-pill bg-action text-action-fg px-3.5 text-[11.5px] font-medium disabled:opacity-40"
          >
            Save active rule
          </button>
        </div>
      </div>
    </form>
  );
}

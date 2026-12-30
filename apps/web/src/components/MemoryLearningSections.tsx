import { For, Show } from "solid-js";
import type {
  ExtensionsResponse,
  MemoryStateResponse,
  SkillLedgerItem,
} from "../lib/types";
import { AlertTriangleIcon, UndoIcon } from "./Icons";

export function formatShortRelativeTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return iso;
  }
  const diffMinutes = Math.max(0, Math.floor((Date.now() - parsed) / 60_000));
  if (diffMinutes < 1) {
    return "just now";
  }
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  return `${Math.floor(diffHours / 24)}d ago`;
}

export interface FrozenMemorySectionProps {
  memoryState: MemoryStateResponse | null;
  target: "memory" | "user";
  draft: string;
  charLimit: number;
  dirty: boolean;
  overCap: boolean;
  saving: boolean;
  onSwitchTarget: (next: "memory" | "user") => void;
  onInput: (value: string) => void;
  onDiscard: () => void;
  onSave: () => void;
}

export function FrozenMemorySection(props: FrozenMemorySectionProps) {
  return (
    <section class="flex flex-col gap-3 min-w-0">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-col gap-0.5">
          <h2 class="text-[14px] font-medium text-fg">Frozen Memory</h2>
          <p class="text-[12px] text-muted">
            Injected once per session to keep prompt caching stable.
          </p>
        </div>
        <div class="inline-flex items-center rounded-pill bg-surface-2 p-0.5 gap-0.5">
          <button
            type="button"
            onClick={() => props.onSwitchTarget("memory")}
            class={`px-3 py-1 rounded-pill text-[12px] font-medium transition-colors ${
              props.target === "memory"
                ? "bg-surface text-fg shadow-xs"
                : "text-muted hover:text-fg"
            }`}
          >
            MEMORY.md
          </button>
          <button
            type="button"
            onClick={() => props.onSwitchTarget("user")}
            class={`px-3 py-1 rounded-pill text-[12px] font-medium transition-colors ${
              props.target === "user"
                ? "bg-surface text-fg shadow-xs"
                : "text-muted hover:text-fg"
            }`}
          >
            USER.md
          </button>
        </div>
      </div>

      <div class="rounded-card border border-line bg-surface p-3.5 flex flex-col gap-2.5">
        <textarea
          value={props.draft}
          rows={6}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          placeholder={
            props.target === "user"
              ? "Stable user preferences (tone, workflow, review style)..."
              : "Stable project rules and conventions kept across sessions..."
          }
          class="w-full rounded-control border border-line bg-surface-2/40 p-2.5 font-mono text-[12px] text-fg placeholder:text-subtle outline-none focus:border-fg/40 resize-y"
        />
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span
            class={`text-[11.5px] font-mono tabular-nums ${
              props.overCap ? "text-bad" : "text-muted"
            }`}
          >
            {props.draft.trim().length} / {props.charLimit} chars
          </span>
          <div class="flex items-center gap-2">
            <Show when={props.dirty}>
              <button
                type="button"
                onClick={() => props.onDiscard()}
                class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
              >
                Discard
              </button>
            </Show>
            <button
              type="button"
              disabled={!props.dirty || props.overCap || props.saving}
              onClick={() => props.onSave()}
              class="h-8 rounded-pill bg-action text-action-fg px-4 text-[12px] font-medium hover:opacity-90 disabled:opacity-40 transition-opacity"
            >
              {props.saving ? "Saving..." : "Save"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

export interface SkillAndExtensionsSectionsProps {
  skillLedger: SkillLedgerItem[];
  extensions: ExtensionsResponse | null;
  busyId: string | null;
  onRollbackSkill: (slug: string) => void;
}

export function SkillAndExtensionsSections(props: SkillAndExtensionsSectionsProps) {
  return (
    <>
      <section class="flex flex-col gap-3 min-w-0">
        <div class="flex flex-col gap-0.5">
          <h2 class="text-[14px] font-medium text-fg">Skill Patch Ledger</h2>
          <p class="text-[12px] text-muted">
            Tracks automated SKILL.md edits and blocks overwriting manual user changes.
          </p>
        </div>
        <Show
          when={props.skillLedger.length > 0}
          fallback={
            <div class="rounded-card border border-line bg-surface p-4 text-[12.5px] text-muted">
              No agent skill patches recorded yet.
            </div>
          }
        >
          <div class="flex flex-col gap-2">
            <For each={props.skillLedger}>
              {(item) => (
                <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-2 min-w-0">
                    <span class="font-mono text-[12.5px] font-medium text-fg">{item.slug}</span>
                    <span class="px-2 py-0.5 rounded-chip bg-surface-2 text-[11px] text-muted">
                      {item.action}
                    </span>
                    <span class="text-[11.5px] text-subtle">{item.scope}</span>
                    <span class="text-[11.5px] text-subtle">
                      {formatShortRelativeTime(item.createdAt)}
                    </span>
                  </div>
                  <Show when={item.action === "patch" && item.previousContent !== null}>
                    <button
                      type="button"
                      disabled={props.busyId === item.slug}
                      onClick={() => props.onRollbackSkill(item.slug)}
                      class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 text-[11.5px] font-medium text-fg flex items-center gap-1 disabled:opacity-40 transition-colors"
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
      </section>

      <section class="flex flex-col gap-3 min-w-0">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-col gap-0.5">
            <h2 class="text-[14px] font-medium text-fg">Workspace Extensions</h2>
            <p class="text-[12px] text-muted">
              Hot-reload TypeScript tools from global or trusted workspace extension folders.
            </p>
          </div>
          <Show when={props.extensions}>
            {(ext) => (
              <span
                class={`px-2.5 py-1 rounded-pill text-[11.5px] font-medium ${
                  ext().projectTrusted ? "bg-ok/15 text-ok" : "bg-surface-2 text-muted"
                }`}
              >
                {ext().projectTrusted ? "Project trusted" : "Project untrusted"}
              </span>
            )}
          </Show>
        </div>

        <Show
          when={
            props.extensions &&
            (props.extensions.tools.length > 0 || props.extensions.errors.length > 0)
          }
          fallback={
            <div class="rounded-card border border-line bg-surface p-4 text-[12.5px] text-muted">
              No TypeScript extensions discovered for the current workspace.
            </div>
          }
        >
          <div class="flex flex-col gap-2">
            <For each={props.extensions!.tools}>
              {(tool) => (
                <div class="rounded-card border border-line bg-surface px-3.5 py-2.5 flex flex-col gap-0.5">
                  <span class="font-mono text-[12.5px] font-medium text-fg">{tool.name}</span>
                  <span class="text-[12px] text-muted">{tool.description}</span>
                </div>
              )}
            </For>
            <For each={props.extensions!.errors}>
              {(err) => (
                <div class="rounded-card border border-bad/30 bg-bad/5 px-3.5 py-2.5 flex items-start gap-2 text-[12px] text-bad">
                  <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span class="break-words">
                    {err.message ?? err.error ?? err.path ?? err.file ?? "Extension load error"}
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>
    </>
  );
}

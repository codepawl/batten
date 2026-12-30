import { createSignal, For, Show } from "solid-js";
import { parseAlwaysAllowRuleDisplay } from "../../lib/always-allow-display";
import type { PermissionRulesReport } from "../../lib/types";
import { battenStore } from "../../state/store";
import { SettingsSection } from "./SettingsPrimitives";

export function AlwaysAllowSection(props: {
  rules: PermissionRulesReport["alwaysAllowRules"];
  onRulesChange: (updated: PermissionRulesReport["alwaysAllowRules"]) => void;
  onRevoke: (key?: string) => void;
}) {
  const [expandedAllowRuleKeys, setExpandedAllowRuleKeys] = createSignal<Record<string, boolean>>({});
  const [newAllowRuleDraft, setNewAllowRuleDraft] = createSignal("");
  const [addingAllowRule, setAddingAllowRule] = createSignal(false);
  const [editingAllowRuleKey, setEditingAllowRuleKey] = createSignal<string | null>(null);
  const [editingAllowRuleDraft, setEditingAllowRuleDraft] = createSignal("");
  const [savingAllowRuleEdit, setSavingAllowRuleEdit] = createSignal(false);

  const handleAddAlwaysAllowRule = async () => {
    const key = newAllowRuleDraft().trim();
    if (!key) {
      return;
    }
    setAddingAllowRule(true);
    try {
      const updated = await battenStore.addAlwaysAllowRule(key);
      if (updated) {
        props.onRulesChange(updated);
        setNewAllowRuleDraft("");
      }
    } finally {
      setAddingAllowRule(false);
    }
  };

  const handleSaveEditAlwaysAllowRule = async (oldKey: string) => {
    const nextKey = editingAllowRuleDraft().trim();
    if (!nextKey) {
      return;
    }
    setSavingAllowRuleEdit(true);
    try {
      const updated = await battenStore.updateAlwaysAllowRule(oldKey, nextKey);
      if (updated) {
        props.onRulesChange(updated);
        setEditingAllowRuleKey(null);
        setEditingAllowRuleDraft("");
      }
    } finally {
      setSavingAllowRuleEdit(false);
    }
  };

  return (
    <SettingsSection
      title="Always-allow approvals"
      subtitle="Commands and actions approved for automatic execution (e.g. prefix:git status, cmd:npm test, tool:read_file)."
    >
      <div class="flex flex-wrap sm:flex-nowrap items-center gap-2 pb-2">
        <input
          type="text"
          aria-label="New always-allow rule"
          value={newAllowRuleDraft()}
          placeholder="prefix:git status or cmd:npm test"
          onInput={(event) => setNewAllowRuleDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void handleAddAlwaysAllowRule();
            }
          }}
          class="flex-1 min-w-[200px] h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg"
        />
        <button
          type="button"
          disabled={addingAllowRule() || newAllowRuleDraft().trim().length === 0}
          onClick={() => void handleAddAlwaysAllowRule()}
          class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity shrink-0"
        >
          {addingAllowRule() ? "Adding..." : "Add rule"}
        </button>
      </div>
      <Show
        when={props.rules.length > 0}
        fallback={
          <div class="rounded-card border border-dashed border-line p-4 text-[12.5px] text-subtle">
            No saved always-allow rules yet.
          </div>
        }
      >
        <div class="flex flex-col gap-2">
          <div class="flex flex-col gap-1.5">
            <For each={props.rules}>
              {(entry) => {
                const isEditing = () => editingAllowRuleKey() === entry.key;
                const isExpanded = () => Boolean(expandedAllowRuleKeys()[entry.key]);
                const parsed = () => parseAlwaysAllowRuleDisplay(entry);
                return (
                  <Show
                    when={!isEditing()}
                    fallback={
                      <div class="rounded-control bg-surface-2/45 p-2.5 flex flex-wrap sm:flex-nowrap items-center gap-2">
                        <input
                          type="text"
                          aria-label={`Edit rule ${entry.key}`}
                          value={editingAllowRuleDraft()}
                          onInput={(event) => setEditingAllowRuleDraft(event.currentTarget.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              void handleSaveEditAlwaysAllowRule(entry.key);
                            } else if (event.key === "Escape") {
                              event.stopPropagation();
                              setEditingAllowRuleKey(null);
                              setEditingAllowRuleDraft("");
                            }
                          }}
                          class="flex-1 min-w-[180px] h-8 rounded-control border border-line bg-surface px-3 font-mono text-[12px] text-fg focus:outline-none focus:border-fg"
                        />
                        <button
                          type="button"
                          disabled={
                            savingAllowRuleEdit() ||
                            editingAllowRuleDraft().trim().length === 0
                          }
                          onClick={() => void handleSaveEditAlwaysAllowRule(entry.key)}
                          class="h-7 rounded-pill bg-action text-action-fg px-3 text-[12px] font-medium hover:opacity-90 disabled:opacity-45 transition-opacity shrink-0"
                        >
                          {savingAllowRuleEdit() ? "Saving..." : "Save"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingAllowRuleKey(null);
                            setEditingAllowRuleDraft("");
                          }}
                          class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors shrink-0"
                        >
                          Cancel
                        </button>
                      </div>
                    }
                  >
                    <div class="rounded-control bg-surface-2/45 px-3 py-2 flex flex-col gap-2">
                      <div class="flex items-center justify-between gap-3 min-w-0">
                        <div class="flex-1 min-w-0 flex items-center gap-2">
                          <span class="rounded-chip bg-surface-2 border border-line px-1.5 py-0.5 text-[10.5px] font-mono text-muted shrink-0">
                            {parsed().scopeLabel}
                          </span>
                          <span
                            title={parsed().fullPattern}
                            class="font-mono text-[12px] text-fg truncate min-w-0"
                          >
                            {parsed().summaryText}
                          </span>
                          <Show when={parsed().isLong}>
                            <button
                              type="button"
                              aria-expanded={isExpanded()}
                              onClick={() =>
                                setExpandedAllowRuleKeys((previous) => ({
                                  ...previous,
                                  [entry.key]: !previous[entry.key],
                                }))
                              }
                              class="h-6 rounded-pill px-2 text-[11px] font-medium text-muted hover:text-fg hover:bg-surface-2 transition-colors shrink-0"
                            >
                              {isExpanded() ? "Less" : "More"}
                            </button>
                          </Show>
                        </div>
                        <div class="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingAllowRuleKey(entry.key);
                              setEditingAllowRuleDraft(entry.key);
                            }}
                            class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => props.onRevoke(entry.key)}
                            class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 text-[12px] font-medium text-bad transition-colors"
                          >
                            Revoke
                          </button>
                        </div>
                      </div>
                      <Show when={isExpanded()}>
                        <div class="rounded-control bg-code-bg px-2.5 py-2 flex flex-col gap-1">
                          <code class="font-mono text-[11.5px] text-fg break-all leading-relaxed">
                            {parsed().fullPattern}
                          </code>
                          <span class="font-mono text-[10.5px] text-subtle break-all">
                            Raw key: {entry.key}
                          </span>
                        </div>
                      </Show>
                    </div>
                  </Show>
                );
              }}
            </For>
          </div>
          <div class="flex justify-end pt-1">
            <button
              type="button"
              onClick={() => props.onRevoke()}
              class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 text-[12px] font-medium text-fg transition-colors"
            >
              Clear all ({props.rules.length})
            </button>
          </div>
        </div>
      </Show>
    </SettingsSection>
  );
}

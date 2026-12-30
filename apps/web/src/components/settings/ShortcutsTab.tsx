import type { ShortcutActionId } from "@batten/protocol";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  captureKeyboardEvent,
  formatBindingForDisplay,
  normalizeShortcutCombo,
  resolveShortcut,
  SHORTCUT_DEFINITIONS,
  type ShortcutCategory,
} from "../../lib/shortcuts";
import { battenStore } from "../../state/store";
import { EditIcon, UndoIcon } from "../Icons";
import {
  SettingsRow,
  SettingsSection,
  SHORTCUT_CATEGORIES,
  SHORTCUT_GROUP_TITLES,
} from "./SettingsPrimitives";

export function ShortcutsTab() {
  const [recordingActionId, setRecordingActionId] = createSignal<ShortcutActionId | null>(null);
  const [shortcutFilter, setShortcutFilter] = createSignal<"all" | ShortcutCategory>("all");

  const hasCustomShortcuts = createMemo(
    () => Object.keys(battenStore.state.settings.keybindings).length > 0,
  );

  const shortcutGroups = createMemo(() => {
    const activeFilter = shortcutFilter();
    const categories: ShortcutCategory[] =
      activeFilter === "all" ? ["chat", "navigation", "tools"] : [activeFilter];
    return categories.map((category) => ({
      category,
      title: SHORTCUT_GROUP_TITLES[category],
      items: SHORTCUT_DEFINITIONS.filter((entry) => entry.category === category),
    }));
  });

  createEffect(() => {
    const activeId = recordingActionId();
    battenStore.setState("recordingShortcut", Boolean(activeId));
    if (!activeId) {
      return;
    }
    const handleKeyCapture = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const captured = captureKeyboardEvent(event);
      if (captured.kind === "ignore") {
        return;
      }
      if (captured.kind === "cancel") {
        setRecordingActionId(null);
        return;
      }
      if (captured.kind === "invalid") {
        battenStore.showToast(captured.reason);
        return;
      }
      const existingBindings = battenStore.state.settings.keybindings;
      const conflict = SHORTCUT_DEFINITIONS.find(
        (entry) =>
          entry.id !== activeId &&
          normalizeShortcutCombo(resolveShortcut(entry.id, existingBindings)) === captured.combo,
      );
      if (conflict) {
        setRecordingActionId(null);
        battenStore.showToast(`Already used by ${conflict.label}`);
        return;
      }
      const definition = SHORTCUT_DEFINITIONS.find((entry) => entry.id === activeId);
      const overrideValue =
        definition && captured.combo === definition.defaultCombo ? null : captured.combo;
      setRecordingActionId(null);
      void battenStore.updateKeybinding(activeId, overrideValue).then(() => {
        battenStore.showToast(
          definition ? `Updated ${definition.label} shortcut` : "Shortcut updated",
        );
      });
    };
    const handleBlur = () => setRecordingActionId(null);
    window.addEventListener("keydown", handleKeyCapture, true);
    window.addEventListener("blur", handleBlur);
    onCleanup(() => {
      battenStore.setState("recordingShortcut", false);
      window.removeEventListener("keydown", handleKeyCapture, true);
      window.removeEventListener("blur", handleBlur);
    });
  });

  return (
    <>
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="flex flex-col gap-1">
          <h1 class="text-[22px] font-medium tracking-tight text-fg">Keyboard shortcuts</h1>
          <p class="text-[13px] text-muted">
            Review and change keyboard shortcuts. Press Escape while recording to cancel.
          </p>
        </div>
        <Show when={hasCustomShortcuts()}>
          <button
            type="button"
            onClick={() => {
              setRecordingActionId(null);
              battenStore.confirmResetAllKeybindings();
            }}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-2 text-[12.5px] font-medium text-fg transition-colors shrink-0"
          >
            Reset all to defaults
          </button>
        </Show>
      </div>

      <div class="flex items-center gap-1.5">
        <For each={SHORTCUT_CATEGORIES}>
          {(category) => {
            const isActive = () => shortcutFilter() === category.value;
            return (
              <button
                type="button"
                onClick={() => setShortcutFilter(category.value)}
                class={`h-7 px-3 rounded-pill text-[12px] font-medium whitespace-nowrap transition-colors ${
                  isActive()
                    ? "bg-action text-action-fg"
                    : "bg-surface-2 hover:bg-surface-hover text-fg"
                }`}
              >
                {category.label}
              </button>
            );
          }}
        </For>
      </div>

      <div class="flex flex-col gap-6">
        <For each={shortcutGroups()}>
          {(group) => (
            <SettingsSection title={group.title}>
              <For each={group.items}>
                {(item) => {
                  const isRecording = () => recordingActionId() === item.id;
                  const isCustomized = () =>
                    Boolean(battenStore.state.settings.keybindings[item.id]);
                  const displayText = () =>
                    isRecording()
                      ? "Press keys..."
                      : formatBindingForDisplay(
                          resolveShortcut(item.id, battenStore.state.settings.keybindings),
                        );
                  return (
                    <SettingsRow title={item.label} description={item.description}>
                      <button
                        type="button"
                        aria-label={`Edit shortcut for ${item.label}`}
                        aria-pressed={isRecording()}
                        data-shortcut-recording={isRecording() ? "true" : "false"}
                        onClick={() =>
                          setRecordingActionId((previous) =>
                            previous === item.id ? null : item.id,
                          )
                        }
                        class={`h-7 min-w-[92px] px-2.5 rounded-pill font-mono text-[11.5px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
                          isRecording()
                            ? "bg-action text-action-fg"
                            : "text-muted hover:text-fg hover:bg-surface-hover"
                        }`}
                      >
                        <span>{displayText()}</span>
                        <Show when={!isRecording()}>
                          <EditIcon class="w-3 h-3 shrink-0" />
                        </Show>
                      </button>
                      <Show when={isCustomized() && !isRecording()}>
                        <button
                          type="button"
                          aria-label={`Reset ${item.label} shortcut`}
                          title="Reset to default"
                          onClick={() => {
                            void battenStore.updateKeybinding(item.id, null).then(() => {
                              battenStore.showToast(`Reset ${item.label} shortcut`);
                            });
                          }}
                          class="w-7 h-7 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                        >
                          <UndoIcon class="w-3.5 h-3.5" />
                        </button>
                      </Show>
                    </SettingsRow>
                  );
                }}
              </For>
            </SettingsSection>
          )}
        </For>
      </div>
    </>
  );
}

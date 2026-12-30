import { For, Show } from "solid-js";
import type { CadencePreset } from "./helpers";

const CADENCE_PRESETS: ReadonlyArray<{ id: CadencePreset; label: string }> = [
  { id: "5m", label: "Every 5m" },
  { id: "15m", label: "Every 15m" },
  { id: "1h", label: "Every 1h" },
  { id: "daily", label: "Daily 09:00" },
  { id: "once5m", label: "In 5m" },
  { id: "custom", label: "Custom" },
];

export function CreateScheduleForm(props: {
  newPrompt: string;
  cadencePreset: CadencePreset;
  customCron: string;
  executionMode: "isolated" | "in_thread";
  autoExpire72h: boolean;
  creatingSchedule: boolean;
  onPromptChange: (value: string) => void;
  onCadenceChange: (preset: CadencePreset) => void;
  onCustomCronChange: (value: string) => void;
  onExecutionModeChange: (mode: "isolated" | "in_thread") => void;
  onToggleAutoExpire72h: () => void;
  onSubmit: (event: Event) => void;
}) {
  return (
    <form
      onSubmit={(event) => props.onSubmit(event)}
      class="rounded-control bg-surface-2/60 p-2.5 flex flex-col gap-2"
    >
      <input
        type="text"
        value={props.newPrompt}
        onInput={(event) => props.onPromptChange(event.currentTarget.value)}
        placeholder="What should be checked or done?"
        aria-label="Schedule prompt"
        class="w-full h-7 rounded-control border border-line bg-surface px-2.5 text-[12px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg"
      />
      <div class="flex flex-wrap items-center gap-1.5">
        <For each={CADENCE_PRESETS}>
          {(preset) => (
            <button
              type="button"
              aria-pressed={props.cadencePreset === preset.id}
              onClick={() => props.onCadenceChange(preset.id)}
              class={`h-6 px-2 rounded-control text-[11px] transition-colors ${
                props.cadencePreset === preset.id
                  ? "bg-action text-action-fg font-medium"
                  : "bg-surface text-muted hover:text-fg"
              }`}
            >
              {preset.label}
            </button>
          )}
        </For>
      </div>
      <Show when={props.cadencePreset === "custom"}>
        <input
          type="text"
          value={props.customCron}
          onInput={(event) => props.onCustomCronChange(event.currentTarget.value)}
          placeholder="*/10 * * * *"
          aria-label="Custom cron expression"
          class="w-full h-7 rounded-control border border-line bg-surface px-2.5 text-[11.5px] font-mono text-fg focus:outline-none focus:border-fg"
        />
      </Show>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            aria-pressed={props.executionMode === "isolated"}
            onClick={() => props.onExecutionModeChange("isolated")}
            class={`h-6 px-2 rounded-control text-[11px] transition-colors ${
              props.executionMode === "isolated"
                ? "bg-action text-action-fg font-medium"
                : "bg-surface text-muted hover:text-fg"
            }`}
          >
            Isolated
          </button>
          <button
            type="button"
            aria-pressed={props.executionMode === "in_thread"}
            onClick={() => props.onExecutionModeChange("in_thread")}
            class={`h-6 px-2 rounded-control text-[11px] transition-colors ${
              props.executionMode === "in_thread"
                ? "bg-action text-action-fg font-medium"
                : "bg-surface text-muted hover:text-fg"
            }`}
          >
            In thread
          </button>
          <Show when={props.cadencePreset !== "once5m"}>
            <button
              type="button"
              aria-pressed={props.autoExpire72h}
              onClick={() => props.onToggleAutoExpire72h()}
              class={`h-6 px-2 rounded-control text-[11px] transition-colors ${
                props.autoExpire72h
                  ? "bg-surface-hover text-fg font-medium"
                  : "bg-surface text-muted hover:text-fg"
              }`}
            >
              {props.autoExpire72h ? "Expires 72h" : "No expiry"}
            </button>
          </Show>
        </div>
        <button
          type="submit"
          disabled={props.creatingSchedule || !props.newPrompt.trim()}
          class="h-7 px-3 rounded-pill bg-action text-action-fg text-[11px] font-medium disabled:opacity-45 transition-opacity"
        >
          Create
        </button>
      </div>
    </form>
  );
}

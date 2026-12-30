import { Show } from "solid-js";
import type { ThemePreference } from "../../lib/types";
import {
  clampUiZoom,
  formatUiZoomPercent,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  UI_ZOOM_PRESETS,
} from "../../lib/ui-zoom";
import { battenStore } from "../../state/store";
import { CheckIcon } from "../Icons";
import { SelectControl } from "../SelectControl";
import { SettingsRow, SettingsSection, ThemePreview } from "./SettingsPrimitives";

export function AppearanceTab() {
  return (
    <>
      <div class="flex flex-col gap-1">
        <h1 class="text-[22px] font-medium tracking-tight text-fg">Appearance</h1>
        <p class="text-[13px] text-muted">Follow your system theme or pin Light or Dark.</p>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {(
          [
            { value: "system", label: "System", description: "Match device setting" },
            { value: "light", label: "Light", description: "Bright minimal surface" },
            { value: "dark", label: "Dark", description: "Low-glare dark surface" },
          ] as Array<{ value: ThemePreference; label: string; description: string }>
        ).map((option) => {
          const isActive = () => battenStore.state.settings.theme === option.value;
          return (
            <button
              type="button"
              onClick={() => void battenStore.updateSettings({ theme: option.value })}
              class={`rounded-card p-3 border text-left flex flex-col gap-2.5 transition-colors ${
                isActive()
                  ? "border-fg bg-surface-2/60"
                  : "border-line bg-surface hover:bg-surface-2/40"
              }`}
            >
              <ThemePreview variant={option.value} />
              <div class="flex items-center justify-between gap-2">
                <div class="flex flex-col">
                  <span class="text-[13px] font-medium text-fg">{option.label}</span>
                  <span class="text-[11.5px] text-muted">{option.description}</span>
                </div>
                <Show when={isActive()}>
                  <CheckIcon class="w-4 h-4 text-fg shrink-0" />
                </Show>
              </div>
            </button>
          );
        })}
      </div>
      <SettingsSection title="Typography">
        <SettingsRow
          title="Font size"
          description="Scale UI and transcript text size across batten."
        >
          <SelectControl
            ariaLabel="Font size"
            value={battenStore.state.settings.fontSize}
            onChange={(value) =>
              void battenStore.updateSettings({
                fontSize: value as "compact" | "default" | "large",
              })
            }
            options={[
              { value: "compact", label: "Compact" },
              { value: "default", label: "Default" },
              { value: "large", label: "Large" },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          title="Chat width"
          description="Adjust reading column width for conversations and the composer."
        >
          <SelectControl
            ariaLabel="Chat width"
            value={battenStore.state.settings.chatWidth}
            onChange={(value) =>
              void battenStore.updateSettings({
                chatWidth: value as "compact" | "default" | "wide",
              })
            }
            options={[
              { value: "compact", label: "Compact" },
              { value: "default", label: "Balanced" },
              { value: "wide", label: "Wide" },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          title="Interface zoom"
          description="Zoom the entire interface (Ctrl+=, Ctrl+-, Ctrl+0)."
        >
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Zoom out"
              title="Zoom out (Ctrl+-)"
              disabled={(battenStore.state.settings.uiZoom ?? 1) <= UI_ZOOM_MIN}
              onClick={() => void battenStore.adjustUiZoom(-1)}
              class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-40 text-fg flex items-center justify-center text-[14px] leading-none transition-colors"
            >
              −
            </button>
            <SelectControl
              ariaLabel="Interface zoom"
              value={String(clampUiZoom(battenStore.state.settings.uiZoom ?? 1))}
              onChange={(value) => {
                const parsed = Number(value);
                if (Number.isFinite(parsed)) {
                  void battenStore.updateSettings({ uiZoom: clampUiZoom(parsed) });
                }
              }}
              options={(() => {
                const current = clampUiZoom(battenStore.state.settings.uiZoom ?? 1);
                const presetValues = Array.from(new Set([...UI_ZOOM_PRESETS, current])).sort(
                  (left, right) => left - right,
                );
                return presetValues.map((value) => ({
                  value: String(value),
                  label: formatUiZoomPercent(value),
                }));
              })()}
            />
            <button
              type="button"
              aria-label="Zoom in"
              title="Zoom in (Ctrl+=)"
              disabled={(battenStore.state.settings.uiZoom ?? 1) >= UI_ZOOM_MAX}
              onClick={() => void battenStore.adjustUiZoom(1)}
              class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-40 text-fg flex items-center justify-center text-[14px] leading-none transition-colors"
            >
              +
            </button>
            <Show when={Math.abs((battenStore.state.settings.uiZoom ?? 1) - 1) > 0.005}>
              <button
                type="button"
                onClick={() => void battenStore.adjustUiZoom(0)}
                class="h-7 rounded-pill px-2.5 text-[12px] font-medium text-muted hover:text-fg hover:bg-surface-2 transition-colors"
              >
                Reset
              </button>
            </Show>
          </div>
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

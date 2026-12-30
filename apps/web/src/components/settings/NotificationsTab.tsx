import type { AgentSoundPreset } from "@batten/protocol";
import { Show } from "solid-js";
import {
  AGENT_SOUND_PRESETS,
  playAgentSound,
  validateCustomAudioFile,
} from "../../lib/agent-sounds";
import { battenStore } from "../../state/store";
import { PlayIcon } from "../Icons";
import { SelectControl } from "../SelectControl";
import {
  formatNotificationHint,
  SettingsRow,
  SettingsSection,
  SwitchPill,
} from "./SettingsPrimitives";

function sendTestNotification() {
  if (typeof window !== "undefined" && typeof window.battenDesktop?.showNotification === "function") {
    void battenStore.sendTestDesktopNotification().then((sent) => {
      battenStore.showToast(
        sent ? "Sent test notification" : "Desktop notifications are unavailable",
      );
    });
    return;
  }
  if (typeof Notification === "undefined") {
    battenStore.showToast("Browser notifications are unavailable");
    return;
  }
  if (Notification.permission === "granted") {
    const notification = new Notification("batten", { body: "Notifications are working." });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
    battenStore.showToast("Sent test notification");
    return;
  }
  if (Notification.permission === "denied") {
    battenStore.showToast("Notifications are blocked in browser settings");
    return;
  }
  void Notification.requestPermission().then((permission) => {
    if (permission === "granted") {
      const notification = new Notification("batten", { body: "Notifications are working." });
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
      battenStore.showToast("Notifications enabled");
    } else {
      battenStore.showToast("Notification permission dismissed");
    }
  });
}

export function NotificationsTab() {
  let customAudioInputRef: HTMLInputElement | undefined;

  const handleCustomAudioUpload = (event: Event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) {
      return;
    }
    const check = validateCustomAudioFile({ type: file.type, size: file.size });
    if (!check.ok) {
      battenStore.showToast(check.error ?? "Invalid audio file");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      if (result.startsWith("data:audio/")) {
        void battenStore.updateSettings({
          agentSoundPreset: "custom",
          agentSoundCustomDataUrl: result,
        });
        battenStore.showToast(`Loaded custom sound: ${file.name}`);
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <>
      <div class="flex flex-col gap-1">
        <h1 class="text-[22px] font-medium tracking-tight text-fg">Notifications</h1>
        <p class="text-[13px] text-muted">
          Alerts when a turn needs approval or finishes in the background.
        </p>
      </div>
      <SettingsSection title="Desktop alerts">
        <SettingsRow title="Enable notifications" description={formatNotificationHint()}>
          <SwitchPill
            checked={battenStore.state.settings.notifications}
            label="Enable notifications"
            onToggle={() => void battenStore.toggleNotifications()}
          />
        </SettingsRow>
        <SettingsRow
          title="Agent sound"
          description="Play a subtle chime when a turn completes."
        >
          <SwitchPill
            checked={battenStore.state.settings.agentSound}
            label="Agent sound"
            onToggle={() =>
              void battenStore.updateSettings({
                agentSound: !battenStore.state.settings.agentSound,
              })
            }
          />
        </SettingsRow>
        <Show when={battenStore.state.settings.agentSound}>
          <SettingsRow
            title="Sound style"
            description="Choose a built-in chime or upload your own short audio clip."
          >
            <SelectControl
              ariaLabel="Agent sound style"
              value={battenStore.state.settings.agentSoundPreset ?? "chime"}
              onChange={(value) =>
                void battenStore.updateSettings({
                  agentSoundPreset: value as AgentSoundPreset,
                })
              }
              options={AGENT_SOUND_PRESETS.map((option) => ({
                value: option.value,
                label: option.label,
              }))}
            />
            <button
              type="button"
              aria-label="Preview agent sound"
              onClick={() =>
                playAgentSound(
                  battenStore.state.settings.agentSoundPreset ?? "chime",
                  battenStore.state.settings.agentSoundCustomDataUrl ?? null,
                )
              }
              class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12.5px] font-medium text-fg inline-flex items-center gap-1.5 transition-colors"
            >
              <PlayIcon class="w-3 h-3" />
              <span>Play</span>
            </button>
          </SettingsRow>
          <Show when={(battenStore.state.settings.agentSoundPreset ?? "chime") === "custom"}>
            <SettingsRow
              title="Custom audio file"
              description={
                battenStore.state.settings.agentSoundCustomDataUrl
                  ? "Saved locally. Plays when a turn finishes."
                  : "WAV, MP3, OGG, or M4A up to 250 KB."
              }
            >
              <input
                ref={customAudioInputRef}
                type="file"
                accept="audio/*"
                class="hidden"
                onChange={handleCustomAudioUpload}
              />
              <button
                type="button"
                onClick={() => customAudioInputRef?.click()}
                class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 text-[12.5px] font-medium text-fg transition-colors"
              >
                {battenStore.state.settings.agentSoundCustomDataUrl ? "Replace audio" : "Upload audio"}
              </button>
              <Show when={battenStore.state.settings.agentSoundCustomDataUrl}>
                <button
                  type="button"
                  onClick={() =>
                    void battenStore.updateSettings({
                      agentSoundCustomDataUrl: null,
                      agentSoundPreset: "chime",
                    })
                  }
                  class="h-8 rounded-pill px-2.5 text-[12px] font-medium text-muted hover:text-bad hover:bg-bad/5 transition-colors"
                >
                  Clear
                </button>
              </Show>
            </SettingsRow>
          </Show>
        </Show>
        <SettingsRow
          title="Test notification"
          description="Send a sample notification to confirm browser alerts work."
        >
          <button
            type="button"
            onClick={() => sendTestNotification()}
            class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 text-[12.5px] font-medium text-fg transition-colors"
          >
            Send test
          </button>
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

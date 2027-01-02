import { createMemo, createSignal, For, Show } from "solid-js";
import { reloadMcpServers, upsertMcpServer } from "../../lib/api";
import {
  buildPresetUpsertPayload,
  MCP_CONNECTOR_PRESETS,
  type McpConnectorPreset,
} from "../../lib/mcp-presets";
import type { McpUnifiedServerEntry } from "../../lib/types";
import { battenStore } from "../../state/store";
import {
  CheckCircleIcon,
  FileIcon,
  FolderIcon,
  GitBranchIcon,
  GlobeIcon,
  LayersIcon,
  PlugIcon,
} from "../Icons";
import { SettingsSection } from "./SettingsPrimitives";

function renderPresetIcon(category: McpConnectorPreset["category"]) {
  if (category === "notes" || category === "docs") {
    return <FileIcon class="w-4 h-4 text-fg shrink-0" />;
  }
  if (category === "git") {
    return <GitBranchIcon class="w-4 h-4 text-fg shrink-0" />;
  }
  if (category === "browser") {
    return <GlobeIcon class="w-4 h-4 text-fg shrink-0" />;
  }
  if (category === "database") {
    return <LayersIcon class="w-4 h-4 text-fg shrink-0" />;
  }
  if (category === "workspace") {
    return <FolderIcon class="w-4 h-4 text-fg shrink-0" />;
  }
  return <PlugIcon class="w-4 h-4 text-fg shrink-0" />;
}

export function McpQuickConnectSection(props: {
  unifiedServers: ReadonlyArray<McpUnifiedServerEntry>;
  onOpenPreset: (preset: McpConnectorPreset) => void;
}) {
  const [connectingId, setConnectingId] = createSignal<string | null>(null);

  const installedByName = createMemo(() => {
    const names = new Set<string>();
    for (const entry of props.unifiedServers) {
      names.add(entry.serverName.trim().toLowerCase());
    }
    return names;
  });

  const handleInstantConnect = async (preset: McpConnectorPreset) => {
    setConnectingId(preset.id);
    try {
      const payload = buildPresetUpsertPayload(preset);
      const saved = await upsertMcpServer(payload);
      battenStore.setState("mcpDrift", saved.report);
      const probed = await reloadMcpServers({
        serverName: payload.name,
        probe: true,
      }).catch(() => null);
      if (probed) {
        battenStore.setState("mcpDrift", probed.report);
        if (probed.probe?.ok) {
          battenStore.showToast(
            `Connected ${preset.label} (${probed.probe.toolCount} tools ready)`,
          );
          return;
        }
      }
      battenStore.showToast(`Added ${preset.label}`);
    } catch (error) {
      battenStore.showToast(
        error instanceof Error ? error.message : `Failed to connect ${preset.label}`,
      );
    } finally {
      setConnectingId(null);
    }
  };

  return (
    <SettingsSection
      title="Quick connect"
      subtitle="One-click templates for Obsidian, docs, and developer tools."
    >
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <For each={MCP_CONNECTOR_PRESETS}>
          {(preset) => {
            const isConnected = () => installedByName().has(preset.name.toLowerCase());
            const isConnecting = () => connectingId() === preset.id;
            return (
              <div class="rounded-control bg-surface-2/55 hover:bg-surface-2/80 px-3 py-2.5 flex items-center justify-between gap-2.5 min-w-0 transition-colors">
                <div class="flex items-center gap-2.5 min-w-0 flex-1">
                  <div class="w-7 h-7 rounded-control bg-surface flex items-center justify-center shrink-0">
                    {renderPresetIcon(preset.category)}
                  </div>
                  <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                    <span class="text-[12.5px] font-medium text-fg truncate">
                      {preset.label}
                    </span>
                    <span class="text-[11.5px] text-muted truncate" title={preset.description}>
                      {preset.description}
                    </span>
                  </div>
                </div>
                <Show
                  when={!isConnected()}
                  fallback={
                    <span class="inline-flex items-center gap-1 text-[11.5px] font-medium text-ok shrink-0 pr-1">
                      <CheckCircleIcon class="w-3.5 h-3.5 shrink-0" />
                      <span>Added</span>
                    </span>
                  }
                >
                  <button
                    type="button"
                    disabled={isConnecting()}
                    onClick={() => {
                      if (preset.setupKind === "instant") {
                        void handleInstantConnect(preset);
                      } else {
                        props.onOpenPreset(preset);
                      }
                    }}
                    class="h-7 rounded-pill bg-surface hover:bg-surface-hover disabled:opacity-50 px-3 text-[12px] font-medium text-fg transition-colors shrink-0 whitespace-nowrap"
                  >
                    {isConnecting()
                      ? "Adding..."
                      : preset.setupKind === "instant"
                        ? "Connect"
                        : "Setup"}
                  </button>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    </SettingsSection>
  );
}

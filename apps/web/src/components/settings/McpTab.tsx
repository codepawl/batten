import { createSignal, For, Show } from "solid-js";
import {
  deleteMcpServer,
  importExternalMcp,
  patchMcpServer,
  reloadMcpServers,
  syncMcp,
} from "../../lib/api";
import {
  formatCompactMcpCommand,
  resolveMcpClientBrand,
  resolveMcpServerCategory,
} from "../../lib/mcp-format";
import type { McpConnectorPreset } from "../../lib/mcp-presets";
import type { McpUnifiedServerEntry } from "../../lib/types";
import { McpQuickConnectSection } from "./McpQuickConnectSection";
import { battenStore } from "../../state/store";
import {
  AlertTriangleIcon,
  BattenMarkIcon,
  ChatIcon,
  CheckCircleIcon,
  CopyIcon,
  EditIcon,
  FolderIcon,
  GitBranchIcon,
  GlobeIcon,
  ImageIcon,
  ModelCubeIcon,
  PlugIcon,
  PlusIcon,
  RetryIcon,
  TerminalIcon,
  TrashIcon,
} from "../Icons";
import { ProviderLogo } from "../ProviderLogo";
import {
  formatCompactPath,
  persistedSettingsResults,
  SettingsRow,
  SettingsSection,
  summarizeTargetDrift,
  SwitchPill,
} from "./SettingsPrimitives";
import {
  type PendingWebSearchKeyTarget,
  WebSearchSection,
} from "./WebSearchSection";

function renderMcpServerIcon(serverName: string) {
  const category = resolveMcpServerCategory(serverName);
  if (category === "browser") return <GlobeIcon class="w-4 h-4 text-fg shrink-0" />;
  if (category === "git") return <GitBranchIcon class="w-4 h-4 text-fg shrink-0" />;
  if (category === "workspace") return <FolderIcon class="w-4 h-4 text-fg shrink-0" />;
  if (category === "social") return <ChatIcon class="w-4 h-4 text-fg shrink-0" />;
  if (category === "terminal") return <TerminalIcon class="w-4 h-4 text-fg shrink-0" />;
  if (category === "media") return <ImageIcon class="w-4 h-4 text-fg shrink-0" />;
  if (category === "cube") return <ModelCubeIcon class="w-4 h-4 text-fg shrink-0" />;
  return <PlugIcon class="w-4 h-4 text-fg shrink-0" />;
}

function renderMcpClientLogo(sourceLabel: string, sizeClass = "w-3.5 h-3.5") {
  const brand = resolveMcpClientBrand(sourceLabel);
  if (brand === "batten") {
    return <BattenMarkIcon class={`${sizeClass} text-fg shrink-0`} />;
  }
  if (brand === "antigravity" || brand === "openai" || brand === "claude") {
    return <ProviderLogo brand={brand} class={`${sizeClass} text-muted shrink-0`} />;
  }
  return <PlugIcon class={`${sizeClass} text-muted shrink-0`} />;
}

export function McpTab(props: {
  onAddServer: () => void;
  onOpenPreset: (preset: McpConnectorPreset) => void;
  onEditServer: (entry: McpUnifiedServerEntry) => void;
  pendingWebSearchTarget: PendingWebSearchKeyTarget;
  onClearPendingWebSearchTarget: () => void;
}) {
  const { mcpProbeByServer, setMcpProbeByServer } = persistedSettingsResults;
  const [syncingMcp, setSyncingMcp] = createSignal(false);
  const [importingMcp, setImportingMcp] = createSignal(false);
  const [reloadingMcp, setReloadingMcp] = createSignal(false);
  const [probingMcpServer, setProbingMcpServer] = createSignal<string | null>(null);

  const handleSyncMcp = async () => {
    setSyncingMcp(true);
    try {
      const response = await syncMcp(false);
      const results = (response.results ?? []) as Array<{
        id?: string;
        applied?: boolean;
        added?: string[];
        updated?: string[];
        pruned?: string[];
      }>;
      const addedCount = results.reduce((sum, entry) => sum + (entry.added?.length ?? 0), 0);
      const updatedCount = results.reduce((sum, entry) => sum + (entry.updated?.length ?? 0), 0);
      const appliedCount = results.filter((entry) => entry.applied).length;
      if (appliedCount > 0) {
        const details: string[] = [];
        if (addedCount > 0) {
          details.push(`${addedCount} added`);
        }
        if (updatedCount > 0) {
          details.push(`${updatedCount} updated`);
        }
        battenStore.showToast(
          details.length > 0
            ? `Synced ${appliedCount} client${appliedCount === 1 ? "" : "s"} (${details.join(", ")})`
            : `Synced ${appliedCount} client${appliedCount === 1 ? "" : "s"}`,
        );
      } else {
        const hasExtras = (battenStore.state.mcpDrift?.targets ?? []).some((target) =>
          (target.servers ?? []).some((entry) => entry.status === "extra_in_target"),
        );
        battenStore.showToast(
          hasExtras
            ? "No missing servers to push. Use Import extras to pull client-only servers."
            : "All connected clients are already in sync",
        );
      }
      await battenStore.refreshMcp();
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "MCP sync failed");
    } finally {
      setSyncingMcp(false);
    }
  };

  const handleImportMcp = async () => {
    setImportingMcp(true);
    try {
      const result = await importExternalMcp();
      const importedCount = result.imported ?? 0;
      battenStore.showToast(
        importedCount > 0
          ? `Imported ${importedCount} MCP server${importedCount === 1 ? "" : "s"}`
          : "No new external MCP servers found",
      );
      await battenStore.refreshMcp();
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "MCP import failed");
    } finally {
      setImportingMcp(false);
    }
  };

  const handleReloadMcp = async (serverName?: string, probe = false) => {
    if (serverName) {
      setProbingMcpServer(serverName);
    } else {
      setReloadingMcp(true);
    }
    try {
      const response = await reloadMcpServers({ serverName, probe });
      battenStore.setState("mcpDrift", response.report);
      if (response.probe && serverName) {
        setMcpProbeByServer((previous) => ({ ...previous, [serverName]: response.probe! }));
        battenStore.showToast(
          response.probe.ok
            ? `${serverName}: ${response.probe.toolCount} tool${response.probe.toolCount === 1 ? "" : "s"} ready`
            : `${serverName}: ${response.probe.error ?? "Probe failed"}`,
        );
      } else {
        battenStore.showToast("MCP config reloaded");
      }
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "MCP reload failed");
    } finally {
      if (serverName) {
        setProbingMcpServer(null);
      } else {
        setReloadingMcp(false);
      }
    }
  };

  const handleToggleMcpEnabled = async (entry: McpUnifiedServerEntry) => {
    const nextEnabled = entry.enabled === false;
    try {
      const response = await patchMcpServer(entry.serverName, { enabled: nextEnabled });
      battenStore.setState("mcpDrift", response.report);
      battenStore.showToast(`${entry.serverName} ${nextEnabled ? "enabled" : "disabled"}`);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to update MCP server");
    }
  };

  const handleDeleteMcp = (serverName: string) => {
    const canonicalPath = battenStore.state.mcpDrift?.canonicalPath ?? "~/.batten/mcp.json";
    battenStore.requestConfirmation({
      title: `Remove "${serverName}"?`,
      description: `Deletes this server entry from ${canonicalPath}. External clients are left untouched until you sync.`,
      confirmLabel: "Remove",
      tone: "danger",
      onConfirm: async () => {
        try {
          const response = await deleteMcpServer(serverName);
          battenStore.setState("mcpDrift", response.report);
          battenStore.showToast(`Removed ${serverName}`);
        } catch (error) {
          battenStore.showToast(error instanceof Error ? error.message : "Failed to remove MCP server");
        }
      },
    });
  };

  return (
    <>
      <div class="flex items-start justify-between gap-4">
        <div class="flex flex-col gap-1 min-w-0 flex-1">
          <h1 class="text-[22px] font-medium tracking-tight text-fg">MCP &amp; Tools</h1>
          <p class="text-[13px] text-muted">
            Manage canonical servers and keep configs aligned across AI clients.
          </p>
        </div>
        <div class="flex items-center gap-2 shrink-0 flex-nowrap pt-0.5">
          <button
            type="button"
            disabled={reloadingMcp()}
            onClick={() => void handleReloadMcp()}
            class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 text-fg px-3 text-[12.5px] font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <RetryIcon class={`w-3.5 h-3.5 shrink-0 ${reloadingMcp() ? "animate-spin" : ""}`} />
            <span>Reload</span>
          </button>
          <button
            type="button"
            onClick={() => props.onAddServer()}
            class="h-8 rounded-pill bg-action text-action-fg px-3.5 text-[12.5px] font-medium flex items-center gap-1.5 whitespace-nowrap hover:opacity-90 transition-opacity"
          >
            <PlusIcon class="w-3.5 h-3.5 shrink-0" />
            <span>Add server</span>
          </button>
        </div>
      </div>

      <Show
        when={battenStore.state.mcpDrift}
        fallback={
          <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-muted">
            No MCP config found yet.
          </div>
        }
      >
        {(report) => (
          <div class="flex flex-col gap-5">
            <SettingsRow
              title="Canonical config"
              description="Auto hot-reloads on edit. Codex TOML is read-only."
            >
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(report().canonicalPath)
                    .then(() => battenStore.showToast("Copied config path"));
                }}
                class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 flex items-center gap-1.5 text-[12px] font-mono text-fg transition-colors"
                title={report().canonicalPath}
              >
                <span>{formatCompactPath(report().canonicalPath)}</span>
                <CopyIcon class="w-3.5 h-3.5 shrink-0 text-muted" />
              </button>
            </SettingsRow>

            <McpQuickConnectSection
              unifiedServers={report().unifiedServers ?? []}
              onOpenPreset={props.onOpenPreset}
            />

            <SettingsSection
              title="Unified servers"
              subtitle="Deduplicated across batten and installed AI clients."
              action={
                <button
                  type="button"
                  disabled={importingMcp()}
                  onClick={() => void handleImportMcp()}
                  class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 text-fg px-3 text-[12px] font-medium whitespace-nowrap transition-colors"
                >
                  {importingMcp() ? "Importing..." : "Import external"}
                </button>
              }
            >
              <Show
                when={(report().unifiedServers ?? []).length > 0}
                fallback={
                  <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-muted">
                    No MCP servers detected yet.
                  </div>
                }
              >
                <div class="rounded-card border border-line bg-surface p-2 flex flex-col gap-0.5">
                  <For each={report().unifiedServers ?? []}>
                    {(entry) => {
                      const compactCommand = () =>
                        formatCompactMcpCommand(entry.commandPreview, {
                          command: entry.command,
                          args: entry.args,
                          url: entry.url,
                        });
                      const probeInfo = () => mcpProbeByServer()[entry.serverName] ?? null;
                      const isProbing = () => probingMcpServer() === entry.serverName;
                      const isDisabled = () => entry.enabled === false;
                      return (
                        <div
                          class={`group px-3 py-2.5 rounded-control hover:bg-surface-2/50 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 text-[13px] transition-colors ${
                            isDisabled() ? "opacity-65" : ""
                          }`}
                        >
                          <div class="flex items-center gap-2.5 min-w-0 flex-1">
                            <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                              {renderMcpServerIcon(entry.serverName)}
                            </div>
                            <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                              <span class="font-medium text-fg truncate">
                                {entry.serverName}
                              </span>
                              <div class="flex items-center gap-1.5 text-[11.5px] text-muted min-w-0">
                                <Show when={entry.sources.length > 0}>
                                  <span class="inline-flex items-center gap-1 shrink-0" title={entry.sources.join(", ")}>
                                    <For each={entry.sources.slice(0, 3)}>
                                      {(sourceLabel) => renderMcpClientLogo(sourceLabel, "w-3 h-3")}
                                    </For>
                                  </span>
                                </Show>
                                <span class="flex items-baseline gap-2 min-w-0 flex-1">
                                  <span class="shrink-0" title={entry.sources.join(", ")}>
                                    {entry.sources.join(", ")}
                                  </span>
                                  <Show when={compactCommand()}>
                                    <span
                                      class="font-mono text-[11px] text-subtle batten-truncate-baseline min-w-0"
                                      title={entry.commandPreview ?? compactCommand()}
                                    >
                                      {compactCommand()}
                                    </span>
                                  </Show>
                                </span>
                              </div>
                            </div>
                          </div>
                          <div class="flex items-center gap-2 shrink-0">
                            <div class="hidden group-hover:flex group-focus-within:flex items-center gap-0.5">
                              <Show when={entry.inCanonical}>
                                <button
                                  type="button"
                                  aria-label={`Reload ${entry.serverName}`}
                                  title="Reload & probe tools"
                                  disabled={isProbing()}
                                  onClick={() => void handleReloadMcp(entry.serverName, true)}
                                  class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors disabled:opacity-50"
                                >
                                  <RetryIcon class={`w-3.5 h-3.5 ${isProbing() ? "animate-spin" : ""}`} />
                                </button>
                              </Show>
                              <button
                                type="button"
                                aria-label={entry.inCanonical ? `Edit ${entry.serverName}` : `Import ${entry.serverName}`}
                                title={entry.inCanonical ? "Edit server" : "Copy to batten config"}
                                onClick={() => props.onEditServer(entry)}
                                class="w-7 h-7 rounded-pill text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors"
                              >
                                <EditIcon class="w-3.5 h-3.5" />
                              </button>
                              <Show when={entry.inCanonical}>
                                <button
                                  type="button"
                                  aria-label={`Delete ${entry.serverName}`}
                                  title="Remove from batten"
                                  onClick={() => handleDeleteMcp(entry.serverName)}
                                  class="w-7 h-7 rounded-pill text-muted hover:text-bad hover:bg-bad/10 flex items-center justify-center transition-colors"
                                >
                                  <TrashIcon class="w-3.5 h-3.5" />
                                </button>
                              </Show>
                            </div>
                            <span
                              class={`inline-flex items-center gap-1 text-[12px] font-medium shrink-0 ${
                                isDisabled()
                                  ? "text-subtle"
                                  : entry.hasConflict
                                    ? "text-warn"
                                    : probeInfo() && !probeInfo()!.ok
                                      ? "text-bad"
                                      : entry.scope === "shared" || (probeInfo() && probeInfo()!.ok)
                                        ? "text-ok"
                                        : "text-muted"
                              }`}
                              title={
                                probeInfo()
                                  ? probeInfo()!.ok
                                    ? `${probeInfo()!.toolCount} tools`
                                    : (probeInfo()!.error ?? "Probe failed")
                                  : undefined
                              }
                            >
                              <Show when={!isDisabled()} fallback={<span>Disabled</span>}>
                                <Show when={entry.hasConflict || (probeInfo() && !probeInfo()!.ok)}>
                                  <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0" />
                                </Show>
                                <Show when={!entry.hasConflict && !(probeInfo() && !probeInfo()!.ok) && (entry.scope === "shared" || (probeInfo() && probeInfo()!.ok))}>
                                  <CheckCircleIcon class="w-3.5 h-3.5 shrink-0" />
                                </Show>
                                <span>
                                  {entry.hasConflict
                                    ? `Conflict (${entry.changedKeys.join(", ")})`
                                    : probeInfo()
                                      ? probeInfo()!.ok
                                        ? `${probeInfo()!.toolCount} tools`
                                        : "Error"
                                      : entry.scope === "shared"
                                        ? "Shared"
                                        : entry.scope === "canonical_only"
                                          ? "batten only"
                                          : `${entry.sources[0] ?? "Harness"} only`}
                                </span>
                              </Show>
                            </span>
                            <Show when={entry.inCanonical}>
                              <SwitchPill
                                checked={!isDisabled()}
                                label={`Toggle ${entry.serverName}`}
                                onToggle={() => void handleToggleMcpEnabled(entry)}
                              />
                            </Show>
                          </div>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </SettingsSection>

            <SettingsSection
              title="Connected clients"
              subtitle="Sync canonical MCP servers to JSON and TOML clients (Antigravity, Codex, Claude Code)."
              action={
                <div class="flex items-center gap-1.5">
                  <Show
                    when={report().targets.some((target) =>
                      target.servers.some((entry) => entry.status === "extra_in_target"),
                    )}
                  >
                    <button
                      type="button"
                      disabled={importingMcp()}
                      onClick={() => void handleImportMcp()}
                      class="h-7 rounded-pill border border-line bg-surface hover:bg-surface-2 disabled:opacity-50 px-3 text-[12px] font-medium text-fg whitespace-nowrap transition-colors"
                    >
                      {importingMcp() ? "Importing..." : "Import extras"}
                    </button>
                  </Show>
                  <Show
                    when={
                      report().canonicalCount > 0 &&
                      report().targets.some((target) => !target.readOnly)
                    }
                  >
                    <button
                      type="button"
                      disabled={syncingMcp()}
                      onClick={() => void handleSyncMcp()}
                      class="h-7 rounded-pill bg-action text-action-fg disabled:opacity-50 px-3 text-[12px] font-medium whitespace-nowrap hover:opacity-90 transition-opacity"
                    >
                      {syncingMcp() ? "Syncing..." : "Sync all"}
                    </button>
                  </Show>
                </div>
              }
            >
              <Show
                when={report().targets.length > 0}
                fallback={
                  <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-muted">
                    No MCP client targets detected on this machine.
                  </div>
                }
              >
                <div class="rounded-card border border-line bg-surface p-2 flex flex-col gap-0.5">
                  <For each={report().targets}>
                    {(target) => {
                      const driftTooltip = () => {
                        const extraNames = target.servers
                          .filter((entry) => entry.status === "extra_in_target")
                          .map((entry) => entry.serverName);
                        const missingNames = target.servers
                          .filter((entry) => entry.status === "missing_in_target")
                          .map((entry) => entry.serverName);
                        const modifiedNames = target.servers
                          .filter((entry) => entry.status === "config_mismatch")
                          .map((entry) => entry.serverName);
                        const parts: string[] = [];
                        if (extraNames.length > 0) {
                          parts.push(`Extra: ${extraNames.join(", ")}`);
                        }
                        if (missingNames.length > 0) {
                          parts.push(`Missing: ${missingNames.join(", ")}`);
                        }
                        if (modifiedNames.length > 0) {
                          parts.push(`Modified: ${modifiedNames.join(", ")}`);
                        }
                        return parts.length > 0 ? parts.join(" | ") : target.filePath;
                      };
                      return (
                        <div
                          class="px-3 py-2.5 rounded-control flex items-center justify-between gap-3 text-[13px]"
                          title={driftTooltip()}
                        >
                          <div class="flex items-center gap-2.5 min-w-0">
                            <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                              {renderMcpClientLogo(target.label ?? target.id, "w-4 h-4")}
                            </div>
                            <span class="font-medium text-fg truncate">
                              {target.label ?? target.id}
                            </span>
                          </div>
                          <span
                            class={`inline-flex items-center gap-1 shrink-0 text-[12.5px] ${
                              target.inSync ? "text-ok" : "text-warn"
                            }`}
                          >
                            <Show
                              when={target.inSync}
                              fallback={<AlertTriangleIcon class="w-3.5 h-3.5 shrink-0" />}
                            >
                              <CheckCircleIcon class="w-3.5 h-3.5 shrink-0" />
                            </Show>
                            <span>{summarizeTargetDrift(target)}</span>
                          </span>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </SettingsSection>
          </div>
        )}
      </Show>

      <WebSearchSection
        pendingTarget={props.pendingWebSearchTarget}
        onClearPendingTarget={props.onClearPendingWebSearchTarget}
      />
    </>
  );
}

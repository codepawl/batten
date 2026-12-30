import { createMemo, createSignal, For, Show } from "solid-js";
import { resolveProjectDisplayDirectory } from "../../lib/types";
import { basenameOfPath, battenStore } from "../../state/store";
import { CopyIcon, RetryIcon, TrashIcon } from "../Icons";
import {
  formatGuardLatency,
  SettingsRow,
  SettingsSection,
} from "./SettingsPrimitives";

export function StorageTab() {
  const [compactingStorage, setCompactingStorage] = createSignal(false);
  const [compactFeedback, setCompactFeedback] = createSignal<string | null>(null);
  const [exportingData, setExportingData] = createSignal(false);

  const activeThreads = createMemo(() =>
    battenStore.state.threads.filter((thread) => !thread.archived),
  );
  const archivedThreads = createMemo(() =>
    battenStore.state.threads.filter((thread) => thread.archived),
  );

  const handleCompactStorage = async () => {
    setCompactingStorage(true);
    setCompactFeedback(null);
    try {
      const result = await battenStore.compactStorage();
      if (result) {
        const formatSize = (bytes: number) =>
          bytes >= 1024 * 1024
            ? `${(bytes / (1024 * 1024)).toFixed(2)} MB`
            : `${Math.max(1, Math.round(bytes / 1024))} KB`;
        setCompactFeedback(
          `${formatSize(result.databaseBytesBefore)} -> ${formatSize(result.databaseBytesAfter)}`,
        );
      }
    } finally {
      setCompactingStorage(false);
    }
  };

  const handleExportAllData = async () => {
    setExportingData(true);
    try {
      await battenStore.exportAllData();
    } finally {
      setExportingData(false);
    }
  };

  const copyDiagnosticsReport = async () => {
    const lines = [
      `batten version: ${battenStore.state.health?.version ?? "unknown"}`,
      `connection: ${battenStore.state.connectionState}`,
      `host: ${typeof window !== "undefined" ? window.location.origin : "127.0.0.1"}`,
      `guard: ${battenStore.state.health?.guardAvailable ? "Active" : "Unavailable"}`,
      `guard latency: ${formatGuardLatency(battenStore.state.metrics)}`,
      `sessions (active / hibernated): ${battenStore.state.metrics?.activeInstances ?? 0} / ${battenStore.state.metrics?.hibernatedSessions ?? 0}`,
      `shell: ${battenStore.state.settings.defaultShell}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      battenStore.showToast("Copied diagnostics");
    } catch {
      battenStore.showToast("Could not copy diagnostics");
    }
  };

  return (
    <>
      <div class="flex flex-col gap-1">
        <h1 class="text-[22px] font-medium tracking-tight text-fg">Data &amp; Storage</h1>
        <p class="text-[13px] text-muted">
          Manage archived threads, local SQLite storage, and daemon diagnostics.
        </p>
      </div>

      <SettingsSection title="Local storage">
        <SettingsRow title="Active threads" description="Stored locally in SQLite WAL with zstd compression.">
          <span class="font-mono text-[13px] text-fg">{activeThreads().length}</span>
        </SettingsRow>
        <SettingsRow
          title="Database maintenance"
          description={
            compactFeedback()
              ? `Compacted SQLite database (${compactFeedback()}).`
              : "Reclaim unused space in the local SQLite database or export all conversations."
          }
        >
          <button
            type="button"
            disabled={compactingStorage()}
            onClick={() => void handleCompactStorage()}
            class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 disabled:opacity-50 px-3 text-[12.5px] font-medium text-fg transition-colors shrink-0"
          >
            {compactingStorage() ? "Compacting..." : "Compact storage"}
          </button>
          <button
            type="button"
            disabled={exportingData()}
            onClick={() => void handleExportAllData()}
            class="h-8 rounded-pill bg-action text-action-fg hover:opacity-90 disabled:opacity-50 px-3 text-[12.5px] font-medium transition-opacity shrink-0"
          >
            {exportingData() ? "Exporting..." : "Export all threads (JSON)"}
          </button>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title="Archived threads"
        subtitle={
          archivedThreads().length > 0
            ? `${archivedThreads().length} hidden from sidebar until restored.`
            : "Hidden from sidebar until restored."
        }
      >
        <Show
          when={archivedThreads().length > 0}
          fallback={
            <div class="rounded-card border border-dashed border-line p-4 text-[13px] text-muted">
              No archived threads.
            </div>
          }
        >
          <For each={archivedThreads()}>
            {(thread) => (
              <SettingsRow
                title={thread.title}
                description={basenameOfPath(resolveProjectDisplayDirectory(thread.workingDirectory))}
              >
                <button
                  type="button"
                  onClick={() =>
                    void battenStore
                      .handleThreadPatch(thread.id, { archived: false })
                      .then(() => battenStore.showToast("Thread restored"))
                  }
                  class="h-7 rounded-pill bg-surface border border-line hover:bg-surface-2 px-3 text-[12px] font-medium text-fg transition-colors"
                >
                  Restore
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${thread.title}`}
                  onClick={() => battenStore.confirmDeleteThread(thread.id)}
                  class="w-7 h-7 rounded-control text-muted hover:text-bad hover:bg-bad/5 flex items-center justify-center transition-colors"
                >
                  <TrashIcon class="w-3.5 h-3.5" />
                </button>
              </SettingsRow>
            )}
          </For>
        </Show>
      </SettingsSection>

      <SettingsSection
        title="Daemon & Diagnostics"
        subtitle="Live status for the connected local daemon."
        action={
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void copyDiagnosticsReport()}
              class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3 text-[12.5px] font-medium flex items-center gap-1.5 transition-colors shrink-0"
            >
              <CopyIcon class="w-3.5 h-3.5" />
              <span>Copy diagnostics</span>
            </button>
            <button
              type="button"
              onClick={() => void battenStore.refreshConnectionStatus()}
              class="h-8 rounded-pill bg-surface border border-line hover:bg-surface-2 text-fg px-3 text-[12.5px] font-medium flex items-center gap-1.5 transition-colors shrink-0"
            >
              <RetryIcon class="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>
        }
      >
        <SettingsRow title="Connection status">
          <span
            class={`text-[13px] font-medium ${
              battenStore.state.connectionState === "connected" ? "text-ok" : "text-warn"
            }`}
          >
            {battenStore.state.connectionState === "connected" ? "Connected" : "Reconnecting"}
          </span>
        </SettingsRow>
        <SettingsRow title="Host">
          <span class="font-mono text-[12.5px] text-fg select-text">
            {typeof window !== "undefined" ? window.location.origin : "127.0.0.1"}
          </span>
        </SettingsRow>
        <SettingsRow title="Version">
          <span class="font-mono text-[12.5px] text-fg select-text">
            {battenStore.state.health?.version ?? "unknown"}
          </span>
        </SettingsRow>
        <SettingsRow title="Safety guard">
          <span class="font-mono text-[12.5px] text-fg">
            {battenStore.state.health?.guardAvailable ? "Active" : "Unavailable"}
          </span>
        </SettingsRow>
        <SettingsRow title="Guard latency (p50 / p95)">
          <span class="font-mono text-[12.5px] text-fg">
            {formatGuardLatency(battenStore.state.metrics)}
          </span>
        </SettingsRow>
        <SettingsRow title="Active / Hibernated sessions">
          <span class="font-mono text-[12.5px] text-fg">
            {battenStore.state.metrics?.activeInstances ?? 0} / {battenStore.state.metrics?.hibernatedSessions ?? 0}
          </span>
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

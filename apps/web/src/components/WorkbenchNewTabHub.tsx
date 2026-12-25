import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { fetchWorkspaceEntries } from "../lib/api";
import type { ArtifactView, SubagentRunRecord, WorkspaceEntry } from "../lib/types";
import { battenStore } from "../state/store";
import { FileTypeIcon } from "./FileTypeIcon";
import {
  ActivityIcon,
  ChecklistIcon,
  DiffIcon,
  FileIcon,
  FolderIcon,
  GaugeIcon,
  GlobeIcon,
  LayersIcon,
  PlugIcon,
  SearchIcon,
  ShieldCheckIcon,
  SparkleIcon,
  StopCircleIcon,
  SubagentIcon,
  TerminalIcon,
} from "./Icons";

function extractArtifactsFromNodes(): ArtifactView[] {
  const results: ArtifactView[] = [];
  for (const node of battenStore.state.nodes) {
    if (node.kind !== "assistant_message") {
      continue;
    }
    const text = String(node.payload["text"] ?? "");
    const hasTable = /\|[^\n]+\|\s*\n\s*\|[\s:|-]+\|/.test(text);
    const hasHeading = /^#{1,2}\s+.+/m.test(text);
    if (!hasTable && text.length < 700) {
      continue;
    }
    if (!hasTable && !hasHeading) {
      continue;
    }
    const headingMatch = /^#{1,3}\s+(.+)$/m.exec(text);
    const title = headingMatch?.[1]?.trim().slice(0, 64) || "Structured response";
    results.push({
      id: node.id,
      title,
      markdown: text,
    });
  }
  return results.reverse();
}

function formatSearchProviderBadge(provider: string): string {
  switch (provider) {
    case "tavily":
      return "Tavily";
    case "exa":
      return "Exa";
    case "exa_mcp":
      return "Exa MCP";
    case "perplexity":
      return "Perplexity";
    case "brave":
      return "Brave";
    case "brave_html":
      return "Brave (free)";
    case "searxng":
      return "SearXNG";
    case "duckduckgo":
      return "DuckDuckGo";
    case "bing_rss":
      return "Bing RSS";
    case "disabled":
      return "Off";
    default:
      return "Auto";
  }
}

export function WorkbenchNewTabHub(props: { subagents: SubagentRunRecord[] }) {
  const [query, setQuery] = createSignal("");
  const [workspaceFiles, setWorkspaceFiles] = createSignal<WorkspaceEntry[]>([]);
  const [filesLoading, setFilesLoading] = createSignal(false);

  createEffect(() => {
    const threadId = battenStore.state.activeThreadId;
    const currentQuery = query().trim();
    if (!threadId) {
      setWorkspaceFiles([]);
      return;
    }
    let cancelled = false;
    setFilesLoading(true);
    void fetchWorkspaceEntries(threadId, currentQuery)
      .then((response) => {
        if (!cancelled) {
          setWorkspaceFiles(response.entries.filter((entry) => entry.kind === "file").slice(0, 12));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWorkspaceFiles([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setFilesLoading(false);
        }
      });
    void battenStore.refreshBackgroundTasks();
    return () => {
      cancelled = true;
    };
  });

  const activeThread = createMemo(() => {
    const threadId = battenStore.state.activeThreadId;
    if (!threadId) {
      return null;
    }
    return battenStore.state.threads.find((thread) => thread.id === threadId) ?? null;
  });

  const isGeneralThread = createMemo(() => {
    const thread = activeThread();
    if (!thread) {
      return true;
    }
    const scratchDirectory = battenStore.state.health?.defaultScratchDirectory;
    if (!thread.workingDirectory) {
      return true;
    }
    if (!scratchDirectory) {
      return false;
    }
    return (
      thread.workingDirectory.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() ===
      scratchDirectory.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
    );
  });

  const normalizedQuery = () => query().trim().toLowerCase();
  const artifacts = createMemo(() => {
    const needle = normalizedQuery();
    const all = extractArtifactsFromNodes();
    if (!needle) {
      return all;
    }
    return all.filter(
      (artifact) =>
        artifact.title.toLowerCase().includes(needle) ||
        artifact.markdown.toLowerCase().includes(needle),
    );
  });

  const filteredSubagents = createMemo(() => {
    const needle = normalizedQuery();
    if (!needle) {
      return props.subagents;
    }
    return props.subagents.filter(
      (run) =>
        run.role.toLowerCase().includes(needle) ||
        run.status.toLowerCase().includes(needle) ||
        run.text.toLowerCase().includes(needle),
    );
  });

  const filteredBackgroundTasks = createMemo(() => {
    const needle = normalizedQuery();
    const tasks = battenStore.state.backgroundTasks;
    if (!needle) {
      return tasks;
    }
    return tasks.filter(
      (task) =>
        task.label.toLowerCase().includes(needle) ||
        task.status.toLowerCase().includes(needle),
    );
  });

  const enabledMcpCount = createMemo(() => {
    const servers = battenStore.state.mcpDrift?.unifiedServers ?? [];
    return servers.filter((entry) => entry.enabled !== false).length;
  });

  const quickActions = createMemo(() => [
    {
      id: "diff",
      label: "Review / Diff",
      badge: "",
      icon: () => <DiffIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.setState("inspectorTab", "diff");
      },
    },
    {
      id: "tasks",
      label: "Tasks & Truth Strip",
      badge:
        battenStore.state.threadTasks.length > 0
          ? String(battenStore.state.threadTasks.length)
          : "",
      icon: () => <ChecklistIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.setState("inspectorTab", "tasks");
        if (battenStore.state.activeThreadId) {
          void battenStore.refreshThreadTasks(battenStore.state.activeThreadId);
        }
      },
    },
    {
      id: "trace",
      label: "Trace & Latency",
      badge: "",
      icon: () => <ActivityIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.setState("inspectorTab", "trace");
        void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined);
      },
    },
    {
      id: "taste",
      label: "Taste",
      badge: "",
      icon: () => <SparkleIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.setState("inspectorTab", "taste");
      },
    },
    {
      id: "subagents",
      label: "Subagents",
      badge: props.subagents.length > 0 ? String(props.subagents.length) : "",
      icon: () => <SubagentIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.setState("inspectorTab", "subagents");
      },
    },
    {
      id: "background",
      label: "Background Tasks",
      badge:
        battenStore.state.backgroundTasks.length > 0
          ? String(battenStore.state.backgroundTasks.length)
          : "",
      icon: () => <LayersIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.setState("inspectorTab", "background");
        void battenStore.refreshBackgroundTasks();
      },
    },
    {
      id: "terminal",
      label: "Terminal",
      badge: "",
      icon: () => <TerminalIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.setState("terminalOpen", !battenStore.state.terminalOpen);
      },
    },
  ]);

  const workspaceShortcuts = createMemo(() => [
    {
      id: "mcp",
      label: "MCP & Tools",
      badge: enabledMcpCount() > 0 ? String(enabledMcpCount()) : "",
      icon: () => <PlugIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.openSettings("mcp");
      },
    },
    {
      id: "web-search",
      label: "Web Search",
      badge: formatSearchProviderBadge(battenStore.state.settings.webSearchProvider ?? "auto"),
      icon: () => <GlobeIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.openSettings("mcp");
      },
    },
    {
      id: "project",
      label: "Project & Context",
      badge: "",
      icon: () => <FolderIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        const thread = activeThread();
        if (thread?.workingDirectory && !isGeneralThread()) {
          battenStore.openProjectSettings(thread.workingDirectory);
        } else {
          battenStore.openSettings("project");
        }
      },
    },
    {
      id: "usage",
      label: "Usage & Limits",
      badge: "",
      icon: () => <GaugeIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.openSettings("usage");
      },
    },
    {
      id: "permissions",
      label: "Permissions & Guard",
      badge: "",
      icon: () => <ShieldCheckIcon class="w-4 h-4 text-muted shrink-0" />,
      onSelect: () => {
        battenStore.openSettings("permissions");
      },
    },
  ]);

  const filteredActions = createMemo(() => {
    const needle = normalizedQuery();
    if (!needle) {
      return quickActions();
    }
    return quickActions().filter((entry) => entry.label.toLowerCase().includes(needle));
  });

  const filteredShortcuts = createMemo(() => {
    const needle = normalizedQuery();
    if (!needle) {
      return workspaceShortcuts();
    }
    return workspaceShortcuts().filter(
      (entry) =>
        entry.label.toLowerCase().includes(needle) ||
        entry.badge.toLowerCase().includes(needle),
    );
  });

  return (
    <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-4 batten-scroll-contain min-h-0 batten-fade-in">
      <div class="relative flex items-center">
        <SearchIcon class="w-3.5 h-3.5 text-muted absolute left-3 pointer-events-none" />
        <input
          type="text"
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          placeholder="Search files, artifacts, or tabs..."
          class="w-full h-9 rounded-pill border border-line bg-surface-2/50 pl-8 pr-3 text-[12.5px] text-fg placeholder:text-subtle outline-none focus:border-fg/40"
        />
      </div>

      <Show when={filteredActions().length > 0}>
        <div class="flex flex-col gap-0.5">
          <For each={filteredActions()}>
            {(action) => (
              <button
                type="button"
                onClick={action.onSelect}
                class="w-full px-2.5 py-2 rounded-control hover:bg-surface-hover flex items-center gap-2.5 text-[13px] text-fg text-left transition-colors"
              >
                {action.icon()}
                <span class="flex items-baseline justify-between gap-2 min-w-0 flex-1">
                  <span class="batten-truncate-baseline min-w-0">{action.label}</span>
                  <Show when={action.badge}>
                    <span class="font-mono text-[11px] text-subtle shrink-0">{action.badge}</span>
                  </Show>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={filteredShortcuts().length > 0}>
        <div class="flex flex-col gap-0.5">
          <div class="px-2.5 pb-0.5 text-[11.5px] font-medium text-muted">
            Tools &amp; Workspace
          </div>
          <For each={filteredShortcuts()}>
            {(shortcut) => (
              <button
                type="button"
                onClick={shortcut.onSelect}
                class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-hover flex items-center gap-2.5 text-[12.5px] text-fg text-left transition-colors"
              >
                {shortcut.icon()}
                <span class="flex items-baseline justify-between gap-2 min-w-0 flex-1">
                  <span class="batten-truncate-baseline min-w-0">{shortcut.label}</span>
                  <Show when={shortcut.badge}>
                    <span class="font-mono text-[11px] text-subtle shrink-0">{shortcut.badge}</span>
                  </Show>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={artifacts().length > 0}>
        <div class="flex flex-col gap-1">
          <div class="px-2.5 flex items-baseline gap-2 text-[11.5px] font-medium text-muted">
            <span>Artifacts</span>
            <span class="font-mono text-[11px] text-subtle">{artifacts().length}</span>
          </div>
          <For each={artifacts().slice(0, 6)}>
            {(artifact) => (
              <button
                type="button"
                onClick={() => battenStore.openArtifactViewer(artifact)}
                class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-hover flex items-center gap-2 text-[12.5px] text-fg text-left transition-colors min-w-0"
              >
                <FileIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                <span class="truncate">{artifact.title}</span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={filteredSubagents().length > 0}>
        <div class="flex flex-col gap-1">
          <div class="px-2.5 flex items-baseline gap-2 text-[11.5px] font-medium text-muted">
            <span>Subagents</span>
            <span class="font-mono text-[11px] text-subtle">{filteredSubagents().length}</span>
          </div>
          <For each={filteredSubagents().slice(0, 6)}>
            {(run) => (
              <button
                type="button"
                onClick={() => battenStore.openSubagentInspector(run.subagentId)}
                class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-hover flex items-center gap-2 text-[12.5px] text-fg text-left transition-colors min-w-0"
              >
                <SubagentIcon class="w-3.5 h-3.5 text-info shrink-0" />
                <span class="flex items-baseline justify-between gap-2 min-w-0 flex-1">
                  <span class="batten-truncate-baseline min-w-0">{run.role}</span>
                  <span class="font-mono text-[11px] text-subtle shrink-0">{run.status}</span>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={filteredBackgroundTasks().length > 0}>
        <div class="flex flex-col gap-1">
          <div class="px-2.5 flex items-baseline gap-2 text-[11.5px] font-medium text-muted">
            <span>Background Tasks</span>
            <span class="font-mono text-[11px] text-subtle">
              {filteredBackgroundTasks().length}
            </span>
          </div>
          <For each={filteredBackgroundTasks()}>
            {(task) => (
              <div class="px-2.5 py-1.5 rounded-control hover:bg-surface-hover flex items-center justify-between gap-2 text-[12.5px] min-w-0">
                <span class="flex items-center gap-2 min-w-0">
                  <TerminalIcon class="w-3.5 h-3.5 text-info shrink-0" />
                  <span class="truncate text-fg">{task.label}</span>
                </span>
                <button
                  type="button"
                  aria-label={`Stop ${task.label}`}
                  onClick={() => void battenStore.stopBackgroundTask(task.id)}
                  class="text-muted hover:text-bad p-1 rounded-control shrink-0 transition-colors"
                >
                  <StopCircleIcon class="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>

      <div class="flex flex-col gap-1">
        <div class="px-2.5 flex items-center justify-between text-[11.5px] font-medium text-muted">
          <span>Open File</span>
          <Show when={filesLoading()}>
            <span class="text-[11px] text-subtle">Loading</span>
          </Show>
        </div>
        <Show
          when={workspaceFiles().length > 0}
          fallback={
            <div class="px-2.5 py-1.5 text-[12px] text-subtle">
              {filesLoading()
                ? "Scanning workspace..."
                : isGeneralThread() && !query().trim()
                  ? "General thread has no project folder attached."
                  : "No matching files"}
            </div>
          }
        >
          <For each={workspaceFiles()}>
            {(entry) => (
              <button
                type="button"
                onClick={() => {
                  const threadId = battenStore.state.activeThreadId;
                  if (threadId) {
                    void battenStore.openFileViewer(threadId, entry.path);
                  }
                }}
                class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-hover flex items-center gap-2 text-[12px] text-fg text-left transition-colors min-w-0"
              >
                <FileTypeIcon path={entry.path} class="w-3.5 h-3.5 shrink-0" />
                <span class="font-mono truncate">{entry.path}</span>
              </button>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}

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
  SearchIcon,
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

  const artifacts = createMemo(() => extractArtifactsFromNodes());
  const normalizedQuery = () => query().trim().toLowerCase();

  const quickActions = [
    {
      label: "Review / Diff",
      tab: "diff" as const,
      icon: () => <DiffIcon class="w-4 h-4 text-muted shrink-0" />,
    },
    {
      label: "Tasks & Truth Strip",
      tab: "tasks" as const,
      icon: () => <ChecklistIcon class="w-4 h-4 text-muted shrink-0" />,
    },
    {
      label: "Trace & Latency",
      tab: "trace" as const,
      icon: () => <ActivityIcon class="w-4 h-4 text-muted shrink-0" />,
    },
    {
      label: "Taste",
      tab: "taste" as const,
      icon: () => <SparkleIcon class="w-4 h-4 text-muted shrink-0" />,
    },
    {
      label: "Background Tasks",
      tab: "background" as const,
      icon: () => <TerminalIcon class="w-4 h-4 text-muted shrink-0" />,
    },
  ];

  const filteredActions = createMemo(() => {
    const needle = normalizedQuery();
    if (!needle) {
      return quickActions;
    }
    return quickActions.filter((entry) => entry.label.toLowerCase().includes(needle));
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
                onClick={() => {
                  battenStore.setState("inspectorTab", action.tab);
                  if (action.tab === "trace") {
                    void battenStore.refreshTraces(battenStore.state.activeThreadId ?? undefined);
                  } else if (action.tab === "tasks" && battenStore.state.activeThreadId) {
                    void battenStore.refreshThreadTasks(battenStore.state.activeThreadId);
                  } else if (action.tab === "background") {
                    void battenStore.refreshBackgroundTasks();
                  }
                }}
                class="w-full px-2.5 py-2 rounded-control hover:bg-surface-hover flex items-center gap-2.5 text-[13px] text-fg text-left transition-colors"
              >
                {action.icon()}
                <span>{action.label}</span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={artifacts().length > 0}>
        <div class="flex flex-col gap-1">
          <div class="px-2.5 flex items-center gap-2 text-[11.5px] font-medium text-muted">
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

      <Show when={props.subagents.length > 0}>
        <div class="flex flex-col gap-1">
          <div class="px-2.5 flex items-center gap-2 text-[11.5px] font-medium text-muted">
            <span>Subagents</span>
            <span class="font-mono text-[11px] text-subtle">{props.subagents.length}</span>
          </div>
          <For each={props.subagents.slice(0, 6)}>
            {(run) => (
              <button
                type="button"
                onClick={() => battenStore.openSubagentInspector(run.subagentId)}
                class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-hover flex items-center justify-between gap-2 text-[12.5px] text-fg text-left transition-colors min-w-0"
              >
                <span class="flex items-center gap-2 min-w-0">
                  <SubagentIcon class="w-3.5 h-3.5 text-info shrink-0" />
                  <span class="truncate">{run.role}</span>
                </span>
                <span class="font-mono text-[11px] text-subtle shrink-0">{run.status}</span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={battenStore.state.backgroundTasks.length > 0}>
        <div class="flex flex-col gap-1">
          <div class="px-2.5 flex items-center gap-2 text-[11.5px] font-medium text-muted">
            <span>Background Tasks</span>
            <span class="font-mono text-[11px] text-subtle">
              {battenStore.state.backgroundTasks.length}
            </span>
          </div>
          <For each={battenStore.state.backgroundTasks}>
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
              {filesLoading() ? "Scanning workspace..." : "No matching files"}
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

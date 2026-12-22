import { formatModelDisplayName, formatProviderDisplayName } from "@batten/protocol";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { searchNodes } from "../lib/api";
import { attachDialogBackdropDismiss, attachDismissHandlers } from "../lib/dismiss";
import { formatShortcut } from "../lib/platform";
import type { ExecutionMode, ReasoningEffort, SearchHit } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  BoltIcon,
  CheckIcon,
  ChecklistIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  EditIcon,
  EyeIcon,
  FileIcon,
  FolderIcon,
  ForkIcon,
  MoveFolderIcon,
  PinIcon,
  PlusIcon,
  RetryIcon,
  SearchIcon,
  SettingsIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TerminalIcon,
  TrashIcon,
} from "./Icons";

const EFFORT_STEPS: Array<{ value: ReasoningEffort; label: string; width: string }> = [
  { value: "low", label: "Low", width: "w-1/4" },
  { value: "medium", label: "Medium", width: "w-1/2" },
  { value: "high", label: "High", width: "w-3/4" },
  { value: "max", label: "Max", width: "w-full" },
];

const PERMISSION_OPTIONS: Array<{
  mode: ExecutionMode;
  label: string;
  danger?: boolean;
}> = [
  { mode: "plan", label: "Plan (read-only)" },
  { mode: "ask", label: "Ask for approval" },
  { mode: "auto", label: "Approve for me" },
  { mode: "accept-edits", label: "Full access", danger: true },
];

export function ModelEffortPopover(props: {
  anchorEl?: () => HTMLElement | undefined;
  placement?: "top" | "bottom";
}) {
  let popoverRef: HTMLDivElement | undefined;

  onMount(() => {
    const cleanup = attachDismissHandlers(
      () => [popoverRef, props.anchorEl?.()],
      () => battenStore.setState("modelPopoverOpen", false),
    );
    onCleanup(cleanup);
  });

  const profiles = createMemo(() => battenStore.state.providers?.profiles ?? []);
  const activeProfile = createMemo(
    () => profiles().find((entry) => entry.id === battenStore.state.selectedProfileId) ?? null,
  );
  const currentStep = createMemo(() => {
    const effort = battenStore.state.selectedEffort;
    return (
      EFFORT_STEPS.find((step) => step.value === effort) ??
      EFFORT_STEPS[1]
    );
  });

  const handleSelectProfile = (profileId: string, model: string) => {
    battenStore.setState("selectedProfileId", profileId);
    battenStore.setState("selectedModel", model);
  };

  return (
    <div
      ref={popoverRef}
      class={`absolute right-0 z-40 w-[360px] max-w-[calc(100vw-40px)] rounded-card bg-surface/95 backdrop-blur-[14px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-3 flex flex-col gap-2 overflow-y-auto ${
        props.placement === "bottom"
          ? "top-[calc(100%+8px)] max-h-[calc(50dvh-56px)]"
          : "bottom-[calc(100%+8px)] max-h-[calc(100dvh-160px)]"
      }`}
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 text-[13px] font-medium text-fg truncate">
          <span>{activeProfile() ? formatProviderDisplayName(activeProfile()!) : "AI"}</span>
          <span class="text-line">|</span>
          <span class="truncate">{formatModelDisplayName(battenStore.state.selectedModel)}</span>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <BoltIcon class="w-3.5 h-3.5 text-muted" />
          <span class="text-[12px] font-medium text-muted">{currentStep()!.label}</span>
          <button
            type="button"
            aria-label="Reset effort"
            title="Reset effort"
            onClick={() => battenStore.setState("selectedEffort", "medium")}
            class="w-5 h-5 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <RetryIcon class="w-3 h-3" />
          </button>
        </div>
      </div>

      <div class="flex flex-col gap-1.5">
        <div class="h-7 rounded-pill bg-surface-2 p-1 flex items-center relative">
          <div class={`h-full rounded-pill bg-action flex items-center justify-end pr-1 transition-all ${currentStep()!.width}`}>
            <span class="w-3.5 h-3.5 rounded-pill bg-surface" />
          </div>
          <div class="absolute inset-0 grid grid-cols-4">
            <For each={EFFORT_STEPS}>
              {(step) => (
                <button
                  type="button"
                  aria-label={`Set effort ${step.label}`}
                  onClick={() => battenStore.setState("selectedEffort", step.value)}
                  class="h-full w-full"
                />
              )}
            </For>
          </div>
        </div>
        <div class="grid grid-cols-4 text-[11px] text-subtle px-1">
          <For each={EFFORT_STEPS}>
            {(step, index) => (
              <span
                class={`${
                  step.value === currentStep()!.value ? "text-fg font-medium" : ""
                } ${index() === 1 || index() === 2 ? "text-center" : index() === 3 ? "text-right" : ""}`}
              >
                {step.label}
              </span>
            )}
          </For>
        </div>
      </div>

      <div class="flex flex-col gap-0.5 pt-1 max-h-[144px] overflow-y-auto">
        <For each={profiles()}>
          {(profile) => {
            const isSelected = () => profile.id === battenStore.state.selectedProfileId;
            return (
              <button
                type="button"
                onClick={() => handleSelectProfile(profile.id, profile.defaultModel)}
                class={`w-full px-2.5 py-1.5 rounded-control flex items-center justify-between text-[12.5px] transition-colors ${
                  isSelected()
                    ? "bg-surface-hover font-medium text-fg"
                    : "text-muted hover:text-fg hover:bg-surface-2"
                }`}
              >
                <span class="truncate">
                  {formatProviderDisplayName(profile)} | {formatModelDisplayName(profile.defaultModel)}
                </span>
                <Show when={isSelected()}>
                  <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                </Show>
              </button>
            );
          }}
        </For>
      </div>

      <div class="flex flex-col gap-0.5 pt-1 max-h-[144px] overflow-y-auto">
        <div class="px-2.5 py-0.5 text-[11px] font-medium text-subtle">Permissions</div>
        <For each={PERMISSION_OPTIONS}>
          {(option) => {
            const isSelected = () => battenStore.state.selectedMode === option.mode;
            return (
              <button
                type="button"
                onClick={() => {
                  battenStore.setState("selectedMode", option.mode);
                  battenStore.setState("modelPopoverOpen", false);
                }}
                class={`w-full px-2.5 py-1.5 rounded-control flex items-center justify-between text-[12.5px] transition-colors ${
                  isSelected()
                    ? "bg-surface-hover font-medium text-fg"
                    : option.danger
                      ? "text-warn hover:bg-surface-2"
                      : "text-fg hover:bg-surface-2"
                }`}
              >
                <span class="flex items-center gap-2">
                  <Show when={option.mode === "plan"}><EyeIcon class="w-3.5 h-3.5 text-muted" /></Show>
                  <Show when={option.mode === "ask"}><ShieldAlertIcon class="w-3.5 h-3.5 text-muted" /></Show>
                  <Show when={option.mode === "auto"}><ShieldCheckIcon class="w-3.5 h-3.5 text-fg" /></Show>
                  <Show when={option.mode === "accept-edits"}><AlertTriangleIcon class="w-3.5 h-3.5 text-warn" /></Show>
                  <span>{option.label}</span>
                </span>
                <Show when={isSelected()}>
                  <CheckIcon class="w-3.5 h-3.5 text-fg shrink-0" />
                </Show>
              </button>
            );
          }}
        </For>
      </div>
    </div>
  );
}

export function QuickAddMcpPopover(props: {
  anchorEl?: () => HTMLElement | undefined;
  placement?: "top" | "bottom";
}) {
  let popoverRef: HTMLDivElement | undefined;

  onMount(() => {
    const cleanup = attachDismissHandlers(
      () => [popoverRef, props.anchorEl?.()],
      () => battenStore.setState("quickAddOpen", false),
    );
    onCleanup(cleanup);
  });

  const mcpNames = createMemo(() => {
    const report = battenStore.state.mcpDrift;
    if (!report || report.targets.length === 0) {
      return ["workspace-fast", "chrome-devtools", "crucible"];
    }
    const collected = new Set<string>();
    for (const target of report.targets) {
      for (const name of [...target.missing, ...target.extra, ...target.mismatched]) {
        collected.add(name);
      }
    }
    return collected.size > 0 ? Array.from(collected).slice(0, 5) : ["workspace-fast", "chrome-devtools"];
  });

  const isEnabled = (name: string) =>
    !battenStore.state.settings.disabledMcpServers.includes(name);

  return (
    <div
      ref={popoverRef}
      class={`absolute left-0 z-40 w-[240px] rounded-card bg-surface/95 backdrop-blur-[14px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1.5 flex flex-col gap-0.5 overflow-y-auto ${
        props.placement === "bottom"
          ? "top-[calc(100%+8px)] max-h-[calc(50dvh-56px)]"
          : "bottom-[calc(100%+8px)] max-h-[calc(100dvh-160px)]"
      }`}
    >
      <div class="px-2.5 py-0.5 text-[11px] font-medium text-subtle">Add</div>
      <button
        type="button"
        onClick={() => {
          battenStore.setState("quickAddOpen", false);
          battenStore.setState("composerDraft", (previous) => `${previous}@`);
          queueMicrotask(() => {
            document.querySelector<HTMLTextAreaElement>("main textarea")?.focus();
          });
        }}
        class="w-full px-2.5 py-1 rounded-control hover:bg-surface-2 flex items-center gap-2.5 text-[12.5px] text-fg transition-colors"
      >
        <FileIcon class="w-3.5 h-3.5 text-muted" />
        <span>Files and folders</span>
      </button>
      <button
        type="button"
        disabled={!battenStore.state.activeThreadId || battenStore.state.nodes.length === 0}
        onClick={() => {
          battenStore.setState("quickAddOpen", false);
          const lastNode = battenStore.state.nodes[battenStore.state.nodes.length - 1];
          if (battenStore.state.activeThreadId && lastNode) {
            battenStore.setState("forkModal", {
              threadId: battenStore.state.activeThreadId,
              fromNodeId: lastNode.id,
              defaultLabel: `fork-${Date.now().toString(36).slice(-4)}`,
            });
          }
        }}
        class="w-full px-2.5 py-1 rounded-control hover:bg-surface-2 disabled:opacity-40 flex items-center gap-2.5 text-[12.5px] text-fg transition-colors"
      >
        <ForkIcon class="w-3.5 h-3.5 text-muted" />
        <span>Fork thread</span>
      </button>
      <button
        type="button"
        onClick={() => {
          battenStore.setState("selectedMode", "plan");
          battenStore.setState("quickAddOpen", false);
        }}
        class="w-full px-2.5 py-1 rounded-control hover:bg-surface-2 flex items-center gap-2.5 text-[12.5px] text-fg transition-colors"
      >
        <ChecklistIcon class="w-3.5 h-3.5 text-muted" />
        <span>Plan</span>
      </button>
      <button
        type="button"
        disabled={!battenStore.state.activeThreadId}
        onClick={() => {
          battenStore.setState("quickAddOpen", false);
          if (battenStore.state.activeThreadId) {
            battenStore.setState("inspectorOpen", true);
            battenStore.setState("inspectorTab", "checks");
            void battenStore.triggerCritic(battenStore.state.activeThreadId);
          }
        }}
        class="w-full px-2.5 py-1 rounded-control hover:bg-surface-2 disabled:opacity-40 flex items-center gap-2.5 text-[12.5px] text-fg transition-colors"
      >
        <CodeIcon class="w-3.5 h-3.5 text-muted" />
        <span>Code review</span>
      </button>

      <div class="px-2.5 pt-1.5 pb-0.5 text-[11px] font-medium text-subtle">MCP &amp; Tools</div>
      <For each={mcpNames()}>
        {(name) => (
          <div class="px-2.5 py-1 rounded-control flex items-center justify-between text-[12px]">
            <span class={`font-mono ${isEnabled(name) ? "text-fg" : "text-muted"}`}>{name}</span>
            <button
              type="button"
              role="switch"
              aria-checked={isEnabled(name)}
              aria-label={`Toggle ${name}`}
              onClick={() => void battenStore.toggleMcpServer(name)}
              class={`w-7 h-4 rounded-pill p-0.5 flex items-center transition-colors shrink-0 ${
                isEnabled(name) ? "bg-action justify-end" : "bg-line justify-start"
              }`}
            >
              <span class="w-3 h-3 rounded-pill bg-surface shadow-viewport" />
            </button>
          </div>
        )}
      </For>
    </div>
  );
}

const SEARCH_KIND_LABELS: Record<string, string> = {
  assistant_message: "Reply",
  user_message: "Message",
  handoff_checkpoint: "Handoff",
  file_diff: "Diff",
  tool_call: "Tool",
  tool_result: "Result",
  approval: "Approval",
  system_note: "Note",
};

export function CommandPalette() {
  let dialogRef: HTMLDialogElement | undefined;
  let searchInputRef: HTMLInputElement | undefined;
  const [query, setQuery] = createSignal("");
  const [searchHits, setSearchHits] = createSignal<SearchHit[]>([]);

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    if (battenStore.state.cmdkOpen) {
      setQuery("");
      setSearchHits([]);
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
      queueMicrotask(() => {
        searchInputRef?.focus();
      });
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  createEffect(() => {
    const trimmed = query().trim();
    if (trimmed.length < 2) {
      setSearchHits([]);
      return;
    }
    let cancelled = false;
    void searchNodes(trimmed)
      .then((response) => {
        if (!cancelled) {
          setSearchHits(response.hits.slice(0, 6));
        }
      })
      .catch(() => {});
    onCleanup(() => {
      cancelled = true;
    });
  });

  const matchingThreads = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return battenStore.state.threads
      .filter((entry) => !needle || entry.title.toLowerCase().includes(needle))
      .slice(0, 5);
  });

  const uniqueProjects = createMemo(() => {
    const map = new Map<string, number>();
    for (const thread of battenStore.state.threads) {
      map.set(thread.workingDirectory, (map.get(thread.workingDirectory) ?? 0) + 1);
    }
    const needle = query().trim().toLowerCase();
    return Array.from(map.entries()).filter(
      ([directory]) => !needle || directory.toLowerCase().includes(needle),
    );
  });

  const paletteCommands = createMemo(() => {
    const hasActiveThread = Boolean(battenStore.state.activeThreadId);
    const hasNodes = battenStore.state.nodes.length > 0;
    const allCommands = [
      {
        id: "new-thread",
        label: "New thread",
        hint: formatShortcut("N"),
        disabled: false,
        icon: () => <PlusIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => battenStore.openNewThread(),
      },
      {
        id: "choose-folder",
        label: "Choose project folder",
        hint: "",
        disabled: false,
        icon: () => <FolderIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => {
          void battenStore.pickWorkspaceFolder();
        },
      },
      {
        id: "fork-thread",
        label: "Fork thread",
        hint: formatShortcut("Shift+F"),
        disabled: !hasActiveThread || !hasNodes,
        icon: () => <ForkIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => {
          const lastNode = battenStore.state.nodes[battenStore.state.nodes.length - 1];
          if (battenStore.state.activeThreadId && lastNode) {
            battenStore.setState("forkModal", {
              threadId: battenStore.state.activeThreadId,
              fromNodeId: lastNode.id,
              defaultLabel: `fork-${Date.now().toString(36).slice(-4)}`,
            });
          }
        },
      },
      {
        id: "code-review",
        label: "Run code review",
        hint: "/review",
        disabled: !hasActiveThread,
        icon: () => <CheckIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => {
          if (battenStore.state.activeThreadId) {
            battenStore.setState("inspectorOpen", true);
            battenStore.setState("inspectorTab", "checks");
            void battenStore.triggerCritic(battenStore.state.activeThreadId);
          }
        },
      },
      {
        id: "settings",
        label: "Open Settings",
        hint: formatShortcut(","),
        disabled: false,
        icon: () => <SettingsIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => battenStore.openSettings(),
      },
    ];
    const needle = query().trim().toLowerCase();
    return allCommands.filter(
      (command) =>
        !needle ||
        command.label.toLowerCase().includes(needle) ||
        command.hint.toLowerCase().includes(needle),
    );
  });

  const closePalette = () => battenStore.setState("cmdkOpen", false);

  createEffect(() => {
    if (!dialogRef || !battenStore.state.cmdkOpen) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closePalette);
    onCleanup(cleanup);
  });

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-label="Command palette"
      onClose={() => closePalette()}
      class="m-auto mt-[104px] w-[560px] max-w-[calc(100vw-32px)] rounded-plate bg-glass-bg backdrop-blur-[14px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-0 text-fg overflow-hidden"
    >
      <div class="px-4 py-3 bg-surface/60 flex items-center justify-between gap-3">
        <div class="flex items-center gap-2.5 flex-1">
          <SearchIcon class="w-4 h-4 text-muted shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            role="searchbox"
            aria-label="Search threads, projects, or commands"
            autofocus
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            placeholder="Search threads, projects, or commands..."
            class="w-full bg-transparent text-[13.5px] text-fg placeholder:text-subtle focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => closePalette()}
          class="font-mono text-[11px] text-subtle rounded-control bg-surface-2 px-1.5 py-0.5"
        >
          Esc
        </button>
      </div>

      <div class="p-2 flex flex-col gap-3 max-h-[420px] overflow-y-auto">
        <Show when={matchingThreads().length > 0 || searchHits().length > 0}>
          <div class="flex flex-col gap-0.5">
            <div class="px-2.5 py-1 text-[11px] font-medium text-subtle">Threads &amp; Messages</div>
            <For each={matchingThreads()}>
              {(thread) => (
                <button
                  type="button"
                  onClick={() => {
                    closePalette();
                    void battenStore.openThread(thread.id);
                  }}
                  class="w-full px-2.5 py-2 rounded-control hover:bg-surface-hover flex items-center justify-between gap-2 text-[13px] text-fg transition-colors"
                >
                  <span class="truncate font-medium">{thread.title}</span>
                  <span class="font-mono text-[11.5px] text-muted shrink-0">
                    {basenameOfPath(thread.workingDirectory)}
                  </span>
                </button>
              )}
            </For>
            <For each={searchHits()}>
              {(hit) => (
                <button
                  type="button"
                  onClick={() => {
                    closePalette();
                    void battenStore.openThread(hit.threadId, { branchId: hit.branchId });
                  }}
                  class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-hover flex items-center justify-between gap-2 text-[12.5px] text-muted hover:text-fg transition-colors"
                >
                  <span class="truncate">{hit.snippet}</span>
                  <span class="font-mono text-[11px] text-subtle shrink-0">
                    {SEARCH_KIND_LABELS[hit.kind] ?? "Note"}
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>

        <Show when={uniqueProjects().length > 0}>
          <div class="flex flex-col gap-0.5">
            <div class="px-2.5 py-1 text-[11px] font-medium text-subtle">Projects</div>
            <For each={uniqueProjects()}>
              {([directory, count]) => (
                <button
                  type="button"
                  onClick={() => {
                    closePalette();
                    battenStore.openNewThread(directory);
                  }}
                  class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center justify-between text-[13px] text-fg transition-colors"
                >
                  <span class="flex items-center gap-2.5 truncate">
                    <FolderIcon class="w-3.5 h-3.5 text-muted" />
                    <span class="truncate">{basenameOfPath(directory)}</span>
                  </span>
                  <span class="text-[11.5px] text-muted shrink-0">
                    {count} {count === 1 ? "thread" : "threads"}
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>

        <Show when={paletteCommands().length > 0}>
          <div class="flex flex-col gap-0.5">
            <div class="px-2.5 py-1 text-[11px] font-medium text-subtle">Commands</div>
            <For each={paletteCommands()}>
              {(command) => (
                <button
                  type="button"
                  disabled={command.disabled}
                  onClick={() => {
                    closePalette();
                    command.run();
                  }}
                  class="w-full px-2.5 py-1.5 rounded-control hover:bg-surface-2 disabled:opacity-40 flex items-center justify-between text-[13px] text-fg transition-colors"
                >
                  <span class="flex items-center gap-2.5">
                    {command.icon()}
                    <span>{command.label}</span>
                  </span>
                  <Show when={command.hint}>
                    <span class="font-mono text-[11px] text-subtle">{command.hint}</span>
                  </Show>
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    </dialog>
  );
}

export function ForkModal() {
  let dialogRef: HTMLDialogElement | undefined;
  const [targetProfileId, setTargetProfileId] = createSignal("");
  const [note, setNote] = createSignal("");
  const [includeDiff, setIncludeDiff] = createSignal(true);

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const modal = battenStore.state.forkModal;
    if (modal) {
      setTargetProfileId(battenStore.state.selectedProfileId);
      setNote("");
      setIncludeDiff(true);
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  const closeModal = () => battenStore.setState("forkModal", null);

  createEffect(() => {
    if (!dialogRef || !battenStore.state.forkModal) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="fork-modal-title"
      onClose={() => closeModal()}
      class="m-auto w-[420px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <div class="p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h1 id="fork-modal-title" class="text-[15px] font-medium text-fg">Fork thread</h1>
          <button
            type="button"
            aria-label="Close modal"
            onClick={() => closeModal()}
            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>

        <div class="flex flex-col gap-1.5">
          <label class="text-[12px] font-medium text-muted">AI for new branch (optional switch)</label>
          <select
            value={targetProfileId()}
            onChange={(event) => setTargetProfileId(event.currentTarget.value)}
            class="h-9 rounded-control border border-line bg-surface px-3 text-[12.5px] text-fg focus:outline-none focus:border-fg"
          >
            <For each={battenStore.state.providers?.profiles ?? []}>
              {(profile) => (
                <option value={profile.id}>
                  {formatProviderDisplayName(profile)} ({formatModelDisplayName(profile.defaultModel)})
                </option>
              )}
            </For>
          </select>
        </div>

        <div class="flex flex-col gap-1.5">
          <span class="text-[12px] font-medium text-muted">Included from this thread</span>
          <label class="flex items-center gap-2 text-[12.5px] text-fg">
            <input type="checkbox" checked disabled class="rounded border-line text-action" />
            <span>Conversation history</span>
          </label>
          <label class="flex items-center gap-2 text-[12.5px] text-fg">
            <input
              type="checkbox"
              checked={includeDiff()}
              onChange={(event) => setIncludeDiff(event.currentTarget.checked)}
              class="rounded border-line text-action"
            />
            <span>Workspace file edits</span>
          </label>
        </div>

        <input
          type="text"
          value={note()}
          onInput={(event) => setNote(event.currentTarget.value)}
          placeholder="Optional note for the new branch..."
          class="h-9 rounded-control border border-line bg-surface px-3 text-[12.5px] text-fg placeholder:text-subtle focus:outline-none focus:border-fg focus-visible:ring-2 focus-visible:ring-fg"
        />

        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => closeModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-1.5 text-[12.5px] font-medium text-fg transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() =>
              void battenStore.handleForkConfirm({
                label: battenStore.state.forkModal?.defaultLabel ?? "fork",
                targetProfileId: targetProfileId() || undefined,
                goal: note().trim() || undefined,
                includeGitDiff: includeDiff(),
              })
            }
            class="rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
          >
            Fork &amp; continue
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function RenameThreadModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let inputRef: HTMLInputElement | undefined;
  const [titleDraft, setTitleDraft] = createSignal("");

  const closeModal = () => battenStore.setState("renameModal", null);

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const modal = battenStore.state.renameModal;
    if (modal) {
      setTitleDraft(modal.currentTitle);
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
      queueMicrotask(() => {
        inputRef?.focus();
        inputRef?.select();
      });
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  createEffect(() => {
    if (!dialogRef || !battenStore.state.renameModal) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    const modal = battenStore.state.renameModal;
    const trimmed = titleDraft().trim();
    if (!modal || !trimmed) {
      return;
    }
    closeModal();
    await battenStore.handleThreadPatch(modal.threadId, { title: trimmed });
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="rename-modal-title"
      onClose={() => closeModal()}
      class="m-auto w-[400px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <form onSubmit={(event) => void handleSubmit(event)} class="p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h1 id="rename-modal-title" class="text-[15px] font-medium text-fg">Rename thread</h1>
          <button
            type="button"
            aria-label="Close modal"
            onClick={() => closeModal()}
            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>
        <input
          ref={inputRef}
          type="text"
          value={titleDraft()}
          onInput={(event) => setTitleDraft(event.currentTarget.value)}
          placeholder="Thread title"
          class="h-9 rounded-control border border-line bg-surface px-3 text-[13px] text-fg focus:outline-none focus:border-fg"
        />
        <div class="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => closeModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-1.5 text-[12.5px] font-medium text-fg transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            class="rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
          >
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function MoveFolderModal() {
  let dialogRef: HTMLDialogElement | undefined;
  let inputRef: HTMLInputElement | undefined;
  const [directoryDraft, setDirectoryDraft] = createSignal("");

  const closeModal = () => battenStore.setState("moveFolderModal", null);

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    const modal = battenStore.state.moveFolderModal;
    if (modal) {
      setDirectoryDraft(modal.currentDirectory);
      if (!dialogRef.open) {
        dialogRef.showModal();
      }
      queueMicrotask(() => {
        inputRef?.focus();
        inputRef?.select();
      });
    } else if (dialogRef.open) {
      dialogRef.close();
    }
  });

  createEffect(() => {
    if (!dialogRef || !battenStore.state.moveFolderModal) {
      return;
    }
    const cleanup = attachDialogBackdropDismiss(dialogRef, closeModal);
    onCleanup(cleanup);
  });

  const handleSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    const modal = battenStore.state.moveFolderModal;
    const trimmed = directoryDraft().trim();
    if (!modal || !trimmed) {
      return;
    }
    closeModal();
    await battenStore.handleThreadPatch(modal.threadId, { workingDirectory: trimmed });
    battenStore.showToast(`Moved to ${basenameOfPath(trimmed)}`);
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="move-folder-modal-title"
      onClose={() => closeModal()}
      class="m-auto w-[420px] max-w-[calc(100vw-32px)] rounded-plate bg-surface border border-line shadow-glass p-0 text-fg overflow-hidden"
    >
      <form onSubmit={(event) => void handleSubmit(event)} class="p-4 flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h1 id="move-folder-modal-title" class="text-[15px] font-medium text-fg">Move to project folder</h1>
          <button
            type="button"
            aria-label="Close modal"
            onClick={() => closeModal()}
            class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
          >
            <CloseIcon class="w-3.5 h-3.5" />
          </button>
        </div>
        <input
          ref={inputRef}
          type="text"
          value={directoryDraft()}
          onInput={(event) => setDirectoryDraft(event.currentTarget.value)}
          placeholder="Path to project directory"
          class="h-9 rounded-control border border-line bg-surface px-3 font-mono text-[12.5px] text-fg focus:outline-none focus:border-fg"
        />
        <div class="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => closeModal()}
            class="rounded-pill bg-surface-2 hover:bg-surface-hover px-3.5 py-1.5 text-[12.5px] font-medium text-fg transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            class="rounded-pill bg-action text-action-fg px-4 py-1.5 text-[12.5px] font-medium hover:opacity-90 transition-opacity"
          >
            Move
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function ContextMenus() {
  const menu = () => battenStore.state.contextMenu;
  const closeMenu = () => battenStore.setState("contextMenu", null);

  createEffect(() => {
    const activeMenu = menu();
    if (!activeMenu) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      const lowered = event.key.toLowerCase();
      if (event.key === "Escape") {
        closeMenu();
        return;
      }
      if (activeMenu.kind === "thread" && activeMenu.threadId) {
        const thread = battenStore.state.threads.find(
          (entry) => entry.id === activeMenu.threadId,
        );
        if (lowered === "p") {
          event.preventDefault();
          closeMenu();
          void battenStore.handleThreadPatch(activeMenu.threadId, { pinned: !thread?.pinned });
        } else if (lowered === "r") {
          event.preventDefault();
          closeMenu();
          battenStore.setState("renameModal", {
            threadId: activeMenu.threadId,
            currentTitle: thread?.title ?? "",
          });
        } else if (lowered === "a") {
          event.preventDefault();
          closeMenu();
          void battenStore.handleThreadPatch(activeMenu.threadId, { archived: true });
        }
        return;
      }
      if (activeMenu.kind === "project") {
        if (lowered === "e") {
          event.preventDefault();
          closeMenu();
          battenStore.openSettings("general");
        } else if (lowered === "o" && activeMenu.projectDirectory) {
          event.preventDefault();
          closeMenu();
          void battenStore.triggerOpenFolderPath(activeMenu.projectDirectory);
        }
      }
    };
    const handleBlur = () => closeMenu();
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleBlur);
    onCleanup(() => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleBlur);
    });
  });

  return (
    <Show when={menu()}>
      {(current) => {
        const positionStyle = () => ({
          left: `${Math.min(current().x, window.innerWidth - 220)}px`,
          top: `${Math.min(current().y, window.innerHeight - 300)}px`,
        });

        return (
          <div class="fixed inset-0 z-50" onClick={() => closeMenu()} onContextMenu={(event) => { event.preventDefault(); closeMenu(); }}>
            <div
              style={positionStyle()}
              onClick={(event) => event.stopPropagation()}
              class="fixed w-[200px] rounded-card bg-glass-bg backdrop-blur-[14px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1.5 flex flex-col gap-0.5 text-[12.5px]"
            >
              <Show when={current().kind === "thread" && current().threadId}>
                {(() => {
                  const threadId = current().threadId!;
                  const thread = battenStore.state.threads.find((entry) => entry.id === threadId);
                  return (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          closeMenu();
                          void battenStore.handleThreadPatch(threadId, { pinned: !thread?.pinned });
                        }}
                        class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center justify-between text-left text-fg"
                      >
                        <span class="flex items-center gap-2.5">
                          <PinIcon class="w-4 h-4 text-muted" />
                          <span>{thread?.pinned ? "Unpin" : "Pin"}</span>
                        </span>
                        <span class="font-mono text-[11px] text-subtle">P</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          closeMenu();
                          battenStore.setState("renameModal", {
                            threadId,
                            currentTitle: thread?.title ?? "",
                          });
                        }}
                        class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center justify-between text-left text-fg"
                      >
                        <span class="flex items-center gap-2.5">
                          <EditIcon class="w-4 h-4 text-muted" />
                          <span>Rename</span>
                        </span>
                        <span class="font-mono text-[11px] text-subtle">R</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          closeMenu();
                          void navigator.clipboard?.writeText(thread?.title ?? "");
                          battenStore.showToast("Copied title");
                        }}
                        class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center gap-2.5 text-left text-fg"
                      >
                        <CopyIcon class="w-4 h-4 text-muted" />
                        <span>Copy</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          closeMenu();
                          void battenStore.openThread(threadId).then(() => {
                            const lastNode = battenStore.state.nodes[battenStore.state.nodes.length - 1];
                            if (lastNode) {
                              battenStore.setState("forkModal", {
                                threadId,
                                fromNodeId: lastNode.id,
                                defaultLabel: `fork-${Date.now().toString(36).slice(-4)}`,
                              });
                            }
                          });
                        }}
                        class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center gap-2.5 text-left text-fg"
                      >
                        <ForkIcon class="w-4 h-4 text-muted" />
                        <span>Fork</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          closeMenu();
                          void battenStore.triggerOpenExternal("folder", threadId);
                        }}
                        class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center gap-2.5 text-left text-fg"
                      >
                        <FolderIcon class="w-4 h-4 text-muted" />
                        <span>Open folder</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          closeMenu();
                          void battenStore.moveThreadToPickedFolder(threadId);
                        }}
                        class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center gap-2.5 text-left text-fg"
                      >
                        <MoveFolderIcon class="w-4 h-4 text-muted" />
                        <span>Move to project</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          closeMenu();
                          void battenStore.handleThreadPatch(threadId, { archived: true });
                        }}
                        class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center justify-between text-left text-fg"
                      >
                        <span class="flex items-center gap-2.5">
                          <ArchiveIcon class="w-4 h-4 text-muted" />
                          <span>Archive</span>
                        </span>
                        <span class="font-mono text-[11px] text-subtle">A</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          closeMenu();
                          void battenStore.handleThreadDelete(threadId);
                        }}
                        class="px-2.5 py-1.5 rounded-control hover:bg-bad/5 flex items-center gap-2.5 text-left text-bad font-medium"
                      >
                        <TrashIcon class="w-4 h-4" />
                        <span>Delete</span>
                      </button>
                    </>
                  );
                })()}
              </Show>

              <Show when={current().kind === "project"}>
                <button
                  type="button"
                  onClick={() => {
                    closeMenu();
                    battenStore.openNewThread(current().projectDirectory);
                  }}
                  class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center gap-2.5 text-left text-fg"
                >
                  <PlusIcon class="w-4 h-4 text-muted" />
                  <span>New thread here</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closeMenu();
                    battenStore.openSettings("general");
                  }}
                  class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center justify-between text-left text-fg"
                >
                  <span class="flex items-center gap-2.5">
                    <SettingsIcon class="w-4 h-4 text-muted" />
                    <span>Project settings</span>
                  </span>
                  <span class="font-mono text-[11px] text-subtle">E</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closeMenu();
                    if (current().projectDirectory) {
                      void battenStore.triggerOpenFolderPath(current().projectDirectory!);
                    }
                  }}
                  class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center justify-between text-left text-fg"
                >
                  <span class="flex items-center gap-2.5">
                    <FolderIcon class="w-4 h-4 text-muted" />
                    <span>Open in Explorer</span>
                  </span>
                  <span class="font-mono text-[11px] text-subtle">O</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closeMenu();
                    battenStore.setState("terminalOpen", true);
                  }}
                  class="px-2.5 py-1.5 rounded-control hover:bg-surface-2 flex items-center gap-2.5 text-left text-fg"
                >
                  <TerminalIcon class="w-4 h-4 text-muted" />
                  <span>Open terminal</span>
                </button>
              </Show>
            </div>
          </div>
        );
      }}
    </Show>
  );
}

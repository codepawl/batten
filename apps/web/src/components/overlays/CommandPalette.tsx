import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { searchNodes } from "../../lib/api";
import { attachDialogBackdropDismiss } from "../../lib/dismiss";
import { formatBindingForDisplay, resolveShortcut } from "../../lib/shortcuts";
import { resolveProjectDisplayDirectory, type SearchHit } from "../../lib/types";
import { basenameOfPath, battenStore } from "../../state/store";
import {
  CheckIcon,
  FolderIcon,
  ForkIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
} from "../Icons";
import { SEARCH_KIND_LABELS, SETTINGS_SEARCH_ITEMS } from "./command-palette-data";

export function CommandPalette() {
  let dialogRef: HTMLDialogElement | undefined;
  let searchInputRef: HTMLInputElement | undefined;
  let ignorePalettePointerHover = false;
  const [query, setQuery] = createSignal("");
  const [searchHits, setSearchHits] = createSignal<SearchHit[]>([]);
  const [activeIndex, setActiveIndex] = createSignal(0);

  createEffect(() => {
    if (!dialogRef) {
      return;
    }
    if (battenStore.state.cmdkOpen) {
      ignorePalettePointerHover = false;
      setQuery("");
      setSearchHits([]);
      setActiveIndex(0);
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
    void query();
    setActiveIndex(0);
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
      .sort((left, right) => {
        if (Boolean(left.archived) !== Boolean(right.archived)) {
          return left.archived ? 1 : -1;
        }
        return 0;
      })
      .slice(0, 5);
  });

  const uniqueProjects = createMemo(() => {
    const map = new Map<string, number>();
    for (const thread of battenStore.state.threads) {
      const displayDir = resolveProjectDisplayDirectory(thread.workingDirectory);
      map.set(displayDir, (map.get(displayDir) ?? 0) + 1);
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
        hint: formatBindingForDisplay(resolveShortcut("newThread", battenStore.state.settings.keybindings)),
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
          void battenStore.pickWorkspaceFolder().then((outcome) => {
            if (outcome === "remote_fallback") {
              battenStore.openManualFolderModal("new-thread");
            }
          });
        },
      },
      {
        id: "fork-thread",
        label: "Fork thread in current folder",
        hint: "",
        disabled: !hasActiveThread || !hasNodes,
        icon: () => <ForkIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => {
          if (battenStore.state.activeThreadId) {
            void battenStore.handleQuickFork({
              threadId: battenStore.state.activeThreadId,
              workspaceMode: "current",
            });
          }
        },
      },
      {
        id: "fork-thread-worktree",
        label: "Fork thread in new Git worktree",
        hint: "",
        disabled:
          !hasActiveThread ||
          !hasNodes ||
          Boolean(
            battenStore.state.threads.find(
              (entry) => entry.id === battenStore.state.activeThreadId,
            ) &&
              battenStore.isScratchDirectory(
                battenStore.state.threads.find(
                  (entry) => entry.id === battenStore.state.activeThreadId,
                )!.workingDirectory,
              ),
          ),
        icon: () => <ForkIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => {
          if (battenStore.state.activeThreadId) {
            void battenStore.handleQuickFork({
              threadId: battenStore.state.activeThreadId,
              workspaceMode: "auto-worktree",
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
            battenStore.openInspectorTab("diff");
            void battenStore.triggerCritic(battenStore.state.activeThreadId);
          }
        },
      },
      {
        id: "settings",
        label: "Open Settings",
        hint: "",
        disabled: false,
        icon: () => <SettingsIcon class="w-3.5 h-3.5 text-muted" />,
        run: () => battenStore.openSettings(),
      },
    ];
    const needle = query().trim().toLowerCase();
    const matchedCommands = allCommands.filter(
      (command) =>
        !needle ||
        command.label.toLowerCase().includes(needle) ||
        command.hint.toLowerCase().includes(needle),
    );
    if (!needle) {
      return matchedCommands;
    }
    const matchedSettings = SETTINGS_SEARCH_ITEMS.filter((item) => {
      const fullLabel = `settings: ${item.label}`.toLowerCase();
      return (
        fullLabel.includes(needle) ||
        item.keywords.toLowerCase().includes(needle)
      );
    }).map((item) => ({
      id: `settings-${item.id}`,
      label: `Settings: ${item.label}`,
      hint: "Settings",
      disabled: false,
      icon: () => <SettingsIcon class="w-3.5 h-3.5 text-muted" />,
      run: () => {
        if (item.scrollTarget) {
          battenStore.setState("settingsScrollTarget", item.scrollTarget);
        }
        battenStore.openSettings(item.tab);
      },
    }));
    return [...matchedCommands, ...matchedSettings];
  });

  const closePalette = () => battenStore.setState("cmdkOpen", false);

  const selectableItems = createMemo(() => {
    const items: Array<{ key: string; run: () => void }> = [];
    for (const thread of matchingThreads()) {
      items.push({
        key: `thread:${thread.id}`,
        run: () => {
          closePalette();
          void battenStore.openThread(thread.id);
        },
      });
    }
    for (const hit of searchHits()) {
      items.push({
        key: `hit:${hit.threadId}:${hit.nodeId}`,
        run: () => {
          closePalette();
          void battenStore.openThread(hit.threadId, { branchId: hit.branchId });
        },
      });
    }
    for (const [directory] of uniqueProjects()) {
      items.push({
        key: `project:${directory}`,
        run: () => {
          closePalette();
          battenStore.openNewThread(directory);
        },
      });
    }
    for (const command of paletteCommands()) {
      if (!command.disabled) {
        items.push({
          key: `cmd:${command.id}`,
          run: () => {
            closePalette();
            command.run();
          },
        });
      }
    }
    return items;
  });

  const indexByKey = createMemo(() => {
    const map = new Map<string, number>();
    selectableItems().forEach((item, index) => {
      map.set(item.key, index);
    });
    return map;
  });

  createEffect(() => {
    const count = selectableItems().length;
    if (count === 0) {
      setActiveIndex(0);
    } else if (activeIndex() >= count) {
      setActiveIndex(count - 1);
    }
  });

  const handleSearchKeyDown = (event: KeyboardEvent) => {
    const items = selectableItems();
    if (event.key === "ArrowDown" && items.length > 0) {
      event.preventDefault();
      ignorePalettePointerHover = true;
      const next = (activeIndex() + 1) % items.length;
      setActiveIndex(next);
      dialogRef?.querySelector(`[data-cmdk-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (event.key === "ArrowUp" && items.length > 0) {
      event.preventDefault();
      ignorePalettePointerHover = true;
      const next = (activeIndex() - 1 + items.length) % items.length;
      setActiveIndex(next);
      dialogRef?.querySelector(`[data-cmdk-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (event.key === "Enter" && items.length > 0) {
      event.preventDefault();
      const selected = items[activeIndex()] ?? items[0];
      selected?.run();
    }
  };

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
      class="m-auto w-[560px] max-w-[calc(100vw-32px)] max-h-[calc(100dvh-48px)] rounded-plate bg-glass-bg backdrop-blur-[14px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-0 text-fg overflow-hidden"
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
            onKeyDown={handleSearchKeyDown}
            placeholder="Search threads, projects, or commands..."
            class="w-full bg-transparent text-[13.5px] text-fg placeholder:text-subtle focus:outline-none focus-visible:outline-none"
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

      <div
        onPointerMove={() => {
          ignorePalettePointerHover = false;
        }}
        class="p-2 flex flex-col gap-3 h-[420px] max-h-[calc(100dvh-140px)] overflow-y-auto"
      >
        <Show when={query().trim().length > 0 && selectableItems().length === 0}>
          <div class="flex-1 flex items-center justify-center px-3 py-6 text-center text-[12.5px] text-subtle">
            No matching threads, projects, or commands
          </div>
        </Show>

        <Show when={matchingThreads().length > 0 || searchHits().length > 0}>
          <div class="flex flex-col gap-0.5">
            <div class="px-2.5 py-1 text-[11px] font-medium text-subtle">Threads &amp; Messages</div>
            <For each={matchingThreads()}>
              {(thread) => {
                const itemIndex = () => indexByKey().get(`thread:${thread.id}`) ?? -1;
                return (
                  <button
                    type="button"
                    data-cmdk-index={itemIndex()}
                    onMouseEnter={() => {
                      if (!ignorePalettePointerHover && itemIndex() >= 0) {
                        setActiveIndex(itemIndex());
                      }
                    }}
                    onClick={() => {
                      closePalette();
                      void battenStore.openThread(thread.id);
                    }}
                    class={`w-full px-2.5 py-2 rounded-control flex items-baseline justify-between gap-2 text-[13px] text-fg ${
                      thread.archived ? "opacity-65 " : ""
                    }${
                      activeIndex() === itemIndex() ? "bg-surface-hover" : "hover:bg-surface-hover"
                    }`}
                  >
                    <span class="flex items-center gap-2 min-w-0">
                      <span class="batten-truncate-baseline font-medium min-w-0">{thread.title}</span>
                      <Show when={thread.archived}>
                        <span class="rounded-control bg-surface-2 border border-line px-1.5 py-0.5 text-[10.5px] font-medium text-muted shrink-0">
                          Archived
                        </span>
                      </Show>
                    </span>
                    <span class="font-mono text-[11.5px] text-muted shrink-0">
                      {basenameOfPath(resolveProjectDisplayDirectory(thread.workingDirectory))}
                    </span>
                  </button>
                );
              }}
            </For>
            <For each={searchHits()}>
              {(hit) => {
                const itemIndex = () => indexByKey().get(`hit:${hit.threadId}:${hit.nodeId}`) ?? -1;
                return (
                  <button
                    type="button"
                    data-cmdk-index={itemIndex()}
                    onMouseEnter={() => {
                      if (!ignorePalettePointerHover && itemIndex() >= 0) {
                        setActiveIndex(itemIndex());
                      }
                    }}
                    onClick={() => {
                      closePalette();
                      void battenStore.openThread(hit.threadId, { branchId: hit.branchId });
                    }}
                    class={`w-full px-2.5 py-1.5 rounded-control flex items-baseline justify-between gap-2 text-[12.5px] ${
                      activeIndex() === itemIndex()
                        ? "bg-surface-hover text-fg"
                        : "text-muted hover:bg-surface-hover hover:text-fg"
                    }`}
                  >
                    <span class="batten-truncate-baseline min-w-0">{hit.snippet}</span>
                    <span class="font-mono text-[11px] text-subtle shrink-0">
                      {SEARCH_KIND_LABELS[hit.kind] ?? "Note"}
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
        </Show>

        <Show when={uniqueProjects().length > 0}>
          <div class="flex flex-col gap-0.5">
            <div class="px-2.5 py-1 text-[11px] font-medium text-subtle">Projects</div>
            <For each={uniqueProjects()}>
              {([directory, count]) => {
                const itemIndex = () => indexByKey().get(`project:${directory}`) ?? -1;
                return (
                  <button
                    type="button"
                    data-cmdk-index={itemIndex()}
                    onMouseEnter={() => {
                      if (!ignorePalettePointerHover && itemIndex() >= 0) {
                        setActiveIndex(itemIndex());
                      }
                    }}
                    onClick={() => {
                      closePalette();
                      battenStore.openNewThread(directory);
                    }}
                    class={`w-full px-2.5 py-1.5 rounded-control flex items-center justify-between text-[13px] text-fg ${
                      activeIndex() === itemIndex() ? "bg-surface-hover" : "hover:bg-surface-2"
                    }`}
                  >
                    <span class="flex items-center gap-2.5 min-w-0 flex-1">
                      <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                      <span class="flex items-baseline justify-between gap-2 min-w-0 flex-1">
                        <span class="batten-truncate-baseline min-w-0">{basenameOfPath(directory)}</span>
                        <span class="text-[11.5px] text-muted shrink-0">
                          {count} {count === 1 ? "thread" : "threads"}
                        </span>
                      </span>
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
        </Show>

        <Show when={paletteCommands().length > 0}>
          <div class="flex flex-col gap-0.5">
            <div class="px-2.5 py-1 text-[11px] font-medium text-subtle">Commands</div>
            <For each={paletteCommands()}>
              {(command) => {
                const itemIndex = () =>
                  command.disabled ? -1 : (indexByKey().get(`cmd:${command.id}`) ?? -1);
                return (
                  <button
                    type="button"
                    disabled={command.disabled}
                    data-cmdk-index={itemIndex() >= 0 ? itemIndex() : undefined}
                    onMouseEnter={() => {
                      if (!ignorePalettePointerHover && itemIndex() >= 0) {
                        setActiveIndex(itemIndex());
                      }
                    }}
                    onClick={() => {
                      closePalette();
                      command.run();
                    }}
                    class={`w-full px-2.5 py-1.5 rounded-control disabled:opacity-40 flex items-center justify-between text-[13px] text-fg ${
                      itemIndex() >= 0 && activeIndex() === itemIndex()
                        ? "bg-surface-hover"
                        : "hover:bg-surface-2"
                    }`}
                  >
                    <span class="flex items-center gap-2.5 min-w-0 flex-1">
                      {command.icon()}
                      <span class="flex items-baseline justify-between gap-2 min-w-0 flex-1">
                        <span class="batten-truncate-baseline min-w-0">{command.label}</span>
                        <Show when={command.hint}>
                          <span class="font-mono text-[11px] text-subtle shrink-0">{command.hint}</span>
                        </Show>
                      </span>
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
    </dialog>
  );
}

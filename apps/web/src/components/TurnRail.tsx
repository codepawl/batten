import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  computeTickWidthClass,
  findNextBookmarkedTurnIndex,
} from "../lib/turn-rail";
import { BookmarkIcon, CheckIcon, CopyIcon } from "./Icons";

export interface TurnRailEntry {
  turnNumber: number;
  timelineIndex: number;
  nodeId: string;
  preview: string;
  assistantPreview: string;
  hasDiff: boolean;
  diffCount: number;
  toolCount: number;
  hasError: boolean;
}

export function TurnRail(props: {
  entries: () => TurnRailEntry[];
  activeTurnIndex: () => number;
  bookmarkedNodeIds: () => string[];
  onJumpToTurn: (timelineIndex: number, nodeId: string) => void;
  onToggleBookmark: (nodeId: string) => void;
  onCopyPrompt: (text: string) => void;
  onOpenDiff: (timelineIndex: number, nodeId: string) => void;
}) {
  let railReference: HTMLDivElement | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  const [hoveredIndex, setHoveredIndex] = createSignal<number | null>(null);
  const [cardTop, setCardTop] = createSignal(0);
  const [copiedNodeId, setCopiedNodeId] = createSignal<string | null>(null);

  const clearCloseTimer = () => {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  };

  const scheduleClose = () => {
    clearCloseTimer();
    closeTimer = setTimeout(() => {
      setHoveredIndex(null);
    }, 140);
  };

  onCleanup(() => {
    clearCloseTimer();
    if (copiedTimer) {
      clearTimeout(copiedTimer);
    }
  });

  const bookmarkedSet = createMemo(() => new Set(props.bookmarkedNodeIds()));

  const bookmarkedCount = createMemo(() => {
    const saved = bookmarkedSet();
    let count = 0;
    for (const entry of props.entries()) {
      if (saved.has(entry.nodeId)) {
        count += 1;
      }
    }
    return count;
  });

  const hoveredEntry = createMemo(() => {
    const currentIndex = hoveredIndex();
    if (currentIndex === null) {
      return null;
    }
    return props.entries()[currentIndex] ?? null;
  });

  const isDense = createMemo(() => props.entries().length > 24);

  const updateCardPosition = (buttonElement: HTMLButtonElement) => {
    if (!railReference) {
      return;
    }
    const rawTop = railReference.offsetTop + buttonElement.offsetTop - railReference.scrollTop;
    const containerHeight = railReference.parentElement?.clientHeight ?? 480;
    const maxTop = Math.max(0, containerHeight - 156);
    setCardTop(Math.max(0, Math.min(rawTop, maxTop)));
  };

  const handleTickEnter = (turnIndex: number, buttonElement: HTMLButtonElement) => {
    clearCloseTimer();
    setHoveredIndex(turnIndex);
    updateCardPosition(buttonElement);
  };

  const handleCopy = (nodeId: string, text: string) => {
    props.onCopyPrompt(text);
    setCopiedNodeId(nodeId);
    if (copiedTimer) {
      clearTimeout(copiedTimer);
    }
    copiedTimer = setTimeout(() => {
      setCopiedNodeId(null);
    }, 1200);
  };

  const jumpToNextBookmark = () => {
    const allEntries = props.entries();
    const currentHovered = hoveredIndex() ?? props.activeTurnIndex();
    const nextIndex = findNextBookmarkedTurnIndex(
      allEntries,
      bookmarkedSet(),
      currentHovered,
    );
    if (nextIndex < 0) {
      return;
    }
    const nextEntry = allEntries[nextIndex];
    if (!nextEntry) {
      return;
    }
    props.onJumpToTurn(nextEntry.timelineIndex, nextEntry.nodeId);
    setHoveredIndex(nextIndex);
    const tickButton = railReference?.querySelector<HTMLButtonElement>(
      `button[data-turn-index="${nextIndex}"]`,
    );
    if (tickButton) {
      updateCardPosition(tickButton);
    }
  };

  const tickColorClass = (
    entry: TurnRailEntry,
    distance: number | null,
    isActive: boolean,
    isBookmarked: boolean,
  ): string => {
    if (entry.hasError) {
      return distance === 0 || isActive ? "bg-bad" : "bg-bad/65";
    }
    if (entry.hasDiff) {
      return distance === 0 || isActive ? "bg-info" : "bg-info/60";
    }
    if (isBookmarked) {
      return distance === 0 || isActive ? "bg-fg" : "bg-fg/85";
    }
    if (distance === 0) {
      return "bg-fg";
    }
    if (distance === 1) {
      return "bg-fg/55";
    }
    if (distance === 2) {
      return "bg-fg/35";
    }
    if (isActive) {
      return "bg-fg/80";
    }
    return "bg-fg/20";
  };

  const showMetadataRow = (entry: TurnRailEntry): boolean => {
    return (
      entry.assistantPreview.length > 0 ||
      entry.hasDiff ||
      entry.toolCount > 0 ||
      entry.hasError ||
      bookmarkedCount() > 0
    );
  };

  return (
    <Show when={props.entries().length >= 3}>
      <div
        class="hidden sm:flex absolute left-1.5 top-5 bottom-5 z-20 items-center pointer-events-none"
        onMouseLeave={scheduleClose}
      >
        <div
          ref={railReference}
          role="navigation"
          aria-label="Conversation turns"
          onMouseEnter={clearCloseTimer}
          class="pointer-events-auto relative flex flex-col items-start max-h-full overflow-y-auto py-1 px-1"
        >
          <For each={props.entries()}>
            {(entry, turnIndex) => {
              const isActive = () => props.activeTurnIndex() === turnIndex();
              const isBookmarked = () => bookmarkedSet().has(entry.nodeId);
              const distance = () => {
                const currentHovered = hoveredIndex();
                return currentHovered === null ? null : Math.abs(currentHovered - turnIndex());
              };
              const widthClass = () =>
                computeTickWidthClass(distance(), isActive(), isBookmarked());
              const heightClass = () =>
                distance() === 0 || isBookmarked() ? "h-[2.5px]" : "h-[2px]";

              return (
                <button
                  type="button"
                  data-turn-index={turnIndex()}
                  data-bookmarked={isBookmarked() ? "true" : "false"}
                  aria-label={`Jump to turn ${entry.turnNumber}`}
                  onMouseEnter={(event) => handleTickEnter(turnIndex(), event.currentTarget)}
                  onFocus={(event) => handleTickEnter(turnIndex(), event.currentTarget)}
                  onClick={() => props.onJumpToTurn(entry.timelineIndex, entry.nodeId)}
                  class={`flex items-center gap-1 pr-2 focus:outline-none ${
                    isDense() ? "py-[2px]" : "py-[3px]"
                  }`}
                >
                  <span
                    class={`rounded-pill transition-[width,height,background-color] duration-150 ${widthClass()} ${heightClass()} ${tickColorClass(
                      entry,
                      distance(),
                      isActive(),
                      isBookmarked(),
                    )}`}
                  />
                  <Show when={isBookmarked()}>
                    <span
                      aria-hidden="true"
                      class="w-1 h-1 rounded-full bg-warn shrink-0"
                    />
                  </Show>
                </button>
              );
            }}
          </For>
        </div>

        <Show when={hoveredEntry()}>
          {(entry) => {
            const isBookmarked = () => bookmarkedSet().has(entry().nodeId);
            const isCopied = () => copiedNodeId() === entry().nodeId;

            return (
              <div
                class="absolute left-full pl-3 z-30 pointer-events-auto transition-[top] duration-100"
                style={{ top: `${cardTop()}px` }}
                onMouseEnter={clearCloseTimer}
                onMouseLeave={scheduleClose}
              >
                <div
                  role="region"
                  aria-label={`Turn ${entry().turnNumber} preview`}
                  onClick={() => props.onJumpToTurn(entry().timelineIndex, entry().nodeId)}
                  class="w-[336px] max-w-[min(336px,calc(100vw-110px))] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass px-3.5 py-2.5 text-left cursor-pointer"
                >
                  <div class="flex items-start justify-between gap-2.5">
                    <span class="text-[13px] font-medium text-fg truncate flex-1 min-w-0 leading-snug">
                      {entry().preview || `Turn ${entry().turnNumber}`}
                    </span>
                    <button
                      type="button"
                      aria-label={isBookmarked() ? "Remove bookmark" : "Bookmark turn"}
                      aria-pressed={isBookmarked()}
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onToggleBookmark(entry().nodeId);
                      }}
                      class={`w-6 h-6 -mr-1 -mt-0.5 rounded-control flex items-center justify-center shrink-0 transition-colors ${
                        isBookmarked()
                          ? "text-fg hover:bg-surface-2"
                          : "text-subtle hover:text-fg hover:bg-surface-2"
                      }`}
                    >
                      <BookmarkIcon filled={isBookmarked()} class="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <Show when={entry().assistantPreview.length > 0}>
                    <p class="mt-1 text-[12.5px] leading-[1.45] text-muted line-clamp-3 break-words">
                      {entry().assistantPreview}
                    </p>
                  </Show>

                  <Show when={showMetadataRow(entry())}>
                    <div class="mt-2 flex items-center justify-between gap-2 text-[11px]">
                      <div class="flex items-center gap-2 min-w-0 font-mono">
                        <span class="text-subtle tabular-nums">#{entry().turnNumber}</span>
                        <Show when={entry().diffCount > 0}>
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              props.onOpenDiff(entry().timelineIndex, entry().nodeId);
                            }}
                            class="text-info hover:underline tabular-nums"
                          >
                            {entry().diffCount} {entry().diffCount === 1 ? "file" : "files"}
                          </button>
                        </Show>
                        <Show when={entry().toolCount > 0}>
                          <span class="text-muted tabular-nums">
                            {entry().toolCount} {entry().toolCount === 1 ? "tool" : "tools"}
                          </span>
                        </Show>
                        <Show when={entry().hasError}>
                          <span class="text-bad">Error</span>
                        </Show>
                      </div>

                      <div class="flex items-center gap-1 shrink-0">
                        <Show when={bookmarkedCount() > 0}>
                          <button
                            type="button"
                            aria-label="Jump to next bookmarked turn"
                            onClick={(event) => {
                              event.stopPropagation();
                              jumpToNextBookmark();
                            }}
                            class="px-1.5 py-0.5 rounded-control text-muted hover:text-fg hover:bg-surface-2 flex items-center gap-1 transition-colors"
                          >
                            <BookmarkIcon filled={true} class="w-3 h-3" />
                            <span class="tabular-nums">Saved ({bookmarkedCount()})</span>
                          </button>
                        </Show>
                        <button
                          type="button"
                          aria-label="Copy turn prompt"
                          onClick={(event) => {
                            event.stopPropagation();
                            handleCopy(entry().nodeId, entry().preview);
                          }}
                          class="w-6 h-6 rounded-control text-subtle hover:text-fg hover:bg-surface-2 flex items-center justify-center transition-colors"
                        >
                          <Show when={isCopied()} fallback={<CopyIcon class="w-3.5 h-3.5" />}>
                            <CheckIcon class="w-3.5 h-3.5 text-ok" />
                          </Show>
                        </button>
                      </div>
                    </div>
                  </Show>
                </div>
              </div>
            );
          }}
        </Show>
      </div>
    </Show>
  );
}

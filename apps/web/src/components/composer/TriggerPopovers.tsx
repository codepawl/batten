import { createMemo, For, type JSX, Show } from "solid-js";
import { buildHighlightParts } from "../../lib/prompt-tokens";
import { FileTypeIcon } from "../FileTypeIcon";
import {
  ActivityIcon,
  ChatIcon,
  CheckCircleIcon,
  ChecklistIcon,
  ClockIcon,
  CompactIcon,
  DiffIcon,
  FileIcon,
  FolderIcon,
  ForkIcon,
  GlobeIcon,
  LayersIcon,
  PlugIcon,
  PlusIcon,
  RetryIcon,
  SearchIcon,
  SettingsIcon,
  SlashSquareIcon,
  TerminalIcon,
  TrashIcon,
  UndoIcon,
} from "../Icons";
import type {
  ActiveTrigger,
  MentionGroup,
  MentionMenuItem,
  SlashMenuItem,
} from "./composer-actions";

function renderSlashItemIcon(item: SlashMenuItem): JSX.Element {
  const iconClass = "w-3.5 h-3.5 text-muted shrink-0";
  const key = (item.icon ?? item.name).trim().toLowerCase().replaceAll("_", "-");
  switch (key) {
    case "research":
    case "search":
      return <SearchIcon class={iconClass} />;
    case "code":
    case "terminal":
    case "bash":
      return <TerminalIcon class={iconClass} />;
    case "goal":
    case "activity":
    case "chart":
      return <ActivityIcon class={iconClass} />;
    case "loop":
    case "schedule":
      return <ClockIcon class={iconClass} />;
    case "undo":
      return <UndoIcon class={iconClass} />;
    case "redo":
    case "retry":
      return <RetryIcon class={iconClass} />;
    case "compact":
      return <CompactIcon class={iconClass} />;
    case "tasks":
    case "checklist":
      return <ChecklistIcon class={iconClass} />;
    case "checks":
    case "check":
      return <CheckCircleIcon class={iconClass} />;
    case "review":
    case "diff":
      return <DiffIcon class={iconClass} />;
    case "fork":
    case "branch":
      return <ForkIcon class={iconClass} />;
    case "new":
    case "plus":
      return <PlusIcon class={iconClass} />;
    case "settings":
    case "config":
      return <SettingsIcon class={iconClass} />;
    case "connect":
    case "plug":
    case "mcp":
      return <PlugIcon class={iconClass} />;
    case "clear":
    case "trash":
      return <TrashIcon class={iconClass} />;
    case "globe":
    case "web":
      return <GlobeIcon class={iconClass} />;
    case "file":
    case "doc":
    case "docs":
      return <FileIcon class={iconClass} />;
    case "folder":
    case "project":
      return <FolderIcon class={iconClass} />;
    case "layers":
    case "widget":
      return <LayersIcon class={iconClass} />;
    default:
      return <SlashSquareIcon class={iconClass} />;
  }
}

function HighlightedText(props: { text: string; query: string }) {
  const parts = createMemo(() => buildHighlightParts(props.text, props.query));
  return (
    <For each={parts()}>
      {(part) =>
        part.matched ? <span class="batten-match">{part.text}</span> : <span>{part.text}</span>
      }
    </For>
  );
}

export function TriggerPopovers(props: {
  activeTrigger: () => ActiveTrigger | null;
  activeIndex: () => number;
  slashItems: () => SlashMenuItem[];
  mentionItems: () => MentionMenuItem[];
  mentionGroups: () => MentionGroup[];
  workspaceLoading: () => boolean;
  popoverPlacementClass: () => string;
  onMenuRef: (el: HTMLDivElement | undefined) => void;
  onPointerMove: () => void;
  onHoverIndex: (index: number) => void;
  onSelectSlashItem: (item: SlashMenuItem) => void;
  onSelectMentionItem: (item: MentionMenuItem) => void;
}) {
  return (
    <>
      <Show when={props.activeTrigger()?.kind === "/" && props.slashItems().length > 0}>
        <div
          ref={props.onMenuRef}
          role="listbox"
          aria-label="Actions and skills"
          onPointerMove={props.onPointerMove}
          class={`absolute left-0 right-0 z-40 rounded-card bg-surface/97 backdrop-blur-[16px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 max-h-[256px] sm:max-h-[min(400px,56dvh)] overflow-y-auto flex flex-col gap-0.5 ${props.popoverPlacementClass()}`}
        >
          <For each={props.slashItems()}>
            {(item, index) => (
              <button
                type="button"
                role="option"
                aria-selected={index() === props.activeIndex()}
                data-menu-index={index()}
                onMouseEnter={() => props.onHoverIndex(index())}
                onMouseDown={(event) => {
                  event.preventDefault();
                  props.onSelectSlashItem(item);
                }}
                class={`w-full px-2 py-1 min-h-[26px] rounded-control flex items-center gap-2 text-left ${
                  index() === props.activeIndex() ? "bg-surface-hover" : ""
                }`}
              >
                {renderSlashItemIcon(item)}
                <span class="flex items-baseline gap-2 min-w-0 flex-1">
                  <span class="text-[12px] leading-[1.25] font-medium text-fg shrink-0 whitespace-nowrap">
                    <HighlightedText text={item.name} query={props.activeTrigger()?.query ?? ""} />
                  </span>
                  <span class="text-[11.5px] leading-[1.25] text-subtle batten-truncate-baseline flex-1 min-w-0">
                    <HighlightedText text={item.description} query={props.activeTrigger()?.query ?? ""} />
                  </span>
                  <span class="text-[11px] leading-[1.25] text-muted shrink-0 whitespace-nowrap">
                    {item.source}
                  </span>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={props.activeTrigger()?.kind === "@" && (props.mentionItems().length > 0 || props.workspaceLoading())}>
        <div
          ref={props.onMenuRef}
          role="listbox"
          aria-label="Mentions"
          onPointerMove={props.onPointerMove}
          class={`absolute left-0 right-0 z-40 rounded-card bg-surface/97 backdrop-blur-[16px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 max-h-[256px] sm:max-h-[296px] overflow-y-auto flex flex-col gap-1 ${props.popoverPlacementClass()}`}
        >
          <Show when={props.workspaceLoading()}>
            <div class="px-2 py-1 text-[12px]" aria-busy="true">
              <span class="batten-shimmer-text">Searching files</span>
            </div>
          </Show>
          <For each={props.mentionGroups()}>
            {(group) => (
              <div class="flex flex-col gap-0.5">
                <div class="px-2 py-0.5 text-[11px] font-medium text-subtle">
                  {group.name}
                </div>
                <For each={group.entries}>
                  {(item) => (
                    <button
                      type="button"
                      role="option"
                      aria-selected={item.flatIndex === props.activeIndex()}
                      data-menu-index={item.flatIndex}
                      onMouseEnter={() => props.onHoverIndex(item.flatIndex)}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        props.onSelectMentionItem(item);
                      }}
                      class={`w-full px-2 py-1 min-h-[26px] rounded-control flex items-center gap-2 text-left ${
                        item.flatIndex === props.activeIndex() ? "bg-surface-hover" : ""
                      }`}
                    >
                      <Show when={item.group === "Files & Folders" && item.kind === "folder"}>
                        <FolderIcon class="w-3.5 h-3.5 text-warn shrink-0" />
                      </Show>
                      <Show when={item.group === "Files & Folders" && item.kind === "file"}>
                        <FileTypeIcon path={item.value || item.label} class="w-3.5 h-3.5 shrink-0" />
                      </Show>
                      <Show when={item.group === "Conversations"}>
                        <ChatIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                      </Show>
                      <Show when={item.group === "MCP Servers"}>
                        <PlugIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                      </Show>
                      <span class="flex items-baseline gap-2 min-w-0 flex-1">
                        <span class="text-[12.5px] font-medium text-fg shrink-0 max-w-[55%] batten-truncate-baseline">
                          <HighlightedText text={item.label} query={props.activeTrigger()?.query ?? ""} />
                        </span>
                        <span
                          class={`text-[11.5px] text-subtle batten-truncate-baseline flex-1 min-w-0 ${
                            item.group === "Files & Folders" ? "font-mono" : ""
                          }`}
                        >
                          <HighlightedText text={item.subtitle} query={props.activeTrigger()?.query ?? ""} />
                        </span>
                      </span>
                    </button>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}

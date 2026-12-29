import {
  clampEffortToSupported,
  formatEffortDisplayLabel,
  formatModelDisplayName,
  resolveModelSupportedEfforts,
} from "@batten/protocol";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { fetchPromptHistory, fetchWorkspaceEntries, pickFolder } from "../lib/api";
import { attachDismissHandlers } from "../lib/dismiss";
import {
  EditorHistory,
  type EditorSegment,
  type EditorSnapshot,
} from "../lib/editor-history";
import { getFileTokenSvgSpec } from "../lib/file-icons";
import { isSlashActionDefaultVisible } from "../lib/experience-profile";
import {
  buildHighlightParts,
  type PromptTokenKind,
  tokenizePastedText,
} from "../lib/prompt-tokens";
import {
  formatSessionMentionValue,
  hasDraggedSession,
  parseDraggedSession,
  parseSessionMentionToken,
  splitTextWithSessionMentions,
  truncateSessionChipLabel,
} from "../lib/session-dnd";
import { resolveLowQuotaIndicator } from "../lib/quota-indicator";
import { resolveProjectDisplayDirectory, type WorkspaceEntry } from "../lib/types";
import { basenameOfPath, battenStore } from "../state/store";
import {
  ActivityIcon,
  ArrowUpIcon,
  AtSignIcon,
  ChatIcon,
  CheckCircleIcon,
  ChecklistIcon,
  ChevronDownIcon,
  ClockIcon,
  CloseIcon,
  CommentIcon,
  CompactIcon,
  CornerDownRightIcon,
  DiffIcon,
  FileIcon,
  FolderIcon,
  ForkIcon,
  GaugeIcon,
  GlobeIcon,
  LayersIcon,
  PaperclipIcon,
  PlugIcon,
  PlusIcon,
  RetryIcon,
  SearchIcon,
  SettingsIcon,
  SlashSquareIcon,
  TerminalIcon,
  TrashIcon,
  UndoIcon,
} from "./Icons";
import { FileTypeIcon } from "./FileTypeIcon";
import { ModelEffortPopover } from "./Overlays";
import { ProviderLogo } from "./ProviderLogo";

interface BuiltinActionItem {
  command: string;
  name: string;
  description: string;
  source: "Action";
  immediate: boolean;
}

const BUILTIN_ACTIONS: BuiltinActionItem[] = [
  { command: "/research", name: "research", description: "Read-only investigation with primary citations", source: "Action", immediate: false },
  { command: "/code", name: "code", description: "Targeted edit with sibling pattern sweep", source: "Action", immediate: false },
  { command: "/goal", name: "goal", description: "Verified goal loop (--rounds, --budget, --minutes, --fork)", source: "Action", immediate: false },
  { command: "/swarm", name: "swarm", description: "Cross-vendor parallel worktree swarm with merge gates", source: "Action", immediate: false },
  { command: "/loop", name: "loop", description: "Recurring background check (auto-expires in 72h)", source: "Action", immediate: false },
  { command: "/schedule", name: "schedule", description: "Create or manage background schedules", source: "Action", immediate: true },
  { command: "/undo", name: "undo", description: "Undo last turn and restore files + prompt", source: "Action", immediate: true },
  { command: "/redo", name: "redo", description: "Redo last undone turn and files", source: "Action", immediate: true },
  { command: "/compact", name: "compact", description: "Compact older context into a checkpoint", source: "Action", immediate: true },
  { command: "/tasks", name: "tasks", description: "Open tasks and background activity", source: "Action", immediate: true },
  { command: "/checks", name: "checks", description: "Run workspace verification checks", source: "Action", immediate: true },
  { command: "/review", name: "review", description: "Run cross-vendor code review on diff", source: "Action", immediate: true },
  { command: "/fork", name: "fork", description: "Branch conversation from latest turn", source: "Action", immediate: true },
  { command: "/new", name: "new", description: "Start a new conversation", source: "Action", immediate: true },
  { command: "/settings", name: "settings", description: "Open Settings view", source: "Action", immediate: true },
  { command: "/connect", name: "connect", description: "Connect search providers, browser, or MCP tools", source: "Action", immediate: true },
  { command: "/clear", name: "clear", description: "Clear draft and attachments", source: "Action", immediate: true },
];

interface SlashMenuItem {
  key: string;
  command: string;
  name: string;
  description: string;
  icon?: string;
  source: "Action" | "Workspace" | "Global" | "Builtin";
  immediate: boolean;
}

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

interface MentionMenuItem {
  key: string;
  group: "Files & Folders" | "Conversations" | "MCP Servers";
  kind: PromptTokenKind;
  value: string;
  label: string;
  subtitle: string;
}

interface ActiveTrigger {
  kind: "/" | "@";
  query: string;
  textNode: Text;
  startOffset: number;
  endOffset: number;
}

const TOKEN_ICON_PATHS: Record<PromptTokenKind, string> = {
  file: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>',
  folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/>',
  command: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m15 9-6 6"/>',
  mention: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  session: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  url: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
};

function createTokenElement(kind: PromptTokenKind, value: string, label: string): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.contentEditable = "false";
  chip.className = `batten-token batten-token-${kind}`;
  chip.dataset.tokenKind = kind;
  chip.dataset.tokenValue = value;
  chip.title = value;

  const iconSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (kind === "file") {
    const spec = getFileTokenSvgSpec(value || label);
    iconSvg.setAttribute("viewBox", spec.viewBox);
    if (spec.mode === "fill") {
      iconSvg.setAttribute("fill", "currentColor");
      iconSvg.setAttribute("stroke", "none");
    } else {
      iconSvg.setAttribute("fill", "none");
      iconSvg.setAttribute("stroke", "currentColor");
      iconSvg.setAttribute("stroke-width", "1.9");
      iconSvg.setAttribute("stroke-linecap", "round");
      iconSvg.setAttribute("stroke-linejoin", "round");
    }
    iconSvg.setAttribute("aria-hidden", "true");
    iconSvg.innerHTML = spec.inner;
  } else {
    iconSvg.setAttribute("viewBox", "0 0 24 24");
    iconSvg.setAttribute("fill", "none");
    iconSvg.setAttribute("stroke", "currentColor");
    iconSvg.setAttribute("stroke-width", "1.9");
    iconSvg.setAttribute("stroke-linecap", "round");
    iconSvg.setAttribute("stroke-linejoin", "round");
    iconSvg.setAttribute("aria-hidden", "true");
    iconSvg.innerHTML = TOKEN_ICON_PATHS[kind];
  }

  const labelNode = document.createElement("span");
  labelNode.textContent = label;

  chip.appendChild(iconSvg);
  chip.appendChild(labelNode);
  return chip;
}

function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue ?? "").replaceAll("\u00A0", " ");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return "";
  }
  const element = node as HTMLElement;
  const tokenValue = element.dataset.tokenValue;
  if (tokenValue !== undefined) {
    return tokenValue;
  }
  if (element.tagName === "BR") {
    return "\n";
  }
  let output = "";
  const children = element.childNodes;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (!child) {
      continue;
    }
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      ((child as HTMLElement).tagName === "DIV" || (child as HTMLElement).tagName === "P") &&
      output.length > 0 &&
      !output.endsWith("\n")
    ) {
      output += "\n";
    }
    output += serializeNode(child);
  }
  return output;
}

function serializeEditor(editor: HTMLElement): string {
  return serializeNode(editor).replace(/\u200B/g, "");
}

function measureLogicalLength(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue ?? "").length;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return 0;
  }
  const element = node as HTMLElement;
  if (element.dataset.tokenValue !== undefined) {
    return 1;
  }
  if (element.tagName === "BR") {
    return 1;
  }
  let total = 0;
  const children = element.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child) {
      continue;
    }
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      ((child as HTMLElement).tagName === "DIV" || (child as HTMLElement).tagName === "P") &&
      total > 0
    ) {
      total += 1;
    }
    total += measureLogicalLength(child);
  }
  return total;
}

function collectEditorSegments(node: Node, segments: EditorSegment[]): void {
  const appendText = (rawText: string) => {
    if (!rawText) {
      return;
    }
    const previous = segments[segments.length - 1];
    if (previous && previous.type === "text") {
      previous.text += rawText;
    } else {
      segments.push({ type: "text", text: rawText });
    }
  };

  if (node.nodeType === Node.TEXT_NODE) {
    appendText((node.nodeValue ?? "").replaceAll("\u00A0", " "));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return;
  }
  const element = node as HTMLElement;
  const tokenValue = element.dataset.tokenValue;
  if (tokenValue !== undefined) {
    segments.push({
      type: "token",
      kind: (element.dataset.tokenKind ?? "file") as PromptTokenKind,
      value: tokenValue,
      label: element.textContent ?? tokenValue,
    });
    return;
  }
  if (element.tagName === "BR") {
    appendText("\n");
    return;
  }
  const children = element.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child) {
      continue;
    }
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      ((child as HTMLElement).tagName === "DIV" || (child as HTMLElement).tagName === "P") &&
      segments.length > 0
    ) {
      const last = segments[segments.length - 1];
      if (!last || last.type !== "text" || !last.text.endsWith("\n")) {
        appendText("\n");
      }
    }
    collectEditorSegments(child, segments);
  }
}

function captureEditorSnapshot(root: HTMLElement): EditorSnapshot {
  const segments: EditorSegment[] = [];
  collectEditorSegments(root, segments);
  const totalLength = segments.reduce(
    (sum, segment) => sum + (segment.type === "text" ? segment.text.length : 1),
    0,
  );
  let caretOffset = totalLength;
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0) {
    const activeRange = selection.getRangeAt(0);
    if (root.contains(activeRange.startContainer)) {
      const prefixRange = document.createRange();
      prefixRange.selectNodeContents(root);
      prefixRange.setEnd(activeRange.startContainer, activeRange.startOffset);
      caretOffset = measureLogicalLength(prefixRange.cloneContents());
    }
  }
  return { segments, caretOffset };
}

function restoreEditorSnapshot(root: HTMLElement, snapshot: EditorSnapshot): void {
  root.innerHTML = "";
  for (const segment of snapshot.segments) {
    if (segment.type === "text") {
      root.appendChild(document.createTextNode(segment.text));
    } else {
      root.appendChild(createTokenElement(segment.kind, segment.value, segment.label));
    }
  }
  const selection = window.getSelection();
  if (!selection) {
    return;
  }
  const range = document.createRange();
  let remaining = Math.max(0, snapshot.caretOffset);
  let placed = false;
  const children = root.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child) {
      continue;
    }
    if (child.nodeType === Node.TEXT_NODE) {
      const textLength = (child.nodeValue ?? "").length;
      if (remaining <= textLength) {
        range.setStart(child, remaining);
        range.collapse(true);
        placed = true;
        break;
      }
      remaining -= textLength;
    } else {
      if (remaining === 0) {
        range.setStartBefore(child);
        range.collapse(true);
        placed = true;
        break;
      }
      if (remaining === 1) {
        range.setStartAfter(child);
        range.collapse(true);
        placed = true;
        break;
      }
      remaining -= 1;
    }
  }
  if (!placed) {
    range.selectNodeContents(root);
    range.collapse(false);
  }
  selection.removeAllRanges();
  selection.addRange(range);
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

function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function PromptComposer(props: {
  placement: "top" | "bottom";
  workingDirectory: () => string;
  placeholder?: string;
  autoFocus?: boolean;
  isStreaming?: () => boolean;
  topBanner?: JSX.Element;
}) {
  let composerRef: HTMLDivElement | undefined;
  let editorRef: HTMLDivElement | undefined;
  let fileInputRef: HTMLInputElement | undefined;
  let quickAddButtonRef: HTMLButtonElement | undefined;
  let quickAddMenuRef: HTMLDivElement | undefined;
  let modelButtonRef: HTMLButtonElement | undefined;
  let menuContainerRef: HTMLDivElement | undefined;
  let commentsPopoverContainerRef: HTMLDivElement | undefined;

  let isComposing = false;
  let lastSyncedDraft = "";
  let fetchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let activeFetchId = 0;
  let ignoreMenuPointerHover = false;
  const editorHistory = new EditorHistory(100, 450);

  const [activeTrigger, setActiveTrigger] = createSignal<ActiveTrigger | null>(null);
  const [activeIndex, setActiveIndex] = createSignal(0);
  const [workspaceEntries, setWorkspaceEntries] = createSignal<WorkspaceEntry[]>([]);
  const [workspaceLoading, setWorkspaceLoading] = createSignal(false);
  const [isDraggingFiles, setIsDraggingFiles] = createSignal(false);
  const [isDraggingSession, setIsDraggingSession] = createSignal(false);
  let sessionDragDepth = 0;
  const [commentsPopoverOpen, setCommentsPopoverOpen] = createSignal(false);

  const isStreaming = () => Boolean(props.isStreaming?.());
  const hasDraftOrAttachments = createMemo(
    () =>
      battenStore.state.composerDraft.trim().length > 0 ||
      battenStore.state.composerAttachments.length > 0 ||
      battenStore.state.composerAnnotations.length > 0,
  );

  createEffect(() => {
    if (battenStore.state.composerAnnotations.length === 0 && commentsPopoverOpen()) {
      setCommentsPopoverOpen(false);
    }
  });

  createEffect(() => {
    if (!commentsPopoverOpen()) {
      return;
    }
    const dispose = attachDismissHandlers(
      () => [commentsPopoverContainerRef],
      () => setCommentsPopoverOpen(false),
    );
    onCleanup(dispose);
  });

  const placeholderText = () =>
    props.placeholder ??
    (battenStore.state.settings.experienceProfile === "guided"
      ? "Describe what you want to build, fix, or check..."
      : "Ask anything, @ to mention, / for actions");

  const activeProfile = createMemo(
    () =>
      (battenStore.state.providers?.profiles ?? []).find(
        (entry) => entry.id === battenStore.state.selectedProfileId,
      ) ?? null,
  );

  const activeModelLabel = createMemo(() => {
    const model = battenStore.state.selectedModel;
    if (model) {
      return formatModelDisplayName(model);
    }
    return "Select AI";
  });

  const mcpServers = createMemo(() => {
    const report = battenStore.state.mcpDrift;
    if (!report) {
      return [] as Array<{ serverName: string; scopeLabel: string }>;
    }
    const unified = report.unifiedServers ?? [];
    if (unified.length > 0) {
      return unified.slice(0, 12).map((entry) => ({
        serverName: entry.serverName,
        scopeLabel: entry.hasConflict
          ? "Conflict"
          : entry.scope === "shared"
            ? "Shared"
            : entry.scope === "canonical_only"
              ? "batten only"
              : `${entry.sources[0] ?? "Harness"} only`,
      }));
    }
    const fallback = new Map<string, string>();
    for (const target of report.targets) {
      for (const server of target.servers ?? []) {
        if (!fallback.has(server.serverName)) {
          fallback.set(server.serverName, `${target.label ?? target.id} only`);
        }
      }
    }
    return Array.from(fallback.entries())
      .slice(0, 12)
      .map(([serverName, scopeLabel]) => ({ serverName, scopeLabel }));
  });

  const slashItems = createMemo<SlashMenuItem[]>(() => {
    const trigger = activeTrigger();
    if (!trigger || trigger.kind !== "/") {
      return [];
    }
    const query = trigger.query.trim().toLowerCase();
    const seenNames = new Set<string>();
    const combined: SlashMenuItem[] = [];
    for (const entry of BUILTIN_ACTIONS) {
      const normalized = entry.name.trim().toLowerCase();
      if (seenNames.has(normalized)) {
        continue;
      }
      seenNames.add(normalized);
      combined.push({
        key: `action:${entry.command}`,
        command: entry.command,
        name: entry.name,
        description: entry.description,
        source: entry.source,
        immediate: entry.immediate,
      });
    }
    for (const skill of battenStore.state.installedSkills) {
      const normalized = skill.name.trim().toLowerCase();
      if (seenNames.has(normalized)) {
        continue;
      }
      seenNames.add(normalized);
      combined.push({
        key: `skill:${skill.source}:${skill.name}`,
        command: `/${skill.name}`,
        name: skill.name,
        description: skill.description || "Installed skill",
        icon: skill.icon,
        source: skill.source,
        immediate: false,
      });
    }
    if (!query) {
      const profile = battenStore.state.settings.experienceProfile;
      return combined
        .filter((entry) => entry.source !== "Action" || isSlashActionDefaultVisible(entry.command, profile))
        .slice(0, 24);
    }
    return combined
      .filter(
        (entry) =>
          entry.name.toLowerCase().includes(query) ||
          entry.description.toLowerCase().includes(query),
      )
      .sort((left, right) => {
        const leftPrefix = left.name.toLowerCase().startsWith(query) ? 0 : 1;
        const rightPrefix = right.name.toLowerCase().startsWith(query) ? 0 : 1;
        if (leftPrefix !== rightPrefix) {
          return leftPrefix - rightPrefix;
        }
        return left.name.localeCompare(right.name);
      })
      .slice(0, 24);
  });

  const mentionItems = createMemo<MentionMenuItem[]>(() => {
    const trigger = activeTrigger();
    if (!trigger || trigger.kind !== "@") {
      return [];
    }
    const query = trigger.query.trim().toLowerCase();
    const items: MentionMenuItem[] = [];

    for (const entry of workspaceEntries().slice(0, 12)) {
      items.push({
        key: `fs:${entry.kind}:${entry.path}`,
        group: "Files & Folders",
        kind: entry.kind,
        value: entry.path,
        label: entry.name,
        subtitle: entry.path,
      });
    }

    const matchingThreads = battenStore.state.threads
      .filter((thread) => !thread.archived)
      .filter(
        (thread) =>
          !(battenStore.state.view === "thread" && thread.id === battenStore.state.activeThreadId),
      )
      .filter((thread) => !query || thread.title.toLowerCase().includes(query))
      .slice(0, 4);
    for (const thread of matchingThreads) {
      const folderLabel = battenStore.isScratchDirectory(thread.workingDirectory)
        ? "General"
        : basenameOfPath(resolveProjectDisplayDirectory(thread.workingDirectory));
      items.push({
        key: `thread:${thread.id}`,
        group: "Conversations",
        kind: "session",
        value: formatSessionMentionValue(thread.id),
        label: thread.title,
        subtitle: folderLabel,
      });
    }

    const matchingMcp = mcpServers()
      .filter((entry) => !query || entry.serverName.toLowerCase().includes(query))
      .slice(0, 5);
    for (const server of matchingMcp) {
      items.push({
        key: `mcp:${server.serverName}`,
        group: "MCP Servers",
        kind: "mention",
        value: `@${server.serverName}`,
        label: server.serverName,
        subtitle: server.scopeLabel,
      });
    }

    return items;
  });

  const mentionGroups = createMemo(() => {
    const items = mentionItems();
    const order: Array<MentionMenuItem["group"]> = [
      "Files & Folders",
      "Conversations",
      "MCP Servers",
    ];
    let runningIndex = 0;
    return order
      .map((groupName) => {
        const groupEntries = items
          .filter((entry) => entry.group === groupName)
          .map((entry) => {
            const flatIndex = runningIndex;
            runningIndex += 1;
            return { ...entry, flatIndex };
          });
        return { name: groupName, entries: groupEntries };
      })
      .filter((group) => group.entries.length > 0);
  });

  const syncDraftFromDom = () => {
    if (!editorRef) {
      return;
    }
    const serialized = serializeEditor(editorRef);
    lastSyncedDraft = serialized;
    battenStore.setState("composerDraft", serialized);
  };

  const [historySuggestion, setHistorySuggestion] = createSignal<string | null>(null);
  const [dismissedHistoryText, setDismissedHistoryText] = createSignal<string | null>(null);
  const [composingSignal, setComposingSignal] = createSignal(false);
  let historyFetchTimer: ReturnType<typeof setTimeout> | null = null;
  let activeHistoryFetchId = 0;
  const historyPrefixCache = new Map<string, string[]>();

  onCleanup(() => {
    if (historyFetchTimer) {
      clearTimeout(historyFetchTimer);
    }
  });

  const activeEmptySuggestion = createMemo<string | null>(() => {
    if (
      isStreaming() ||
      activeTrigger() !== null ||
      composingSignal() ||
      battenStore.state.composerDraft.length > 0
    ) {
      return null;
    }
    return battenStore.getActivePromptSuggestion(battenStore.state.activeThreadId);
  });

  const activeHistorySuffix = createMemo<{ full: string; prefix: string; suffix: string } | null>(() => {
    if (
      !battenStore.state.settings.promptSuggestionsEnabled ||
      activeTrigger() !== null ||
      composingSignal()
    ) {
      return null;
    }
    const draft = battenStore.state.composerDraft;
    if (draft.length < 3 || draft.includes("\n")) {
      return null;
    }
    const candidate = historySuggestion();
    if (!candidate || candidate === dismissedHistoryText()) {
      return null;
    }
    if (!candidate.toLowerCase().startsWith(draft.toLowerCase()) || candidate.length <= draft.length) {
      return null;
    }
    return {
      full: candidate,
      prefix: candidate.slice(0, draft.length),
      suffix: candidate.slice(draft.length),
    };
  });

  const editorHasOnlyPlainText = (): boolean => {
    if (!editorRef) {
      return false;
    }
    for (const child of Array.from(editorRef.childNodes)) {
      if (child.nodeType !== Node.TEXT_NODE) {
        return false;
      }
    }
    return true;
  };

  const refreshHistorySuggestion = () => {
    if (historyFetchTimer) {
      clearTimeout(historyFetchTimer);
      historyFetchTimer = null;
    }
    if (
      !battenStore.state.settings.promptSuggestionsEnabled ||
      isComposing ||
      activeTrigger() !== null ||
      !editorHasOnlyPlainText()
    ) {
      setHistorySuggestion(null);
      return;
    }
    const draft = battenStore.state.composerDraft;
    if (draft.length < 3 || draft.includes("\n")) {
      setHistorySuggestion(null);
      setDismissedHistoryText(null);
      return;
    }
    const existing = historySuggestion();
    if (existing && existing.toLowerCase().startsWith(draft.toLowerCase()) && existing.length > draft.length) {
      return;
    }
    const cacheKey = `${battenStore.state.activeThreadId ?? ""}\0${props.workingDirectory()}\0${draft.toLowerCase()}`;
    const cached = historyPrefixCache.get(cacheKey);
    if (cached) {
      setHistorySuggestion(cached[0] ?? null);
      return;
    }
    const requestId = activeHistoryFetchId + 1;
    activeHistoryFetchId = requestId;
    historyFetchTimer = setTimeout(() => {
      void fetchPromptHistory({
        prefix: draft,
        threadId: battenStore.state.activeThreadId,
        cwd: props.workingDirectory() || null,
        limit: 3,
      })
        .then((response) => {
          if (requestId !== activeHistoryFetchId) {
            return;
          }
          historyPrefixCache.set(cacheKey, response.items);
          if (historyPrefixCache.size > 64) {
            const oldestKey = historyPrefixCache.keys().next().value;
            if (oldestKey !== undefined) {
              historyPrefixCache.delete(oldestKey);
            }
          }
          const latestDraft = battenStore.state.composerDraft;
          const match = response.items.find(
            (item) =>
              item.toLowerCase().startsWith(latestDraft.toLowerCase()) &&
              item.length > latestDraft.length,
          );
          setHistorySuggestion(match ?? null);
        })
        .catch(() => {
          if (requestId === activeHistoryFetchId) {
            setHistorySuggestion(null);
          }
        });
    }, 120);
  };

  const acceptSuggestionText = (text: string) => {
    if (!editorRef || !text) {
      return;
    }
    restoreEditorSnapshot(editorRef, {
      segments: [{ type: "text", text }],
      caretOffset: text.length,
    });
    editorRef.focus();
    syncDraftFromDom();
    editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
    setHistorySuggestion(null);
    setDismissedHistoryText(null);
  };

  const acceptNextHistoryWord = () => {
    const match = activeHistorySuffix();
    if (!match || !editorRef) {
      return;
    }
    const wordChunk = /^(\s*\S+\s*)/.exec(match.suffix)?.[1] ?? match.suffix;
    const nextText = `${battenStore.state.composerDraft}${wordChunk}`;
    restoreEditorSnapshot(editorRef, {
      segments: [{ type: "text", text: nextText }],
      caretOffset: nextText.length,
    });
    editorRef.focus();
    syncDraftFromDom();
    editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
  };

  const resetEditorDom = (value: string) => {
    if (!editorRef) {
      return;
    }
    editorRef.innerHTML = "";
    if (value) {
      const segments = splitTextWithSessionMentions(value);
      for (const segment of segments) {
        if (segment.type === "text") {
          editorRef.appendChild(document.createTextNode(segment.text));
        } else {
          const resolvedTitle = battenStore.resolveThreadTitle(segment.threadId);
          const chip = createTokenElement(
            "session",
            segment.raw,
            truncateSessionChipLabel(resolvedTitle),
          );
          chip.title = resolvedTitle;
          editorRef.appendChild(chip);
        }
      }
    }
    lastSyncedDraft = value;
    editorHistory.reset(captureEditorSnapshot(editorRef));
  };

  const performUndo = () => {
    if (!editorRef) {
      return;
    }
    const previous = editorHistory.undo();
    if (!previous) {
      return;
    }
    restoreEditorSnapshot(editorRef, previous);
    editorRef.focus();
    setActiveTrigger(null);
    syncDraftFromDom();
    detectActiveTrigger();
  };

  const performRedo = () => {
    if (!editorRef) {
      return;
    }
    const next = editorHistory.redo();
    if (!next) {
      return;
    }
    restoreEditorSnapshot(editorRef, next);
    editorRef.focus();
    setActiveTrigger(null);
    syncDraftFromDom();
    detectActiveTrigger();
  };

  const detectActiveTrigger = () => {
    if (!editorRef || isComposing) {
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) {
      setActiveTrigger(null);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!editorRef.contains(range.startContainer) || range.startContainer.nodeType !== Node.TEXT_NODE) {
      setActiveTrigger(null);
      return;
    }
    const textNode = range.startContainer as Text;
    const caretOffset = range.startOffset;
    const textBeforeCaret = (textNode.nodeValue ?? "").slice(0, caretOffset);
    const slashMatch = /(?:^|[\s\u00A0])(\/)([a-z0-9-]*)$/i.exec(textBeforeCaret);
    if (slashMatch) {
      const symbolIndex = textBeforeCaret.lastIndexOf("/");
      const query = slashMatch[2] ?? "";
      setActiveTrigger({
        kind: "/",
        query,
        textNode,
        startOffset: symbolIndex,
        endOffset: caretOffset,
      });
      setActiveIndex(0);
      return;
    }
    const mentionMatch = /(?:^|[\s\u00A0])(@)([^\s\u00A0]*)$/.exec(textBeforeCaret);
    if (mentionMatch) {
      const symbolIndex = textBeforeCaret.lastIndexOf("@");
      const query = mentionMatch[2] ?? "";
      setActiveTrigger({
        kind: "@",
        query,
        textNode,
        startOffset: symbolIndex,
        endOffset: caretOffset,
      });
      setActiveIndex(0);
      return;
    }
    setActiveTrigger(null);
  };

  createEffect(() => {
    const trigger = activeTrigger();
    ignoreMenuPointerHover = false;
    if (!trigger || trigger.kind !== "@") {
      if (fetchDebounceTimer) {
        clearTimeout(fetchDebounceTimer);
        fetchDebounceTimer = null;
      }
      setWorkspaceLoading(false);
      return;
    }
    const directory = props.workingDirectory().trim();
    if (!directory) {
      setWorkspaceEntries([]);
      setWorkspaceLoading(false);
      return;
    }
    const query = trigger.query;
    const requestId = ++activeFetchId;
    if (fetchDebounceTimer) {
      clearTimeout(fetchDebounceTimer);
    }
    setWorkspaceLoading(true);
    fetchDebounceTimer = setTimeout(() => {
      void fetchWorkspaceEntries(directory, query)
        .then((response) => {
          if (requestId === activeFetchId) {
            setWorkspaceEntries(response.entries);
          }
        })
        .catch(() => {
          if (requestId === activeFetchId) {
            setWorkspaceEntries([]);
          }
        })
        .finally(() => {
          if (requestId === activeFetchId) {
            setWorkspaceLoading(false);
          }
        });
    }, 100);
  });

  createEffect(() => {
    const currentDraft = battenStore.state.composerDraft;
    if (!editorRef || isComposing || currentDraft === lastSyncedDraft) {
      return;
    }
    resetEditorDom(currentDraft);
    if (!currentDraft) {
      setActiveTrigger(null);
    }
  });

  createEffect(() => {
    if (!battenStore.state.quickAddOpen) {
      return;
    }
    const cleanup = attachDismissHandlers(
      () => [quickAddButtonRef, quickAddMenuRef],
      () => battenStore.setState("quickAddOpen", false),
    );
    onCleanup(cleanup);
  });

  createEffect(() => {
    if (!activeTrigger()) {
      return;
    }
    const cleanup = attachDismissHandlers(
      () => [editorRef, menuContainerRef],
      () => setActiveTrigger(null),
    );
    onCleanup(cleanup);
  });

  createEffect(() => {
    const index = activeIndex();
    if (!menuContainerRef) {
      return;
    }
    const targetRow = menuContainerRef.querySelector<HTMLElement>(`[data-menu-index="${index}"]`);
    targetRow?.scrollIntoView({ block: "nearest" });
  });

  onMount(() => {
    if (battenStore.state.composerDraft) {
      resetEditorDom(battenStore.state.composerDraft);
    } else if (editorRef) {
      editorHistory.reset(captureEditorSnapshot(editorRef));
    }
    if (props.autoFocus) {
      queueMicrotask(() => {
        editorRef?.focus();
      });
    }
  });

  onCleanup(() => {
    if (fetchDebounceTimer) {
      clearTimeout(fetchDebounceTimer);
    }
  });

  const placeCaretAfterNode = (targetNode: Node) => {
    const selection = window.getSelection();
    if (!selection) {
      return;
    }
    const nextRange = document.createRange();
    nextRange.setStartAfter(targetNode);
    nextRange.collapse(true);
    selection.removeAllRanges();
    selection.addRange(nextRange);
  };

  const replaceTriggerWithToken = (kind: PromptTokenKind, value: string, label: string) => {
    const trigger = activeTrigger();
    if (!editorRef || !trigger) {
      return;
    }
    editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
    const range = document.createRange();
    range.setStart(trigger.textNode, trigger.startOffset);
    range.setEnd(trigger.textNode, trigger.endOffset);
    range.deleteContents();

    const chip = createTokenElement(kind, value, label);
    const trailingSpace = document.createTextNode(" ");
    range.insertNode(trailingSpace);
    range.insertNode(chip);
    placeCaretAfterNode(trailingSpace);

    setActiveTrigger(null);
    editorRef.focus();
    syncDraftFromDom();
    editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
  };

  const insertTokenAtCaret = (kind: PromptTokenKind, value: string, label: string) => {
    if (!editorRef) {
      return;
    }
    editorRef.focus();
    editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
    const selection = window.getSelection();
    let range: Range;
    if (selection && selection.rangeCount > 0 && editorRef.contains(selection.getRangeAt(0).startContainer)) {
      range = selection.getRangeAt(0);
      range.deleteContents();
    } else {
      range = document.createRange();
      range.selectNodeContents(editorRef);
      range.collapse(false);
    }
    const chip = createTokenElement(kind, value, label);
    const trailingSpace = document.createTextNode(" ");
    range.insertNode(trailingSpace);
    range.insertNode(chip);
    placeCaretAfterNode(trailingSpace);
    syncDraftFromDom();
    editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
  };

  const insertTriggerChar = (symbol: "@" | "/") => {
    battenStore.setState("quickAddOpen", false);
    if (!editorRef) {
      return;
    }
    editorRef.focus();
    editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
    const currentText = serializeEditor(editorRef);
    const needsLeadingSpace = currentText.length > 0 && !/\s$/.test(currentText);
    const insertion = needsLeadingSpace ? ` ${symbol}` : symbol;
    const selection = window.getSelection();
    let range: Range;
    if (selection && selection.rangeCount > 0 && editorRef.contains(selection.getRangeAt(0).startContainer)) {
      range = selection.getRangeAt(0);
      range.deleteContents();
    } else {
      range = document.createRange();
      range.selectNodeContents(editorRef);
      range.collapse(false);
    }
    const textNode = document.createTextNode(insertion);
    range.insertNode(textNode);
    placeCaretAfterNode(textNode);
    syncDraftFromDom();
    detectActiveTrigger();
    editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
  };

  const applySlashItem = (item: SlashMenuItem) => {
    const editorEmptyExceptSlash =
      editorRef !== undefined &&
      serializeEditor(editorRef).trim() === `/${activeTrigger()?.query ?? ""}`.trim();
    if (item.immediate && editorEmptyExceptSlash) {
      setActiveTrigger(null);
      resetEditorDom("");
      if (item.command === "/connect") {
        battenStore.openSettings("mcp");
        return;
      }
      void battenStore.submitPrompt(item.command);
      return;
    }
    replaceTriggerWithToken("command", item.command, item.command);
  };

  const applyMentionItem = (item: MentionMenuItem) => {
    const tokenLabel =
      item.kind === "file" || item.kind === "folder"
        ? item.value
        : item.kind === "session"
          ? truncateSessionChipLabel(item.label)
          : item.label;
    replaceTriggerWithToken(item.kind, item.value, tokenLabel);
  };

  const handlePaste = (event: ClipboardEvent) => {
    const files = event.clipboardData?.files;
    if (files && files.length > 0) {
      event.preventDefault();
      void battenStore.addComposerFiles(files);
      return;
    }
    const rawPastedText = event.clipboardData?.getData("text/plain") ?? "";
    if (!rawPastedText || !editorRef) {
      return;
    }
    event.preventDefault();
    const pastedText = rawPastedText.replace(/\r\n/g, "\n");
    editorHistory.record(captureEditorSnapshot(editorRef), { force: true });

    const segments = tokenizePastedText(pastedText);
    const hasTokens = segments.some((segment) => segment.type === "token");
    const selection = window.getSelection();
    let range: Range;
    if (selection && selection.rangeCount > 0 && editorRef.contains(selection.getRangeAt(0).startContainer)) {
      range = selection.getRangeAt(0);
      range.deleteContents();
    } else {
      range = document.createRange();
      range.selectNodeContents(editorRef);
      range.collapse(false);
    }
    const fragment = document.createDocumentFragment();
    let lastNode: Node | null = null;
    if (hasTokens) {
      for (const segment of segments) {
        if (segment.type === "text") {
          const textNode = document.createTextNode(segment.text);
          fragment.appendChild(textNode);
          lastNode = textNode;
        } else {
          const sessionThreadId =
            segment.kind === "session" ? parseSessionMentionToken(segment.value) : null;
          const resolvedLabel = sessionThreadId
            ? truncateSessionChipLabel(battenStore.resolveThreadTitle(sessionThreadId))
            : segment.label;
          const chip = createTokenElement(segment.kind, segment.value, resolvedLabel);
          if (sessionThreadId) {
            chip.title = battenStore.resolveThreadTitle(sessionThreadId);
          }
          fragment.appendChild(chip);
          lastNode = chip;
        }
      }
    } else {
      const textNode = document.createTextNode(pastedText);
      fragment.appendChild(textNode);
      lastNode = textNode;
    }
    range.insertNode(fragment);
    if (lastNode) {
      placeCaretAfterNode(lastNode);
    }
    syncDraftFromDom();
    detectActiveTrigger();
    editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (isComposing || event.isComposing) {
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const loweredKey = event.key.toLowerCase();
      if (loweredKey === "z" && !event.shiftKey) {
        event.preventDefault();
        performUndo();
        return;
      }
      if ((loweredKey === "z" && event.shiftKey) || (loweredKey === "y" && !event.shiftKey)) {
        event.preventDefault();
        performRedo();
        return;
      }
    }
    const trigger = activeTrigger();
    if (trigger) {
      const itemCount = trigger.kind === "/" ? slashItems().length : mentionItems().length;
      if (event.key === "Escape") {
        event.preventDefault();
        setActiveTrigger(null);
        return;
      }
      if (itemCount > 0) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          ignoreMenuPointerHover = true;
          setActiveIndex((previous) => (previous + 1) % itemCount);
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          ignoreMenuPointerHover = true;
          setActiveIndex((previous) => (previous - 1 + itemCount) % itemCount);
          return;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          if (trigger.kind === "/") {
            const chosen = slashItems()[activeIndex()];
            if (chosen) {
              applySlashItem(chosen);
            }
          } else {
            const chosen = mentionItems()[activeIndex()];
            if (chosen) {
              applyMentionItem(chosen);
            }
          }
          return;
        }
      }
    }

    if (!trigger) {
      const emptySuggestion = activeEmptySuggestion();
      if (emptySuggestion) {
        if (event.key === "Escape") {
          event.preventDefault();
          battenStore.dismissPromptSuggestion(battenStore.state.activeThreadId);
          return;
        }
        if (
          (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey) ||
          (event.key === "ArrowRight" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey)
        ) {
          event.preventDefault();
          acceptSuggestionText(emptySuggestion);
          return;
        }
      }
      const historyMatch = activeHistorySuffix();
      if (historyMatch) {
        if (event.key === "Escape") {
          event.preventDefault();
          setDismissedHistoryText(historyMatch.full);
          return;
        }
        if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          acceptSuggestionText(historyMatch.full);
          return;
        }
        if (event.key === "ArrowRight" && (event.ctrlKey || event.metaKey) && !event.shiftKey) {
          event.preventDefault();
          acceptNextHistoryWord();
          return;
        }
      }
    }

    const sendShortcut = battenStore.state.settings.sendShortcut;
    const isCtrlEnter = event.key === "Enter" && (event.ctrlKey || event.metaKey);
    const isAltEnter = event.key === "Enter" && event.altKey && !event.ctrlKey && !event.metaKey;
    const isPlainEnter =
      event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
    const isPrimarySend =
      (sendShortcut === "ctrl_enter" && isCtrlEnter) ||
      (sendShortcut !== "ctrl_enter" && isPlainEnter);
    const isInvertSend =
      isStreaming() &&
      ((sendShortcut === "ctrl_enter" && isAltEnter) ||
        (sendShortcut !== "ctrl_enter" && isCtrlEnter));
    if (isPrimarySend || isInvertSend) {
      event.preventDefault();
      setActiveTrigger(null);
      syncDraftFromDom();
      const defaultFollowUp = battenStore.state.settings.followUpBehavior ?? "queue";
      const midTurnBehavior = isStreaming()
        ? isInvertSend
          ? defaultFollowUp === "queue"
            ? "interrupt"
            : "queue"
          : defaultFollowUp
        : undefined;
      void battenStore.submitPrompt(undefined, midTurnBehavior ? { midTurnBehavior } : undefined);
    }
  };

  const handlePickFolderContext = async () => {
    battenStore.setState("quickAddOpen", false);
    try {
      const result = await pickFolder(props.workingDirectory().trim() || undefined);
      if (!result.cancelled && result.path) {
        insertTokenAtCaret("folder", result.path, basenameOfPath(result.path));
      }
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to pick folder");
    }
  };

  const popoverPlacementClass = () =>
    props.placement === "bottom"
      ? "top-[calc(100%+8px)]"
      : "bottom-[calc(100%+8px)]";

  const isSelfSessionDrag = createMemo(() => {
    const dragging = battenStore.state.draggingThread;
    return Boolean(
      dragging &&
        battenStore.state.view === "thread" &&
        dragging.threadId === battenStore.state.activeThreadId,
    );
  });

  return (
    <div
      ref={composerRef}
      onDragEnter={(event) => {
        if (hasDraggedSession(event.dataTransfer) || battenStore.state.draggingThread) {
          event.preventDefault();
          sessionDragDepth += 1;
          setIsDraggingSession(true);
        }
      }}
      onDragOver={(event) => {
        if (hasDraggedSession(event.dataTransfer) || battenStore.state.draggingThread) {
          event.preventDefault();
          if (event.dataTransfer) {
            event.dataTransfer.dropEffect = "copy";
          }
          setIsDraggingSession(true);
          return;
        }
        if (event.dataTransfer?.types.includes("Files")) {
          event.preventDefault();
          setIsDraggingFiles(true);
        }
      }}
      onDragLeave={(event) => {
        const nextTarget = event.relatedTarget as Node | null;
        if (nextTarget && event.currentTarget.contains(nextTarget)) {
          return;
        }
        if (event.currentTarget === event.target || !nextTarget) {
          setIsDraggingFiles(false);
        }
        sessionDragDepth = Math.max(0, sessionDragDepth - 1);
        if (sessionDragDepth === 0 || !nextTarget) {
          setIsDraggingSession(false);
        }
      }}
      onDrop={(event) => {
        setIsDraggingFiles(false);
        sessionDragDepth = 0;
        const droppedSession =
          parseDraggedSession(event.dataTransfer) ?? battenStore.state.draggingThread;
        if (droppedSession) {
          event.preventDefault();
          event.stopPropagation();
          setIsDraggingSession(false);
          battenStore.setState("draggingThread", null);
          if (
            battenStore.state.view === "thread" &&
            droppedSession.threadId === battenStore.state.activeThreadId
          ) {
            battenStore.showToast("Already in this session");
            return;
          }
          insertTokenAtCaret(
            "session",
            formatSessionMentionValue(droppedSession.threadId),
            truncateSessionChipLabel(droppedSession.title),
          );
          if (editorRef) {
            const latestChip = editorRef.querySelector<HTMLElement>(
              `[data-token-value="${formatSessionMentionValue(droppedSession.threadId)}"]`,
            );
            if (latestChip) {
              latestChip.title = droppedSession.title;
            }
          }
          return;
        }
        setIsDraggingSession(false);
        const files = event.dataTransfer?.files;
        if (files && files.length > 0) {
          event.preventDefault();
          void battenStore.addComposerFiles(files);
        }
      }}
      class={`w-full rounded-composer bg-surface flex flex-col relative transition-[border-color,box-shadow] ${
        props.placement === "bottom"
          ? ""
          : "border border-line shadow-viewport focus-within:border-fg/25"
      } ${
        isDraggingFiles()
          ? props.placement === "bottom"
            ? "ring-2 ring-info"
            : "ring-2 ring-info border-info"
          : isDraggingSession()
            ? props.placement === "bottom"
              ? "ring-1 ring-fg/35"
              : "ring-1 ring-fg/35 border-fg/35"
            : ""
      }`}
    >
      <Show when={isDraggingSession()}>
        <div
          aria-live="polite"
          class="pointer-events-none absolute inset-1.5 z-30 rounded-[14px] border border-dashed border-fg/35 bg-surface/90 backdrop-blur-[4px] flex items-center justify-center px-4"
        >
          <span class="inline-flex items-center gap-2 rounded-pill bg-surface-2 border border-line px-3 py-1 text-[12px] font-medium text-fg shadow-viewport">
            <ChatIcon class="w-3.5 h-3.5 text-muted shrink-0" />
            <span class="truncate max-w-[320px]">
              {isSelfSessionDrag()
                ? "Already in this session"
                : `Drop to mention ${battenStore.state.draggingThread?.title ?? "session"}`}
            </span>
          </span>
        </div>
      </Show>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        class="hidden"
        onChange={(event) => {
          const files = event.currentTarget.files;
          if (files && files.length > 0) {
            void battenStore.addComposerFiles(files);
          }
          event.currentTarget.value = "";
        }}
      />

      {props.topBanner}

      <Show when={battenStore.state.diffComments.length > 0}>
        <div class="mx-2 mt-2 flex flex-wrap items-center gap-1.5">
          <For each={battenStore.state.diffComments}>
            {(commentItem) => (
              <span class="inline-flex items-center gap-1.5 rounded-pill bg-surface-2 border border-line px-2.5 py-0.5 text-[11px] text-fg max-w-full">
                <span class="font-mono text-muted shrink-0">
                  {commentItem.filePath}:{commentItem.lineNumber}
                </span>
                <span class="truncate max-w-[180px]">{commentItem.comment}</span>
                <button
                  type="button"
                  aria-label={`Remove diff comment on ${commentItem.filePath}:${commentItem.lineNumber}`}
                  title="Remove diff comment"
                  onClick={() => battenStore.removeDiffComment(commentItem.id)}
                  class="text-muted hover:text-fg shrink-0"
                >
                  <CloseIcon class="w-3 h-3" />
                </button>
              </span>
            )}
          </For>
        </div>
      </Show>

      <Show when={battenStore.state.quotedReply}>
        {(quote) => (
          <div class="mx-2 mt-2 rounded-control bg-surface-2/75 px-3 py-2 flex items-start justify-between gap-2.5 text-[12px]">
            <div class="flex items-start gap-2 min-w-0 flex-1">
              <CornerDownRightIcon class="w-3.5 h-3.5 text-muted shrink-0 mt-0.5" />
              <span class="text-muted line-clamp-2 break-words leading-snug">
                {quote().preview}
              </span>
            </div>
            <button
              type="button"
              aria-label="Remove quote"
              title="Remove quote"
              onClick={() => battenStore.setState("quotedReply", null)}
              class="w-5 h-5 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center shrink-0 transition-colors"
            >
              <CloseIcon class="w-3 h-3" />
            </button>
          </div>
        )}
      </Show>

      <Show when={battenStore.state.composerAttachments.length > 0 || battenStore.state.composerAnnotations.length > 0}>
        <div class="px-3.5 pt-3 pb-1 flex flex-wrap items-center gap-2 relative">
          <For each={battenStore.state.composerAttachments}>
            {(attachment) => (
              <Show
                when={attachment.isImage && attachment.previewUrl}
                fallback={
                  <div
                    title={attachment.error ?? attachment.name}
                    class={`relative h-11 rounded-control border px-2.5 pr-6 flex items-center gap-2 text-[12px] max-w-[200px] ${
                      attachment.error
                        ? "border-bad/50 bg-bad/10 text-bad"
                        : "border-line bg-surface-2 text-fg"
                    }`}
                  >
                    <FileTypeIcon path={attachment.name} class="w-3.5 h-3.5 shrink-0" />
                    <div class="flex flex-col min-w-0 leading-tight">
                      <span class="truncate font-medium">{attachment.name}</span>
                      <span class="text-[11px] text-subtle">
                        {attachment.staging ? "Staging..." : formatFileSize(attachment.sizeBytes)}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${attachment.name}`}
                      title={`Remove ${attachment.name}`}
                      onClick={() => battenStore.removeComposerAttachment(attachment.id)}
                      class="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-pill bg-fg text-bg flex items-center justify-center hover:opacity-85 transition-opacity"
                    >
                      <CloseIcon class="w-2.5 h-2.5" />
                    </button>
                  </div>
                }
              >
                <div
                  title={attachment.error ?? `Click to annotate ${attachment.name}`}
                  class={`relative w-11 h-11 rounded-control border shrink-0 transition-colors hover:border-fg/45 ${
                    attachment.error ? "border-bad" : "border-line"
                  }`}
                >
                  <button
                    type="button"
                    aria-label={`Annotate ${attachment.name}`}
                    title={`Annotate ${attachment.name}`}
                    onClick={() =>
                      battenStore.openImageAnnotator({
                        sourceKey: attachment.id,
                        sourceAttachmentId: attachment.id,
                        src: attachment.previewUrl!,
                        name: attachment.name,
                      })
                    }
                    class="w-full h-full block rounded-[inherit] overflow-hidden cursor-zoom-in"
                  >
                    <img
                      src={attachment.previewUrl!}
                      alt={attachment.name}
                      class="w-full h-full object-cover"
                    />
                  </button>
                  <Show when={attachment.staging}>
                    <div class="absolute inset-0 rounded-[inherit] bg-bg/55 flex items-center justify-center text-[10px] font-medium text-fg pointer-events-none">
                      ...
                    </div>
                  </Show>
                  <button
                    type="button"
                    aria-label={`Remove ${attachment.name}`}
                    title={`Remove ${attachment.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      battenStore.removeComposerAttachment(attachment.id);
                    }}
                    class="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-pill bg-fg text-bg flex items-center justify-center hover:opacity-85 transition-opacity"
                  >
                    <CloseIcon class="w-2.5 h-2.5" />
                  </button>
                </div>
              </Show>
            )}
          </For>
          <Show when={battenStore.state.composerAnnotations.length > 0}>
            <div ref={commentsPopoverContainerRef} class="relative">
              <button
                type="button"
                aria-expanded={commentsPopoverOpen()}
                title="View queued image comments"
                onClick={() => setCommentsPopoverOpen((previous) => !previous)}
                class="inline-flex items-center gap-1.5 rounded-control px-2 py-1 text-[12.5px] font-medium text-info hover:bg-surface-2 transition-colors tabular-nums"
              >
                <CommentIcon class="w-3.5 h-3.5 shrink-0" />
                <span>
                  {battenStore.state.composerAnnotations.length}{" "}
                  {battenStore.state.composerAnnotations.length === 1 ? "Comment" : "Comments"}
                </span>
              </button>
              <Show when={commentsPopoverOpen()}>
                <div
                  role="dialog"
                  aria-label="Image comments"
                  class="absolute bottom-full left-0 mb-2 z-40 w-[328px] rounded-card border border-line bg-surface shadow-glass p-2 flex flex-col gap-1.5"
                >
                  <div class="px-1.5 py-0.5 flex items-center justify-between text-[11.5px] text-fg/80">
                    <span class="font-medium">Queued comments</span>
                    <button
                      type="button"
                      title="Clear all queued image comments"
                      onClick={() => {
                        battenStore.clearImageAnnotations();
                        setCommentsPopoverOpen(false);
                      }}
                      class="text-muted hover:text-fg transition-colors whitespace-nowrap"
                    >
                      Clear all
                    </button>
                  </div>
                  <div class="flex flex-col gap-1 max-h-60 overflow-y-auto">
                    <For each={battenStore.state.composerAnnotations}>
                      {(annotation) => (
                        <div class="rounded-control bg-surface-2/65 p-1.5 flex items-start gap-2 text-[12px]">
                          <Show when={annotation.cropPreviewUrl}>
                            <img
                              src={annotation.cropPreviewUrl!}
                              alt={annotation.imageName}
                              class="w-9 h-9 rounded-[4px] border border-line ring-1 ring-line/40 object-cover shrink-0 bg-bg"
                            />
                          </Show>
                          <button
                            type="button"
                            title={`Edit comment on ${annotation.imageName}`}
                            onClick={() => {
                              setCommentsPopoverOpen(false);
                              battenStore.openImageAnnotator({
                                sourceKey: annotation.sourceKey,
                                sourceAttachmentId: annotation.sourceAttachmentId,
                                src: annotation.imageSrc,
                                name: annotation.imageName,
                              });
                            }}
                            class="flex-1 min-w-0 text-left flex flex-col gap-0.5 hover:opacity-85 transition-opacity"
                          >
                            <span class="text-[11px] text-muted truncate">
                              {annotation.imageName}
                            </span>
                            <span class="text-fg leading-snug line-clamp-2 break-words">
                              {annotation.comment}
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove comment on ${annotation.imageName}`}
                            title={`Remove comment on ${annotation.imageName}`}
                            onClick={() => {
                              battenStore.removeImageAnnotation(annotation.id);
                              if (battenStore.state.composerAnnotations.length === 0) {
                                setCommentsPopoverOpen(false);
                              }
                            }}
                            class="w-5 h-5 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center shrink-0 transition-colors"
                          >
                            <CloseIcon class="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
            </div>
          </Show>
        </div>
      </Show>

      <div class="px-4 pt-3 pb-2.5 flex flex-col gap-2">
        <div class="relative min-w-0">
          <div
            ref={editorRef}
            contentEditable="plaintext-only"
            role="textbox"
            aria-multiline="true"
            aria-label="Message prompt"
            tabIndex={0}
            data-placeholder={placeholderText()}
            data-has-suggestion={activeEmptySuggestion() ? "true" : undefined}
            onCompositionStart={() => {
              isComposing = true;
              setComposingSignal(true);
            }}
            onCompositionEnd={() => {
              isComposing = false;
              setComposingSignal(false);
              syncDraftFromDom();
              detectActiveTrigger();
              refreshHistorySuggestion();
              if (editorRef) {
                editorHistory.record(captureEditorSnapshot(editorRef));
              }
            }}
            onBeforeInput={(event) => {
              if (event.inputType.startsWith("format")) {
                event.preventDefault();
              } else if (event.inputType === "historyUndo") {
                event.preventDefault();
                performUndo();
              } else if (event.inputType === "historyRedo") {
                event.preventDefault();
                performRedo();
              }
            }}
            onInput={() => {
              if (!isComposing) {
                syncDraftFromDom();
                detectActiveTrigger();
                refreshHistorySuggestion();
                if (editorRef) {
                  editorHistory.record(captureEditorSnapshot(editorRef));
                }
              }
            }}
            onKeyUp={(event) => {
              if (
                event.key === "ArrowLeft" ||
                event.key === "ArrowRight" ||
                event.key === "Home" ||
                event.key === "End"
              ) {
                detectActiveTrigger();
              }
            }}
            onClick={() => detectActiveTrigger()}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            class="batten-prompt-editor w-full bg-transparent text-[13.5px] leading-relaxed text-fg focus:outline-none focus-visible:outline-none"
          />
          <Show when={activeEmptySuggestion()}>
            {(suggestion) => (
              <div
                data-prompt-suggestion="true"
                class="pointer-events-none absolute inset-0 flex items-start gap-2 text-[13.5px] leading-relaxed text-subtle min-w-0 overflow-hidden"
              >
                <span class="truncate min-w-0">{suggestion()}</span>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label="Accept suggested prompt"
                  title="Insert suggested prompt (Tab or Right Arrow, Esc to dismiss)"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    acceptSuggestionText(suggestion());
                  }}
                  class="pointer-events-auto shrink-0 mt-0.5 rounded-chip border border-line bg-surface-2/90 hover:bg-surface-hover px-1.5 py-px font-mono text-[10px] leading-tight text-muted hover:text-fg transition-colors"
                >
                  Tab
                </button>
              </div>
            )}
          </Show>
        </div>
        <Show when={activeHistorySuffix()}>
          {(match) => (
            <div
              data-history-suggestion="true"
              class="flex items-center justify-between gap-2 rounded-control bg-surface-2/55 px-2.5 py-1 text-[11.5px] text-muted min-w-0"
            >
              <button
                type="button"
                tabIndex={-1}
                title="Insert matching prompt from history (Tab for all, Ctrl+Right for next word)"
                onMouseDown={(event) => {
                  event.preventDefault();
                  acceptSuggestionText(match().full);
                }}
                class="min-w-0 truncate text-left hover:text-fg transition-colors"
              >
                <span class="text-subtle">{match().prefix}</span>
                <span class="text-fg/85">{match().suffix}</span>
              </button>
              <span class="shrink-0 font-mono text-[10px] text-subtle">Tab</span>
            </div>
          )}
        </Show>

        <div class="flex items-center justify-between gap-2 min-w-0">
          <div class="flex items-center gap-1.5 relative shrink-0">
            <button
              ref={quickAddButtonRef}
              type="button"
              aria-label="Add context"
              title="Add context (files, folders, mentions, actions)"
              aria-expanded={battenStore.state.quickAddOpen}
              onClick={() => {
                const next = !battenStore.state.quickAddOpen;
                setActiveTrigger(null);
                battenStore.closeAllPopovers(next ? "quickAdd" : undefined);
                battenStore.setState("quickAddOpen", next);
              }}
              class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg flex items-center justify-center transition-colors"
            >
              <PlusIcon class="w-4 h-4" />
            </button>

            <Show when={battenStore.state.quickAddOpen}>
              <div
                ref={quickAddMenuRef}
                class={`absolute left-0 z-40 w-[196px] rounded-card bg-surface/97 backdrop-blur-[16px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 overflow-y-auto ${
                  props.placement === "bottom" ? "max-h-[240px]" : "max-h-[min(360px,calc(60dvh-56px))]"
                } ${popoverPlacementClass()}`}
              >
                <div class="px-2 py-1 text-[11px] font-medium text-subtle">Add Context</div>
                <button
                  type="button"
                  title="Attach files or images"
                  onClick={() => {
                    battenStore.setState("quickAddOpen", false);
                    fileInputRef?.click();
                  }}
                  class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-[12px] leading-[1.25] text-fg transition-colors text-left"
                >
                  <PaperclipIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                  <span>Files</span>
                </button>
                <button
                  type="button"
                  title="Reference a folder path"
                  onClick={() => void handlePickFolderContext()}
                  class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-[12px] leading-[1.25] text-fg transition-colors text-left"
                >
                  <FolderIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                  <span>Folder</span>
                </button>
                <button
                  type="button"
                  title="Mention workspace files, threads, or MCP servers (@)"
                  onClick={() => insertTriggerChar("@")}
                  class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-[12px] leading-[1.25] text-fg transition-colors text-left"
                >
                  <AtSignIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                  <span>Mentions</span>
                </button>
                <button
                  type="button"
                  title="Insert a slash action or skill (/)"
                  onClick={() => insertTriggerChar("/")}
                  class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center gap-2 text-[12px] leading-[1.25] text-fg transition-colors text-left"
                >
                  <SlashSquareIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                  <span>Actions</span>
                </button>

                <div class="pt-0.5 mt-0.5">
                  <button
                    type="button"
                    title="Manage MCP servers and tools in Settings"
                    onClick={() => {
                      battenStore.setState("quickAddOpen", false);
                      battenStore.openSettings("mcp");
                    }}
                    class="w-full px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 flex items-center justify-between gap-2 text-[12px] leading-[1.25] text-fg transition-colors text-left"
                  >
                    <span class="flex items-center gap-2 min-w-0">
                      <PlugIcon class="w-3.5 h-3.5 text-muted shrink-0" />
                      <span>MCP &amp; Tools</span>
                    </span>
                    <Show when={mcpServers().length > 0}>
                      <span class="font-mono text-[11px] text-subtle tabular-nums">
                        {mcpServers().length}
                      </span>
                    </Show>
                  </button>
                </div>
              </div>
            </Show>
          </div>

          <div class="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <button
              ref={modelButtonRef}
              type="button"
              aria-label="Model and effort"
              title="Choose AI model, reasoning effort, permissions, and usage"
              aria-expanded={battenStore.state.modelPopoverOpen}
              data-revealed={battenStore.state.modelPopoverOpen ? "true" : "false"}
              onClick={() => {
                const next = !battenStore.state.modelPopoverOpen;
                setActiveTrigger(null);
                battenStore.closeAllPopovers(next ? "model" : undefined);
                battenStore.setState("modelPopoverOpen", next);
              }}
              class="h-7 rounded-pill px-2 sm:px-2.5 text-[12px] leading-none text-muted hover:text-fg hover:bg-surface-2 inline-flex items-center gap-1.5 transition-colors min-w-0"
            >
              <Show when={activeProfile()}>
                {(profile) => (
                  <ProviderLogo profile={profile()} class="w-3.5 h-3.5 text-fg shrink-0" />
                )}
              </Show>
              <span class="font-medium text-fg truncate max-w-[140px] sm:max-w-none">{activeModelLabel()}</span>
              <Show
                when={(() => {
                  const profile = activeProfile();
                  if (!profile) {
                    return null;
                  }
                  const supported = resolveModelSupportedEfforts(
                    profile,
                    battenStore.state.selectedModel,
                  );
                  if (supported.length <= 1) {
                    return null;
                  }
                  const resolved = clampEffortToSupported(
                    battenStore.state.selectedEffort,
                    supported,
                  );
                  return resolved ? formatEffortDisplayLabel(resolved) : null;
                })()}
              >
                {(label) => <span class="shrink-0">{label()}</span>}
              </Show>
              <Show
                when={resolveLowQuotaIndicator(
                  battenStore.state.usageReport,
                  battenStore.state.selectedProfileId,
                  battenStore.state.selectedModel,
                )}
              >
                {(quota) => (
                  <span
                    title={quota().tooltip}
                    aria-label={quota().tooltip}
                    data-quota-level={quota().level}
                    class={`inline-flex items-center shrink-0 ${
                      quota().level === "critical" ? "text-bad" : "text-warn"
                    }`}
                  >
                    <GaugeIcon class="w-3.5 h-3.5" />
                  </span>
                )}
              </Show>
              <ChevronDownIcon
                class={`w-3.5 h-3.5 text-subtle shrink-0 transition-transform duration-150 ${
                  battenStore.state.modelPopoverOpen ? "rotate-180 text-fg" : ""
                }`}
              />
            </button>

            <div class="flex items-center gap-1.5 shrink-0">
              <Show when={isStreaming() && hasDraftOrAttachments()}>
                <button
                  type="button"
                  aria-label="Stop streaming"
                  title="Stop generating"
                  onClick={() => void battenStore.stopActiveTurn()}
                  class="w-7 h-7 rounded-pill bg-surface-2 hover:bg-surface-hover text-fg flex items-center justify-center transition-colors"
                >
                  <span class="w-2.5 h-2.5 bg-fg rounded-[2px]" />
                </button>
              </Show>
              <Show
                when={isStreaming() && !hasDraftOrAttachments()}
                fallback={
                  <button
                    type="button"
                    aria-label={
                      isStreaming()
                        ? battenStore.state.settings.followUpBehavior === "interrupt"
                          ? "Interrupt"
                          : "Queue"
                        : "Send message"
                    }
                    title={
                      isStreaming()
                        ? battenStore.state.settings.followUpBehavior === "interrupt"
                          ? "Interrupt"
                          : "Queue"
                        : "Send message"
                    }
                    onClick={() => {
                      setActiveTrigger(null);
                      syncDraftFromDom();
                      void battenStore.submitPrompt();
                    }}
                    class="w-7 h-7 rounded-pill bg-action text-action-fg flex items-center justify-center hover:opacity-90 transition-opacity"
                  >
                    <ArrowUpIcon class="w-3.5 h-3.5" />
                  </button>
                }
              >
                <button
                  type="button"
                  aria-label="Stop streaming"
                  title="Stop generating"
                  onClick={() => void battenStore.stopActiveTurn()}
                  class="w-7 h-7 rounded-pill bg-action text-action-fg flex items-center justify-center hover:opacity-90 transition-opacity"
                >
                  <span class="w-2.5 h-2.5 bg-action-fg rounded-[2px]" />
                </button>
              </Show>
            </div>
          </div>
        </div>
      </div>

      <Show when={activeTrigger()?.kind === "/" && slashItems().length > 0}>
        <div
          ref={menuContainerRef}
          role="listbox"
          aria-label="Actions and skills"
          onPointerMove={() => {
            ignoreMenuPointerHover = false;
          }}
          class={`absolute left-0 right-0 z-40 rounded-card bg-surface/97 backdrop-blur-[16px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 max-h-[256px] sm:max-h-[min(400px,56dvh)] overflow-y-auto flex flex-col gap-0.5 ${popoverPlacementClass()}`}
        >
          <For each={slashItems()}>
            {(item, index) => (
              <button
                type="button"
                role="option"
                aria-selected={index() === activeIndex()}
                data-menu-index={index()}
                onMouseEnter={() => {
                  if (!ignoreMenuPointerHover) {
                    setActiveIndex(index());
                  }
                }}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applySlashItem(item);
                }}
                class={`w-full px-2 py-1 min-h-[26px] rounded-control flex items-center gap-2 text-left ${
                  index() === activeIndex() ? "bg-surface-hover" : ""
                }`}
              >
                {renderSlashItemIcon(item)}
                <span class="flex items-baseline gap-2 min-w-0 flex-1">
                  <span class="text-[12px] leading-[1.25] font-medium text-fg shrink-0 whitespace-nowrap">
                    <HighlightedText text={item.name} query={activeTrigger()?.query ?? ""} />
                  </span>
                  <span class="text-[11.5px] leading-[1.25] text-subtle batten-truncate-baseline flex-1 min-w-0">
                    <HighlightedText text={item.description} query={activeTrigger()?.query ?? ""} />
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

      <Show when={activeTrigger()?.kind === "@" && (mentionItems().length > 0 || workspaceLoading())}>
        <div
          ref={menuContainerRef}
          role="listbox"
          aria-label="Mentions"
          onPointerMove={() => {
            ignoreMenuPointerHover = false;
          }}
          class={`absolute left-0 right-0 z-40 rounded-card bg-surface/97 backdrop-blur-[16px] border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 max-h-[256px] sm:max-h-[296px] overflow-y-auto flex flex-col gap-1 ${popoverPlacementClass()}`}
        >
          <Show when={workspaceLoading()}>
            <div class="px-2 py-1 text-[12px]" aria-busy="true">
              <span class="batten-shimmer-text">Searching files</span>
            </div>
          </Show>
          <For each={mentionGroups()}>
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
                      aria-selected={item.flatIndex === activeIndex()}
                      data-menu-index={item.flatIndex}
                      onMouseEnter={() => {
                        if (!ignoreMenuPointerHover) {
                          setActiveIndex(item.flatIndex);
                        }
                      }}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        applyMentionItem(item);
                      }}
                      class={`w-full px-2 py-1 min-h-[26px] rounded-control flex items-center gap-2 text-left ${
                        item.flatIndex === activeIndex() ? "bg-surface-hover" : ""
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
                          <HighlightedText text={item.label} query={activeTrigger()?.query ?? ""} />
                        </span>
                        <span
                          class={`text-[11.5px] text-subtle batten-truncate-baseline flex-1 min-w-0 ${
                            item.group === "Files & Folders" ? "font-mono" : ""
                          }`}
                        >
                          <HighlightedText text={item.subtitle} query={activeTrigger()?.query ?? ""} />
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

      <Show when={battenStore.state.modelPopoverOpen}>
        <ModelEffortPopover anchorEl={() => modelButtonRef} placement={props.placement} />
      </Show>
    </div>
  );
}

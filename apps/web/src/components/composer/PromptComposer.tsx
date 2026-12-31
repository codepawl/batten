import { formatModelDisplayName } from "@batten/protocol";
import {
  createEffect,
  createMemo,
  createSignal,
  type JSX,
  lazy,
  onCleanup,
  onMount,
  Show,
  Suspense,
} from "solid-js";
import { pickFolder } from "../../lib/api";
import { attachDismissHandlers } from "../../lib/dismiss";
import { EditorHistory } from "../../lib/editor-history";
import {
  type DraggedSessionPayload,
  formatSessionMentionValue,
  truncateSessionChipLabel,
} from "../../lib/session-dnd";
import { resolveProjectDisplayDirectory } from "../../lib/types";
import { basenameOfPath, battenStore } from "../../state/store";
import { AttachmentStrip } from "./AttachmentStrip";

const ModelEffortPopover = lazy(() =>
  import("../overlays/ModelEffortPopover").then((mod) => ({ default: mod.ModelEffortPopover })),
);
import {
  type ActiveTrigger,
  buildMentionMenuItems,
  buildSlashMenuItems,
  collectMcpServers,
  groupMentionItems,
  type MentionMenuItem,
  type SlashMenuItem,
} from "./composer-actions";
import { handleComposerKeyDown } from "./composer-keydown";
import { ComposerDropZone } from "./ComposerDropZone";
import { ComposerEditorArea } from "./ComposerEditorArea";
import { ComposerToolbar } from "./ComposerToolbar";
import {
  captureEditorSnapshot,
  detectTriggerAtSelection,
  insertPastedTextIntoEditor,
  insertTokenIntoEditor,
  insertTriggerSymbolIntoEditor,
  populateEditorFromValue,
  replaceTriggerRangeWithToken,
  restoreEditorSnapshot,
  serializeEditor,
} from "./editor-dom";
import { TriggerPopovers } from "./TriggerPopovers";
import { usePromptHistory } from "./usePromptHistory";
import { useWorkspaceSearch } from "./useWorkspaceSearch";

export function PromptComposer(props: {
  placement: "top" | "bottom";
  workingDirectory: () => string;
  placeholder?: string;
  autoFocus?: boolean;
  isStreaming?: () => boolean;
  topBanner?: JSX.Element;
}) {
  let editorRef: HTMLDivElement | undefined;
  let fileInputRef: HTMLInputElement | undefined;
  let modelButtonRef: HTMLButtonElement | undefined;
  let menuContainerRef: HTMLDivElement | undefined;

  let isComposing = false;
  let lastSyncedDraft = "";
  let ignoreMenuPointerHover = false;
  const editorHistory = new EditorHistory(100, 450);

  const [activeTrigger, setActiveTrigger] = createSignal<ActiveTrigger | null>(null);
  const [activeIndex, setActiveIndex] = createSignal(0);
  const { workspaceEntries, workspaceLoading } = useWorkspaceSearch({
    getActiveTrigger: activeTrigger,
    workingDirectory: props.workingDirectory,
    onTriggerChange: () => {
      ignoreMenuPointerHover = false;
    },
  });

  const isStreaming = () => Boolean(props.isStreaming?.());
  const hasDraftOrAttachments = createMemo(
    () =>
      battenStore.state.composerDraft.trim().length > 0 ||
      battenStore.state.composerAttachments.length > 0 ||
      battenStore.state.composerAnnotations.length > 0 ||
      battenStore.state.diffComments.length > 0 ||
      battenStore.state.quotedSnippets.length > 0,
  );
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
    return model ? formatModelDisplayName(model) : "Select AI";
  });
  const mcpServers = createMemo(() => collectMcpServers(battenStore.state.mcpDrift));
  const slashItems = createMemo<SlashMenuItem[]>(() => {
    const trigger = activeTrigger();
    if (!trigger || trigger.kind !== "/") {
      return [];
    }
    return buildSlashMenuItems(
      trigger.query,
      battenStore.state.installedSkills,
      battenStore.state.settings.experienceProfile,
    );
  });
  const mentionItems = createMemo<MentionMenuItem[]>(() => {
    const trigger = activeTrigger();
    if (!trigger || trigger.kind !== "@") {
      return [];
    }
    return buildMentionMenuItems({
      rawQuery: trigger.query,
      workspaceEntries: workspaceEntries(),
      threads: battenStore.state.threads,
      activeView: battenStore.state.view,
      activeThreadId: battenStore.state.activeThreadId,
      mcpServers: mcpServers(),
      resolveFolderLabel: (workingDirectory) =>
        battenStore.isScratchDirectory(workingDirectory)
          ? "General"
          : basenameOfPath(resolveProjectDisplayDirectory(workingDirectory)),
    });
  });
  const mentionGroups = createMemo(() => groupMentionItems(mentionItems()));

  const syncDraftFromDom = () => {
    if (!editorRef) {
      return;
    }
    const serialized = serializeEditor(editorRef);
    lastSyncedDraft = serialized;
    battenStore.setState("composerDraft", serialized);
  };

  const history = usePromptHistory({
    getEditorRef: () => editorRef,
    getIsComposing: () => isComposing,
    getActiveTrigger: activeTrigger,
    isStreaming,
    workingDirectory: props.workingDirectory,
    editorHistory,
    syncDraftFromDom,
  });

  const resetEditorDom = (value: string) => {
    if (!editorRef) {
      return;
    }
    populateEditorFromValue(editorRef, value, (threadId) =>
      battenStore.resolveThreadTitle(threadId),
    );
    lastSyncedDraft = value;
    editorHistory.reset(captureEditorSnapshot(editorRef));
  };

  const detectActiveTrigger = () => {
    if (!editorRef || isComposing) {
      return;
    }
    const next = detectTriggerAtSelection(editorRef);
    setActiveTrigger(next);
    if (next) {
      setActiveIndex(0);
    }
  };

  const applyHistorySnapshot = (snapshot: ReturnType<EditorHistory["undo"]>) => {
    if (!editorRef || !snapshot) {
      return;
    }
    restoreEditorSnapshot(editorRef, snapshot);
    editorRef.focus();
    setActiveTrigger(null);
    syncDraftFromDom();
    detectActiveTrigger();
  };

  const performUndo = () => applyHistorySnapshot(editorHistory.undo());
  const performRedo = () => applyHistorySnapshot(editorHistory.redo());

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
    menuContainerRef?.querySelector<HTMLElement>(`[data-menu-index="${index}"]`)?.scrollIntoView({
      block: "nearest",
    });
  });

  onMount(() => {
    if (battenStore.state.composerDraft) {
      resetEditorDom(battenStore.state.composerDraft);
    } else if (editorRef) {
      editorHistory.reset(captureEditorSnapshot(editorRef));
    }
    if (props.autoFocus) {
      queueMicrotask(() => editorRef?.focus());
    }
  });

  const recordSnapshot = () => {
    if (editorRef) {
      editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
    }
  };

  const replaceTriggerWithToken = (
    kind: MentionMenuItem["kind"],
    value: string,
    label: string,
  ) => {
    const trigger = activeTrigger();
    if (!editorRef || !trigger) {
      return;
    }
    recordSnapshot();
    replaceTriggerRangeWithToken(trigger, kind, value, label);
    setActiveTrigger(null);
    editorRef.focus();
    syncDraftFromDom();
    recordSnapshot();
  };

  const insertTokenAtCaret = (
    kind: MentionMenuItem["kind"],
    value: string,
    label: string,
  ) => {
    if (!editorRef) {
      return;
    }
    recordSnapshot();
    insertTokenIntoEditor(editorRef, kind, value, label);
    syncDraftFromDom();
    recordSnapshot();
  };

  const insertTriggerChar = (symbol: "@" | "/") => {
    battenStore.setState("quickAddOpen", false);
    if (!editorRef) {
      return;
    }
    recordSnapshot();
    insertTriggerSymbolIntoEditor(editorRef, symbol);
    syncDraftFromDom();
    detectActiveTrigger();
    recordSnapshot();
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
    recordSnapshot();
    insertPastedTextIntoEditor(editorRef, rawPastedText, (threadId) =>
      battenStore.resolveThreadTitle(threadId),
    );
    syncDraftFromDom();
    detectActiveTrigger();
    recordSnapshot();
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

  const handleDropSession = (droppedSession: DraggedSessionPayload) => {
    if (
      battenStore.state.view === "thread" &&
      droppedSession.threadId === battenStore.state.activeThreadId
    ) {
      battenStore.showToast("Already in this session");
      return;
    }
    const tokenValue = formatSessionMentionValue(droppedSession.threadId);
    insertTokenAtCaret("session", tokenValue, truncateSessionChipLabel(droppedSession.title));
    const latestChip = editorRef?.querySelector<HTMLElement>(
      `[data-token-value="${tokenValue}"]`,
    );
    if (latestChip) {
      latestChip.title = droppedSession.title;
    }
  };

  const popoverPlacementClass = () =>
    props.placement === "bottom" ? "top-[calc(100%+8px)]" : "bottom-[calc(100%+8px)]";

  const keyDownContext = {
    isComposing: () => isComposing,
    getActiveTrigger: activeTrigger,
    setActiveTrigger,
    getSlashItems: slashItems,
    getMentionItems: mentionItems,
    getActiveIndex: activeIndex,
    setActiveIndex,
    onIgnorePointerHover: () => {
      ignoreMenuPointerHover = true;
    },
    applySlashItem,
    applyMentionItem,
    performUndo,
    performRedo,
    getActiveEmptySuggestion: history.activeEmptySuggestion,
    getActiveHistorySuffix: history.activeHistorySuffix,
    setDismissedHistoryText: history.setDismissedHistoryText,
    acceptSuggestionText: history.acceptSuggestionText,
    acceptNextHistoryWord: history.acceptNextHistoryWord,
    isStreaming,
    syncDraftFromDom,
  };

  return (
    <ComposerDropZone
      placement={props.placement}
      onDropSession={handleDropSession}
      onDropFiles={(files) => void battenStore.addComposerFiles(files)}
    >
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
      <AttachmentStrip />

      <div class="px-4 pt-3 pb-2.5 flex flex-col gap-2">
        <ComposerEditorArea
          onEditorRef={(el) => {
            editorRef = el;
          }}
          placeholderText={placeholderText}
          activeEmptySuggestion={history.activeEmptySuggestion}
          activeHistorySuffix={history.activeHistorySuffix}
          onCompositionStart={() => {
            isComposing = true;
            history.setComposingSignal(true);
          }}
          onCompositionEnd={() => {
            isComposing = false;
            history.setComposingSignal(false);
            syncDraftFromDom();
            detectActiveTrigger();
            history.refreshHistorySuggestion();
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
              history.refreshHistorySuggestion();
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
          onKeyDown={(event) => handleComposerKeyDown(event, keyDownContext)}
          onAcceptSuggestion={(text) => history.acceptSuggestionText(text)}
        />

        <ComposerToolbar
          placement={props.placement}
          popoverPlacementClass={popoverPlacementClass}
          activeProfile={activeProfile}
          activeModelLabel={activeModelLabel}
          mcpServerCount={() => mcpServers().length}
          isStreaming={isStreaming}
          hasDraftOrAttachments={hasDraftOrAttachments}
          onModelButtonRef={(el) => {
            modelButtonRef = el;
          }}
          onBeforeOpenPopover={() => setActiveTrigger(null)}
          onAttachFiles={() => fileInputRef?.click()}
          onPickFolder={() => void handlePickFolderContext()}
          onInsertTrigger={insertTriggerChar}
          onSubmit={() => {
            setActiveTrigger(null);
            syncDraftFromDom();
            void battenStore.submitPrompt();
          }}
        />
      </div>

      <TriggerPopovers
        activeTrigger={activeTrigger}
        activeIndex={activeIndex}
        slashItems={slashItems}
        mentionItems={mentionItems}
        mentionGroups={mentionGroups}
        workspaceLoading={workspaceLoading}
        popoverPlacementClass={popoverPlacementClass}
        onMenuRef={(el) => {
          menuContainerRef = el;
        }}
        onPointerMove={() => {
          ignoreMenuPointerHover = false;
        }}
        onHoverIndex={(index) => {
          if (!ignoreMenuPointerHover) {
            setActiveIndex(index);
          }
        }}
        onSelectSlashItem={applySlashItem}
        onSelectMentionItem={applyMentionItem}
      />

      <Show when={battenStore.state.modelPopoverOpen}>
        <Suspense fallback={null}>
          <ModelEffortPopover anchorEl={() => modelButtonRef} placement={props.placement} />
        </Suspense>
      </Show>
    </ComposerDropZone>
  );
}

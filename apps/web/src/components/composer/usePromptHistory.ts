import { createMemo, createSignal, onCleanup } from "solid-js";
import { fetchPromptHistory } from "../../lib/api";
import type { EditorHistory } from "../../lib/editor-history";
import { battenStore } from "../../state/store";
import type { ActiveTrigger } from "./composer-actions";
import {
  captureEditorSnapshot,
  editorHasOnlyPlainText,
  restoreEditorSnapshot,
} from "./editor-dom";

export interface PromptHistorySuffix {
  full: string;
  prefix: string;
  suffix: string;
}

export interface UsePromptHistoryOptions {
  getEditorRef: () => HTMLDivElement | undefined;
  getIsComposing: () => boolean;
  getActiveTrigger: () => ActiveTrigger | null;
  isStreaming: () => boolean;
  workingDirectory: () => string;
  editorHistory: EditorHistory;
  syncDraftFromDom: () => void;
}

export function usePromptHistory(options: UsePromptHistoryOptions) {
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
      options.isStreaming() ||
      options.getActiveTrigger() !== null ||
      composingSignal() ||
      battenStore.state.composerDraft.length > 0
    ) {
      return null;
    }
    return battenStore.getActivePromptSuggestion(battenStore.state.activeThreadId);
  });

  const activeHistorySuffix = createMemo<PromptHistorySuffix | null>(() => {
    if (
      !battenStore.state.settings.promptSuggestionsEnabled ||
      options.getActiveTrigger() !== null ||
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

  const refreshHistorySuggestion = () => {
    if (historyFetchTimer) {
      clearTimeout(historyFetchTimer);
      historyFetchTimer = null;
    }
    if (
      !battenStore.state.settings.promptSuggestionsEnabled ||
      options.getIsComposing() ||
      options.getActiveTrigger() !== null ||
      !editorHasOnlyPlainText(options.getEditorRef())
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
    const cacheKey = `${battenStore.state.activeThreadId ?? ""}\0${options.workingDirectory()}\0${draft.toLowerCase()}`;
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
        cwd: options.workingDirectory() || null,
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
    const editorRef = options.getEditorRef();
    if (!editorRef || !text) {
      return;
    }
    restoreEditorSnapshot(editorRef, {
      segments: [{ type: "text", text }],
      caretOffset: text.length,
    });
    editorRef.focus();
    options.syncDraftFromDom();
    options.editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
    setHistorySuggestion(null);
    setDismissedHistoryText(null);
  };

  const acceptNextHistoryWord = () => {
    const match = activeHistorySuffix();
    const editorRef = options.getEditorRef();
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
    options.syncDraftFromDom();
    options.editorHistory.record(captureEditorSnapshot(editorRef), { force: true });
  };

  return {
    activeEmptySuggestion,
    activeHistorySuffix,
    setComposingSignal,
    setDismissedHistoryText,
    refreshHistorySuggestion,
    acceptSuggestionText,
    acceptNextHistoryWord,
  };
}

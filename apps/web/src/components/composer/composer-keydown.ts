import { battenStore } from "../../state/store";
import type { ActiveTrigger, MentionMenuItem, SlashMenuItem } from "./composer-actions";
import type { PromptHistorySuffix } from "./usePromptHistory";

export interface ComposerKeyDownContext {
  isComposing: () => boolean;
  getActiveTrigger: () => ActiveTrigger | null;
  setActiveTrigger: (trigger: ActiveTrigger | null) => void;
  getSlashItems: () => SlashMenuItem[];
  getMentionItems: () => MentionMenuItem[];
  getActiveIndex: () => number;
  setActiveIndex: (updater: (previous: number) => number) => void;
  onIgnorePointerHover: () => void;
  applySlashItem: (item: SlashMenuItem) => void;
  applyMentionItem: (item: MentionMenuItem) => void;
  performUndo: () => void;
  performRedo: () => void;
  getActiveEmptySuggestion: () => string | null;
  getActiveHistorySuffix: () => PromptHistorySuffix | null;
  setDismissedHistoryText: (value: string | null) => void;
  acceptSuggestionText: (text: string) => void;
  acceptNextHistoryWord: () => void;
  isStreaming: () => boolean;
  syncDraftFromDom: () => void;
}

export function handleComposerKeyDown(
  event: KeyboardEvent,
  ctx: ComposerKeyDownContext,
): void {
  if (ctx.isComposing() || event.isComposing) {
    return;
  }
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const loweredKey = event.key.toLowerCase();
    if (loweredKey === "z" && !event.shiftKey) {
      event.preventDefault();
      ctx.performUndo();
      return;
    }
    if ((loweredKey === "z" && event.shiftKey) || (loweredKey === "y" && !event.shiftKey)) {
      event.preventDefault();
      ctx.performRedo();
      return;
    }
  }
  const trigger = ctx.getActiveTrigger();
  if (trigger) {
    const slashItems = ctx.getSlashItems();
    const mentionItems = ctx.getMentionItems();
    const itemCount = trigger.kind === "/" ? slashItems.length : mentionItems.length;
    if (event.key === "Escape") {
      event.preventDefault();
      ctx.setActiveTrigger(null);
      return;
    }
    if (itemCount > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        ctx.onIgnorePointerHover();
        ctx.setActiveIndex((previous) => (previous + 1) % itemCount);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        ctx.onIgnorePointerHover();
        ctx.setActiveIndex((previous) => (previous - 1 + itemCount) % itemCount);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const activeIndex = ctx.getActiveIndex();
        if (trigger.kind === "/") {
          const chosen = slashItems[activeIndex];
          if (chosen) {
            ctx.applySlashItem(chosen);
          }
        } else {
          const chosen = mentionItems[activeIndex];
          if (chosen) {
            ctx.applyMentionItem(chosen);
          }
        }
        return;
      }
    }
  } else {
    const emptySuggestion = ctx.getActiveEmptySuggestion();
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
        ctx.acceptSuggestionText(emptySuggestion);
        return;
      }
    }
    const historyMatch = ctx.getActiveHistorySuffix();
    if (historyMatch) {
      if (event.key === "Escape") {
        event.preventDefault();
        ctx.setDismissedHistoryText(historyMatch.full);
        return;
      }
      if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        ctx.acceptSuggestionText(historyMatch.full);
        return;
      }
      if (event.key === "ArrowRight" && (event.ctrlKey || event.metaKey) && !event.shiftKey) {
        event.preventDefault();
        ctx.acceptNextHistoryWord();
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
    ctx.isStreaming() &&
    ((sendShortcut === "ctrl_enter" && isAltEnter) ||
      (sendShortcut !== "ctrl_enter" && isCtrlEnter));
  if (isPrimarySend || isInvertSend) {
    event.preventDefault();
    ctx.setActiveTrigger(null);
    ctx.syncDraftFromDom();
    const defaultFollowUp = battenStore.state.settings.followUpBehavior ?? "queue";
    const midTurnBehavior = ctx.isStreaming()
      ? isInvertSend
        ? defaultFollowUp === "queue"
          ? "interrupt"
          : "queue"
        : defaultFollowUp
      : undefined;
    void battenStore.submitPrompt(undefined, midTurnBehavior ? { midTurnBehavior } : undefined);
  }
}

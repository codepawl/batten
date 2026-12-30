import { createEffect, For, onCleanup, Show } from "solid-js";
import { attachDismissHandlers } from "../../lib/dismiss";
import { formatGuidedReceiptSummary } from "../../lib/experience-profile";
import type { SessionNode, ThreadRecord, TurnDecisionItem, TurnReceiptView } from "../../lib/types";
import { battenStore } from "../../state/store";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ForkIcon,
  MoreIcon,
  RetryIcon,
  UndoIcon,
} from "../Icons";
import { ProviderLogo, type ProviderBrand } from "../ProviderLogo";
import { ReceiptCrossCheckSection } from "./ReceiptCrossCheckSection";
import { ReceiptDecisionsSection } from "./ReceiptDecisionsSection";
import { ReceiptMemorySection } from "./ReceiptMemorySection";
import { focusComposerEditor, formatTimeShort } from "./timeline-mapper";

export interface AssistantFooterBarProps {
  assistant: SessionNode;
  text: string;
  modelLabel: string;
  modelBrand: ProviderBrand;
  activeThread: ThreadRecord | null;
  isMessageMenuOpen: boolean;
  isForkMenuOpen: boolean;
  onToggleForkMenu: () => void;
  onCloseForkMenu: () => void;
  receiptExpanded: boolean;
  onToggleReceipt: () => void;
  onCopy: (text: string) => void;
  findPrecedingUserNode: () => SessionNode | null;
}

export function AssistantFooterBar(props: AssistantFooterBarProps) {
  let forkMenuContainer: HTMLDivElement | undefined;
  let forkMenuButton: HTMLButtonElement | undefined;

  createEffect(() => {
    if (!props.isForkMenuOpen) {
      return;
    }
    const cleanup = attachDismissHandlers(
      () => [forkMenuContainer, forkMenuButton],
      () => props.onCloseForkMenu(),
    );
    onCleanup(cleanup);
  });

  const rawReceipt = () => props.assistant.payload["receipt"] as TurnReceiptView | undefined;
  const recalledMemory = () => rawReceipt()?.recalledMemory ?? [];
  const learnedCount = () => rawReceipt()?.learnedCount ?? 0;
  const decisions = () => rawReceipt()?.decisions ?? [];
  const crossCheck = () => rawReceipt()?.crossCheck;
  const escalation = () => rawReceipt()?.escalation;
  const hasMemoryInfo = () => recalledMemory().length > 0 || learnedCount() > 0;
  const hasReceipt = () => {
    const receipt = rawReceipt();
    return Boolean(
      receipt &&
        (receipt.totalActions > 0 ||
          hasMemoryInfo() ||
          decisions().length > 0 ||
          crossCheck() ||
          escalation()),
    );
  };
  const isReceiptExpanded = () => hasReceipt() && props.receiptExpanded;

  const handleSwitchAlternative = (item: TurnDecisionItem) => {
    const fileSuffix = item.file ? ` (${item.file})` : "";
    battenStore.setState(
      "composerDraft",
      `Switch "${item.topic}" from "${item.chosen}" to "${item.alternative}"${fileSuffix}.`,
    );
    battenStore.showToast("Drafted switch prompt, press Enter to send");
    focusComposerEditor();
  };

  const receiptSummary = () => {
    const receipt = rawReceipt();
    const parts: string[] = [];
    let hasCommandFailure = false;
    if (receipt && receipt.totalActions > 0) {
      if (battenStore.state.settings.experienceProfile === "guided") {
        parts.push(
          formatGuidedReceiptSummary({
            filesEdited: receipt.filesEdited,
            verifyStatus: receipt.verifyStatus,
            commandsRun: receipt.commandsRun,
          }),
        );
        hasCommandFailure = receipt.commandsRun.some(
          (cmd) => !cmd.passed || (cmd.exitCode !== null && cmd.exitCode !== 0),
        );
      } else {
        if (receipt.filesRead.length > 0) {
          parts.push(`${receipt.filesRead.length} read`);
        }
        if (receipt.filesEdited.length > 0) {
          parts.push(`${receipt.filesEdited.length} edited`);
        }
        if (receipt.commandsRun.length > 0) {
          const failedCmd = receipt.commandsRun.find(
            (cmd) => !cmd.passed || (cmd.exitCode !== null && cmd.exitCode !== 0),
          );
          hasCommandFailure = Boolean(failedCmd);
          const exitSuffix =
            failedCmd && failedCmd.exitCode !== null ? ` (exit ${failedCmd.exitCode})` : "";
          parts.push(
            `${receipt.commandsRun.length} ${receipt.commandsRun.length === 1 ? "cmd" : "cmds"}${exitSuffix}`,
          );
        }
      }
    }
    const verifyLabel =
      receipt && receipt.totalActions > 0
        ? receipt.verifyStatus === "passed"
          ? receipt.verifySummary ?? "Verified"
          : receipt.verifyStatus === "failed"
            ? receipt.verifySummary ?? "Checks failed"
            : receipt.unverifiedEditsWarning
              ? "Unverified"
              : ""
        : "";
    const memoryLabel =
      recalledMemory().length > 0
        ? `${recalledMemory().length} ${recalledMemory().length === 1 ? "rule" : "rules"}`
        : "";
    if (memoryLabel) {
      parts.push(memoryLabel);
    }
    if (learnedCount() > 0) {
      parts.push(`+${learnedCount()} learned`);
    }
    if (decisions().length > 0) {
      const noun =
        battenStore.state.settings.experienceProfile === "guided"
          ? decisions().length === 1
            ? "choice"
            : "choices"
          : decisions().length === 1
            ? "decision"
            : "decisions";
      parts.push(`${decisions().length} ${noun}`);
    }
    if (escalation()) {
      parts.push(`Escalated -> ${escalation()!.toModel}`);
    }
    if (crossCheck()) {
      const cc = crossCheck()!;
      parts.push(cc.autoFixed ? `Checked, fixed` : `Checked by ${cc.checkerModel}`);
    }
    return {
      parts,
      verifyLabel,
      hasFailure: hasCommandFailure || receipt?.verifyStatus === "failed",
    };
  };

  const canWorktree = () =>
    Boolean(
      props.activeThread && !battenStore.isScratchDirectory(props.activeThread.workingDirectory),
    );

  return (
    <>
      <div
        class={`flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-[11px] text-subtle pt-0.5 transition-opacity ${
          props.isMessageMenuOpen ||
          props.isForkMenuOpen ||
          isReceiptExpanded() ||
          receiptSummary().hasFailure
            ? "opacity-100"
            : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
        }`}
      >
        <div class="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            aria-label="Copy"
            title="Copy"
            onClick={() => props.onCopy(props.text)}
            class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
          >
            <CopyIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Retry"
            title="Retry"
            onClick={() => {
              const targetUser = props.findPrecedingUserNode();
              if (targetUser) {
                void battenStore.submitPrompt(String(targetUser.payload["text"] ?? ""), {
                  retryFromUserNodeId: targetUser.id,
                });
              }
            }}
            class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
          >
            <RetryIcon class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            aria-label="Undo turn"
            title="Undo turn (restore files & prompt)"
            onClick={() => {
              const threadId = battenStore.state.activeThreadId;
              const targetUser = props.findPrecedingUserNode();
              if (threadId && targetUser) {
                void battenStore.handleTimeTravelUndo(threadId, targetUser.id);
              }
            }}
            class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
          >
            <UndoIcon class="w-3.5 h-3.5" />
          </button>
          <div class="relative inline-flex items-center">
            <button
              ref={(node) => {
                forkMenuButton = node;
              }}
              type="button"
              aria-label="Fork here"
              title="Fork here"
              aria-haspopup="menu"
              aria-expanded={props.isForkMenuOpen}
              onClick={(event) => {
                event.stopPropagation();
                battenStore.closeAllPopovers();
                props.onToggleForkMenu();
              }}
              class="w-6 h-6 rounded-control hover:bg-surface-2 hover:text-fg flex items-center justify-center transition-colors"
            >
              <ForkIcon class="w-3.5 h-3.5" />
            </button>
            <Show when={props.isForkMenuOpen}>
              <div
                ref={(node) => {
                  forkMenuContainer = node;
                }}
                role="menu"
                aria-label="Fork options"
                class="absolute bottom-full left-0 mb-1.5 z-40 w-[184px] rounded-card bg-surface border border-glass-border ring-1 ring-glass-ring shadow-glass p-1 flex flex-col gap-0.5 text-[12px] leading-[1.25] whitespace-nowrap"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const targetThreadId = battenStore.state.activeThreadId;
                    const targetNodeId = props.assistant.id;
                    props.onCloseForkMenu();
                    if (targetThreadId && targetNodeId) {
                      void battenStore.handleQuickFork({
                        threadId: targetThreadId,
                        fromNodeId: targetNodeId,
                        workspaceMode: "current",
                      });
                    }
                  }}
                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 text-left text-fg transition-colors"
                >
                  Fork in Current Folder
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canWorktree()}
                  title={
                    canWorktree()
                      ? "Creates a separate Git worktree so file edits stay isolated."
                      : "Requires a Git repository"
                  }
                  onClick={() => {
                    const targetThreadId = battenStore.state.activeThreadId;
                    const targetNodeId = props.assistant.id;
                    props.onCloseForkMenu();
                    if (targetThreadId && targetNodeId) {
                      void battenStore.handleQuickFork({
                        threadId: targetThreadId,
                        fromNodeId: targetNodeId,
                        workspaceMode: "auto-worktree",
                      });
                    }
                  }}
                  class="px-2 py-1 min-h-[26px] rounded-control hover:bg-surface-2 disabled:opacity-45 disabled:hover:bg-transparent disabled:cursor-not-allowed text-left text-fg transition-colors"
                >
                  Fork in New Git Worktree
                </button>
              </div>
            </Show>
          </div>
          <button
            type="button"
            aria-label="More"
            title="More"
            aria-haspopup="menu"
            aria-expanded={props.isMessageMenuOpen}
            onClick={(event) => {
              event.stopPropagation();
              if (props.isMessageMenuOpen) {
                battenStore.setState("contextMenu", null);
                return;
              }
              const rect = event.currentTarget.getBoundingClientRect();
              const precedingUser = props.findPrecedingUserNode();
              battenStore.closeAllPopovers("context");
              battenStore.setState("contextMenu", {
                kind: "message",
                x: rect.left,
                y: rect.bottom + 6,
                anchorRect: {
                  top: rect.top,
                  bottom: rect.bottom,
                  left: rect.left,
                  right: rect.right,
                },
                threadId: battenStore.state.activeThreadId ?? undefined,
                messageNodeId: props.assistant.id,
                messageText: props.text,
                turnUserNodeId: precedingUser?.id,
              });
            }}
            class="w-6 h-6 rounded-control flex items-center justify-center transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <MoreIcon class="w-3.5 h-3.5" />
          </button>
        </div>
        <span class="inline-flex items-center gap-1 tabular-nums pl-1 whitespace-nowrap shrink-0">
          <ProviderLogo brand={props.modelBrand} class="w-3.5 h-3.5 text-muted shrink-0" />
          <span>
            {props.modelLabel}, {formatTimeShort(props.assistant.createdAt)}
          </span>
        </span>
        <Show when={hasReceipt() && receiptSummary().parts.length > 0}>
          <button
            type="button"
            data-receipt-toggle="true"
            aria-expanded={isReceiptExpanded()}
            onClick={props.onToggleReceipt}
            class={`inline-flex items-center gap-1 rounded-control px-1 py-0.5 text-[11px] hover:bg-surface-2 hover:text-fg transition-colors tabular-nums whitespace-nowrap shrink-0 ${
              receiptSummary().hasFailure ? "text-bad font-medium" : "text-subtle"
            }`}
          >
            <span>
              {receiptSummary().parts.join(", ")}
              <Show when={receiptSummary().verifyLabel.length > 0}>{","}</Show>
            </span>
            <Show when={receiptSummary().verifyLabel.length > 0}>
              <span
                class={
                  rawReceipt()?.verifyStatus === "passed"
                    ? "text-ok font-medium"
                    : rawReceipt()?.verifyStatus === "failed"
                      ? "text-bad font-medium"
                      : "text-warn font-medium"
                }
              >
                {receiptSummary().verifyLabel}
              </span>
            </Show>
            <Show
              when={isReceiptExpanded()}
              fallback={<ChevronRightIcon class="w-3 h-3 shrink-0" />}
            >
              <ChevronDownIcon class="w-3 h-3 shrink-0" />
            </Show>
          </button>
        </Show>
      </div>
      <Show when={isReceiptExpanded() && rawReceipt()}>
        {(receipt) => (
          <div class="mt-1.5 rounded-control border border-line bg-surface-2/40 p-2.5 flex flex-col gap-1.5 text-[11px] font-mono">
            <Show when={receipt().filesRead.length > 0}>
              <div class="flex flex-col gap-0.5">
                <span class="text-subtle font-sans font-medium">Files read</span>
                <For each={receipt().filesRead}>
                  {(filePath) => <span class="text-muted truncate">{filePath}</span>}
                </For>
              </div>
            </Show>
            <Show when={receipt().filesEdited.length > 0}>
              <div class="flex flex-col gap-0.5">
                <span class="text-subtle font-sans font-medium">Files edited</span>
                <For each={receipt().filesEdited}>
                  {(entry) => (
                    <span class="text-fg truncate">
                      {entry.path} (+{entry.additions}/-{entry.deletions})
                    </span>
                  )}
                </For>
              </div>
            </Show>
            <Show when={receipt().commandsRun.length > 0}>
              <div class="flex flex-col gap-0.5">
                <span class="text-subtle font-sans font-medium">Commands run</span>
                <For each={receipt().commandsRun}>
                  {(commandEntry) => (
                    <span class={`truncate ${commandEntry.passed ? "text-ok" : "text-bad"}`}>
                      [exit {commandEntry.exitCode ?? "?"}] {commandEntry.command}
                    </span>
                  )}
                </For>
              </div>
            </Show>
            <Show when={hasMemoryInfo() || receipt().frozenMemoryActive}>
              <ReceiptMemorySection
                recalledMemory={recalledMemory()}
                frozenMemoryActive={receipt().frozenMemoryActive}
                learnedCount={learnedCount()}
              />
            </Show>
            <Show when={decisions().length > 0}>
              <ReceiptDecisionsSection
                decisions={decisions()}
                workingDirectory={props.activeThread?.workingDirectory}
                onSwitchAlternative={handleSwitchAlternative}
              />
            </Show>
            <Show when={crossCheck()}>
              {(cc) => <ReceiptCrossCheckSection crossCheck={cc()} escalation={escalation()} />}
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}

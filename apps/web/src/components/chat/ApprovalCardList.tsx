import type { ApprovalRequest } from "@batten/protocol";
import { For, Show } from "solid-js";
import { tokenizeShellLine } from "../../lib/timeline-groups";
import { battenStore } from "../../state/store";
import { AlertTriangleIcon, CopyIcon, TerminalIcon } from "../Icons";
import { InlineNoticeBlock } from "../InlineNoticeBlock";

export interface ApprovalCardListProps {
  approvals: ApprovalRequest[];
  onCopy: (text: string) => void;
}

export function ApprovalCardList(props: ApprovalCardListProps) {
  return (
    <For each={props.approvals}>
      {(approval) => (
        <InlineNoticeBlock
          dataApprovalCard
          class="w-full mb-3"
          icon={<AlertTriangleIcon class="w-4 h-4 text-warn shrink-0" />}
          title="Allow this command?"
          actions={
            <>
              <button
                type="button"
                onClick={() => void battenStore.decideApproval(approval.approvalId, "allow_once")}
                class="rounded-pill bg-action text-action-fg px-3.5 py-1.5 text-[12px] font-medium hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
              >
                Allow once
              </button>
              <button
                type="button"
                title="Always allow matching command prefixes"
                onClick={() => void battenStore.decideApproval(approval.approvalId, "always_allow")}
                class="rounded-pill bg-surface border border-line hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0"
              >
                Always allow
              </button>
              <button
                type="button"
                onClick={() =>
                  void battenStore.decideApproval(approval.approvalId, "deny_and_continue")
                }
                class="rounded-pill bg-surface border border-line hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0"
              >
                Deny
              </button>
            </>
          }
        >
          <Show
            when={approval.command}
            fallback={
              <div class="rounded-control border border-line bg-surface px-3 py-2 text-[12.5px] leading-relaxed text-fg/90 whitespace-pre-wrap break-words">
                {approval.reason}
              </div>
            }
          >
            {(commandText) => (
              <div class="flex flex-col gap-2">
                <div class="rounded-control border border-line bg-code-bg overflow-hidden">
                  <div class="px-2.5 py-1.5 bg-surface-2/60 flex items-center justify-between gap-2 text-[11px] text-muted">
                    <span class="inline-flex items-center gap-1.5 min-w-0">
                      <TerminalIcon class="w-3 h-3 shrink-0 text-info" />
                      <span class="font-medium text-fg/85">Command</span>
                    </span>
                    <button
                      type="button"
                      aria-label="Copy command"
                      title="Copy command"
                      onClick={() => props.onCopy(commandText())}
                      class="w-5 h-5 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors shrink-0"
                    >
                      <CopyIcon class="w-3 h-3" />
                    </button>
                  </div>
                  <pre class="m-0 px-3 py-2 font-mono text-[12px] leading-[1.55] overflow-x-auto max-h-[220px] overflow-y-auto whitespace-pre-wrap break-words text-fg/90">
                    <For each={commandText().split(/\r?\n/)}>
                      {(line, lineIndex) => {
                        const tokens = tokenizeShellLine(line);
                        return (
                          <>
                            <Show when={lineIndex() > 0}>{"\n"}</Show>
                            <For each={tokens}>
                              {(token) => (
                                <span class={`batten-shell-tone-${token.tone}`}>
                                  {token.text}
                                </span>
                              )}
                            </For>
                          </>
                        );
                      }}
                    </For>
                  </pre>
                </div>
                <Show when={approval.reason && approval.reason.trim() !== commandText().trim()}>
                  <p class="m-0 text-[12px] text-muted leading-snug">
                    {approval.reason}
                  </p>
                </Show>
              </div>
            )}
          </Show>
        </InlineNoticeBlock>
      )}
    </For>
  );
}

import { For, Show } from "solid-js";
import { resolveProjectDisplayDirectory, type ThreadRecord } from "../../lib/types";
import { basenameOfPath, battenStore } from "../../state/store";
import { FolderIcon, GitBranchIcon } from "../Icons";

export interface EmptyThreadStateProps {
  thread: ThreadRecord;
  onUseStarter: (starter: string) => void;
}

export function EmptyThreadState(props: EmptyThreadStateProps) {
  const isGeneral = () => battenStore.isScratchDirectory(props.thread.workingDirectory);
  const displayDir = () => resolveProjectDisplayDirectory(props.thread.workingDirectory);
  const repoName = () =>
    isGeneral() ? "General conversation" : basenameOfPath(displayDir());
  const branchName = () => battenStore.state.gitShipStatus?.branch ?? null;
  const workspaceModeLabel = () => {
    if (isGeneral()) {
      return "General";
    }
    return props.thread.workspaceMode === "auto-worktree" ? "Worktree" : "Direct";
  };
  const starterPrompts = () =>
    isGeneral()
      ? [
          "Brainstorm an architecture",
          "Draft a technical plan",
          "Debug an error snippet",
        ]
      : [
          "Explain the codebase structure",
          "Review uncommitted changes",
          "Run checks and fix any failures",
          "Find and fix bugs",
        ];

  return (
    <div
      data-empty-thread-context="true"
      class="min-h-[240px] py-10 px-4 flex flex-col items-center justify-center gap-4 text-center batten-fade-in"
    >
      <div class="w-full max-w-[560px] rounded-card border border-line bg-surface-2/40 p-5 flex flex-col items-center gap-3">
        <div class="flex items-center justify-center gap-2 flex-wrap">
          <FolderIcon class="w-4 h-4 text-muted shrink-0" />
          <h2 class="text-[16px] font-medium tracking-tight text-fg">
            {repoName()}
          </h2>
          <span class="rounded-chip border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-muted">
            {workspaceModeLabel()}
          </span>
          <Show when={branchName()}>
            {(branch) => (
              <span class="inline-flex items-center gap-1 rounded-chip border border-line bg-surface px-2 py-0.5 font-mono text-[11px] text-fg/85">
                <GitBranchIcon class="w-3 h-3 text-muted shrink-0" />
                <span>{branch()}</span>
              </span>
            )}
          </Show>
        </div>
        <Show when={!isGeneral() && displayDir()}>
          <p class="font-mono text-[11.5px] text-muted break-all max-w-full">
            {displayDir()}
          </p>
        </Show>
        <div class="pt-1 flex flex-wrap items-center justify-center gap-2">
          <For each={starterPrompts()}>
            {(starter) => (
              <button
                type="button"
                title={`Use starter prompt: ${starter}`}
                onClick={() => props.onUseStarter(starter)}
                class="rounded-pill border border-line bg-surface hover:bg-surface-hover px-3 py-1.5 text-[12px] text-fg transition-colors"
              >
                {starter}
              </button>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}

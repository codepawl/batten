import { For, Show, createMemo } from "solid-js";
import type { SwarmRunRecord, SwarmWorkerRecord } from "../lib/types";
import { battenStore } from "../state/store";

function isSwarmActive(status: SwarmRunRecord["status"]): boolean {
  return (
    status === "planning" ||
    status === "running" ||
    status === "verifying" ||
    status === "merging"
  );
}

function formatSwarmStatus(status: SwarmRunRecord["status"], guided: boolean): string {
  switch (status) {
    case "planning":
      return guided ? "Planning steps" : "Planning";
    case "running":
      return guided ? "Working" : "Running workers";
    case "verifying":
      return guided ? "Double-checking" : "Verifying";
    case "merging":
      return guided ? "Applying safe changes" : "Merging";
    case "completed":
      return guided ? "Done" : "Completed";
    case "failed":
      return guided ? "Needs review" : "Blocked";
    case "cancelled":
      return "Stopped";
  }
}

function formatWorkerStatus(status: SwarmWorkerRecord["status"], guided: boolean): string {
  switch (status) {
    case "queued":
      return guided ? "Waiting" : "Queued";
    case "running":
      return guided ? "Working" : "Running";
    case "verifying":
      return guided ? "Checking" : "Verifying";
    case "passed":
      return "Passed";
    case "merged":
      return guided ? "Applied" : "Merged";
    case "failed":
      return guided ? "Issue found" : "Failed";
    case "blocked":
      return guided ? "Held back" : "Blocked";
    case "cancelled":
      return "Stopped";
  }
}

function statusColorClass(status: string): string {
  if (status === "completed" || status === "merged" || status === "passed") {
    return "text-ok";
  }
  if (status === "failed" || status === "blocked") {
    return "text-bad";
  }
  return "text-muted";
}

export function SwarmBoardCard(props: { threadId: string | null }) {
  const latestSwarm = createMemo<SwarmRunRecord | null>(() => {
    const id = props.threadId;
    if (!id) {
      return null;
    }
    const list = battenStore.state.swarmsByThread[id];
    return list && list.length > 0 ? list[0] ?? null : null;
  });

  const profile = () => battenStore.state.settings.experienceProfile;
  const isGuided = () => profile() === "guided";
  const isPro = () => profile() === "pro";

  return (
    <Show when={latestSwarm()}>
      {(swarm) => (
        <div
          data-swarm-board="true"
          class="mb-2 rounded-card bg-surface border border-line px-3.5 py-2.5 flex flex-col gap-2 text-[12px]"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0 flex flex-col gap-0.5">
              <div class="flex items-center gap-2 min-w-0">
                <span class="font-medium text-fg truncate">
                  {isGuided() ? "Deep check and build" : "Cross-vendor swarm"}
                </span>
                <span class={`font-medium whitespace-nowrap ${statusColorClass(swarm().status)}`}>
                  {formatSwarmStatus(swarm().status, isGuided())}
                </span>
              </div>
              <span class="text-muted truncate">{swarm().goal}</span>
              <Show when={isPro()}>
                <span class="font-mono text-[11px] text-muted truncate">
                  Planner {swarm().plannerProviderId}/{swarm().plannerModel} | Worker {swarm().workerProviderId}/{swarm().workerModel} | Verifier {swarm().verifierProviderId}/{swarm().verifierModel}
                </span>
              </Show>
            </div>
            <Show when={isSwarmActive(swarm().status) && props.threadId}>
              <button
                type="button"
                onClick={() => {
                  const id = props.threadId;
                  if (id) {
                    void battenStore.stopSwarm(id, swarm().id);
                  }
                }}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3 py-1 text-[11.5px] font-medium whitespace-nowrap transition-colors shrink-0"
              >
                Stop
              </button>
            </Show>
          </div>

          <Show when={swarm().workers.length > 0}>
            <div class="flex flex-col gap-1.5">
              <For each={swarm().workers}>
                {(worker) => (
                  <div class="rounded-control bg-surface-2/45 px-2.5 py-1.5 flex items-center justify-between gap-3">
                    <div class="min-w-0 flex flex-col gap-0.5">
                      <span class="text-fg font-medium truncate">
                        {worker.title}
                      </span>
                      <Show when={!isGuided()}>
                        <span class="text-[11px] text-muted font-mono truncate">
                          {worker.role} | {worker.providerId}/{worker.model}
                          <Show when={worker.diffFilesCount > 0}>
                            {` | +${worker.additions}/-${worker.deletions}`}
                          </Show>
                          <Show when={isPro() && worker.branchName}>
                            {` | ${worker.branchName}`}
                          </Show>
                        </span>
                      </Show>
                    </div>
                    <span class={`font-medium whitespace-nowrap shrink-0 ${statusColorClass(worker.status)}`}>
                      {formatWorkerStatus(worker.status, isGuided())}
                    </span>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <Show when={swarm().verifierSummary || isPro()}>
            <div class="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted">
              <span class="truncate">
                {swarm().verifierSummary ?? (swarm().error ? swarm().error : "")}
              </span>
              <Show when={isPro()}>
                <span class="font-mono whitespace-nowrap">
                  {swarm().mergedBranches.length} merged | {swarm().blockedBranches.length} blocked | ${swarm().totalCostUsd.toFixed(4)}
                </span>
              </Show>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}

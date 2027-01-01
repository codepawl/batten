import { createMemo, createSignal, For, Show } from "solid-js";
import {
  filterAuditFindings,
  formatAuditLensLabel,
  formatAuditRunStatusLabel,
  formatAuditStatusLabel,
  findingStatusTextClass,
  isAuditRunActive,
  isSelectableFinding,
  priorityTextClass,
  summarizeAuditFindings,
  evaluateRemediationGitReadiness,
  type AuditFilterKey,
} from "../../lib/audit-ui";
import type { AuditFindingRecord, AuditWaveRecord } from "../../lib/types";
import { battenStore } from "../../state/store";
import {
  AlertTriangleIcon,
  CheckIcon,
  ShieldAlertIcon,
  StopCircleIcon,
} from "../Icons";

const FILTER_OPTIONS: ReadonlyArray<{ key: AuditFilterKey; label: string }> = [
  { key: "all", label: "All" },
  { key: "open", label: "Open" },
  { key: "p0_p1", label: "P0-P1" },
  { key: "selected", label: "Selected" },
];

function waveStatusClass(status: AuditWaveRecord["status"]): string {
  switch (status) {
    case "completed":
      return "text-ok";
    case "failed":
      return "text-bad";
    case "running":
    case "verifying":
      return "text-info";
    case "queued":
    default:
      return "text-muted";
  }
}

function criticVerdictClass(verdict: AuditWaveRecord["criticVerdict"]): string {
  if (verdict === "clean") return "text-ok";
  if (verdict === "bug" || verdict === "error") return "text-bad";
  return "text-muted";
}

export function InspectorAuditTab() {
  const [filter, setFilter] = createSignal<AuditFilterKey>("all");

  const activeThread = createMemo(() => {
    const id = battenStore.state.activeThreadId;
    if (!id) return null;
    return battenStore.state.threads.find((entry) => entry.id === id) ?? null;
  });

  const isScratch = createMemo(() =>
    battenStore.isScratchDirectory(activeThread()?.workingDirectory),
  );

  const runs = createMemo(() => battenStore.getActiveThreadAuditRuns());
  const activeRun = createMemo(() => battenStore.getActiveAuditRun());
  const findings = createMemo(() => battenStore.getActiveAuditFindings());

  const filteredFindings = createMemo(() => filterAuditFindings(findings(), filter()));
  const summary = createMemo(() => summarizeAuditFindings(findings(), activeRun()));

  const isRunning = createMemo(() => isAuditRunActive(activeRun()?.status));

  const gitReadiness = createMemo(() =>
    evaluateRemediationGitReadiness({
      workingDirectory: activeThread()?.workingDirectory ?? null,
      isScratch: isScratch(),
      liveDiff: battenStore.state.liveDiff,
      projectInspection: battenStore.state.activeProjectInspection,
    }),
  );

  const selectableVisibleIds = createMemo(() =>
    filteredFindings()
      .filter((entry) => isSelectableFinding(entry))
      .map((entry) => entry.id),
  );

  const canRemediate = createMemo(
    () =>
      Boolean(activeRun()) &&
      !isRunning() &&
      !battenStore.state.auditActionPending &&
      gitReadiness().ready &&
      summary().actionableSelectedCount > 0,
  );

  const shardProgress = createMemo(() => {
    const run = activeRun();
    if (!run || run.shards.length === 0) {
      return null;
    }
    const completed = run.shards.filter((s) => s.status === "completed").length;
    const failed = run.shards.filter((s) => s.status === "failed").length;
    return { total: run.shards.length, completed, failed };
  });

  const handleOpenFindingLocation = (finding: AuditFindingRecord) => {
    void battenStore.openFileLink(finding.file, {
      line: finding.line,
      lineEnd: finding.lineEnd,
      threadId: battenStore.state.activeThreadId,
    });
  };

  return (
    <div class="flex-1 min-h-0 flex flex-col batten-fade-in select-text">
      <div class="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px] shrink-0">
        <div class="flex items-center gap-2 min-w-0 flex-wrap">
          <span class="font-medium text-fg">Audit Ledger</span>
          <Show when={activeRun()}>
            {(run) => (
              <span
                class={`text-[11.5px] font-medium ${
                  run().status === "failed"
                    ? "text-bad"
                    : run().status === "completed" || run().status === "ready"
                      ? "text-ok"
                      : isAuditRunActive(run().status)
                        ? "text-info"
                        : "text-muted"
                }`}
              >
                {formatAuditRunStatusLabel(run().status)}
              </span>
            )}
          </Show>
          <Show when={runs().length > 1}>
            <select
              aria-label="Select audit run"
              value={activeRun()?.id ?? ""}
              onChange={(event) => void battenStore.selectAuditRun(event.currentTarget.value)}
              class="h-6 rounded-control border border-line bg-surface px-1.5 font-mono text-[11px] text-fg outline-none focus:border-fg/40"
            >
              <For each={runs()}>
                {(entry) => (
                  <option value={entry.id}>
                    {entry.id} ({entry.counts.total})
                  </option>
                )}
              </For>
            </select>
          </Show>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <Show
            when={isRunning() && activeRun()}
            fallback={
              <button
                type="button"
                disabled={battenStore.state.auditLoading || !activeThread()}
                onClick={() => void battenStore.startAudit()}
                class="rounded-full bg-surface-2 hover:bg-surface-hover disabled:opacity-45 disabled:cursor-not-allowed px-3 py-1 text-[11.5px] font-medium text-fg transition-colors whitespace-nowrap"
              >
                {battenStore.state.auditLoading ? "Starting..." : "Run Audit"}
              </button>
            }
          >
            {(run) => (
              <button
                type="button"
                onClick={() => void battenStore.cancelAudit(run().id)}
                class="rounded-full bg-surface-2 hover:bg-surface-hover px-3 py-1 text-[11.5px] font-medium text-bad inline-flex items-center gap-1 transition-colors whitespace-nowrap"
              >
                <StopCircleIcon class="w-3.5 h-3.5 shrink-0" />
                <span>Cancel</span>
              </button>
            )}
          </Show>
        </div>
      </div>

      <div class="flex-1 overflow-y-auto px-3 pb-3 flex flex-col gap-2.5 batten-scroll-contain min-h-0">
        <Show
          when={!battenStore.state.auditLoading || Boolean(activeRun())}
          fallback={
            <div class="flex flex-col gap-2" aria-busy="true" aria-label="Loading audit ledger">
              <div class="h-10 rounded-card batten-skeleton-bar" />
              <div class="h-32 rounded-card batten-skeleton-bar" />
            </div>
          }
        >
          <Show
            when={activeRun()}
            fallback={
              <div class="rounded-card border border-dashed border-line p-5 flex flex-col items-center gap-2.5 text-center">
                <ShieldAlertIcon class="w-5 h-5 text-muted shrink-0" />
                <div class="flex flex-col gap-1">
                  <span class="text-[13px] font-medium text-fg">
                    No repository audit runs yet
                  </span>
                  <span class="text-[12px] text-muted max-w-[320px] leading-snug">
                    Scan the workspace read-only across bugs, missing features, security, and performance/bloat to build a verified finding ledger.
                  </span>
                </div>
                <button
                  type="button"
                  disabled={!activeThread()}
                  onClick={() => void battenStore.startAudit()}
                  class="rounded-full bg-action text-action-fg px-4 py-1.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-40 transition-opacity"
                >
                  Run Audit
                </button>
              </div>
            }
          >
            {(run) => (
              <>
                <Show when={run().error}>
                  <div class="rounded-control bg-bad/10 px-2.5 py-2 flex items-start gap-2 text-[11.5px] text-bad">
                    <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span class="break-words">{run().error}</span>
                  </div>
                </Show>

                <Show when={shardProgress()}>
                  {(progress) => (
                    <div class="rounded-control bg-surface-2/60 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11.5px] text-muted">
                      <span>
                        Shards: <span class="font-mono text-fg tabular-nums">{progress().completed}/{progress().total}</span>
                        <Show when={progress().failed > 0}>
                          <span class="text-bad font-mono tabular-nums ml-1.5">
                            ({progress().failed} failed)
                          </span>
                        </Show>
                      </span>
                      <span class="font-mono text-[11px] truncate">
                        {run().driverProfileId}/{run().model}
                      </span>
                    </div>
                  )}
                </Show>

                <div class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2">
                  <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]">
                    <span class="text-muted">
                      Total <span class="font-mono font-medium text-fg tabular-nums">{summary().total}</span>
                    </span>
                    <span class="text-bad">
                      P0 <span class="font-mono font-medium tabular-nums">{summary().byPriority.P0}</span>
                    </span>
                    <span class="text-warn">
                      P1 <span class="font-mono font-medium tabular-nums">{summary().byPriority.P1}</span>
                    </span>
                    <span class="text-fg">
                      P2 <span class="font-mono font-medium tabular-nums">{summary().byPriority.P2}</span>
                    </span>
                    <span class="text-muted">
                      P3 <span class="font-mono font-medium tabular-nums">{summary().byPriority.P3}</span>
                    </span>
                    <span class="text-ok">
                      Verified <span class="font-mono font-medium tabular-nums">{summary().verified}</span>
                    </span>
                    <span class="text-warn">
                      Reopened <span class="font-mono font-medium tabular-nums">{summary().reopened}</span>
                    </span>
                    <Show when={summary().rejectedFindingsCount > 0}>
                      <span class="text-muted">
                        Rejected evidence{" "}
                        <span class="font-mono font-medium text-fg tabular-nums">
                          {summary().rejectedFindingsCount}
                        </span>
                      </span>
                    </Show>
                  </div>

                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div
                      role="group"
                      aria-label="Filter findings"
                      class="flex items-center gap-0.5 p-0.5 rounded-full bg-surface-2/80"
                    >
                      <For each={FILTER_OPTIONS}>
                        {(option) => (
                          <button
                            type="button"
                            aria-pressed={filter() === option.key}
                            onClick={() => setFilter(option.key)}
                            class={`px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-colors whitespace-nowrap ${
                              filter() === option.key
                                ? "bg-surface text-fg shadow-viewport"
                                : "text-muted hover:text-fg"
                            }`}
                          >
                            {option.label}
                          </button>
                        )}
                      </For>
                    </div>

                    <div class="flex items-center gap-1.5 text-[11px]">
                      <button
                        type="button"
                        disabled={selectableVisibleIds().length === 0 || battenStore.state.auditActionPending}
                        onClick={() =>
                          void battenStore.bulkSelectFindings(
                            run().id,
                            selectableVisibleIds(),
                            true,
                          )
                        }
                        class="h-6 px-2 rounded-control text-muted hover:text-fg hover:bg-surface-2 disabled:opacity-40 transition-colors"
                      >
                        Select all
                      </button>
                      <button
                        type="button"
                        disabled={selectableVisibleIds().length === 0 || battenStore.state.auditActionPending}
                        onClick={() =>
                          void battenStore.bulkSelectFindings(
                            run().id,
                            selectableVisibleIds(),
                            false,
                          )
                        }
                        class="h-6 px-2 rounded-control text-muted hover:text-fg hover:bg-surface-2 disabled:opacity-40 transition-colors"
                      >
                        Skip all
                      </button>
                    </div>
                  </div>

                  <div class="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      disabled={!canRemediate()}
                      title={
                        !gitReadiness().ready
                          ? (gitReadiness().reason ?? "Git repository with at least one commit required")
                          : summary().actionableSelectedCount === 0
                            ? "Select at least one open or reopened finding"
                            : "Dispatch selected findings into parallel Swarm"
                      }
                      onClick={() => void battenStore.handoffToSwarm(run().id)}
                      class="rounded-full bg-action text-action-fg px-3.5 py-1.5 text-[12px] font-medium hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity whitespace-nowrap"
                    >
                      Fix selected in Swarm ({summary().actionableSelectedCount})
                    </button>
                    <button
                      type="button"
                      disabled={!canRemediate()}
                      title={
                        !gitReadiness().ready
                          ? (gitReadiness().reason ?? "Git repository with at least one commit required")
                          : summary().actionableSelectedCount === 0
                            ? "Select at least one open or reopened finding"
                            : "Run disjoint-path Layer 4 remediation waves with VerifyGate & CrossVendorCritic"
                      }
                      onClick={() => void battenStore.startWaveRemediation(run().id)}
                      class="rounded-full bg-surface-2 hover:bg-surface-hover text-fg px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                    >
                      Run Waves
                    </button>
                  </div>

                  <Show when={!gitReadiness().ready && gitReadiness().reason}>
                    {(reason) => (
                      <div class="rounded-control bg-surface-2/70 px-2.5 py-1.5 flex items-start gap-2 text-[11.5px] text-warn">
                        <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span class="leading-snug">{reason()}</span>
                      </div>
                    )}
                  </Show>
                </div>

                <Show
                  when={filteredFindings().length > 0}
                  fallback={
                    <div class="rounded-card border border-dashed border-line p-4 text-[12px] text-subtle text-center">
                      {isRunning()
                        ? "Audit in progress. Findings will appear here once synthesized."
                        : findings().length === 0
                          ? "No findings reported in this audit run."
                          : "No findings match the active filter."}
                    </div>
                  }
                >
                  <div class="rounded-card border border-line bg-surface overflow-hidden">
                    <div class="overflow-x-auto">
                      <table class="w-full border-collapse text-left text-[12px]">
                        <thead>
                          <tr class="bg-surface-2/70 text-[10.5px] sm:text-[11px] font-medium text-muted">
                            <th class="py-3 pl-2.5 pr-1 w-7">
                              <span class="sr-only">Select</span>
                            </th>
                            <th class="py-3 px-1 whitespace-nowrap">Priority</th>
                            <th class="py-3 px-1 whitespace-nowrap">Lens</th>
                            <th class="py-3 px-1 whitespace-nowrap">Status</th>
                            <th class="py-3 px-1.5 min-w-[120px]">Finding</th>
                            <th class="py-3 pl-1 pr-2.5 leading-tight sm:whitespace-nowrap">Owned Paths</th>
                          </tr>
                        </thead>
                        <tbody>
                          <For each={filteredFindings()}>
                            {(finding) => {
                              const selectable = () => isSelectableFinding(finding);
                              return (
                                <tr class="even:bg-surface-2/25 hover:bg-surface-2/50 align-top transition-colors">
                                  <td class="py-2.5 pl-2.5 pr-1">
                                    <label
                                      class={`inline-flex items-center justify-center pt-0.5 ${
                                        selectable() ? "cursor-pointer" : "cursor-not-allowed opacity-45"
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        aria-label={`Select finding ${finding.title}`}
                                        checked={finding.selected}
                                        disabled={!selectable()}
                                        onChange={(event) =>
                                          void battenStore.toggleFindingSelected(
                                            run().id,
                                            finding.id,
                                            event.currentTarget.checked,
                                          )
                                        }
                                        class="sr-only peer"
                                      />
                                      <span
                                        aria-hidden="true"
                                        class={`pointer-events-none w-4 h-4 rounded-[5px] border flex items-center justify-center shrink-0 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-fg/35 peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-surface ${
                                          finding.selected
                                            ? "border-action bg-action text-action-fg"
                                            : "border-line bg-surface"
                                        }`}
                                      >
                                        <Show when={finding.selected}>
                                          <CheckIcon class="w-3 h-3" />
                                        </Show>
                                      </span>
                                    </label>
                                  </td>
                                  <td
                                    class={`py-2.5 px-1 font-mono text-[11px] sm:text-[11.5px] font-semibold tabular-nums whitespace-nowrap ${priorityTextClass(finding.priority)}`}
                                  >
                                    {finding.priority}
                                  </td>
                                  <td class="py-2.5 px-1 text-[11px] sm:text-[11.5px] text-muted whitespace-nowrap">
                                    {formatAuditLensLabel(finding.lens)}
                                  </td>
                                  <td
                                    class={`py-2.5 px-1 text-[11px] sm:text-[11.5px] font-medium whitespace-nowrap ${findingStatusTextClass(finding.status)}`}
                                  >
                                    {formatAuditStatusLabel(finding.status)}
                                  </td>
                                  <td class="py-2.5 px-1.5 min-w-[120px]">
                                    <div class="flex flex-col gap-0.5 min-w-0">
                                      <span class="text-[11.5px] sm:text-[12px] font-medium text-fg leading-snug break-words">
                                        {finding.title}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => handleOpenFindingLocation(finding)}
                                        class="min-h-[24px] py-0.5 inline-flex items-center font-mono text-[11px] text-muted hover:text-fg hover:underline underline-offset-2 text-left w-fit max-w-full truncate tabular-nums"
                                        title={`Open ${finding.file}:${finding.line}`}
                                      >
                                        {finding.file}:{finding.line}
                                      </button>
                                      <Show when={finding.reopenedReason}>
                                        {(reason) => (
                                          <span class="text-[11px] text-warn leading-snug break-words">
                                            {reason()}
                                          </span>
                                        )}
                                      </Show>
                                    </div>
                                  </td>
                                  <td class="py-2.5 pl-1 pr-2.5">
                                    <span
                                      class="block font-mono text-[10.5px] sm:text-[11px] text-muted max-w-[68px] sm:max-w-[110px] truncate"
                                      title={finding.ownedPaths.join(", ")}
                                    >
                                      {finding.ownedPaths.join(", ")}
                                    </span>
                                  </td>
                                </tr>
                              );
                            }}
                          </For>
                        </tbody>
                      </table>
                    </div>
                  </div>
                </Show>

                <Show when={run().waves.length > 0 || Boolean(run().postSnapshot)}>
                  <div class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[12px] font-semibold text-fg">
                        Wave Remediation Progress
                      </span>
                      <Show when={run().waves.length > 0}>
                        <span class="font-mono text-[11px] text-muted tabular-nums">
                          {run().waves.filter((w) => w.status === "completed").length}/
                          {run().waves.length} waves
                        </span>
                      </Show>
                    </div>

                    <Show when={run().waves.length > 0}>
                      <div class="flex flex-col gap-1.5">
                        <For each={run().waves}>
                          {(wave) => (
                            <div class="rounded-control bg-surface-2/55 px-2.5 py-2 flex flex-col gap-1 text-[11.5px]">
                              <div class="flex items-center justify-between gap-2 flex-wrap">
                                <span class="font-medium text-fg tabular-nums">
                                  Wave {wave.waveIndex + 1}
                                </span>
                                <div class="flex items-center gap-2.5 flex-wrap font-mono text-[11px] tabular-nums">
                                  <span class={waveStatusClass(wave.status)}>
                                    {wave.status}
                                  </span>
                                  <span
                                    class={
                                      wave.verifyPassed === true
                                        ? "text-ok"
                                        : wave.verifyPassed === false
                                          ? "text-bad"
                                          : "text-muted"
                                    }
                                  >
                                    Verify:{" "}
                                    {wave.verifyPassed === true
                                      ? "pass"
                                      : wave.verifyPassed === false
                                        ? "fail"
                                        : "pending"}
                                  </span>
                                  <span class={criticVerdictClass(wave.criticVerdict)}>
                                    Critic: {wave.criticVerdict ?? "pending"}
                                  </span>
                                  <span class="text-ok">{wave.verifiedIds.length}V</span>
                                  <Show when={wave.reopenedIds.length > 0}>
                                    <span class="text-warn">{wave.reopenedIds.length}R</span>
                                  </Show>
                                </div>
                              </div>
                              <Show when={wave.ownedPaths.length > 0}>
                                <span class="font-mono text-[11px] text-muted break-all">
                                  Paths: {wave.ownedPaths.join(", ")}
                                </span>
                              </Show>
                              <Show when={wave.summary}>
                                <span class="text-[11px] text-muted leading-snug">
                                  {wave.summary}
                                </span>
                              </Show>
                            </div>
                          )}
                        </For>
                      </div>
                    </Show>

                    <Show when={run().postSnapshot}>
                      {(post) => (
                        <div class="rounded-control bg-surface-2/55 px-2.5 py-2 flex flex-col gap-0.5 text-[11.5px]">
                          <div class="flex items-center justify-between gap-2 flex-wrap">
                            <span class="font-medium text-fg">
                              Post-Remediation Snapshot
                            </span>
                            <span
                              class={`font-medium ${
                                post().staticChecks.passed ? "text-ok" : "text-bad"
                              }`}
                            >
                              {post().staticChecks.passed
                                ? "Static checks passed"
                                : `${post().staticChecks.findings.length} static issue(s)`}
                            </span>
                          </div>
                          <span class="font-mono text-[11px] text-muted tabular-nums">
                            {post().inventory.summary.totalFiles} files |{" "}
                            {post().inventory.summary.totalLoc} LOC |{" "}
                            {post().inventory.summary.hotspotCount} hotspots ({post().source})
                          </span>
                        </div>
                      )}
                    </Show>
                  </div>
                </Show>
              </>
            )}
          </Show>
        </Show>
      </div>
    </div>
  );
}

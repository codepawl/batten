import { createMemo, createSignal, For, Show } from "solid-js";
import { battenStore } from "../../state/store";
import { AlertTriangleIcon, CheckCircleIcon } from "../Icons";

function formatCriticVerdict(review: { verdict?: string; status?: string }): string {
  const raw = review.verdict ?? review.status ?? "error";
  if (raw === "clean") {
    return "Clean";
  }
  if (raw === "bug" || raw === "bugs_found") {
    return "Issues found";
  }
  if (raw === "skipped") {
    return "Skipped";
  }
  return "Error";
}

function criticVerdictTone(review: { verdict?: string; status?: string }): string {
  const raw = review.verdict ?? review.status ?? "error";
  if (raw === "clean") {
    return "text-ok";
  }
  if (raw === "bug" || raw === "bugs_found" || raw === "error") {
    return "text-bad";
  }
  return "text-muted";
}

export function InspectorChecksSection(props: { isChecksLoading: boolean }) {
  const [checksDetailsExpanded, setChecksDetailsExpanded] = createSignal(false);

  const checksStatusLabel = createMemo(() => {
    const report = battenStore.state.latestVerify;
    if (battenStore.state.verifyRunning) {
      return "Running...";
    }
    if (!report) {
      return "";
    }
    if (report.results.length === 0) {
      return "None detected";
    }
    const passed = report.results.filter((entry) => entry.passed).length;
    if (passed === report.results.length) {
      return `${passed}/${report.results.length} passed`;
    }
    return `${report.results.length - passed} of ${report.results.length} failed`;
  });

  const handleFixFailedChecks = () => {
    const report = battenStore.state.latestVerify;
    if (!report) {
      return;
    }
    const failed = report.results.filter((entry) => !entry.passed);
    if (failed.length === 0) {
      return;
    }
    const summary = failed
      .map((entry) => {
        const tail = entry.outputTail?.trim() ?? "";
        const clipped = tail.length > 1200 ? tail.slice(-1200) : tail;
        return clipped
          ? `### ${entry.name}\n\`\`\`\n${clipped}\n\`\`\``
          : `### ${entry.name}`;
      })
      .join("\n\n");
    void battenStore.submitPrompt(
      `Fix the failing verification checks below and re-run checks:\n\n${summary}`,
    );
  };

  const hasFailedChecks = () => {
    const report = battenStore.state.latestVerify;
    return Boolean(report && report.results.length > 0 && !report.passed);
  };

  const renderChecksSkeleton = () => (
    <div
      class="shrink-0 rounded-card border border-line bg-surface p-3 flex flex-col gap-2"
      aria-busy="true"
      aria-label="Loading checks"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <div class="w-3.5 h-3.5 rounded-full batten-skeleton-bar shrink-0" />
          <div class="h-3 w-14 rounded-[4px] batten-skeleton-bar" />
          <div class="h-2.5 w-24 rounded-[4px] batten-skeleton-bar" />
        </div>
        <div class="h-6 w-[72px] rounded-pill batten-skeleton-bar shrink-0" />
      </div>
      <div class="h-2.5 w-3/4 rounded-[4px] batten-skeleton-bar" />
    </div>
  );

  return (
    <div class="shrink-0 flex flex-col gap-2">
      <Show when={!props.isChecksLoading} fallback={renderChecksSkeleton()}>
        <div
          class={
            hasFailedChecks()
              ? "rounded-card border border-line bg-surface p-3 flex flex-col gap-2 batten-fade-in"
              : "flex flex-col gap-1.5 batten-fade-in"
          }
        >
          <div
            class={`flex items-center justify-between gap-2 flex-wrap ${
              hasFailedChecks() ? "" : "px-1 py-0.5"
            }`}
          >
            <button
              type="button"
              disabled={
                !battenStore.state.latestVerify ||
                battenStore.state.latestVerify.results.length === 0 ||
                hasFailedChecks()
              }
              onClick={() => setChecksDetailsExpanded((previous) => !previous)}
              title={
                battenStore.state.latestVerify?.results.length === 0
                  ? "Add .batten/verify.toml or runnable scripts to configure checks"
                  : battenStore.state.latestVerify && !hasFailedChecks()
                    ? "Show or hide check results"
                    : "Verification checks run automatically after edits"
              }
              class="min-h-6 py-0.5 flex items-center flex-wrap gap-x-1.5 gap-y-0.5 min-w-0 text-left disabled:cursor-default"
            >
              <Show
                when={hasFailedChecks()}
                fallback={
                  <CheckCircleIcon
                    class={`w-3.5 h-3.5 shrink-0 ${
                      battenStore.state.latestVerify &&
                      battenStore.state.latestVerify.results.length > 0 &&
                      battenStore.state.latestVerify.passed
                        ? "text-ok"
                        : "text-muted"
                    }`}
                  />
                }
              >
                <AlertTriangleIcon class="w-3.5 h-3.5 shrink-0 text-bad" />
              </Show>
              <span class="text-[12px] font-medium text-fg">Checks</span>
              <Show when={checksStatusLabel()}>
                <span class={`text-[11.5px] leading-snug ${hasFailedChecks() ? "text-bad" : "text-muted"}`}>
                  {checksStatusLabel()}
                </span>
              </Show>
            </button>
            <div class="flex items-center gap-1.5 shrink-0">
              <Show when={hasFailedChecks()}>
                <button
                  type="button"
                  disabled={Boolean(battenStore.state.streamingTurn)}
                  title="Send failing check output to the agent to fix"
                  onClick={handleFixFailedChecks}
                  class="rounded-pill bg-action text-action-fg hover:opacity-90 disabled:opacity-50 px-2.5 py-1 text-[11px] font-medium transition-opacity whitespace-nowrap"
                >
                  Fix failures
                </button>
              </Show>
              <Show
                when={
                  battenStore.state.latestVerify?.source === "auto_detected" &&
                  battenStore.state.latestVerify.results.length > 0 &&
                  battenStore.state.activeThreadId
                }
              >
                <button
                  type="button"
                  title="Save auto-detected checks to .batten/verify.toml"
                  onClick={() => {
                    if (battenStore.state.activeThreadId) {
                      void battenStore.saveDetectedVerifyConfig(battenStore.state.activeThreadId);
                    }
                  }}
                  class="rounded-pill bg-surface-2 hover:bg-surface-hover px-2.5 py-1 text-[11px] font-medium text-fg transition-colors whitespace-nowrap"
                >
                  Save verify.toml
                </button>
              </Show>
              <button
                type="button"
                disabled={battenStore.state.verifyRunning || !battenStore.state.activeThreadId}
                title="Run workspace verification checks (auto-runs after edits)"
                onClick={() => {
                  if (battenStore.state.activeThreadId) {
                    void battenStore.triggerVerify(battenStore.state.activeThreadId);
                  }
                }}
                class="rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 px-2.5 py-1 text-[11px] font-medium text-fg transition-colors whitespace-nowrap"
              >
                {battenStore.state.verifyRunning
                  ? "Running..."
                  : hasFailedChecks()
                    ? "Re-run"
                    : "Run checks"}
              </button>
            </div>
          </div>

          <Show
            when={
              battenStore.state.latestVerify &&
              battenStore.state.latestVerify.results.length > 0 &&
              (hasFailedChecks() || checksDetailsExpanded())
            }
          >
            <div class="flex flex-col gap-1.5">
              <For each={battenStore.state.latestVerify?.results ?? []}>
                {(check) => (
                  <div class="rounded-control border border-line bg-surface-2/40 p-2 flex flex-col gap-1">
                    <div class="flex items-center justify-between text-[12px]">
                      <span class="font-medium text-fg">{check.name}</span>
                      <span class={`font-mono text-[11px] ${check.passed ? "text-ok" : "text-bad"}`}>
                        {check.passed ? "pass" : "fail"} ({Math.round(check.durationMs)}ms)
                      </span>
                    </div>
                    <Show when={!check.passed && check.outputTail}>
                      <pre class="font-mono text-[11px] bg-code-bg rounded-control p-2 overflow-x-auto max-h-32 text-fg whitespace-pre-wrap">
                        {check.outputTail}
                      </pre>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>

        <Show when={battenStore.state.latestCritic}>
          {(review) => (
            <div class="rounded-card border border-line bg-surface p-3 text-[12px] text-fg flex flex-col gap-2 batten-fade-in">
              <div class="flex items-center justify-between gap-2">
                <span class="font-medium text-fg">Code review</span>
                <span class={`font-medium text-[11.5px] ${criticVerdictTone(review())}`}>
                  {formatCriticVerdict(review())}
                </span>
              </div>
              <p class="text-muted">{review().summary}</p>
              <For each={review().findings}>
                {(finding) => (
                  <div class="rounded-control bg-code-bg p-2 text-[11.5px] font-mono">
                    <Show when={finding.file}>
                      <div class="text-muted">
                        {finding.file}
                        {finding.line ? `:${finding.line}` : ""}
                      </div>
                    </Show>
                    <div class="text-fg font-sans">{finding.summary}</div>
                  </div>
                )}
              </For>
            </div>
          )}
        </Show>
      </Show>
    </div>
  );
}

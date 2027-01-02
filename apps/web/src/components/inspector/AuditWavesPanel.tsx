import { For, Show } from "solid-js";
import type { AuditRunRecord, AuditWaveRecord } from "../../lib/types";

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

export function AuditWavesPanel(props: { run: AuditRunRecord }) {
  return (
    <Show when={props.run.waves.length > 0 || Boolean(props.run.postSnapshot)}>
      <div class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[12px] font-semibold text-fg">
            Wave Remediation Progress
          </span>
          <Show when={props.run.waves.length > 0}>
            <span class="font-mono text-[11px] text-muted tabular-nums">
              {props.run.waves.filter((w) => w.status === "completed").length}/
              {props.run.waves.length} waves
            </span>
          </Show>
        </div>

        <Show when={props.run.waves.length > 0}>
          <div class="flex flex-col gap-1.5">
            <For each={props.run.waves}>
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

        <Show when={props.run.postSnapshot}>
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
  );
}

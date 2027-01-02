import type { AutoApprovalStrictness, AutoJudgeBackend } from "@batten/protocol";
import { For, Show } from "solid-js";
import type { JudgeStatusReport, JudgeTestResult } from "../../lib/types";
import { battenStore } from "../../state/store";
import { RetryIcon, TrashIcon } from "../Icons";
import { SelectControl } from "../SelectControl";
import {
  formatMegabytes,
  formatUsdEstimate,
  SettingsRow,
  SettingsSection,
  SwitchPill,
} from "./SettingsPrimitives";

export function SafetyJudgeSection(props: {
  judgeStatus: JudgeStatusReport | null;
  resolvedJudgeSummary: string;
  judgeApiModelOptions: Array<{ value: string; label: string }>;
  judgeClearingCache: boolean;
  judgeTestCommand: string;
  judgeTesting: boolean;
  judgeTestResult: JudgeTestResult | null;
  showLocalJudgeModels: boolean;
  onSetJudgeTestCommand: (value: string) => void;
  onToggleShowLocalJudgeModels: () => void;
  onRefreshJudgeStatus: () => void;
  onClearJudgeCache: () => void;
  onTestJudge: () => void;
  onDownloadJudge: (modelId: string) => void;
  onCancelJudgeDownload: (modelId: string) => void;
  onDeleteJudgeModel: (modelId: string) => void;
  onUpdateJudgeSettingsAndRefresh: (patch: Record<string, unknown>) => void;
}) {
  return (
    <SettingsSection
      title="Auto-approval judge (Auto mode)"
      subtitle="Fast rules run first (<1ms). Only unfamiliar commands call the judge."
      action={
        <Show when={props.judgeStatus?.resolvedBackend === "api" || props.judgeStatus?.runtimeAvailable}>
          <span class="text-[12px] font-medium text-ok shrink-0 whitespace-nowrap">
            {props.judgeStatus?.resolvedBackend === "api"
              ? "API judge ready"
              : "llama.cpp ready"}
          </span>
        </Show>
      }
    >
      <SettingsRow
        title="Approval strictness"
        description={
          battenStore.state.settings.autoApprovalStrictness === "cautious"
            ? "Only strictly read-only, check, test, lint, and workspace edits auto-run."
            : battenStore.state.settings.autoApprovalStrictness === "autonomous"
              ? "Only blocks real danger (destructive deletes, outside-workspace writes, push/publish, secret leaks); local dev scripts, installs, and single-file workspace cleanup auto-run."
              : "Safe dev workflows auto-run (git -C, safe scripts, checks). Judge approves safe workspace commands."
        }
      >
        <SelectControl
          ariaLabel="Approval strictness"
          value={battenStore.state.settings.autoApprovalStrictness}
          onChange={(value) =>
            props.onUpdateJudgeSettingsAndRefresh({
              autoApprovalStrictness: value as AutoApprovalStrictness,
            })
          }
          options={[
            { value: "cautious", label: "Cautious" },
            { value: "balanced", label: "Balanced" },
            { value: "autonomous", label: "Autonomous" },
          ]}
        />
      </SettingsRow>
      <SettingsRow
        title="Enable AI safety judge"
        description={props.resolvedJudgeSummary}
      >
        <SwitchPill
          checked={battenStore.state.settings.autoJudgeEnabled}
          label="Enable AI safety judge"
          onToggle={() =>
            props.onUpdateJudgeSettingsAndRefresh({
              autoJudgeEnabled: !battenStore.state.settings.autoJudgeEnabled,
            })
          }
        />
      </SettingsRow>
      <Show when={battenStore.state.settings.autoJudgeEnabled}>
        <SettingsRow
          title="Judge backend"
          description={
            battenStore.state.settings.autoJudgeBackend === "auto"
              ? "Uses your fastest ready API/local model first, then falls back to downloaded local GGUF."
              : battenStore.state.settings.autoJudgeBackend === "api"
                ? "Always uses a configured provider model (fast, zero disk download, tiny token budget)."
                : "Runs offline GGUF models locally via llama.cpp with zero API cost."
          }
        >
          <SelectControl
            ariaLabel="Judge backend"
            value={battenStore.state.settings.autoJudgeBackend}
            onChange={(value) =>
              props.onUpdateJudgeSettingsAndRefresh({
                autoJudgeBackend: value as AutoJudgeBackend,
              })
            }
            options={[
              { value: "auto", label: "Auto (recommended)" },
              { value: "api", label: "Configured model" },
              { value: "local", label: "Local GGUF" },
            ]}
          />
        </SettingsRow>
        <Show
          when={
            battenStore.state.settings.autoJudgeBackend === "auto" ||
            battenStore.state.settings.autoJudgeBackend === "api"
          }
        >
          <SettingsRow
            title="Judge model"
            description="Auto-pick prefers small and fast models (flash, mini, haiku, nano, 0.6B to 8B) to keep cost and latency low."
          >
            <SelectControl
              ariaLabel="Judge model"
              align="end"
              class="max-w-[300px]"
              value={battenStore.state.settings.autoJudgeApiModel ?? ""}
              options={props.judgeApiModelOptions}
              onChange={(value) =>
                props.onUpdateJudgeSettingsAndRefresh({
                  autoJudgeApiModel: value.trim() || null,
                })
              }
            />
          </SettingsRow>
        </Show>
        <SettingsRow
          title="Cache allow verdicts"
          description={
            (props.judgeStatus?.cacheSize ?? 0) > 0
              ? `Reuses safe verdicts for identical commands in this workspace (${props.judgeStatus!.cacheSize} cached).`
              : "Reuses safe verdicts for identical commands to skip repeat model calls."
          }
        >
          <div class="flex items-center gap-2">
            <Show when={(props.judgeStatus?.cacheSize ?? 0) > 0}>
              <button
                type="button"
                disabled={props.judgeClearingCache}
                onClick={() => props.onClearJudgeCache()}
                class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 px-3 text-[12px] font-medium text-fg transition-colors"
              >
                {props.judgeClearingCache ? "Clearing..." : "Clear"}
              </button>
            </Show>
            <SwitchPill
              checked={battenStore.state.settings.autoJudgeCacheEnabled}
              label="Cache allow verdicts"
              onToggle={() =>
                props.onUpdateJudgeSettingsAndRefresh({
                  autoJudgeCacheEnabled: !battenStore.state.settings.autoJudgeCacheEnabled,
                })
              }
            />
          </div>
        </SettingsRow>
        <Show when={props.judgeStatus?.telemetry}>
          {(telemetry) => (
            <div class="rounded-control bg-surface-2/45 p-3 flex flex-col gap-2.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[12.5px] font-medium text-fg">
                  Live judge telemetry
                </span>
                <button
                  type="button"
                  aria-label="Refresh judge telemetry"
                  title="Refresh judge telemetry"
                  onClick={() => props.onRefreshJudgeStatus()}
                  class="w-6 h-6 rounded-control text-muted hover:text-fg hover:bg-surface-hover flex items-center justify-center transition-colors shrink-0"
                >
                  <RetryIcon class="w-3.5 h-3.5" />
                </button>
              </div>
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div class="rounded-control bg-surface px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
                  <span class="text-[11px] text-muted">L1 fast (&lt;1ms)</span>
                  <span class="text-[14px] font-semibold font-mono tabular-nums text-fg">
                    {telemetry().layer1Count}
                  </span>
                  <span class="text-[10.5px] font-mono tabular-nums text-subtle">
                    {telemetry().layer2Count} nudged
                  </span>
                </div>
                <div class="rounded-control bg-surface px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
                  <span class="text-[11px] text-muted">Judge calls</span>
                  <span class="text-[14px] font-semibold font-mono tabular-nums text-fg">
                    {telemetry().judge.calls}
                  </span>
                  <span class="text-[10.5px] font-mono tabular-nums text-subtle truncate">
                    {telemetry().judge.cacheHits} cached
                    {telemetry().judge.avgLatencyMs !== null
                      ? `, ${telemetry().judge.avgLatencyMs}ms`
                      : ""}
                  </span>
                </div>
                <div class="rounded-control bg-surface px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
                  <span class="text-[11px] text-muted">Manual asks</span>
                  <span class="text-[14px] font-semibold font-mono tabular-nums text-fg">
                    {telemetry().layer3ManualCount}
                  </span>
                  <span class="text-[10.5px] font-mono tabular-nums text-subtle">
                    {telemetry().autoHandledPercent}% auto
                  </span>
                </div>
                <div class="rounded-control bg-surface px-2.5 py-2 flex flex-col gap-0.5 min-w-0">
                  <span class="text-[11px] text-muted">Judge spend</span>
                  <span class="text-[14px] font-semibold font-mono tabular-nums text-fg">
                    {telemetry().judge.apiCalls > 0
                      ? formatUsdEstimate(telemetry().judge.estimatedCostUsd)
                      : "$0 local"}
                  </span>
                  <span class="text-[10.5px] font-mono tabular-nums text-subtle">
                    {telemetry().judge.inputTokens + telemetry().judge.outputTokens} tok
                  </span>
                </div>
              </div>
              <Show
                when={telemetry().recentJudgeCalls.length > 0}
                fallback={
                  <span class="text-[11.5px] text-subtle">
                    No judge calls recorded yet. Fast rules handled everything so far.
                  </span>
                }
              >
                <div class="flex flex-col gap-1">
                  <For each={telemetry().recentJudgeCalls.slice(0, 5)}>
                    {(entry) => (
                      <div class="rounded-control bg-surface px-2.5 py-1.5 flex items-center gap-2 text-[11.5px] font-mono min-w-0">
                        <span
                          class={`font-medium shrink-0 w-10 ${
                            entry.outcome === "allow"
                              ? "text-ok"
                              : entry.outcome === "error"
                                ? "text-bad"
                                : "text-warn"
                          }`}
                        >
                          {entry.outcome === "ask_user" ? "ask" : entry.outcome}
                        </span>
                        <span class="text-subtle shrink-0 w-11">{entry.backend}</span>
                        <span class="text-subtle shrink-0 tabular-nums w-12 text-right">
                          {entry.durationMs}ms
                        </span>
                        <span class="text-fg truncate flex-1 min-w-0">
                          {entry.commandPreview || entry.reason || entry.error || ""}
                        </span>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          )}
        </Show>
        <div class="flex flex-col gap-2 pt-1">
          <div class="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <input
              type="text"
              aria-label="Test judge command"
              value={props.judgeTestCommand}
              placeholder="bun run scripts/check.ts"
              onInput={(event) => props.onSetJudgeTestCommand(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !props.judgeTesting) {
                  event.preventDefault();
                  props.onTestJudge();
                }
              }}
              class="flex-1 min-w-0 h-8 rounded-control border border-line bg-surface px-3 text-[16px] sm:text-[12.5px] font-mono text-fg placeholder:text-subtle focus:outline-none focus:border-accent"
            />
            <button
              type="button"
              disabled={props.judgeTesting || props.judgeStatus?.resolvedBackend === "none"}
              onClick={() => props.onTestJudge()}
              class="h-8 rounded-pill bg-surface-2 hover:bg-surface-hover disabled:opacity-50 px-3.5 text-[12.5px] font-medium text-fg transition-colors shrink-0"
            >
              {props.judgeTesting ? "Testing..." : "Test judge"}
            </button>
          </div>
          <Show when={props.judgeTestResult}>
            {(result) => (
              <span class={`text-[12px] ${result().ok ? "text-ok" : "text-bad"}`}>
                {result().ok
                  ? `${result().verdict === "allow" ? "Allowed" : "Ask user"} in ${result().latencyMs ?? 0}ms${result().modelLabel ? ` via ${result().modelLabel}` : ""}${(result().inputTokens ?? 0) + (result().outputTokens ?? 0) > 0 ? `, ${(result().inputTokens ?? 0) + (result().outputTokens ?? 0)} tok` : ""} (${result().reason ?? ""})`
                  : (result().error ?? "Test failed")}
              </span>
            )}
          </Show>
        </div>
      </Show>
      <Show
        when={
          battenStore.state.settings.autoJudgeEnabled &&
          battenStore.state.settings.autoJudgeBackend === "auto"
        }
      >
        <div class="pt-1">
          <button
            type="button"
            onClick={() => props.onToggleShowLocalJudgeModels()}
            class="min-h-8 px-3 rounded-pill border border-line bg-surface-2/60 hover:bg-surface-hover inline-flex items-center text-[12px] font-medium text-fg transition-colors"
          >
            {props.showLocalJudgeModels
              ? "Hide local offline GGUF models"
              : "Manage local offline GGUF models (llama.cpp)"}
          </button>
        </div>
      </Show>
      <Show
        when={
          props.judgeStatus &&
          ((battenStore.state.settings.autoJudgeEnabled &&
            (battenStore.state.settings.autoJudgeBackend === "local" ||
              props.showLocalJudgeModels)) ||
            props.judgeStatus.models.some(
              (entry) =>
                entry.state === "downloading" || entry.state === "downloading_runtime",
            ))
        }
      >
        <div class="flex flex-col gap-2 pt-1">
          <For each={props.judgeStatus!.models}>
            {(model) => {
              const isSelected = () =>
                battenStore.state.settings.autoJudgeModelId === model.id;
              const isActive = () =>
                isSelected() && props.judgeStatus?.resolvedBackend === "local";
              const isStandbyFallback = () =>
                isSelected() &&
                props.judgeStatus?.resolvedBackend === "api" &&
                battenStore.state.settings.autoJudgeBackend === "auto";
              const isDownloading = () =>
                model.state === "downloading" || model.state === "downloading_runtime";
              const progressPercent = () => {
                if (!model.totalBytes || model.totalBytes <= 0) {
                  return 0;
                }
                return Math.min(100, Math.round((model.downloadedBytes / model.totalBytes) * 100));
              };
              return (
                <div class="rounded-card border border-line bg-surface px-4 py-3 flex flex-col gap-2">
                  <div class="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                    <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                      <div class="flex items-baseline gap-2 min-w-0">
                        <span class="text-[13.5px] font-medium text-fg batten-truncate-baseline">
                          {model.name}
                        </span>
                        <span class="text-[11.5px] font-mono text-subtle shrink-0">
                          {formatMegabytes(model.sizeBytes)}
                        </span>
                        <Show when={model.recommended}>
                          <span class="text-[11.5px] font-medium text-ok shrink-0">
                            Recommended
                          </span>
                        </Show>
                        <Show when={isStandbyFallback()}>
                          <span class="text-[11.5px] font-medium text-muted shrink-0">
                            Fallback
                          </span>
                        </Show>
                      </div>
                      <span class="text-[12px] text-muted">{model.summary}</span>
                      <Show when={model.error}>
                        <span class="text-[12px] text-bad">{model.error}</span>
                      </Show>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <Show when={isDownloading()}>
                        <button
                          type="button"
                          onClick={() => props.onCancelJudgeDownload(model.id)}
                          class="h-7 rounded-pill bg-surface-2 hover:bg-surface-hover px-3 text-[12px] font-medium text-fg transition-colors"
                        >
                          Cancel
                        </button>
                      </Show>
                      <Show when={model.state === "available" || model.state === "error"}>
                        <button
                          type="button"
                          onClick={() => props.onDownloadJudge(model.id)}
                          class="h-7 rounded-pill bg-action text-action-fg hover:opacity-90 px-3 text-[12px] font-medium transition-opacity"
                        >
                          Download
                        </button>
                      </Show>
                      <Show when={model.state === "downloaded"}>
                        <button
                          type="button"
                          disabled={isActive()}
                          onClick={() =>
                            props.onUpdateJudgeSettingsAndRefresh({
                              autoJudgeModelId: model.id,
                              autoJudgeEnabled: true,
                              autoJudgeBackend: "local",
                            })
                          }
                          class={`h-7 rounded-pill px-3 text-[12px] font-medium transition-colors ${
                            isActive()
                              ? "bg-surface-2 text-ok"
                              : "bg-action text-action-fg hover:opacity-90"
                          }`}
                        >
                          {isActive() ? "Active" : "Use"}
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${model.name}`}
                          onClick={() => props.onDeleteJudgeModel(model.id)}
                          class="w-7 h-7 rounded-control text-muted hover:text-bad hover:bg-bad/10 flex items-center justify-center transition-colors"
                        >
                          <TrashIcon class="w-3.5 h-3.5" />
                        </button>
                      </Show>
                    </div>
                  </div>
                  <Show when={isDownloading()}>
                    <div class="flex flex-col gap-1">
                      <div class="h-1.5 w-full rounded-pill bg-surface-2 overflow-hidden">
                        <div
                          class="h-full rounded-pill bg-action transition-[width]"
                          style={{ width: `${Math.max(3, progressPercent())}%` }}
                        />
                      </div>
                      <span class="text-[11.5px] font-mono text-subtle">
                        {model.state === "downloading_runtime"
                          ? `Downloading llama.cpp runtime (${progressPercent()}%)`
                          : `Downloading model (${formatMegabytes(model.downloadedBytes)} / ${formatMegabytes(model.totalBytes)})`}
                      </span>
                    </div>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </SettingsSection>
  );
}

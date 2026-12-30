import {
  formatModelDisplayName,
  formatProviderDisplayName,
  isFastJudgeModelName,
  type SandboxMode,
} from "@batten/protocol";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import {
  cancelSafetyJudgeDownload,
  clearSafetyJudgeCache,
  deleteSafetyJudgeModel,
  downloadSafetyJudgeModel,
  fetchPermissionRules,
  fetchSafetyJudgeStatus,
  revokeAlwaysAllowRule,
  testSafetyJudge,
} from "../../lib/api";
import type {
  ExecutionMode,
  JudgeStatusReport,
  PermissionRulesReport,
} from "../../lib/types";
import { battenStore } from "../../state/store";
import { SelectControl } from "../SelectControl";
import { AlwaysAllowSection } from "./AlwaysAllowSection";
import { SafetyJudgeSection } from "./SafetyJudgeSection";
import {
  PERMISSION_CHOICES,
  persistedSettingsResults,
  SettingsRow,
  SettingsSection,
  SwitchPill,
} from "./SettingsPrimitives";

export function PermissionsTab() {
  const { judgeTestResult, setJudgeTestResult } = persistedSettingsResults;
  const [permissionRules, setPermissionRules] = createSignal<PermissionRulesReport | null>(null);
  const [permissionsLoading, setPermissionsLoading] = createSignal(false);
  const [judgeStatus, setJudgeStatus] = createSignal<JudgeStatusReport | null>(null);
  const [judgeTesting, setJudgeTesting] = createSignal(false);
  const [judgeTestCommand, setJudgeTestCommand] = createSignal("bun run scripts/check.ts");
  const [judgeClearingCache, setJudgeClearingCache] = createSignal(false);
  const [showLocalJudgeModels, setShowLocalJudgeModels] = createSignal(false);

  let judgePollTimer: ReturnType<typeof setInterval> | null = null;

  const stopJudgePolling = () => {
    if (judgePollTimer !== null) {
      clearInterval(judgePollTimer);
      judgePollTimer = null;
    }
  };

  onCleanup(() => {
    stopJudgePolling();
  });

  const syncJudgePolling = (report: JudgeStatusReport | null) => {
    const hasActiveDownload = Boolean(
      report?.models.some(
        (entry) => entry.state === "downloading" || entry.state === "downloading_runtime",
      ),
    );
    if (hasActiveDownload && judgePollTimer === null) {
      judgePollTimer = setInterval(() => {
        void fetchSafetyJudgeStatus()
          .then((fresh) => {
            setJudgeStatus(fresh);
            syncJudgePolling(fresh);
          })
          .catch(() => {
            stopJudgePolling();
          });
      }, 800);
    } else if (!hasActiveDownload) {
      stopJudgePolling();
    }
  };

  const refreshJudgeStatus = async () => {
    try {
      const status = await fetchSafetyJudgeStatus();
      setJudgeStatus(status);
      syncJudgePolling(status);
    } catch {
      // Keep UI responsive when judge status endpoint is unavailable.
    }
  };

  const refreshPermissions = async () => {
    setPermissionsLoading(true);
    try {
      const [report] = await Promise.all([
        fetchPermissionRules(),
        refreshJudgeStatus(),
      ]);
      setPermissionRules(report);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to load permissions");
    } finally {
      setPermissionsLoading(false);
    }
  };

  onMount(() => {
    void refreshPermissions();
  });

  const handleDownloadJudge = async (modelId: string) => {
    try {
      const status = await downloadSafetyJudgeModel(modelId);
      setJudgeStatus(status);
      syncJudgePolling(status);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to start download");
    }
  };

  const handleCancelJudgeDownload = async (modelId: string) => {
    try {
      const response = await cancelSafetyJudgeDownload(modelId);
      setJudgeStatus(response.status);
      syncJudgePolling(response.status);
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to cancel download");
    }
  };

  const handleDeleteJudgeModel = async (modelId: string) => {
    try {
      const response = await deleteSafetyJudgeModel(modelId);
      setJudgeStatus(response.status);
      syncJudgePolling(response.status);
      if (battenStore.state.settings.autoJudgeModelId === modelId) {
        battenStore.setState("settings", response.settings);
      }
      setJudgeTestResult(null);
      battenStore.showToast("Removed local safety judge model");
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to delete model");
    }
  };

  const handleTestJudge = async () => {
    setJudgeTesting(true);
    setJudgeTestResult(null);
    try {
      const command = judgeTestCommand().trim() || "bun run scripts/check.ts";
      const result = await testSafetyJudge(command);
      setJudgeTestResult(result);
    } catch (error) {
      setJudgeTestResult({
        ok: false,
        error: error instanceof Error ? error.message : "Safety judge test failed",
      });
    } finally {
      setJudgeTesting(false);
    }
  };

  const handleClearJudgeCache = async () => {
    setJudgeClearingCache(true);
    try {
      const response = await clearSafetyJudgeCache();
      setJudgeStatus(response.status);
      battenStore.showToast(
        response.cleared > 0
          ? `Cleared ${response.cleared} cached allow verdict${response.cleared === 1 ? "" : "s"}`
          : "Judge verdict cache is already empty",
      );
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to clear cache");
    } finally {
      setJudgeClearingCache(false);
    }
  };

  const updateJudgeSettingsAndRefresh = async (patch: Record<string, unknown>) => {
    await battenStore.updateSettings(patch);
    setJudgeTestResult(null);
    await refreshJudgeStatus();
  };

  const handleToggleGuardRule = async (ruleId: string) => {
    const current = battenStore.state.settings.disabledGuardRules;
    const next = current.includes(ruleId)
      ? current.filter((entry) => entry !== ruleId)
      : [...current, ruleId];
    await battenStore.updateSettings({ disabledGuardRules: next });
    await refreshPermissions();
  };

  const handleRevokeAlwaysAllow = async (key?: string) => {
    try {
      const response = await revokeAlwaysAllowRule(key);
      setPermissionRules((previous) =>
        previous ? { ...previous, alwaysAllowRules: response.alwaysAllowRules } : previous,
      );
      battenStore.showToast(key ? "Revoked saved rule" : "Cleared all saved rules");
    } catch (error) {
      battenStore.showToast(error instanceof Error ? error.message : "Failed to revoke rule");
    }
  };

  const selectedPermissionMeta = createMemo(
    () =>
      PERMISSION_CHOICES.find((choice) => choice.value === battenStore.state.settings.defaultMode) ??
      PERMISSION_CHOICES[2]!,
  );

  const judgeApiModelOptions = createMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: "", label: "Auto-pick fastest ready model" },
    ];
    const seen = new Set<string>([""]);
    const statuses = battenStore.state.providers?.statuses ?? [];
    for (const status of statuses) {
      if (!status.ready || status.profile.driver !== "native-llm") {
        continue;
      }
      const profile = status.profile;
      const providerLabel = formatProviderDisplayName(profile);
      const candidates = Array.from(
        new Set([
          ...(profile.defaultModel ? [profile.defaultModel] : []),
          ...profile.models,
        ]),
      ).filter((model) => model.trim().length > 0);
      for (const model of candidates) {
        const value = `${profile.id}:${model}`;
        if (seen.has(value)) {
          continue;
        }
        seen.add(value);
        const fastTag = isFastJudgeModelName(model) ? " [fast]" : "";
        options.push({
          value,
          label: `${formatModelDisplayName(model)} (${providerLabel})${fastTag}`,
        });
      }
    }
    const savedValue = (battenStore.state.settings.autoJudgeApiModel ?? "").trim();
    if (savedValue && !seen.has(savedValue)) {
      options.push({ value: savedValue, label: `Saved: ${savedValue}` });
    }
    return options;
  });

  const resolvedJudgeSummary = createMemo(() => {
    const status = judgeStatus();
    if (!battenStore.state.settings.autoJudgeEnabled) {
      return "Fast deterministic rules handle safe reads, edits, builds, tests, lint, and reversible git commands at zero cost.";
    }
    if (!status) {
      return "Checking available judge models...";
    }
    if (status.resolvedBackend === "api" && status.resolvedModelLabel) {
      const fallbackNote =
        battenStore.state.settings.autoJudgeBackend === "auto" && status.localFallbackReady
          ? " Local offline fallback ready."
          : "";
      return status.resolvedSource === "auto"
        ? `Using ${status.resolvedModelLabel} (auto-selected fastest ready model).${fallbackNote}`
        : `Using ${status.resolvedModelLabel}.${fallbackNote}`;
    }
    if (status.resolvedBackend === "local" && status.resolvedModelLabel) {
      return `Using ${status.resolvedModelLabel} on your machine.`;
    }
    if (battenStore.state.settings.autoJudgeBackend === "local") {
      return "Download and activate a local GGUF model below, or switch backend to Auto.";
    }
    if (battenStore.state.settings.autoJudgeBackend === "api" && battenStore.state.settings.autoJudgeApiModel) {
      return "The selected API model is unavailable right now. Falling back to manual prompts.";
    }
    return "No ready API or local model found. Fast rules still run, and unfamiliar commands ask you.";
  });

  return (
    <>
      <div class="flex flex-col gap-1">
        <h1 class="text-[22px] font-medium tracking-tight text-fg">Permissions</h1>
        <p class="text-[13px] text-muted">
          Set the default session mode, auto-approval judge, guard rules, and saved approvals.
        </p>
      </div>
      <Show
        when={!permissionsLoading() && permissionRules()}
        fallback={
          <div class="flex flex-col gap-2" aria-busy="true">
            <div class="h-14 rounded-card batten-skeleton-bar" />
            <div class="h-14 rounded-card batten-skeleton-bar" />
          </div>
        }
      >
        {(report) => (
          <div class="flex flex-col gap-6">
            <SettingsSection
              title="Session defaults"
              subtitle="Applied to new turns unless overridden per project or thread."
            >
              <Show
                when={battenStore.state.settings.experienceProfile === "guided"}
                fallback={
                  <SettingsRow
                    title="Workspace sandbox"
                    description={
                      report().sandboxStatus
                        ? `Contains shell commands inside the workspace (backend: ${report().sandboxStatus!.backend}${report().sandboxStatus!.kernelEnforced ? ", kernel enforced" : ", guarded process containment"}).`
                        : "Contains shell commands inside the workspace and reduces approval prompts."
                    }
                  >
                    <SelectControl
                      ariaLabel="Workspace sandbox"
                      value={battenStore.state.settings.sandboxMode}
                      onChange={(value) =>
                        void battenStore.updateSettings({
                          sandboxMode: value as SandboxMode,
                        })
                      }
                      options={[
                        { value: "auto", label: "Auto (Guided & Builder)" },
                        { value: "workspace-write", label: "Workspace write" },
                        { value: "read-only", label: "Read-only" },
                        { value: "network-off", label: "Network off" },
                        { value: "off", label: "Off" },
                      ]}
                    />
                  </SettingsRow>
                }
              >
                <SettingsRow
                  title="Safe Mode (this folder only)"
                  description="Keeps commands inside your project folder so batten asks for permission far less often."
                >
                  <SwitchPill
                    checked={battenStore.state.settings.sandboxMode !== "off"}
                    label="Safe Mode (this folder only)"
                    onToggle={() =>
                      void battenStore.updateSettings({
                        sandboxMode:
                          battenStore.state.settings.sandboxMode === "off"
                            ? "workspace-write"
                            : "off",
                      })
                    }
                  />
                </SettingsRow>
              </Show>
              <SettingsRow
                title="Default permissions"
                description={selectedPermissionMeta().description}
              >
                <SelectControl
                  ariaLabel="Default permissions"
                  value={battenStore.state.settings.defaultMode}
                  onChange={(value) =>
                    void battenStore.updateSettings({ defaultMode: value as ExecutionMode })
                  }
                  options={PERMISSION_CHOICES.map((choice) => ({
                    value: choice.value,
                    label: choice.label,
                  }))}
                />
              </SettingsRow>
            </SettingsSection>

            <SafetyJudgeSection
              judgeStatus={judgeStatus()}
              resolvedJudgeSummary={resolvedJudgeSummary()}
              judgeApiModelOptions={judgeApiModelOptions()}
              judgeClearingCache={judgeClearingCache()}
              judgeTestCommand={judgeTestCommand()}
              judgeTesting={judgeTesting()}
              judgeTestResult={judgeTestResult()}
              showLocalJudgeModels={showLocalJudgeModels()}
              onSetJudgeTestCommand={setJudgeTestCommand}
              onToggleShowLocalJudgeModels={() => setShowLocalJudgeModels((open) => !open)}
              onRefreshJudgeStatus={() => void refreshJudgeStatus()}
              onClearJudgeCache={() => void handleClearJudgeCache()}
              onTestJudge={() => void handleTestJudge()}
              onDownloadJudge={(modelId) => void handleDownloadJudge(modelId)}
              onCancelJudgeDownload={(modelId) => void handleCancelJudgeDownload(modelId)}
              onDeleteJudgeModel={(modelId) => void handleDeleteJudgeModel(modelId)}
              onUpdateJudgeSettingsAndRefresh={(patch) => void updateJudgeSettingsAndRefresh(patch)}
            />

            <SettingsSection
              title="Guard rules"
              subtitle="Toggle Layer 2/3 guard checks enforced by batten."
            >
              <For each={report().guardRules}>
                {(rule) => {
                  const isEnabled = () =>
                    !battenStore.state.settings.disabledGuardRules.includes(rule.id);
                  return (
                    <SettingsRow title={rule.label} description={rule.description}>
                      <SwitchPill
                        checked={isEnabled()}
                        label={rule.label}
                        onToggle={() => void handleToggleGuardRule(rule.id)}
                      />
                    </SettingsRow>
                  );
                }}
              </For>
            </SettingsSection>

            <AlwaysAllowSection
              rules={report().alwaysAllowRules}
              onRulesChange={(updated) =>
                setPermissionRules((previous) =>
                  previous ? { ...previous, alwaysAllowRules: updated } : previous,
                )
              }
              onRevoke={(key) => void handleRevokeAlwaysAllow(key)}
            />
          </div>
        )}
      </Show>
    </>
  );
}

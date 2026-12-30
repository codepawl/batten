import { createMemo, For, Show } from "solid-js";
import type { ProviderQuotaSnapshot } from "../../lib/types";
import { ProviderLogo } from "../ProviderLogo";
import {
  asProfileDriver,
  formatResetCountdown,
  groupQuotaBuckets,
} from "./SettingsPrimitives";

export function UsageQuotasSection(props: {
  quotas: ProviderQuotaSnapshot[];
  onConfigureProvider: (profileId: string) => void;
}) {
  const liveQuotas = createMemo(() =>
    props.quotas.filter((entry) => entry.status === "available"),
  );
  const otherConfiguredQuotas = createMemo(() =>
    props.quotas.filter(
      (entry) =>
        entry.status === "local" ||
        entry.status === "unsupported" ||
        entry.status === "error",
    ),
  );
  const unconfiguredQuotas = createMemo(() =>
    props.quotas.filter((entry) => entry.status === "not_configured"),
  );

  return (
    <section class="flex flex-col gap-3">
      <div class="flex flex-col gap-0.5">
        <h2 class="text-[14px] font-semibold text-fg">Plan limits</h2>
        <p class="text-[12.5px] text-muted">
          Live allowance remaining for providers that report subscription quotas.
        </p>
      </div>

      <For each={liveQuotas()}>
        {(provider) => {
          const bucketGroups = createMemo(() => groupQuotaBuckets(provider.buckets));
          return (
            <div class="rounded-card border border-line bg-surface p-5 flex flex-col gap-5">
              <div class="flex items-center justify-between gap-3">
                <div class="flex items-center gap-2.5 min-w-0">
                  <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                    <ProviderLogo
                      profile={{
                        id: provider.profileId,
                        label: provider.displayName,
                        driver: asProfileDriver(provider.driver),
                      }}
                      class="w-4 h-4 text-fg shrink-0"
                    />
                  </div>
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="text-[14px] font-medium text-fg truncate">
                      {provider.displayName}
                    </span>
                    <Show when={provider.planLabel}>
                      <span class="text-[12px] text-muted shrink-0">
                        {provider.planLabel}
                      </span>
                    </Show>
                  </div>
                </div>
              </div>

              <div class="flex flex-col gap-5">
                <For each={bucketGroups()}>
                  {(group) => (
                    <div class="flex flex-col gap-3.5">
                      <Show when={group.label}>
                        <div class="text-[12.5px] font-medium text-muted">
                          {group.label}
                        </div>
                      </Show>
                      <For each={group.buckets}>
                        {(bucket) => {
                          const resetText = () => formatResetCountdown(bucket.resetAt);
                          const subtitleText = () => {
                            const parts = [bucket.note, resetText()].filter(
                              (value): value is string => Boolean(value && value.length > 0),
                            );
                            return parts.join(". ");
                          };
                          return (
                            <div class="flex flex-col gap-1.5">
                              <div class="flex items-baseline justify-between gap-3">
                                <div class="flex flex-col gap-0.5 min-w-0">
                                  <span class="text-[13px] font-medium text-fg">
                                    {bucket.label}
                                  </span>
                                  <Show when={subtitleText()}>
                                    <span class="text-[12px] text-muted">
                                      {subtitleText()}
                                    </span>
                                  </Show>
                                </div>
                                <Show
                                  when={!bucket.disabled}
                                  fallback={
                                    <span class="text-[12px] text-subtle shrink-0">
                                      Paused
                                    </span>
                                  }
                                >
                                  <span
                                    class={`text-[12.5px] font-mono tabular-nums shrink-0 ${
                                      bucket.remainingPercent === 0
                                        ? "text-bad font-medium"
                                        : "text-fg"
                                    }`}
                                  >
                                    {bucket.remainingPercent}% left
                                  </span>
                                </Show>
                              </div>
                              <Show when={!bucket.disabled}>
                                <div class="h-1.5 w-full rounded-pill bg-surface-2 overflow-hidden">
                                  <div
                                    class={`h-full rounded-pill transition-[width] duration-300 ${
                                      bucket.remainingPercent === 0 ? "bg-bad" : "bg-action"
                                    }`}
                                    style={{
                                      width: `${Math.max(0, Math.min(100, bucket.remainingPercent))}%`,
                                    }}
                                  />
                                </div>
                              </Show>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  )}
                </For>
              </div>
            </div>
          );
        }}
      </For>

      <Show when={otherConfiguredQuotas().length > 0 || unconfiguredQuotas().length > 0}>
        <div class="rounded-card border border-line bg-surface p-2 flex flex-col gap-0.5">
          <For each={otherConfiguredQuotas()}>
            {(provider) => (
              <div
                data-quota-status={provider.status}
                class="py-2.5 px-3 rounded-control flex items-center justify-between gap-3"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                    <ProviderLogo
                      profile={{
                        id: provider.profileId,
                        label: provider.displayName,
                        driver: asProfileDriver(provider.driver),
                      }}
                      class="w-4 h-4 text-fg shrink-0"
                    />
                  </div>
                  <div class="flex flex-col gap-0.5 min-w-0">
                    <span class="text-[13.5px] font-medium text-fg truncate">
                      {provider.displayName}
                    </span>
                    <span class="text-[12px] text-muted truncate">
                      {provider.reason ?? "No plan limit"}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </For>

          <For each={unconfiguredQuotas()}>
            {(provider) => (
              <div
                data-quota-status="not_configured"
                class="py-2.5 px-3 rounded-control flex items-center justify-between gap-3 opacity-75 hover:opacity-100 hover:bg-surface-2/60 transition-[opacity,background-color]"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <div class="w-7 h-7 rounded-control bg-surface-2 flex items-center justify-center shrink-0">
                    <ProviderLogo
                      profile={{
                        id: provider.profileId,
                        label: provider.displayName,
                        driver: asProfileDriver(provider.driver),
                      }}
                      class="w-4 h-4 text-muted shrink-0"
                    />
                  </div>
                  <div class="flex flex-col gap-0.5 min-w-0">
                    <span class="text-[13.5px] font-medium text-muted truncate">
                      {provider.displayName}
                    </span>
                    <span class="text-[12px] text-subtle truncate">
                      Not configured
                      {provider.reason && provider.reason !== "Not configured"
                        ? `, ${provider.reason}`
                        : ""}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label={`Configure ${provider.displayName}`}
                  onClick={() => props.onConfigureProvider(provider.profileId)}
                  class="rounded-pill bg-surface-2 hover:bg-surface-hover text-fg px-3 py-1 text-[12px] font-medium whitespace-nowrap transition-colors shrink-0"
                >
                  Configure
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
    </section>
  );
}

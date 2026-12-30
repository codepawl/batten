import { basename } from "node:path";
import { formatProviderDisplayName } from "@batten/protocol";
import { isLoopbackUrl } from "../browser-check";
import { resolveExecutablePath, type ProviderStatus } from "../provider-loader";
import {
  isOpenMathOsProfile,
  probeOpenMathOsQuota,
  runAgyUsageProbe,
  runCodexRateLimitsProbe,
} from "./probes";
import {
  DEFAULT_TIMEOUT_MS,
  STATUS_SORT_ORDER,
  type ProbeQuotaOptions,
  type ProviderQuotaSnapshot,
  type QuotaBucket,
} from "./types";

export async function probeProviderQuota(
  status: ProviderStatus,
  options: ProbeQuotaOptions = {},
): Promise<ProviderQuotaSnapshot> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchedAt = new Date().toISOString();
  const baseSnapshot = {
    profileId: status.profile.id,
    displayName: formatProviderDisplayName(status.profile),
    driver: status.profile.driver,
    ready: status.ready,
    planLabel: null as string | null,
    buckets: [] as QuotaBucket[],
    fetchedAt,
  };

  if (!status.ready) {
    const reason = status.missingEnvKey
      ? `Missing ${status.missingEnvKey}`
      : status.binaryFound === false
        ? "CLI not installed"
        : "Not configured";
    return {
      ...baseSnapshot,
      status: "not_configured",
      reason,
    };
  }

  if (status.profile.driver === "native-llm") {
    if (status.profile.baseUrl && isLoopbackUrl(status.profile.baseUrl)) {
      return {
        ...baseSnapshot,
        status: "local",
        reason: "Local runtime (no plan limit)",
      };
    }
    if (isOpenMathOsProfile(status.profile)) {
      const platformKey = process.env["OPENMATHOS_PLATFORM_KEY"]?.trim();
      if (!platformKey) {
        return {
          ...baseSnapshot,
          status: "unsupported",
          reason: "Set OPENMATHOS_PLATFORM_KEY (nuc_oc_) for team quota bars",
        };
      }
      const parsed = await probeOpenMathOsQuota(
        status.profile.baseUrl ?? "https://os.openmathmodel.org/v1",
        platformKey,
        timeoutMs,
        options.fetchImpl,
      );
      if (!parsed || parsed.buckets.length === 0) {
        return {
          ...baseSnapshot,
          status: "error",
          reason: "Could not read Open Math OS team quota",
        };
      }
      return {
        ...baseSnapshot,
        status: "available",
        planLabel: parsed.planLabel,
        reason: null,
        buckets: parsed.buckets,
      };
    }
    return {
      ...baseSnapshot,
      status: "unsupported",
      reason: "Pay-as-you-go API",
    };
  }

  const commandBinary = status.profile.command?.[0];
  if (!commandBinary) {
    return {
      ...baseSnapshot,
      status: "unsupported",
      reason: "Plan quota unavailable from CLI",
    };
  }

  const binaryName = basename(commandBinary);
  const resolvedBinary = resolveExecutablePath(commandBinary) ?? commandBinary;

  if (status.profile.driver === "acp" && /^agy(\.exe)?$/i.test(binaryName)) {
    const parsed = await runAgyUsageProbe(resolvedBinary, timeoutMs);
    if (!parsed || parsed.buckets.length === 0) {
      return {
        ...baseSnapshot,
        status: "error",
        reason: "Could not read plan quota",
      };
    }
    return {
      ...baseSnapshot,
      status: "available",
      planLabel: parsed.planLabel,
      reason: null,
      buckets: parsed.buckets,
    };
  }

  if (status.profile.driver === "codex-rpc" && /^codex(\.exe)?$/i.test(binaryName)) {
    const parsed = await runCodexRateLimitsProbe(resolvedBinary, timeoutMs);
    if (!parsed || parsed.buckets.length === 0) {
      return {
        ...baseSnapshot,
        status: "error",
        reason: "Could not read plan quota",
      };
    }
    return {
      ...baseSnapshot,
      status: "available",
      planLabel: parsed.planLabel,
      reason: null,
      buckets: parsed.buckets,
    };
  }

  return {
    ...baseSnapshot,
    status: "unsupported",
    reason: "Plan quota unavailable from CLI",
  };
}

export async function collectProviderQuotas(
  statuses: ProviderStatus[],
  options: ProbeQuotaOptions = {},
): Promise<ProviderQuotaSnapshot[]> {
  const results = await Promise.all(
    statuses.map((status) => probeProviderQuota(status, options)),
  );
  return results.sort((first, second) => {
    const rankDiff = STATUS_SORT_ORDER[first.status] - STATUS_SORT_ORDER[second.status];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    return first.displayName.localeCompare(second.displayName);
  });
}

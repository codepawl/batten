import type {
  ProviderCatalogResponse,
  ProviderTestResponse,
  RuntimeProfile,
  UsageReport,
  UsageWindow,
} from "../types";
import { requestJson } from "./client";

export function fetchProviders(): Promise<ProviderCatalogResponse> {
  return requestJson<ProviderCatalogResponse>("/api/providers");
}

export function saveProvider(
  profile: Partial<RuntimeProfile> & { id: string; label: string; driver: RuntimeProfile["driver"] },
): Promise<{ profile: RuntimeProfile; filePath: string }> {
  return requestJson("/api/providers", {
    method: "POST",
    body: JSON.stringify(profile),
  });
}

export function deleteProvider(providerId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/providers/${encodeURIComponent(providerId)}`, {
    method: "DELETE",
  });
}

export function testProvider(
  profile: Partial<RuntimeProfile> & { id: string; label: string; driver: RuntimeProfile["driver"] },
): Promise<ProviderTestResponse> {
  return requestJson<ProviderTestResponse>("/api/providers/test", {
    method: "POST",
    body: JSON.stringify(profile),
  });
}

export function saveProviderSecret(
  envKey: string,
  value: string,
): Promise<{ ok: boolean; envKey: string; configured: boolean }> {
  return requestJson<{ ok: boolean; envKey: string; configured: boolean }>(
    "/api/providers/secret",
    {
      method: "POST",
      body: JSON.stringify({ envKey, value }),
    },
  );
}

export function fetchUsage(
  window: UsageWindow = "7d",
  limit = 25,
  refresh = false,
): Promise<UsageReport> {
  const params = new URLSearchParams({
    window,
    limit: String(limit),
  });
  if (refresh) {
    params.set("refresh", "true");
  }
  return requestJson(`/api/usage?${params.toString()}`);
}

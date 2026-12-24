import { formatProviderDisplayName } from "@batten/protocol";
import type { ProviderStatus } from "./types";

export type ProviderSortMode = "recommended" | "name" | "status" | "source";
export type ProviderStatusFilter = "all" | "ready" | "needs-setup";
export type ProviderTypeFilter = "all" | "cli" | "api";
export type ProviderSourceFilter = "all" | "detected" | "user";

export interface ProviderFilterState {
  query: string;
  sort: ProviderSortMode;
  status: ProviderStatusFilter;
  type: ProviderTypeFilter;
  source: ProviderSourceFilter;
}

export const DEFAULT_PROVIDER_FILTER_STATE: ProviderFilterState = {
  query: "",
  sort: "recommended",
  status: "all",
  type: "all",
  source: "all",
};

export function countActiveProviderFilters(state: ProviderFilterState): number {
  let count = 0;
  if (state.query.trim().length > 0) {
    count += 1;
  }
  if (state.sort !== "recommended") {
    count += 1;
  }
  if (state.status !== "all") {
    count += 1;
  }
  if (state.type !== "all") {
    count += 1;
  }
  if (state.source !== "all") {
    count += 1;
  }
  return count;
}

function compareNames(left: ProviderStatus, right: ProviderStatus): number {
  const leftName = formatProviderDisplayName(left.profile).toLowerCase();
  const rightName = formatProviderDisplayName(right.profile).toLowerCase();
  return leftName.localeCompare(rightName);
}

export function filterAndSortProviders(
  entries: readonly ProviderStatus[],
  filter: ProviderFilterState,
  defaultProfileId: string | null,
): ProviderStatus[] {
  const normalizedQuery = filter.query.trim().toLowerCase();

  const filtered = entries.filter((entry) => {
    if (filter.status === "ready" && !entry.ready) {
      return false;
    }
    if (filter.status === "needs-setup" && entry.ready) {
      return false;
    }
    const isApiDriver = entry.profile.driver === "native-llm";
    if (filter.type === "cli" && isApiDriver) {
      return false;
    }
    if (filter.type === "api" && !isApiDriver) {
      return false;
    }
    if (filter.source === "detected" && entry.source !== "template") {
      return false;
    }
    if (filter.source === "user" && entry.source !== "user") {
      return false;
    }
    if (normalizedQuery.length > 0) {
      const displayName = formatProviderDisplayName(entry.profile).toLowerCase();
      const matchesName = displayName.includes(normalizedQuery);
      const matchesId = entry.profile.id.toLowerCase().includes(normalizedQuery);
      const matchesModel = entry.profile.defaultModel.toLowerCase().includes(normalizedQuery);
      const matchesUrl = (entry.profile.baseUrl ?? "").toLowerCase().includes(normalizedQuery);
      if (!matchesName && !matchesId && !matchesModel && !matchesUrl) {
        return false;
      }
    }
    return true;
  });

  return [...filtered].sort((left, right) => {
    const leftDefault = left.profile.id === defaultProfileId;
    const rightDefault = right.profile.id === defaultProfileId;

    if (filter.sort === "name") {
      return compareNames(left, right);
    }

    if (filter.sort === "status") {
      if (left.ready !== right.ready) {
        return left.ready ? -1 : 1;
      }
      if (leftDefault !== rightDefault) {
        return leftDefault ? -1 : 1;
      }
      return compareNames(left, right);
    }

    if (filter.sort === "source") {
      const leftUser = left.source === "user";
      const rightUser = right.source === "user";
      if (leftUser !== rightUser) {
        return leftUser ? -1 : 1;
      }
      if (left.ready !== right.ready) {
        return left.ready ? -1 : 1;
      }
      return compareNames(left, right);
    }

    // Default "recommended": default first, then ready, then alphabetical.
    if (leftDefault !== rightDefault) {
      return leftDefault ? -1 : 1;
    }
    if (left.ready !== right.ready) {
      return left.ready ? -1 : 1;
    }
    return compareNames(left, right);
  });
}

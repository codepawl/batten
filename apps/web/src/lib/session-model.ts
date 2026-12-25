import { clampEffortToSupported, resolveModelSupportedEfforts } from "@batten/protocol";
import type { ReasoningEffort, RuntimeProfile, SessionNode, ThreadRecord } from "./types";

export interface SessionModelChoice {
  profileId: string;
  model: string;
  effort: ReasoningEffort;
}

export interface RecentModelEntry {
  profileId: string;
  model: string;
  effort?: ReasoningEffort;
  usedAt: string;
}

export interface PreviousModelReference {
  profileId: string;
  model: string;
  effort?: ReasoningEffort;
}

const RECENT_MODELS_STORAGE_KEY = "batten.recentModels.v1";
const LAST_GLOBAL_MODEL_STORAGE_KEY = "batten.lastModelSelection.v1";
const DEFAULT_MAX_RECENT_MODELS = 6;

const VALID_EFFORTS = new Set<ReasoningEffort>(["low", "medium", "high", "xhigh"]);

function isValidEffort(value: unknown): value is ReasoningEffort {
  return typeof value === "string" && VALID_EFFORTS.has(value as ReasoningEffort);
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") {
      return null;
    }
    return localStorage;
  } catch {
    return null;
  }
}

function modelIdentityKey(profileId: string, model: string): string {
  return `${profileId}::${model}`;
}

export function loadRecentModels(): RecentModelEntry[] {
  const storage = getSafeStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(RECENT_MODELS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    const result: RecentModelEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") {
        continue;
      }
      const record = item as Record<string, unknown>;
      const profileId = typeof record["profileId"] === "string" ? record["profileId"].trim() : "";
      const model = typeof record["model"] === "string" ? record["model"] : "";
      const usedAt =
        typeof record["usedAt"] === "string" ? record["usedAt"] : new Date().toISOString();
      if (!profileId) {
        continue;
      }
      result.push({
        profileId,
        model,
        ...(isValidEffort(record["effort"]) ? { effort: record["effort"] } : {}),
        usedAt,
      });
    }
    return result.slice(0, DEFAULT_MAX_RECENT_MODELS);
  } catch {
    return [];
  }
}

export function saveRecentModels(entries: RecentModelEntry[]): void {
  const storage = getSafeStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(
      RECENT_MODELS_STORAGE_KEY,
      JSON.stringify(entries.slice(0, DEFAULT_MAX_RECENT_MODELS)),
    );
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function pushRecentModel(
  entries: RecentModelEntry[],
  next: { profileId: string; model: string; effort?: ReasoningEffort },
  maxItems = DEFAULT_MAX_RECENT_MODELS,
): RecentModelEntry[] {
  const trimmedProfileId = next.profileId.trim();
  if (!trimmedProfileId) {
    return entries.slice(0, maxItems);
  }
  const key = modelIdentityKey(trimmedProfileId, next.model);
  const filtered = entries.filter(
    (entry) => modelIdentityKey(entry.profileId, entry.model) !== key,
  );
  const inserted: RecentModelEntry = {
    profileId: trimmedProfileId,
    model: next.model,
    ...(next.effort ? { effort: next.effort } : {}),
    usedAt: new Date().toISOString(),
  };
  return [inserted, ...filtered].slice(0, maxItems);
}

export function loadLastGlobalModel(): SessionModelChoice | null {
  const storage = getSafeStorage();
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(LAST_GLOBAL_MODEL_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    const profileId = typeof record["profileId"] === "string" ? record["profileId"].trim() : "";
    const model = typeof record["model"] === "string" ? record["model"] : "";
    const effort = isValidEffort(record["effort"]) ? record["effort"] : "medium";
    if (!profileId) {
      return null;
    }
    return { profileId, model, effort };
  } catch {
    return null;
  }
}

export function saveLastGlobalModel(choice: SessionModelChoice): void {
  const storage = getSafeStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(LAST_GLOBAL_MODEL_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function resolveThreadModelSelection(input: {
  thread: ThreadRecord | null;
  nodes?: SessionNode[];
  profiles: RuntimeProfile[];
  fallbackEffort: ReasoningEffort;
}): SessionModelChoice | null {
  const profileMap = new Map(input.profiles.map((profile) => [profile.id, profile]));

  if (input.thread?.lastProfileId) {
    const profile = profileMap.get(input.thread.lastProfileId);
    if (profile) {
      const model = input.thread.lastModel || profile.defaultModel || "";
      const supported = resolveModelSupportedEfforts(profile, model);
      const effort =
        clampEffortToSupported(input.thread.lastEffort ?? input.fallbackEffort, supported) ??
        profile.defaultEffort ??
        input.fallbackEffort;
      return { profileId: profile.id, model, effort };
    }
  }

  const nodes = input.nodes ?? [];
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index];
    if (!node || !node.profileId) {
      continue;
    }
    const profile = profileMap.get(node.profileId);
    if (!profile) {
      continue;
    }
    const model = node.model || profile.defaultModel || "";
    const supported = resolveModelSupportedEfforts(profile, model);
    const effort =
      clampEffortToSupported(input.fallbackEffort, supported) ??
      profile.defaultEffort ??
      input.fallbackEffort;
    return { profileId: profile.id, model, effort };
  }

  return null;
}

export function resolveThreadPreviousModel(input: {
  thread: ThreadRecord | null;
  nodes?: SessionNode[];
  profiles: RuntimeProfile[];
  currentProfileId: string;
  currentModel: string;
}): PreviousModelReference | null {
  const profileMap = new Map(input.profiles.map((profile) => [profile.id, profile]));
  const currentKey = modelIdentityKey(input.currentProfileId, input.currentModel);

  if (input.thread?.previousProfileId) {
    const profile = profileMap.get(input.thread.previousProfileId);
    if (profile) {
      const model = input.thread.previousModel || profile.defaultModel || "";
      if (modelIdentityKey(profile.id, model) !== currentKey) {
        return {
          profileId: profile.id,
          model,
          ...(input.thread.previousEffort ? { effort: input.thread.previousEffort } : {}),
        };
      }
    }
  }

  const nodes = input.nodes ?? [];
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index];
    if (!node || !node.profileId) {
      continue;
    }
    const profile = profileMap.get(node.profileId);
    if (!profile) {
      continue;
    }
    const model = node.model || profile.defaultModel || "";
    if (modelIdentityKey(profile.id, model) !== currentKey) {
      return { profileId: profile.id, model };
    }
  }

  return null;
}

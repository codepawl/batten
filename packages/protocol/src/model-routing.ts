import type { RuntimeProfile } from "./runtime";

export interface ResolvedModelTarget {
  profile: RuntimeProfile;
  model: string;
}

export interface BackupModelResolution extends ResolvedModelTarget {
  autoPicked: boolean;
}

export interface CrossCheckModelResolution extends ResolvedModelTarget {
  autoPicked: boolean;
  sameVendorWarning: boolean;
}

const VENDOR_PATTERNS: ReadonlyArray<{ family: string; pattern: RegExp }> = [
  { family: "anthropic", pattern: /(?:^|[^a-z0-9])(?:anthropic|claude)(?=$|[^a-z])/i },
  { family: "openai", pattern: /(?:^|[^a-z0-9])(?:openai|codex|gpt(?=[-\d.])|o[134](?=$|[-.:/_\s]))/i },
  { family: "google", pattern: /(?:^|[^a-z0-9])(?:google|gemini|agy|antigravity)(?=$|[^a-z])/i },
  { family: "deepseek", pattern: /(?:^|[^a-z0-9])deepseek(?=$|[^a-z]|v\d|r\d)/i },
  { family: "mistral", pattern: /(?:^|[^a-z0-9])mistral(?:ai)?(?=$|[^a-z])/i },
  { family: "moonshot", pattern: /(?:^|[^a-z0-9])(?:moonshot(?:ai)?|kimi)(?=$|[^a-z])/i },
  { family: "zhipu", pattern: /(?:^|[^a-z0-9])(?:zhipu(?:ai)?|glm|z\s*ai)(?=$|[^a-z])/i },
  { family: "qwen", pattern: /(?:^|[^a-z0-9])(?:qwen|alibaba)(?=$|[^a-z])/i },
  { family: "meta", pattern: /(?:^|[^a-z0-9])llama(?=$|[^a-z])/i },
  { family: "xai", pattern: /(?:^|[^a-z0-9])(?:xai|grok)(?=$|[^a-z])/i },
];

const FAST_MODEL_PATTERN = /\b(?:flash|mini|turbo|fast|instant)\b/i;
const ULTRA_FAST_MODEL_PATTERN = /\b(?:nano|lite|haiku|small)\b/i;
const FRONTIER_MODEL_PATTERN =
  /\b(?:opus|pro|astra|sol|sonnet|ultra|max|reasoning|reasoner|r1|o3|o4|gpt-6|gpt-5|gemini-4|gemini-3\.1|gemini-2\.5-pro|claude-opus|claude-sonnet|kimi-k3)\b/i;

export function inferVendorFamily(
  profileId: string,
  model?: string | null,
  baseUrl?: string | null,
): string {
  const modelText = (model ?? "").trim();
  if (modelText.length > 0) {
    for (const entry of VENDOR_PATTERNS) {
      if (entry.pattern.test(modelText)) {
        return entry.family;
      }
    }
  }
  const profileAndUrl = `${profileId} ${baseUrl ?? ""}`;
  for (const entry of VENDOR_PATTERNS) {
    if (entry.pattern.test(profileAndUrl)) {
      return entry.family;
    }
  }
  return profileId.trim().toLowerCase() || "unknown";
}

export function scoreModelCapability(modelId: string, profile: RuntimeProfile): number {
  let score = 50;
  const trimmed = modelId.trim();
  if (profile.capabilities.reasoningEffort || profile.supportedEfforts.length > 0) {
    score += 10;
  }
  if (profile.supportedEfforts.includes("xhigh") || profile.supportedEfforts.includes("max")) {
    score += 8;
  }
  if (ULTRA_FAST_MODEL_PATTERN.test(trimmed)) {
    score -= 28;
  } else if (FAST_MODEL_PATTERN.test(trimmed)) {
    score -= 20;
  } else if (FRONTIER_MODEL_PATTERN.test(trimmed)) {
    score += 25;
  }
  if (profile.driver === "codex-rpc" || profile.driver === "stream-cli" || profile.driver === "acp") {
    score += 6;
  }
  return score;
}

function listCandidateModels(readyProfiles: RuntimeProfile[]): ResolvedModelTarget[] {
  const candidates: ResolvedModelTarget[] = [];
  const seen = new Set<string>();
  for (const profile of readyProfiles) {
    if (!profile.enabled) {
      continue;
    }
    const defaultModel = profile.defaultModel.trim();
    const models = profile.models.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
    if (defaultModel.length > 0 && !models.includes(defaultModel)) {
      models.unshift(defaultModel);
    }
    if (models.length === 0) {
      continue;
    }
    for (const model of models) {
      const key = `${profile.id}\0${model}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      candidates.push({ profile, model });
    }
  }
  return candidates;
}

function findConfiguredTarget(
  configuredProfileId: string | null | undefined,
  configuredModel: string | null | undefined,
  readyProfiles: RuntimeProfile[],
): ResolvedModelTarget | null {
  const profileId = configuredProfileId?.trim();
  if (!profileId) {
    return null;
  }
  const profile = readyProfiles.find((entry) => entry.enabled && entry.id === profileId);
  if (!profile) {
    return null;
  }
  const resolvedModel =
    configuredModel?.trim() || profile.defaultModel || profile.models[0] || "";
  return { profile, model: resolvedModel };
}

function pickStrongestCandidate(
  candidates: ResolvedModelTarget[],
  sourceVendor: string,
  excludeKey: string,
): { target: ResolvedModelTarget; sameVendor: boolean } | null {
  const otherKeys = candidates.filter(
    (entry) => `${entry.profile.id}\0${entry.model}` !== excludeKey,
  );
  if (otherKeys.length === 0) {
    return null;
  }
  const crossVendor = otherKeys.filter(
    (entry) =>
      inferVendorFamily(entry.profile.id, entry.model, entry.profile.baseUrl) !== sourceVendor,
  );
  const pool = crossVendor.length > 0 ? crossVendor : otherKeys;
  const sorted = [...pool].sort(
    (left, right) =>
      scoreModelCapability(right.model, right.profile) -
      scoreModelCapability(left.model, left.profile),
  );
  const winner = sorted[0];
  if (!winner) {
    return null;
  }
  return {
    target: winner,
    sameVendor: crossVendor.length === 0,
  };
}

export function resolveBackupModel(input: {
  primaryProfileId: string;
  primaryModel: string;
  configuredProfileId?: string | null;
  configuredModel?: string | null;
  readyProfiles: RuntimeProfile[];
}): BackupModelResolution | null {
  const explicit = findConfiguredTarget(
    input.configuredProfileId,
    input.configuredModel,
    input.readyProfiles,
  );
  if (explicit) {
    return { ...explicit, autoPicked: false };
  }
  const candidates = listCandidateModels(input.readyProfiles);
  const primaryProfile = input.readyProfiles.find((entry) => entry.id === input.primaryProfileId);
  const sourceVendor = inferVendorFamily(
    input.primaryProfileId,
    input.primaryModel,
    primaryProfile?.baseUrl,
  );
  const picked = pickStrongestCandidate(
    candidates,
    sourceVendor,
    `${input.primaryProfileId}\0${input.primaryModel}`,
  );
  if (!picked) {
    return null;
  }
  return { ...picked.target, autoPicked: true };
}

export function resolveCrossCheckModel(input: {
  builderProfileId: string;
  builderModel: string;
  configuredProfileId?: string | null;
  configuredModel?: string | null;
  readyProfiles: RuntimeProfile[];
}): CrossCheckModelResolution | null {
  const builderProfile = input.readyProfiles.find((entry) => entry.id === input.builderProfileId);
  const sourceVendor = inferVendorFamily(
    input.builderProfileId,
    input.builderModel,
    builderProfile?.baseUrl,
  );
  const explicit = findConfiguredTarget(
    input.configuredProfileId,
    input.configuredModel,
    input.readyProfiles,
  );
  if (explicit) {
    const checkerVendor = inferVendorFamily(
      explicit.profile.id,
      explicit.model,
      explicit.profile.baseUrl,
    );
    return {
      ...explicit,
      autoPicked: false,
      sameVendorWarning: checkerVendor === sourceVendor,
    };
  }
  const candidates = listCandidateModels(input.readyProfiles);
  const picked = pickStrongestCandidate(
    candidates,
    sourceVendor,
    `${input.builderProfileId}\0${input.builderModel}`,
  );
  if (!picked) {
    return null;
  }
  return {
    ...picked.target,
    autoPicked: true,
    sameVendorWarning: picked.sameVendor,
  };
}

export function resolveExploreModel(input: {
  currentProfile: RuntimeProfile;
  currentModel: string;
  configuredProfileId?: string | null;
  configuredModel?: string | null;
  readyProfiles: RuntimeProfile[];
  preferFast?: boolean;
}): ResolvedModelTarget | null {
  const explicit = findConfiguredTarget(
    input.configuredProfileId,
    input.configuredModel,
    input.readyProfiles,
  );
  if (explicit) {
    return explicit;
  }
  if (!input.preferFast) {
    return { profile: input.currentProfile, model: input.currentModel };
  }
  const candidates = listCandidateModels(input.readyProfiles).filter(
    (entry) => entry.profile.driver === "native-llm",
  );
  if (candidates.length === 0) {
    return { profile: input.currentProfile, model: input.currentModel };
  }
  const sorted = [...candidates].sort(
    (left, right) =>
      scoreModelCapability(left.model, left.profile) -
      scoreModelCapability(right.model, right.profile),
  );
  return sorted[0] ?? { profile: input.currentProfile, model: input.currentModel };
}

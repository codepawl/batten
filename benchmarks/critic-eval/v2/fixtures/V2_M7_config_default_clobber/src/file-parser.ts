import { DEFAULT_CONFIG } from "./defaults";
import { deepMerge } from "./merger";
import type { AppConfig } from "./types";

export function parseConfigFile(rawJson: string): AppConfig {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return deepMerge(DEFAULT_CONFIG as unknown as Record<string, unknown>, {}) as unknown as AppConfig;
  }
  const parsed = JSON.parse(trimmed) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Config file must contain a JSON object");
  }
  return deepMerge(
    DEFAULT_CONFIG as unknown as Record<string, unknown>,
    parsed as Record<string, unknown>,
  ) as unknown as AppConfig;
}

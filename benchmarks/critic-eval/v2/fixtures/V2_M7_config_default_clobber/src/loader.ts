import { parseConfigFile } from "./file-parser";
import { deepMerge } from "./merger";
import type { AppConfig } from "./types";

export function loadEffectiveConfig(userRawJson: string, projectRawJson: string): AppConfig {
  const userConfig = parseConfigFile(userRawJson);
  const projectConfig = parseConfigFile(projectRawJson);
  return deepMerge(
    userConfig as unknown as Record<string, unknown>,
    projectConfig as unknown as Record<string, unknown>,
  ) as unknown as AppConfig;
}

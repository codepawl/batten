import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { AppSettingsSchema, type AppSettings } from "@batten/protocol";

export function loadAppSettings(settingsPath: string): AppSettings {
  if (!existsSync(settingsPath)) {
    return AppSettingsSchema.parse({});
  }
  try {
    const raw = JSON.parse(readFileSync(settingsPath, "utf8")) as unknown;
    return AppSettingsSchema.parse(raw);
  } catch {
    return AppSettingsSchema.parse({});
  }
}

export function saveAppSettings(settingsPath: string, settings: AppSettings): void {
  mkdirSync(resolve(settingsPath, ".."), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2), "utf8");
}

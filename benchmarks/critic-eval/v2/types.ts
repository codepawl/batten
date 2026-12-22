import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type V2Category =
  | "cross-module"
  | "concurrency"
  | "contract"
  | "config-path"
  | "control";

export interface TriggerVerification {
  reproduced: boolean;
  detail: string;
}

export interface MultiFileBenchmarkCase {
  id: string;
  title: string;
  category: V2Category;
  expectedVerdict: "bug" | "clean";
  bugFiles: string[];
  contractNote: string;
  triggerHint: string;
  canonicalTrigger: unknown;
  files: Record<string, string>;
  runGoldChecks: () => Promise<void>;
  runCaseChecks: () => Promise<void>;
  verifyTrigger: (triggerInput: unknown) => Promise<TriggerVerification>;
}

export function loadFixtureFiles(srcDir: string): Record<string, string> {
  const entries = readdirSync(srcDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => entry.name)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

  const files: Record<string, string> = {};
  for (const filename of entries) {
    files[`src/${filename}`] = readFileSync(join(srcDir, filename), "utf8");
  }
  return files;
}

export function assertEqual(actual: unknown, expected: unknown, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

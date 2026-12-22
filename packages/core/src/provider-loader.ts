import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix } from "node:path";
import {
  RuntimeProfileSchema,
  type RuntimeProfile,
} from "@batten/protocol";

export interface ProviderLoadError {
  filePath: string;
  message: string;
}

export interface ProviderLoadResult {
  profiles: RuntimeProfile[];
  errors: ProviderLoadError[];
}

export interface ProviderStatus {
  profile: RuntimeProfile;
  source: "template" | "user";
  ready: boolean;
  missingEnvKey: string | null;
  binaryFound: boolean | null;
}

export interface ProviderCatalog {
  templates: RuntimeProfile[];
  profiles: RuntimeProfile[];
  statuses: ProviderStatus[];
  errors: ProviderLoadError[];
}

export function resolveExecutablePath(commandName: string): string | null {
  const fromPath = Bun.which(commandName);
  if (fromPath) {
    return fromPath;
  }
  const home = homedir();
  const lowered = commandName.toLowerCase();
  const candidates: string[] = [];

  if (process.platform === "win32") {
    if (lowered === "agy") {
      candidates.push(join(home, ".local", "bin", "agy.exe"));
    } else if (lowered === "codex") {
      candidates.push(
        join(
          home,
          "AppData",
          "Local",
          "Programs",
          "OpenAI",
          "Codex",
          "bin",
          "codex.exe",
        ),
      );
    } else if (lowered === "claude") {
      candidates.push(join(home, ".local", "bin", "claude.exe"));
    } else {
      candidates.push(join(home, ".local", "bin", `${commandName}.exe`));
    }
  } else {
    const homebrewBin = posix.join("/", "opt", "homebrew", "bin", commandName);
    const localBin = posix.join("/", "usr", "local", "bin", commandName);
    candidates.push(join(home, ".local", "bin", commandName), homebrewBin, localBin);
    if (lowered === "codex") {
      candidates.push(
        posix.join("/", "Applications", "Codex.app", "Contents", "Resources", "codex"),
      );
    }
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function inspectProviderStatus(
  profile: RuntimeProfile,
  source: "template" | "user",
): ProviderStatus {
  let missingEnvKey: string | null = null;
  if (profile.apiKeyEnv) {
    const rawValue = process.env[profile.apiKeyEnv];
    if (!rawValue || rawValue.trim().length === 0) {
      missingEnvKey = profile.apiKeyEnv;
    }
  } else {
    for (const keyName of profile.envKeys) {
      const rawValue = process.env[keyName];
      if (!rawValue || rawValue.trim().length === 0) {
        missingEnvKey = keyName;
        break;
      }
    }
  }

  let binaryFound: boolean | null = null;
  if (profile.driver !== "native-llm") {
    const executable = profile.command?.[0];
    binaryFound = executable ? resolveExecutablePath(executable) !== null : false;
  }

  const ready =
    profile.enabled &&
    missingEnvKey === null &&
    (binaryFound === null || binaryFound === true);

  return {
    profile,
    source,
    ready,
    missingEnvKey,
    binaryFound,
  };
}

function readDirectoryProfiles(directory: string): {
  profiles: RuntimeProfile[];
  errors: ProviderLoadError[];
} {
  const profiles: RuntimeProfile[] = [];
  const errors: ProviderLoadError[] = [];
  if (!existsSync(directory)) {
    return { profiles, errors };
  }
  const entries = readdirSync(directory)
    .filter((fileName) => fileName.toLowerCase().endsWith(".toml"))
    .sort();

  for (const fileName of entries) {
    const filePath = join(directory, fileName);
    try {
      const rawToml = readFileSync(filePath, "utf8");
      const parsedToml = Bun.TOML.parse(rawToml);
      profiles.push(RuntimeProfileSchema.parse(parsedToml));
    } catch (error) {
      errors.push({
        filePath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { profiles, errors };
}

export function loadProviderProfiles(directories: string[]): ProviderLoadResult {
  const byId = new Map<string, RuntimeProfile>();
  const errors: ProviderLoadError[] = [];

  for (const directory of directories) {
    const loaded = readDirectoryProfiles(directory);
    for (const profile of loaded.profiles) {
      byId.set(profile.id, profile);
    }
    errors.push(...loaded.errors);
  }

  return {
    profiles: Array.from(byId.values()),
    errors,
  };
}

export function loadProviderCatalog(
  templateDirectory: string,
  userDirectory: string,
): ProviderCatalog {
  const templateResult = readDirectoryProfiles(templateDirectory);
  const userResult = readDirectoryProfiles(userDirectory);

  const byId = new Map<string, { profile: RuntimeProfile; source: "template" | "user" }>();
  for (const profile of templateResult.profiles) {
    byId.set(profile.id, { profile, source: "template" });
  }
  for (const profile of userResult.profiles) {
    byId.set(profile.id, { profile, source: "user" });
  }

  const combinedEntries = Array.from(byId.values());
  const profiles = combinedEntries.map((entry) => entry.profile);
  const statuses = combinedEntries.map((entry) =>
    inspectProviderStatus(entry.profile, entry.source),
  );

  return {
    templates: templateResult.profiles,
    profiles,
    statuses,
    errors: [...templateResult.errors, ...userResult.errors],
  };
}

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function defaultDataDir(): string {
  return resolve(join(homedir(), ".batten"));
}

export function hasHelpFlag(args: string[]): boolean {
  const stopIndex = args.indexOf("--");
  const slice = stopIndex >= 0 ? args.slice(0, stopIndex) : args;
  return slice.includes("--help") || slice.includes("-h");
}

export function readCheckedFlag(
  args: string[],
  flagName: string,
): { ok: true; present: boolean; value?: string } | { ok: false; error: string } {
  const flagIndex = args.indexOf(flagName);
  if (flagIndex < 0) {
    return { ok: true, present: false };
  }
  const value = args[flagIndex + 1];
  if (value === undefined || value.startsWith("--") || value === "-h") {
    return { ok: false, error: `Flag '${flagName}' requires a value.` };
  }
  return { ok: true, present: true, value };
}

export function readFlagValue(args: string[], flagName: string): string | undefined {
  const flagIndex = args.indexOf(flagName);
  if (flagIndex < 0) {
    return undefined;
  }
  return args[flagIndex + 1];
}

export function readRepeatedFlagValues(args: string[], flagName: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === flagName && args[index + 1]) {
      values.push(args[index + 1] as string);
      index += 1;
    }
  }
  return values;
}

export function resolveDataDirFromArgs(args: string[]):
  | { ok: true; dataDirectory: string; isCustomDataDir: boolean; explicit: boolean }
  | { ok: false; error: string } {
  const flag = readCheckedFlag(args, "--data-dir");
  if (!flag.ok) {
    return flag;
  }
  const baseDefault = defaultDataDir();
  const dataDirectory = flag.present && flag.value ? resolve(flag.value) : baseDefault;
  return {
    ok: true,
    dataDirectory,
    isCustomDataDir: flag.present && dataDirectory !== baseDefault,
    explicit: flag.present,
  };
}

export function resolveDatabaseFromArgs(
  args: string[],
  dataDirectory: string,
):
  | { ok: true; databasePath: string; explicitDb: boolean }
  | { ok: false; error: string } {
  const flag = readCheckedFlag(args, "--db");
  if (!flag.ok) {
    return flag;
  }
  return {
    ok: true,
    databasePath:
      flag.present && flag.value
        ? resolve(flag.value)
        : join(dataDirectory, "sessions.sqlite"),
    explicitDb: flag.present,
  };
}

export function extractPositionalArgs(
  args: string[],
  valueFlags: ReadonlySet<string>,
  booleanFlags: ReadonlySet<string>,
): { ok: true; positionals: string[] } | { ok: false; error: string } {
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] ?? "";
    if (token === "--") {
      positionals.push(...args.slice(index + 1));
      break;
    }
    if (valueFlags.has(token)) {
      const next = args[index + 1];
      if (next === undefined || next.startsWith("--") || next === "-h") {
        return { ok: false, error: `Flag '${token}' requires a value.` };
      }
      index += 1;
      continue;
    }
    if (booleanFlags.has(token)) {
      continue;
    }
    if (token.startsWith("-")) {
      return { ok: false, error: `Unknown flag '${token}'.` };
    }
    positionals.push(token);
  }
  return { ok: true, positionals };
}

export function directoryExists(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function defaultGuardBinaryPath(): string {
  const executableName =
    process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
  return join(
    import.meta.dir,
    "../../../../native/batten-exec/target/release",
    executableName,
  );
}

export function resolveDaemonConnection(
  dataDirectory: string,
): { ok: true; url: string; token: string } | { ok: false; error: string } {
  const tokenPath = join(dataDirectory, "daemon.token");
  if (!existsSync(tokenPath)) {
    return {
      ok: false,
      error: `Daemon token not found at ${tokenPath}. Start batten daemon first.`,
    };
  }
  const token = readFileSync(tokenPath, "utf8").trim();
  if (!token) {
    return { ok: false, error: `Daemon token file is empty: ${tokenPath}.` };
  }
  let baseUrl = process.env["BATTEN_DAEMON_URL"]?.trim() ?? "";
  if (!baseUrl) {
    const infoPath = join(dataDirectory, "daemon.info.json");
    if (existsSync(infoPath)) {
      try {
        const parsedInfo = JSON.parse(readFileSync(infoPath, "utf8")) as { url?: string };
        if (typeof parsedInfo.url === "string" && parsedInfo.url.trim().length > 0) {
          baseUrl = parsedInfo.url.trim();
        }
      } catch {
        // Fall back to default loopback URL.
      }
    }
  }
  if (!baseUrl) {
    baseUrl = "http://127.0.0.1:4710";
  }
  return { ok: true, url: baseUrl.replace(/\/+$/, ""), token };
}

import { existsSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import type { LspHub } from "@batten/core";

const POST_EDIT_DIAGNOSTIC_TIMEOUT_MS = 4_000;
const POST_EDIT_DIAGNOSTIC_MAX_LINES = 15;
const decoder = new TextDecoder();

export function resolvePostEditDiagnosticCommand(
  workingDirectory: string,
  filePath: string,
): string[] | null {
  const extension = extname(filePath).toLowerCase();
  const relativePath = relative(workingDirectory, filePath).replace(/\\/g, "/");
  if (!relativePath || relativePath.startsWith("..")) {
    return null;
  }
  if (extension === ".py") {
    if (Bun.which("ruff")) {
      return ["ruff", "check", "--output-format=concise", relativePath];
    }
    const pythonBin = Bun.which("python3") ?? Bun.which("python");
    if (pythonBin) {
      return [pythonBin, "-m", "py_compile", relativePath];
    }
    return null;
  }
  if (extension === ".ts" || extension === ".tsx" || extension === ".js" || extension === ".jsx") {
    const localBiome = join(
      workingDirectory,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "biome.cmd" : "biome",
    );
    if (existsSync(localBiome)) {
      return [localBiome, "check", "--reporter=compact", relativePath];
    }
    const localEslint = join(
      workingDirectory,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "eslint.cmd" : "eslint",
    );
    if (
      existsSync(localEslint) &&
      (existsSync(join(workingDirectory, "eslint.config.js")) ||
        existsSync(join(workingDirectory, "eslint.config.mjs")) ||
        existsSync(join(workingDirectory, ".eslintrc.json")) ||
        existsSync(join(workingDirectory, ".eslintrc.js")))
    ) {
      return [localEslint, "--format", "unix", relativePath];
    }
    return null;
  }
  if (extension === ".json") {
    return null;
  }
  if (extension === ".rs" && existsSync(join(workingDirectory, "Cargo.toml")) && Bun.which("cargo")) {
    return ["cargo", "check", "--quiet", "--message-format=short"];
  }
  return null;
}

export async function runFastPostEditDiagnostics(
  workingDirectory: string,
  filePath: string,
  env?: Record<string, string>,
  timeoutMs = POST_EDIT_DIAGNOSTIC_TIMEOUT_MS,
): Promise<string | null> {
  const argv = resolvePostEditDiagnosticCommand(workingDirectory, filePath);
  if (!argv) {
    return null;
  }
  let subprocess: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    subprocess = Bun.spawn(argv, {
      cwd: workingDirectory,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    return null;
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      subprocess.kill();
    } catch {
      // Ignore already exited diagnostic process.
    }
  }, timeoutMs);
  try {
    const [exitCode, stdoutBytes, stderrBytes] = await Promise.all([
      subprocess.exited,
      new Response(subprocess.stdout).arrayBuffer(),
      new Response(subprocess.stderr).arrayBuffer(),
    ]);
    if (timedOut || exitCode === 0) {
      return null;
    }
    const combined = [decoder.decode(stdoutBytes), decoder.decode(stderrBytes)]
      .filter((chunk) => chunk.trim().length > 0)
      .join("\n")
      .trim();
    if (!combined) {
      return null;
    }
    const lines = combined
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const capped = lines.slice(0, POST_EDIT_DIAGNOSTIC_MAX_LINES);
    const moreCount = lines.length - capped.length;
    const suffix = moreCount > 0 ? `\n... (${moreCount} more diagnostic lines)` : "";
    return `${capped.join("\n")}${suffix}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function collectPostEditDiagnostics(options: {
  enabled: boolean;
  lspHub: LspHub | null;
  workingDirectory: string;
  resolvedPath: string;
  syncContent: string;
  env?: Record<string, string>;
}): Promise<string> {
  if (!options.enabled) {
    return "";
  }
  if (options.lspHub) {
    const lspDiag = await options.lspHub.getDiagnostics(
      options.workingDirectory,
      options.resolvedPath,
      {
        syncContent: options.syncContent,
        waitMs: 1200,
      },
    );
    if (lspDiag.available) {
      return lspDiag.formatted.length > 0
        ? `\n[LSP diagnostics (${lspDiag.serverId})]\n${lspDiag.formatted}`
        : "";
    }
  }
  const fallbackDiag = await runFastPostEditDiagnostics(
    options.workingDirectory,
    options.resolvedPath,
    options.env,
  );
  return fallbackDiag ? `\n[Post-edit diagnostics]\n${fallbackDiag}` : "";
}

const EXPORT_DECL_RE =
  /^(\s*)(?:export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|type|interface|enum)|pub(?:\([^)]*\))?\s+(?:async\s+)?(?:fn|struct|enum|trait)|(?:async\s+)?(?:def|class))\s+([A-Za-z_][A-Za-z0-9_]*)/;

export interface ChangedExportedSymbol {
  name: string;
  line: number;
  character: number;
}

export function extractChangedExportedSymbols(
  before: string,
  after: string,
  maxSymbols = 3,
): ChangedExportedSymbol[] {
  const beforeDecls = new Map<string, string>();
  for (const line of before.split(/\r?\n/)) {
    const match = EXPORT_DECL_RE.exec(line);
    if (match?.[2]) {
      beforeDecls.set(match[2], line.trim());
    }
  }
  const changed: ChangedExportedSymbol[] = [];
  const seen = new Set<string>();
  const afterLines = after.split(/\r?\n/);
  for (let index = 0; index < afterLines.length; index += 1) {
    const lineText = afterLines[index]!;
    const match = EXPORT_DECL_RE.exec(lineText);
    const name = match?.[2];
    if (!name || seen.has(name)) {
      continue;
    }
    const previousLine = beforeDecls.get(name);
    if (previousLine !== undefined && previousLine !== lineText.trim()) {
      seen.add(name);
      const nameCol = lineText.indexOf(name);
      changed.push({
        name,
        line: index + 1,
        character: Math.max(1, nameCol + 1),
      });
      if (changed.length >= maxSymbols) {
        break;
      }
    }
  }
  return changed;
}

export async function collectPostEditSiblingHints(options: {
  enabled: boolean;
  lspHub: LspHub | null;
  workingDirectory: string;
  resolvedPath: string;
  beforeContent: string;
  afterContent: string;
}): Promise<string> {
  if (!options.enabled || !options.lspHub) {
    return "";
  }
  const symbols = extractChangedExportedSymbols(options.beforeContent, options.afterContent, 3);
  if (symbols.length === 0) {
    return "";
  }
  const selfRel = relative(options.workingDirectory, options.resolvedPath).replace(/\\/g, "/");
  const selfAbs = resolve(options.resolvedPath).toLowerCase();
  const hints: string[] = [];
  for (const sym of symbols) {
    try {
      const refs = await Promise.race([
        options.lspHub.getReferences(
          options.workingDirectory,
          options.resolvedPath,
          sym.line,
          sym.character,
          false,
          12,
        ),
        new Promise<null>((done) => setTimeout(() => done(null), 800)),
      ]);
      if (!refs || !refs.available || refs.locations.length === 0) {
        continue;
      }
      const external = refs.locations.filter((loc) => {
        const normalized = loc.filePath.replace(/\\/g, "/");
        if (normalized === selfRel) {
          return false;
        }
        return resolve(options.workingDirectory, normalized).toLowerCase() !== selfAbs;
      });
      if (external.length > 0) {
        const preview = external.slice(0, 6).map((loc) => `${loc.filePath}:${loc.line}`).join(", ");
        hints.push(`[Sibling references for ${sym.name}: ${preview}. Verify callers still match.]`);
      }
    } catch {
      // Non-fatal sibling hint failure.
    }
  }
  return hints.length > 0 ? `\n${hints.join("\n")}` : "";
}

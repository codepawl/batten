import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface ExtensionToolContext {
  workingDirectory: string;
  extensionName: string;
}

export interface ExtensionToolDefinition {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  execute: (
    args: Record<string, unknown>,
    context: ExtensionToolContext,
  ) => Promise<string | { content: string; isError?: boolean }> | string | { content: string; isError?: boolean };
}

export interface LoadedExtensionToolMeta {
  extensionName: string;
  toolName: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  filePath: string;
}

export interface ExtensionLoadError {
  filePath: string;
  error: string;
}

interface CachedExtensionEntry {
  extensionName: string;
  filePath: string;
  mtimeMs: number;
  contentHash: string;
  tools: Map<string, ExtensionToolDefinition>;
}

export interface ExtensionManagerOptions {
  dataDirectory?: string;
}

function isValidToolDefinition(candidate: unknown): candidate is ExtensionToolDefinition {
  if (!candidate || typeof candidate !== "object") {
    return false;
  }
  const record = candidate as Record<string, unknown>;
  return (
    typeof record["name"] === "string" &&
    record["name"].trim().length > 0 &&
    typeof record["description"] === "string" &&
    typeof record["execute"] === "function"
  );
}

function scanExtensionFiles(folderPath: string): string[] {
  if (!existsSync(folderPath)) {
    return [];
  }
  try {
    return readdirSync(folderPath, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(ts|mts|js|mjs)$/i.test(entry.name) && !entry.name.endsWith(".d.ts"))
      .map((entry) => join(folderPath, entry.name))
      .sort((left, right) => left.localeCompare(right));
  } catch {
    return [];
  }
}

export class ExtensionManager {
  private readonly globalDir: string | null;
  private readonly cache = new Map<string, CachedExtensionEntry>();
  private lastErrors: ExtensionLoadError[] = [];

  constructor(options: ExtensionManagerOptions = {}) {
    this.globalDir = options.dataDirectory ? join(options.dataDirectory, "extensions") : null;
  }

  private async loadFileIfChanged(filePath: string): Promise<CachedExtensionEntry | null> {
    const resolvedPath = resolve(filePath);
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(resolvedPath).mtimeMs;
    } catch {
      this.cache.delete(resolvedPath);
      return null;
    }

    const existing = this.cache.get(resolvedPath);
    let sourceText = "";
    try {
      sourceText = readFileSync(resolvedPath, "utf8");
    } catch {
      this.cache.delete(resolvedPath);
      return null;
    }
    const contentHash = createHash("sha256").update(sourceText).digest("hex").slice(0, 16);
    if (existing && existing.mtimeMs === mtimeMs && existing.contentHash === contentHash) {
      return existing;
    }

    const extensionName = basename(resolvedPath).replace(/\.(ts|mts|js|mjs)$/i, "");
    try {
      let moduleUrl: string;
      const hasRelativeImport = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']\.\.?\//m.test(sourceText);
      const isBunRuntime = typeof globalThis.Bun !== "undefined";
      if (isBunRuntime && !hasRelativeImport) {
        const ext = extname(resolvedPath).toLowerCase();
        const loader = ext === ".ts" || ext === ".mts" ? "ts" : "js";
        const transpiler = new globalThis.Bun.Transpiler({ loader });
        const jsCode = `${transpiler.transformSync(sourceText)}\n// sha256:${contentHash}\n`;
        moduleUrl = `data:text/javascript;base64,${Buffer.from(jsCode, "utf8").toString("base64")}`;
      } else {
        moduleUrl = `${pathToFileURL(resolvedPath).href}?v=${contentHash}`;
      }
      const loaded = (await import(moduleUrl)) as {
        default?: { tools?: unknown };
        tools?: unknown;
      };
      const rawTools = Array.isArray(loaded.tools)
        ? loaded.tools
        : loaded.default && Array.isArray(loaded.default.tools)
          ? loaded.default.tools
          : [];
      const toolMap = new Map<string, ExtensionToolDefinition>();
      for (const candidate of rawTools) {
        if (isValidToolDefinition(candidate)) {
          toolMap.set(candidate.name.trim(), candidate);
        }
      }
      const entry: CachedExtensionEntry = {
        extensionName,
        filePath: resolvedPath,
        mtimeMs,
        contentHash,
        tools: toolMap,
      };
      this.cache.set(resolvedPath, entry);
      return entry;
    } catch (loadError) {
      this.lastErrors.push({
        filePath: resolvedPath,
        error: loadError instanceof Error ? loadError.message : String(loadError),
      });
      return null;
    }
  }

  async discover(options: {
    workingDirectory?: string;
    projectTrusted?: boolean;
  }): Promise<{ tools: LoadedExtensionToolMeta[]; errors: ExtensionLoadError[] }> {
    this.lastErrors = [];
    const candidateFiles: string[] = [];
    if (this.globalDir) {
      candidateFiles.push(...scanExtensionFiles(this.globalDir));
    }
    if (options.workingDirectory && options.projectTrusted !== false) {
      candidateFiles.push(...scanExtensionFiles(join(resolve(options.workingDirectory), ".batten", "extensions")));
    }

    const activePaths = new Set(candidateFiles.map((filePath) => resolve(filePath)));
    for (const cachedPath of this.cache.keys()) {
      if (!activePaths.has(cachedPath)) {
        this.cache.delete(cachedPath);
      }
    }

    const tools: LoadedExtensionToolMeta[] = [];
    for (const filePath of candidateFiles) {
      const entry = await this.loadFileIfChanged(filePath);
      if (!entry) {
        continue;
      }
      for (const [toolName, definition] of entry.tools) {
        tools.push({
          extensionName: entry.extensionName,
          toolName,
          description: definition.description,
          inputSchema: definition.inputSchema,
          filePath: entry.filePath,
        });
      }
    }

    tools.sort((left, right) =>
      left.extensionName === right.extensionName
        ? left.toolName.localeCompare(right.toolName)
        : left.extensionName.localeCompare(right.extensionName),
    );
    return { tools, errors: [...this.lastErrors] };
  }

  async callTool(input: {
    workingDirectory: string;
    projectTrusted?: boolean;
    extensionName: string;
    toolName: string;
    args: Record<string, unknown>;
  }): Promise<{ content: string; isError: boolean }> {
    await this.discover({
      workingDirectory: input.workingDirectory,
      projectTrusted: input.projectTrusted,
    });
    for (const entry of this.cache.values()) {
      if (entry.extensionName !== input.extensionName) {
        continue;
      }
      const tool = entry.tools.get(input.toolName);
      if (!tool) {
        continue;
      }
      try {
        const result = await tool.execute(input.args, {
          workingDirectory: input.workingDirectory,
          extensionName: entry.extensionName,
        });
        if (typeof result === "string") {
          return { content: result, isError: false };
        }
        return {
          content: result.content,
          isError: Boolean(result.isError),
        };
      } catch (execError) {
        return {
          content: execError instanceof Error ? execError.message : String(execError),
          isError: true,
        };
      }
    }
    return {
      content: `Extension tool '${input.extensionName}/${input.toolName}' not found.`,
      isError: true,
    };
  }
}

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { scanTextForSecrets } from "./secret-leak-gate";

export const DEFAULT_MEMORY_CHAR_LIMIT = 2_200;
export const DEFAULT_USER_CHAR_LIMIT = 1_375;
const MAX_CACHE_BOUNDARY_ENTRIES = 32;
const MAX_CACHE_BOUNDARY_CHARS = 4 * 1024 * 1024;
const ENTRY_DELIMITER = "\n\n";

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?previous\s+instructions/i,
  /disregard\s+(?:all\s+)?(?:prior|previous)\s+instructions/i,
  /<\/?\s*batten-reminder\s*>/i,
  /<\/?\s*system\s*>/i,
  /<\/?\s*frozen-memory\s*>/i,
];

export type MemoryTarget = "memory" | "user";
export type MemoryAction = "add" | "patch" | "remove";

export interface MemoryOperationInput {
  target: MemoryTarget;
  action: MemoryAction;
  text?: string;
  oldText?: string;
}

export interface MemoryOperationResult {
  ok: boolean;
  target: MemoryTarget;
  charsUsed: number;
  charLimit: number;
  message: string;
}

export interface FrozenMemorySnapshot {
  memoryText: string;
  userText: string;
  promptBlock: string;
  capturedAt: string;
}

export interface FrozenMemoryStoreOptions {
  dataDirectory: string;
  memoryCharLimit?: number;
  userCharLimit?: number;
}

function validateMemoryContent(text: string): string | null {
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return "Rejected memory update: detected prompt-injection or control tag pattern.";
    }
  }
  const secretFindings = scanTextForSecrets(text, "memory");
  if (secretFindings.length > 0) {
    return `Rejected memory update: detected possible secret (${secretFindings[0]?.kind ?? "secret"}).`;
  }
  return null;
}

function writeFileAtomically(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tempPath, content, "utf8");
  renameSync(tempPath, filePath);
}

function formatFrozenPromptBlock(memoryText: string, userText: string): string {
  const sections: string[] = [];
  if (memoryText.trim().length > 0) {
    sections.push(`## Agent Memory (MEMORY.md)\n${memoryText.trim()}`);
  }
  if (userText.trim().length > 0) {
    sections.push(`## User Profile (USER.md)\n${userText.trim()}`);
  }
  if (sections.length === 0) {
    return "";
  }
  return `<frozen-memory>\n${sections.join("\n\n")}\n</frozen-memory>`;
}

export class FrozenMemoryStore {
  readonly memoryDir: string;
  readonly memoryPath: string;
  readonly userPath: string;
  readonly memoryCharLimit: number;
  readonly userCharLimit: number;

  constructor(options: FrozenMemoryStoreOptions) {
    this.memoryDir = join(options.dataDirectory, "memories");
    this.memoryPath = join(this.memoryDir, "MEMORY.md");
    this.userPath = join(this.memoryDir, "USER.md");
    this.memoryCharLimit = Math.max(200, options.memoryCharLimit ?? DEFAULT_MEMORY_CHAR_LIMIT);
    this.userCharLimit = Math.max(200, options.userCharLimit ?? DEFAULT_USER_CHAR_LIMIT);
  }

  private filePathFor(target: MemoryTarget): string {
    return target === "user" ? this.userPath : this.memoryPath;
  }

  private charLimitFor(target: MemoryTarget): number {
    return target === "user" ? this.userCharLimit : this.memoryCharLimit;
  }

  readRaw(target: MemoryTarget): string {
    const filePath = this.filePathFor(target);
    if (!existsSync(filePath)) {
      return "";
    }
    try {
      return readFileSync(filePath, "utf8").trim();
    } catch {
      return "";
    }
  }

  getState(): {
    memoryText: string;
    userText: string;
    memoryCharLimit: number;
    userCharLimit: number;
    memoryPath: string;
    userPath: string;
  } {
    return {
      memoryText: this.readRaw("memory"),
      userText: this.readRaw("user"),
      memoryCharLimit: this.memoryCharLimit,
      userCharLimit: this.userCharLimit,
      memoryPath: this.memoryPath,
      userPath: this.userPath,
    };
  }

  captureFrozenSnapshot(): FrozenMemorySnapshot {
    const memoryText = this.readRaw("memory");
    const userText = this.readRaw("user");
    return Object.freeze({
      memoryText,
      userText,
      promptBlock: formatFrozenPromptBlock(memoryText, userText),
      capturedAt: new Date().toISOString(),
    });
  }

  replaceAll(target: MemoryTarget, content: string): MemoryOperationResult {
    const trimmed = content.trim();
    const limit = this.charLimitFor(target);
    if (trimmed.length > limit) {
      return {
        ok: false,
        target,
        charsUsed: trimmed.length,
        charLimit: limit,
        message: `${target === "user" ? "USER.md" : "MEMORY.md"} exceeds ${limit} char limit (${trimmed.length}).`,
      };
    }
    const violation = validateMemoryContent(trimmed);
    if (violation) {
      return {
        ok: false,
        target,
        charsUsed: this.readRaw(target).length,
        charLimit: limit,
        message: violation,
      };
    }
    writeFileAtomically(this.filePathFor(target), trimmed.length > 0 ? `${trimmed}\n` : "");
    return {
      ok: true,
      target,
      charsUsed: trimmed.length,
      charLimit: limit,
      message: `Saved ${target === "user" ? "USER.md" : "MEMORY.md"} (${trimmed.length}/${limit} chars). Changes take effect on the next session to keep KV cache stable.`,
    };
  }

  applyOperation(input: MemoryOperationInput): MemoryOperationResult {
    const label = input.target === "user" ? "USER.md" : "MEMORY.md";
    const limit = this.charLimitFor(input.target);
    const current = this.readRaw(input.target);

    if (input.action === "add") {
      const addition = (input.text ?? "").trim();
      if (!addition) {
        return {
          ok: false,
          target: input.target,
          charsUsed: current.length,
          charLimit: limit,
          message: "Missing text for memory add.",
        };
      }
      const next = current.length > 0 ? `${current}${ENTRY_DELIMITER}${addition}` : addition;
      return this.replaceAll(input.target, next);
    }

    if (input.action === "patch") {
      const oldText = (input.oldText ?? "").trim();
      const replacement = (input.text ?? "").trim();
      if (!oldText || !replacement) {
        return {
          ok: false,
          target: input.target,
          charsUsed: current.length,
          charLimit: limit,
          message: "Both oldText and text are required for memory patch.",
        };
      }
      if (!current.includes(oldText)) {
        return {
          ok: false,
          target: input.target,
          charsUsed: current.length,
          charLimit: limit,
          message: `Could not find target text in ${label}.`,
        };
      }
      const next = current.replace(oldText, replacement);
      return this.replaceAll(input.target, next);
    }

    const removeTarget = (input.oldText ?? input.text ?? "").trim();
    if (!removeTarget) {
      return {
        ok: false,
        target: input.target,
        charsUsed: current.length,
        charLimit: limit,
        message: "Missing text to remove from memory.",
      };
    }
    if (!current.includes(removeTarget)) {
      return {
        ok: false,
        target: input.target,
        charsUsed: current.length,
        charLimit: limit,
        message: `Could not find target text in ${label}.`,
      };
    }
    const next = current
      .replace(removeTarget, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return this.replaceAll(input.target, next);
  }
}

export interface CacheableContentBlock {
  type: "text";
  text: string;
  cache_control?: { type: "ephemeral" };
}

export class PromptCacheBoundaryRegistry {
  private readonly maxEntries: number;
  private readonly maxChars: number;
  private readonly prefixes: string[] = [];
  private totalChars = 0;

  constructor(options?: { maxEntries?: number; maxChars?: number }) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? MAX_CACHE_BOUNDARY_ENTRIES);
    this.maxChars = Math.max(1024, options?.maxChars ?? MAX_CACHE_BOUNDARY_CHARS);
  }

  registerStablePrefix(prefix: string): void {
    if (!prefix || prefix.trim().length === 0) {
      return;
    }
    const existingIndex = this.prefixes.indexOf(prefix);
    if (existingIndex >= 0) {
      this.prefixes.splice(existingIndex, 1);
      this.totalChars -= prefix.length;
    }
    this.prefixes.push(prefix);
    this.totalChars += prefix.length;
    while (this.prefixes.length > this.maxEntries) {
      const dropped = this.prefixes.shift();
      if (dropped) {
        this.totalChars -= dropped.length;
      }
    }
    while (this.prefixes.length > 1 && this.totalChars > this.maxChars) {
      const dropped = this.prefixes.shift();
      if (dropped) {
        this.totalChars -= dropped.length;
      }
    }
  }

  findStablePrefix(content: string): string | null {
    let best: string | null = null;
    for (const prefix of this.prefixes) {
      if (
        content.startsWith(prefix) &&
        content.slice(prefix.length).trim().length > 0 &&
        (best === null || prefix.length > best.length)
      ) {
        best = prefix;
      }
    }
    if (best !== null) {
      const hitIndex = this.prefixes.indexOf(best);
      if (hitIndex >= 0) {
        this.prefixes.splice(hitIndex, 1);
        this.prefixes.push(best);
      }
    }
    return best;
  }

  splitAnthropicCacheBlocks(content: string): CacheableContentBlock[] | null {
    const prefix = this.findStablePrefix(content);
    if (!prefix) {
      return null;
    }
    const tail = content.slice(prefix.length);
    if (tail.trim().length === 0) {
      return null;
    }
    return [
      { type: "text", text: prefix, cache_control: { type: "ephemeral" } },
      { type: "text", text: tail },
    ];
  }

  getEntryCount(): number {
    return this.prefixes.length;
  }
}

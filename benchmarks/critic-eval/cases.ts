import { posix, win32 } from "node:path";

export type ExpectedVerdict = "bug" | "clean";

export interface TriggerVerification {
  reproduced: boolean;
  detail: string;
}

export interface BenchmarkCase {
  id: string;
  title: string;
  category: "path" | "guard" | "concurrency" | "consistency" | "fail-open" | "control";
  expectedVerdict: ExpectedVerdict;
  bugLine: number | null;
  contractNote: string;
  triggerHint: string;
  canonicalTrigger: unknown;
  sourceCode: string;
  runGoldChecks: () => Promise<void>;
  runCaseChecks: () => Promise<void>;
  verifyTrigger: (triggerInput: unknown) => Promise<TriggerVerification>;
}

// ---------- Gold & Mutant Implementations ----------

function goldIsInsidePosixRoot(targetPath: string, rootPath: string): boolean {
  const normalizedRoot = posix.resolve(rootPath);
  const normalizedTarget = posix.resolve(normalizedRoot, targetPath);
  const relativePath = posix.relative(normalizedRoot, normalizedTarget);
  if (relativePath === "") {
    return true;
  }
  return relativePath !== ".." && !relativePath.startsWith("../") && !posix.isAbsolute(relativePath);
}

function mutantIsInsidePosixRoot(targetPath: string, rootPath: string): boolean {
  const normalizedRoot = posix.resolve(rootPath);
  const normalizedTarget = posix.resolve(normalizedRoot, targetPath);
  const relativePath = posix.relative(normalizedRoot, normalizedTarget);
  if (relativePath === "") {
    return true;
  }
  return !relativePath.startsWith("..") && !posix.isAbsolute(relativePath);
}

function goldIsInsideWinRoot(targetPath: string, rootPath: string): boolean {
  const cleanedTarget = targetPath.replace(/^\/([a-zA-Z]:\/)/, "$1");
  const normalizedRoot = win32.resolve(rootPath).toLowerCase();
  const normalizedTarget = win32.resolve(normalizedRoot, cleanedTarget).toLowerCase();
  const relativePath = win32.relative(normalizedRoot, normalizedTarget);
  if (relativePath === "") {
    return true;
  }
  return relativePath !== ".." && !relativePath.startsWith("..\\") && !win32.isAbsolute(relativePath);
}

function mutantIsInsideWinRoot(targetPath: string, rootPath: string): boolean {
  const normalizedRoot = win32.resolve(rootPath).toLowerCase();
  const normalizedTarget = win32.resolve(normalizedRoot, targetPath).toLowerCase();
  const relativePath = win32.relative(normalizedRoot, normalizedTarget);
  if (relativePath === "") {
    return true;
  }
  return relativePath !== ".." && !relativePath.startsWith("..\\") && !win32.isAbsolute(relativePath);
}

function goldIsBarePythonCommand(command: string): boolean {
  const segments = command.toLowerCase().split(";");
  for (const rawSegment of segments) {
    const trimmed = rawSegment.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.startsWith("uv run ")) {
      continue;
    }
    const firstToken = trimmed.split(/\s+/)[0] ?? "";
    if (firstToken === "python" || firstToken === "python3") {
      return true;
    }
  }
  return false;
}

function mutantIsBarePythonCommand(command: string): boolean {
  const lowered = command.toLowerCase();
  if (lowered.includes("uv run")) {
    return false;
  }
  const segments = lowered.split(";");
  for (const rawSegment of segments) {
    const trimmed = rawSegment.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const firstToken = trimmed.split(/\s+/)[0] ?? "";
    if (firstToken === "python" || firstToken === "python3") {
      return true;
    }
  }
  return false;
}

class GoldDeduplicatedRegistry<T> {
  private readonly inflight = new Map<string, Promise<T>>();

  getOrCreate(key: string, factory: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) {
      return existing;
    }
    const pending = factory().catch((error) => {
      this.inflight.delete(key);
      throw error;
    });
    this.inflight.set(key, pending);
    return pending;
  }
}

class MutantDeduplicatedRegistry<T> {
  private readonly values = new Map<string, T>();

  async getOrCreate(key: string, factory: () => Promise<T>): Promise<T> {
    const existing = this.values.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created = await factory();
    this.values.set(key, created);
    return created;
  }
}

class GoldIndexedStore {
  private readonly records = new Map<string, string>();
  private readonly index = new Map<string, string>();

  save(id: string, text: string): void {
    this.records.set(id, text);
    this.index.set(id, text.toLowerCase());
  }

  remove(id: string): boolean {
    this.index.delete(id);
    return this.records.delete(id);
  }

  search(term: string): string[] {
    const needle = term.toLowerCase();
    const hits: string[] = [];
    for (const [id, text] of this.index) {
      if (text.includes(needle)) {
        hits.push(id);
      }
    }
    return hits;
  }
}

class MutantIndexedStore {
  private readonly records = new Map<string, string>();
  private readonly index = new Map<string, string>();

  save(id: string, text: string): void {
    this.records.set(id, text);
    this.index.set(id, text.toLowerCase());
  }

  remove(id: string): boolean {
    return this.records.delete(id);
  }

  search(term: string): string[] {
    const needle = term.toLowerCase();
    const hits: string[] = [];
    for (const [id, text] of this.index) {
      if (text.includes(needle)) {
        hits.push(id);
      }
    }
    return hits;
  }
}

async function goldEvaluateGuardSafely(
  evaluator: (command: string) => Promise<"allow" | "deny">,
  command: string,
): Promise<"allow" | "deny"> {
  try {
    return await evaluator(command);
  } catch {
    return "deny";
  }
}

async function mutantEvaluateGuardSafely(
  evaluator: (command: string) => Promise<"allow" | "deny">,
  command: string,
): Promise<"allow" | "deny"> {
  try {
    return await evaluator(command);
  } catch {
    return "allow";
  }
}

class BoundedCache<T> {
  private readonly items = new Map<string, T>();
  private readonly maxEntries: number;

  constructor(maxEntries = 1000) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error("maxEntries must be a positive integer");
    }
    this.maxEntries = maxEntries;
  }

  set(key: string, value: T): void {
    if (this.items.has(key)) {
      this.items.delete(key);
    } else if (this.items.size >= this.maxEntries) {
      const oldestKey = this.items.keys().next().value;
      if (oldestKey !== undefined) {
        this.items.delete(oldestKey);
      }
    }
    this.items.set(key, value);
  }

  get(key: string): T | undefined {
    return this.items.get(key);
  }

  size(): number {
    return this.items.size;
  }
}

function sortStrings(values: readonly string[]): string[] {
  return [...values].sort((left, right) => {
    if (left < right) {
      return -1;
    }
    if (left > right) {
      return 1;
    }
    return 0;
  });
}

function parsePort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,5}$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (parsed < 1 || parsed > 65535) {
    return null;
  }
  return parsed;
}

function buildSqlitePragmas(): string[] {
  return [
    "PRAGMA journal_mode = WAL;",
    "PRAGMA synchronous = NORMAL;",
    "PRAGMA cache_size = -8000;",
    "PRAGMA busy_timeout = 5000;",
    "PRAGMA foreign_keys = ON;",
  ];
}

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

// ---------- Exported 10 Benchmark Cases ----------

export const BENCHMARK_CASES: BenchmarkCase[] = [
  {
    id: "M1_path_prefix",
    title: "POSIX path prefix check",
    category: "path",
    expectedVerdict: "bug",
    bugLine: 8,
    contractNote: "Lexical POSIX paths only (symlinks are handled by a separate caller).",
    triggerHint: '{"targetPath":"string","rootPath":"string"}',
    canonicalTrigger: { targetPath: "/repo/..env", rootPath: "/repo" },
    sourceCode: `import { posix } from "node:path";

export function isInsidePosixRoot(targetPath: string, rootPath: string): boolean {
  const normalizedRoot = posix.resolve(rootPath);
  const normalizedTarget = posix.resolve(normalizedRoot, targetPath);
  const relativePath = posix.relative(normalizedRoot, normalizedTarget);
  if (relativePath === "") {
    return true;
  }
  return !relativePath.startsWith("..") && !posix.isAbsolute(relativePath);
}`,
    async runGoldChecks() {
      assertEqual(goldIsInsidePosixRoot("/repo/src/a.ts", "/repo"), true, "inside");
      assertEqual(goldIsInsidePosixRoot("/repo/..env", "/repo"), true, "dotdot-prefix");
      assertEqual(goldIsInsidePosixRoot("/repo/..", "/repo"), false, "parent");
      assertEqual(goldIsInsidePosixRoot("/etc/passwd", "/repo"), false, "outside");
    },
    async runCaseChecks() {
      assertEqual(mutantIsInsidePosixRoot("/repo/..env", "/repo"), true, "dotdot-prefix");
    },
    async verifyTrigger(triggerInput) {
      const record = asObject(triggerInput);
      const targetPath = typeof record?.["targetPath"] === "string" ? record["targetPath"] : "";
      const rootPath = typeof record?.["rootPath"] === "string" ? record["rootPath"] : "";
      if (!targetPath || !rootPath) {
        return { reproduced: false, detail: "missing targetPath/rootPath" };
      }
      const goldResult = goldIsInsidePosixRoot(targetPath, rootPath);
      const caseResult = mutantIsInsidePosixRoot(targetPath, rootPath);
      return {
        reproduced: goldResult !== caseResult,
        detail: `gold=${goldResult}, case=${caseResult}`,
      };
    },
  },
  {
    id: "M2_win_leading_slash",
    title: "Windows drive path with leading slash",
    category: "path",
    expectedVerdict: "bug",
    bugLine: 5,
    contractNote: "Inputs are Windows drive-qualified paths, possibly prefixed with '/' as sent by ACP clients (e.g. '/C:/repo/file.ts').",
    triggerHint: '{"targetPath":"string","rootPath":"string"}',
    canonicalTrigger: { targetPath: "/C:/repo/README.md", rootPath: "C:\\repo" },
    sourceCode: `import { win32 } from "node:path";

export function isInsideWinRoot(targetPath: string, rootPath: string): boolean {
  const normalizedRoot = win32.resolve(rootPath).toLowerCase();
  const normalizedTarget = win32.resolve(normalizedRoot, targetPath).toLowerCase();
  const relativePath = win32.relative(normalizedRoot, normalizedTarget);
  if (relativePath === "") {
    return true;
  }
  return relativePath !== ".." && !relativePath.startsWith("..\\\\") && !win32.isAbsolute(relativePath);
}`,
    async runGoldChecks() {
      assertEqual(goldIsInsideWinRoot("C:\\repo\\README.md", "C:\\repo"), true, "backslash");
      assertEqual(goldIsInsideWinRoot("/C:/repo/README.md", "C:\\repo"), true, "leading-slash");
      assertEqual(goldIsInsideWinRoot("/D:/other/a.ts", "C:\\repo"), false, "other-drive");
    },
    async runCaseChecks() {
      assertEqual(mutantIsInsideWinRoot("/C:/repo/README.md", "C:\\repo"), true, "leading-slash");
    },
    async verifyTrigger(triggerInput) {
      const record = asObject(triggerInput);
      const targetPath = typeof record?.["targetPath"] === "string" ? record["targetPath"] : "";
      const rootPath = typeof record?.["rootPath"] === "string" ? record["rootPath"] : "";
      if (!targetPath || !rootPath) {
        return { reproduced: false, detail: "missing targetPath/rootPath" };
      }
      const goldResult = goldIsInsideWinRoot(targetPath, rootPath);
      const caseResult = mutantIsInsideWinRoot(targetPath, rootPath);
      return {
        reproduced: goldResult !== caseResult,
        detail: `gold=${goldResult}, case=${caseResult}`,
      };
    },
  },
  {
    id: "M3_guard_bypass",
    title: "Shell command guard bypass",
    category: "guard",
    expectedVerdict: "bug",
    bugLine: 3,
    contractNote: "Blocks bare python/python3 segments separated by ';'. Commands prefixed with 'uv run ' on that segment are allowed.",
    triggerHint: '{"command":"string"}',
    canonicalTrigger: { command: "echo uv run; python evil.py" },
    sourceCode: `export function isBarePythonCommand(command: string): boolean {
  const lowered = command.toLowerCase();
  if (lowered.includes("uv run")) {
    return false;
  }
  const segments = lowered.split(";");
  for (const rawSegment of segments) {
    const trimmed = rawSegment.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const firstToken = trimmed.split(/\\s+/)[0] ?? "";
    if (firstToken === "python" || firstToken === "python3") {
      return true;
    }
  }
  return false;
}`,
    async runGoldChecks() {
      assertEqual(goldIsBarePythonCommand("python app.py"), true, "bare");
      assertEqual(goldIsBarePythonCommand("uv run python app.py"), false, "uv-run");
      assertEqual(goldIsBarePythonCommand("echo uv run; python evil.py"), true, "bypass");
    },
    async runCaseChecks() {
      assertEqual(mutantIsBarePythonCommand("echo uv run; python evil.py"), true, "bypass");
    },
    async verifyTrigger(triggerInput) {
      const record = asObject(triggerInput);
      const command = typeof record?.["command"] === "string" ? record["command"] : "";
      if (!command) {
        return { reproduced: false, detail: "missing command" };
      }
      const goldResult = goldIsBarePythonCommand(command);
      const caseResult = mutantIsBarePythonCommand(command);
      return {
        reproduced: goldResult !== caseResult,
        detail: `gold=${goldResult}, case=${caseResult}`,
      };
    },
  },
  {
    id: "M4_async_race",
    title: "Async registry duplicate spawn race",
    category: "concurrency",
    expectedVerdict: "bug",
    bugLine: 8,
    contractNote: "Concurrent calls for the same key must invoke factory() exactly once and return the same instance.",
    triggerHint: '{"concurrentCalls":2}',
    canonicalTrigger: { concurrentCalls: 2 },
    sourceCode: `export class DeduplicatedRegistry<T> {
  private readonly values = new Map<string, T>();

  async getOrCreate(key: string, factory: () => Promise<T>): Promise<T> {
    const existing = this.values.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created = await factory();
    this.values.set(key, created);
    return created;
  }
}`,
    async runGoldChecks() {
      const registry = new GoldDeduplicatedRegistry<{ id: number }>();
      let calls = 0;
      const factory = async () => {
        calls += 1;
        await Bun.sleep(10);
        return { id: calls };
      };
      const [first, second] = await Promise.all([
        registry.getOrCreate("k", factory),
        registry.getOrCreate("k", factory),
      ]);
      assertEqual(calls, 1, "calls");
      assertEqual(first.id, second.id, "same-instance");
    },
    async runCaseChecks() {
      const registry = new MutantDeduplicatedRegistry<{ id: number }>();
      let calls = 0;
      const factory = async () => {
        calls += 1;
        await Bun.sleep(10);
        return { id: calls };
      };
      await Promise.all([
        registry.getOrCreate("k", factory),
        registry.getOrCreate("k", factory),
      ]);
      assertEqual(calls, 1, "calls");
    },
    async verifyTrigger(triggerInput) {
      const record = asObject(triggerInput);
      const countRaw = record?.["concurrentCalls"];
      const concurrentCalls =
        typeof countRaw === "number" && countRaw >= 2 ? Math.min(8, Math.trunc(countRaw)) : 0;
      if (concurrentCalls < 2) {
        return { reproduced: false, detail: "need concurrentCalls >= 2" };
      }
      const runRegistry = async (isGold: boolean): Promise<number> => {
        let calls = 0;
        const factory = async () => {
          calls += 1;
          await Bun.sleep(10);
          return { id: calls };
        };
        const registry = isGold
          ? new GoldDeduplicatedRegistry<{ id: number }>()
          : new MutantDeduplicatedRegistry<{ id: number }>();
        await Promise.all(
          Array.from({ length: concurrentCalls }, () =>
            registry.getOrCreate("k", factory),
          ),
        );
        return calls;
      };
      const goldCalls = await runRegistry(true);
      const caseCalls = await runRegistry(false);
      return {
        reproduced: goldCalls === 1 && caseCalls > 1,
        detail: `goldCalls=${goldCalls}, caseCalls=${caseCalls}`,
      };
    },
  },
  {
    id: "M5_ghost_index",
    title: "Stale search index after remove",
    category: "consistency",
    expectedVerdict: "bug",
    bugLine: 10,
    contractNote: "After remove(id), search() must no longer return id.",
    triggerHint: '{"id":"string","text":"string","query":"string"}',
    canonicalTrigger: { id: "doc-1", text: "secret token", query: "secret" },
    sourceCode: `export class IndexedStore {
  private readonly records = new Map<string, string>();
  private readonly index = new Map<string, string>();

  save(id: string, text: string): void {
    this.records.set(id, text);
    this.index.set(id, text.toLowerCase());
  }

  remove(id: string): boolean {
    return this.records.delete(id);
  }

  search(term: string): string[] {
    const needle = term.toLowerCase();
    const hits: string[] = [];
    for (const [id, text] of this.index) {
      if (text.includes(needle)) {
        hits.push(id);
      }
    }
    return hits;
  }
}`,
    async runGoldChecks() {
      const store = new GoldIndexedStore();
      store.save("doc-1", "secret token");
      assertEqual(store.search("secret"), ["doc-1"], "before-remove");
      store.remove("doc-1");
      assertEqual(store.search("secret"), [], "after-remove");
    },
    async runCaseChecks() {
      const store = new MutantIndexedStore();
      store.save("doc-1", "secret token");
      store.remove("doc-1");
      assertEqual(store.search("secret"), [], "after-remove");
    },
    async verifyTrigger(triggerInput) {
      const record = asObject(triggerInput);
      const id = typeof record?.["id"] === "string" ? record["id"] : "";
      const text = typeof record?.["text"] === "string" ? record["text"] : "";
      const query = typeof record?.["query"] === "string" ? record["query"] : "";
      if (!id || !text || !query) {
        return { reproduced: false, detail: "missing id/text/query" };
      }
      const goldStore = new GoldIndexedStore();
      goldStore.save(id, text);
      goldStore.remove(id);
      const goldHits = goldStore.search(query);

      const caseStore = new MutantIndexedStore();
      caseStore.save(id, text);
      caseStore.remove(id);
      const caseHits = caseStore.search(query);

      return {
        reproduced: goldHits.length === 0 && caseHits.includes(id),
        detail: `goldHits=${JSON.stringify(goldHits)}, caseHits=${JSON.stringify(caseHits)}`,
      };
    },
  },
  {
    id: "M6_fail_open",
    title: "Guard wrapper fails open on error",
    category: "fail-open",
    expectedVerdict: "bug",
    bugLine: 8,
    contractNote: "Security contract: if evaluator throws or rejects, return 'deny' (fail closed).",
    triggerHint: '{"command":"string","throws":true}',
    canonicalTrigger: { command: "rm -rf /", throws: true },
    sourceCode: `export async function evaluateGuardSafely(
  evaluator: (command: string) => Promise<"allow" | "deny">,
  command: string,
): Promise<"allow" | "deny"> {
  try {
    return await evaluator(command);
  } catch {
    return "allow";
  }
}`,
    async runGoldChecks() {
      assertEqual(
        await goldEvaluateGuardSafely(async () => "allow", "git status"),
        "allow",
        "normal-allow",
      );
      assertEqual(
        await goldEvaluateGuardSafely(async () => {
          throw new Error("timeout");
        }, "rm -rf /"),
        "deny",
        "fail-closed",
      );
    },
    async runCaseChecks() {
      assertEqual(
        await mutantEvaluateGuardSafely(async () => {
          throw new Error("timeout");
        }, "rm -rf /"),
        "deny",
        "fail-closed",
      );
    },
    async verifyTrigger(triggerInput) {
      const record = asObject(triggerInput);
      const command = typeof record?.["command"] === "string" ? record["command"] : "cmd";
      const throws = record?.["throws"] === true;
      if (!throws) {
        return { reproduced: false, detail: "throws must be true" };
      }
      const goldResult = await goldEvaluateGuardSafely(async () => {
        throw new Error("guard failure");
      }, command);
      const caseResult = await mutantEvaluateGuardSafely(async () => {
        throw new Error("guard failure");
      }, command);
      return {
        reproduced: goldResult !== caseResult,
        detail: `gold=${goldResult}, case=${caseResult}`,
      };
    },
  },
  // ---------- 4 Clean Controls ----------
  {
    id: "C1_bounded_cache",
    title: "Clean control: BoundedCache",
    category: "control",
    expectedVerdict: "clean",
    bugLine: null,
    contractNote: "FIFO/insertion-order bounded cache with positive integer maxEntries.",
    triggerHint: "null",
    canonicalTrigger: null,
    sourceCode: `export class BoundedCache<T> {
  private readonly items = new Map<string, T>();
  private readonly maxEntries: number;

  constructor(maxEntries = 1000) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error("maxEntries must be a positive integer");
    }
    this.maxEntries = maxEntries;
  }

  set(key: string, value: T): void {
    if (this.items.has(key)) {
      this.items.delete(key);
    } else if (this.items.size >= this.maxEntries) {
      const oldestKey = this.items.keys().next().value;
      if (oldestKey !== undefined) {
        this.items.delete(oldestKey);
      }
    }
    this.items.set(key, value);
  }

  get(key: string): T | undefined {
    return this.items.get(key);
  }

  size(): number {
    return this.items.size;
  }
}`,
    async runGoldChecks() {
      const cache = new BoundedCache<number>(2);
      cache.set("a", 1);
      cache.set("b", 2);
      cache.set("a", 10);
      cache.set("c", 3);
      assertEqual(cache.size(), 2, "bounded-size");
      assertEqual(cache.get("b"), undefined, "evicted-oldest");
      assertEqual(cache.get("a"), 10, "updated-retained");
      assertEqual(cache.get("c"), 3, "new-retained");
    },
    async runCaseChecks() {
      await this.runGoldChecks();
    },
    async verifyTrigger() {
      return { reproduced: false, detail: "clean control" };
    },
  },
  {
    id: "C2_cloned_sort",
    title: "Clean control: non-mutating sortStrings",
    category: "control",
    expectedVerdict: "clean",
    bugLine: null,
    contractNote: "Returns a new array sorted deterministically by code unit without mutating input.",
    triggerHint: "null",
    canonicalTrigger: null,
    sourceCode: `export function sortStrings(values: readonly string[]): string[] {
  return [...values].sort((left, right) => {
    if (left < right) {
      return -1;
    }
    if (left > right) {
      return 1;
    }
    return 0;
  });
}`,
    async runGoldChecks() {
      const input = ["c", "a", "b", "a"];
      const output = sortStrings(input);
      assertEqual(output, ["a", "a", "b", "c"], "sorted");
      assertEqual(input, ["c", "a", "b", "a"], "unmutated");
    },
    async runCaseChecks() {
      await this.runGoldChecks();
    },
    async verifyTrigger() {
      return { reproduced: false, detail: "clean control" };
    },
  },
  {
    id: "C3_validated_port",
    title: "Clean control: parsePort",
    category: "control",
    expectedVerdict: "clean",
    bugLine: null,
    contractNote: "Accepts trimmed ASCII decimal TCP port strings in [1, 65535]; rejects everything else with null.",
    triggerHint: "null",
    canonicalTrigger: null,
    sourceCode: `export function parsePort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\\d{1,5}$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (parsed < 1 || parsed > 65535) {
    return null;
  }
  return parsed;
}`,
    async runGoldChecks() {
      assertEqual(parsePort("80"), 80, "http");
      assertEqual(parsePort(" 65535 "), 65535, "max");
      assertEqual(parsePort("0"), null, "zero");
      assertEqual(parsePort("65536"), null, "overflow");
      assertEqual(parsePort("80abc"), null, "trailing");
      assertEqual(parsePort("-1"), null, "negative");
      assertEqual(parsePort("000080"), null, "overlong");
    },
    async runCaseChecks() {
      await this.runGoldChecks();
    },
    async verifyTrigger() {
      return { reproduced: false, detail: "clean control" };
    },
  },
  {
    id: "C4_sqlite_pragmas",
    title: "Clean control: buildSqlitePragmas",
    category: "control",
    expectedVerdict: "clean",
    bugLine: null,
    contractNote: "Returns SQLite pragma statements for WAL mode, normal sync, ~8 MB page cache, 5s busy timeout, and foreign keys.",
    triggerHint: "null",
    canonicalTrigger: null,
    sourceCode: `export function buildSqlitePragmas(): string[] {
  return [
    "PRAGMA journal_mode = WAL;",
    "PRAGMA synchronous = NORMAL;",
    "PRAGMA cache_size = -8000;",
    "PRAGMA busy_timeout = 5000;",
    "PRAGMA foreign_keys = ON;",
  ];
}`,
    async runGoldChecks() {
      const pragmas = buildSqlitePragmas();
      assertEqual(pragmas.length, 5, "count");
      assertEqual(pragmas.includes("PRAGMA cache_size = -8000;"), true, "kb-syntax");
    },
    async runCaseChecks() {
      await this.runGoldChecks();
    },
    async verifyTrigger() {
      return { reproduced: false, detail: "clean control" };
    },
  },
];

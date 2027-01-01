import type {
  GuardCheckInput,
  GuardCheckResult,
  GuardGlobInput,
  GuardGlobResult,
  GuardGrepInput,
  GuardGrepResult,
  GuardInventoryInput,
  GuardInventoryResult,
  WireGuardResponse,
} from "./types";

export function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * ratio) - 1),
  );
  return sorted[index] ?? 0;
}

export function roundElapsedMs(startedAt: number): number {
  return Number((performance.now() - startedAt).toFixed(3));
}

export function unavailableGlobResult(roundTripMs = 0): GuardGlobResult {
  return {
    available: false,
    files: [],
    truncated: false,
    durationUs: 0,
    roundTripMs,
  };
}

export function unavailableGrepResult(roundTripMs = 0): GuardGrepResult {
  return {
    available: false,
    matches: [],
    truncated: false,
    durationUs: 0,
    roundTripMs,
  };
}

export function unavailableInventoryResult(roundTripMs = 0): GuardInventoryResult {
  return {
    available: false,
    inventory: null,
    durationUs: 0,
    roundTripMs,
  };
}

export function unavailableGuardResult(reason: string): GuardCheckResult {
  return {
    available: false,
    action: "allow",
    rule: null,
    reason,
    durationUs: 0,
    roundTripMs: 0,
  };
}

export function parseWireResponseLine(line: string): WireGuardResponse | null {
  try {
    return JSON.parse(line) as WireGuardResponse;
  } catch {
    return null;
  }
}

export function buildGlobResultFromWire(
  parsed: WireGuardResponse,
  durationUs: number,
  roundTripMs: number,
): GuardGlobResult {
  if (!parsed.ok) {
    return {
      available: false,
      files: [],
      truncated: false,
      durationUs,
      roundTripMs,
    };
  }
  return {
    available: true,
    files: Array.isArray(parsed.files) ? parsed.files : [],
    truncated: Boolean(parsed.truncated),
    durationUs,
    roundTripMs,
  };
}

export function buildGrepResultFromWire(
  parsed: WireGuardResponse,
  durationUs: number,
  roundTripMs: number,
): GuardGrepResult {
  if (!parsed.ok) {
    return {
      available: false,
      matches: [],
      truncated: false,
      durationUs,
      roundTripMs,
    };
  }
  return {
    available: true,
    matches: Array.isArray(parsed.matches) ? parsed.matches : [],
    truncated: Boolean(parsed.truncated),
    durationUs,
    roundTripMs,
  };
}

export function buildInventoryResultFromWire(
  parsed: WireGuardResponse,
  durationUs: number,
  roundTripMs: number,
): GuardInventoryResult {
  if (!parsed.ok || !parsed.inventory) {
    return unavailableInventoryResult(roundTripMs);
  }
  return {
    available: true,
    inventory: parsed.inventory,
    durationUs,
    roundTripMs,
  };
}

export function buildGuardResultFromWire(
  parsed: WireGuardResponse,
  durationUs: number,
  roundTripMs: number,
): GuardCheckResult {
  return {
    available: true,
    action: parsed.action ?? "allow",
    rule: parsed.rule ?? null,
    reason: parsed.reason ?? null,
    durationUs,
    roundTripMs,
  };
}

export function serializeCheckRequest(
  requestId: string,
  input: GuardCheckInput,
): string {
  return `${JSON.stringify({
    id: requestId,
    tool: input.tool,
    command: input.command ?? "",
    paths: input.paths ?? [],
    disabled_rules: input.disabledRules ?? [],
  })}\n`;
}

export function serializeGlobRequest(
  requestId: string,
  input: GuardGlobInput,
): string {
  return `${JSON.stringify({
    op: "glob",
    id: requestId,
    root: input.root,
    pattern: input.pattern,
    limit: input.limit ?? 200,
  })}\n`;
}

export function serializeGrepRequest(
  requestId: string,
  input: GuardGrepInput,
): string {
  return `${JSON.stringify({
    op: "grep",
    id: requestId,
    root: input.root,
    ...(input.path ? { path: input.path } : {}),
    pattern: input.pattern,
    case_sensitive: Boolean(input.caseSensitive),
    limit: input.limit ?? 200,
  })}\n`;
}

export function serializeInventoryRequest(
  requestId: string,
  input: GuardInventoryInput,
): string {
  return `${JSON.stringify({
    op: "inventory",
    id: requestId,
    root: input.root,
    hotspot_loc: input.hotspotLoc ?? 400,
    max_files: input.maxFiles ?? 5000,
    max_symbols_per_file: input.maxSymbolsPerFile ?? 32,
    max_todos: input.maxTodos ?? 500,
  })}\n`;
}

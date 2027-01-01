import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";
import type {
  AuditFindingRecord,
  AuditFindingSource,
  AuditLens,
  AuditPriority,
  StaticCheckFinding,
} from "@batten/protocol";
import { normalizePlatformPath } from "../shared/path-containment";
import type { VerifiedWorkerFinding } from "./evidence";

export interface SynthesizeAuditWorkerInput {
  finding: VerifiedWorkerFinding;
  lens?: AuditLens;
  reportedBy?: string;
}

export interface SynthesizeAuditFindingsInput {
  runId: string;
  threadId?: string | null;
  workingDirectory: string;
  staticFindings?: StaticCheckFinding[];
  workerFindings?: Array<VerifiedWorkerFinding | SynthesizeAuditWorkerInput>;
  nowIso?: string;
}

const PRIORITY_RANK: Record<AuditPriority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

const STOP_WORDS = new Set([
  "the", "a", "an", "in", "on", "at", "to", "of", "is", "are", "was", "were",
  "for", "and", "or", "with", "without", "from", "by", "that", "this", "it",
  "be", "as", "not", "missing", "found", "detected", "issue", "error", "warning",
]);

const P0_SECURITY_CRASH_RE =
  /\b(?:secret|api[_ -]?key|token|password|credential|private[_ -]?key|path\s+traversal|traversal|auth(?:entication|orization)?\s*bypass|privilege\s*escalation|sql\s*injection|command\s*injection|xss|ssrf|rce|crash|panic|segfault|unhandled\s+exception)\b/i;

const P3_TODO_BLOAT_RE = /\b(?:todo|fixme|hack|xxx|dead\s+code|unused\s+import|minor\s+bloat|nit)\b/i;

function normalizeRelPath(rawPath: string, workingDirectory: string): string {
  const cleaned = normalizePlatformPath(rawPath.trim(), workingDirectory);
  if (!cleaned) return ".";
  if (isAbsolute(cleaned)) {
    const rel = relative(resolve(workingDirectory), resolve(cleaned))
      .replaceAll("\\", "/")
      .replace(/^\.\//, "");
    return rel || ".";
  }
  return cleaned.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "") || ".";
}

function stemToken(token: string): string {
  if (token.length > 5 && token.endsWith("ing")) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith("ed")) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith("s")) return token.slice(0, -1);
  return token;
}

function tokenizeStems(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, " ")
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2 && !STOP_WORDS.has(part))
    .map(stemToken);
  return new Set(tokens);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function inferStaticLens(sf: StaticCheckFinding): AuditLens {
  if (sf.tool === "secret-scan") return "security";
  const combined = `${sf.tool} ${sf.code ?? ""} ${sf.message}`;
  if (P0_SECURITY_CRASH_RE.test(combined)) return "security";
  if (/\b(?:unused|dead|complexity|bloat|duplicate|perf|slow|alloc)\b/i.test(combined)) {
    return "perf_bloat";
  }
  return "bugs";
}

function assignStaticPriority(sf: StaticCheckFinding, lens: AuditLens): AuditPriority {
  if (sf.tool === "secret-scan") return "P0";
  const combined = `${sf.tool} ${sf.code ?? ""} ${sf.message}`;
  if (P0_SECURITY_CRASH_RE.test(combined)) return "P0";
  if (
    sf.severity === "error" ||
    /^TS\d+$/i.test(sf.code ?? "") ||
    /^E\d{3,5}$/i.test(sf.code ?? "") ||
    sf.code === "test_failure"
  ) {
    return "P1";
  }
  if (sf.severity === "info" || P3_TODO_BLOAT_RE.test(combined)) return "P3";
  if (lens === "perf_bloat" || sf.severity === "warning") return "P2";
  return "P2";
}

function assignWorkerPriority(wf: VerifiedWorkerFinding, lens: AuditLens): AuditPriority {
  const combined = `${wf.title} ${wf.description}`;
  if (wf.priorityHint === "P0" || lens === "security" || P0_SECURITY_CRASH_RE.test(combined)) {
    if (wf.priorityHint === "P0" || P0_SECURITY_CRASH_RE.test(combined)) return "P0";
  }
  if (wf.priorityHint) return wf.priorityHint;
  if (wf.severityHint === "critical") return "P0";
  if (wf.severityHint === "high" || lens === "bugs") {
    return wf.severityHint === "low" ? "P3" : wf.severityHint === "medium" ? "P2" : "P1";
  }
  if (wf.severityHint === "low" || P3_TODO_BLOAT_RE.test(combined)) return "P3";
  if (lens === "missing_features" || lens === "perf_bloat" || wf.severityHint === "medium") {
    return "P2";
  }
  return "P2";
}

interface CandidateFinding {
  source: AuditFindingSource;
  lens: AuditLens;
  priority: AuditPriority;
  explicitRootCauseKey: string | null;
  staticCode: string | null;
  title: string;
  description: string;
  file: string;
  line: number;
  lineEnd: number | null;
  snippet: string;
  ownedPaths: string[];
  reportedBy: string[];
  titleStems: Set<string>;
  fullStems: Set<string>;
}

function buildAutoRootCauseKey(candidate: CandidateFinding): string {
  if (candidate.explicitRootCauseKey) {
    return candidate.explicitRootCauseKey;
  }
  const bucket = Math.floor(candidate.line / 4);
  if (candidate.staticCode) {
    return `${candidate.file}::${candidate.staticCode.toLowerCase()}::b${bucket}`;
  }
  const topTokens = Array.from(candidate.titleStems).sort().slice(0, 4).join("-");
  return `${candidate.file}::${topTokens || "issue"}::b${bucket}`;
}

function isSameRootCauseFamily(a: CandidateFinding, b: CandidateFinding): boolean {
  if (
    a.explicitRootCauseKey &&
    b.explicitRootCauseKey &&
    a.explicitRootCauseKey === b.explicitRootCauseKey
  ) {
    return true;
  }
  if (a.file !== b.file) {
    return false;
  }
  if (Math.abs(a.line - b.line) > 3) {
    return false;
  }
  if (a.staticCode && b.staticCode && a.staticCode.toLowerCase() === b.staticCode.toLowerCase()) {
    return true;
  }
  const titleSim = jaccardSimilarity(a.titleStems, b.titleStems);
  if (titleSim >= 0.5) {
    return true;
  }
  const fullSim = jaccardSimilarity(a.fullStems, b.fullStems);
  return fullSim >= 0.5;
}

function higherPriority(a: AuditPriority, b: AuditPriority): AuditPriority {
  return PRIORITY_RANK[a] <= PRIORITY_RANK[b] ? a : b;
}

export function synthesizeAuditFindings(
  input: SynthesizeAuditFindingsInput,
): AuditFindingRecord[] {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const candidates: CandidateFinding[] = [];

  for (const sf of input.staticFindings ?? []) {
    const lens = inferStaticLens(sf);
    const priority = assignStaticPriority(sf, lens);
    const file = sf.file ? normalizeRelPath(sf.file, input.workingDirectory) : ".";
    const line = sf.line && sf.line >= 1 ? sf.line : 1;
    const title = sf.code ? `[${sf.code}] ${sf.message}`.slice(0, 240) : sf.message.slice(0, 240);
    candidates.push({
      source: sf.tool === "secret-scan" ? "secret_scan" : "static_check",
      lens,
      priority,
      explicitRootCauseKey: sf.code ? `${file}::${sf.code.toLowerCase()}::L${line}` : null,
      staticCode: sf.code ?? null,
      title: title || `${sf.tool} issue`,
      description: sf.message,
      file,
      line,
      lineEnd: null,
      snippet: "",
      ownedPaths: [file],
      reportedBy: [sf.tool],
      titleStems: tokenizeStems(title),
      fullStems: tokenizeStems(`${title} ${sf.message}`),
    });
  }

  for (const rawEntry of input.workerFindings ?? []) {
    const isWrapped = "finding" in rawEntry;
    const wf = isWrapped ? rawEntry.finding : rawEntry;
    const lens: AuditLens = (isWrapped ? rawEntry.lens : undefined) ?? wf.lens ?? "bugs";
    const reportedBy =
      (isWrapped ? rawEntry.reportedBy : undefined) ?? wf.reportedBy ?? `worker:${lens}`;
    const file = normalizeRelPath(wf.file, input.workingDirectory);
    const ownedSet = new Set<string>([file]);
    for (const rawOwned of wf.ownedPaths) {
      const normalizedOwned = normalizeRelPath(rawOwned, input.workingDirectory);
      if (normalizedOwned && normalizedOwned !== ".") {
        ownedSet.add(normalizedOwned);
      }
    }
    const priority = assignWorkerPriority(wf, lens);
    candidates.push({
      source: "ai_worker",
      lens,
      priority,
      explicitRootCauseKey: wf.rootCauseKey ? wf.rootCauseKey.trim().toLowerCase() : null,
      staticCode: null,
      title: wf.title,
      description: wf.description,
      file,
      line: wf.line,
      lineEnd: wf.lineEnd,
      snippet: wf.snippet,
      ownedPaths: Array.from(ownedSet).sort(),
      reportedBy: [reportedBy],
      titleStems: tokenizeStems(wf.title),
      fullStems: tokenizeStems(`${wf.title} ${wf.description}`),
    });
  }

  interface MergedCluster {
    primary: CandidateFinding;
    lenses: Set<AuditLens>;
    reportedBy: Set<string>;
    ownedPaths: Set<string>;
    mergedCount: number;
  }

  const clusters: MergedCluster[] = [];
  for (const candidate of candidates) {
    let matched: MergedCluster | undefined;
    for (const cluster of clusters) {
      if (isSameRootCauseFamily(cluster.primary, candidate)) {
        matched = cluster;
        break;
      }
    }
    if (!matched) {
      clusters.push({
        primary: { ...candidate },
        lenses: new Set([candidate.lens]),
        reportedBy: new Set(candidate.reportedBy),
        ownedPaths: new Set(candidate.ownedPaths),
        mergedCount: 1,
      });
      continue;
    }

    matched.mergedCount += 1;
    matched.lenses.add(candidate.lens);
    for (const r of candidate.reportedBy) matched.reportedBy.add(r);
    for (const p of candidate.ownedPaths) matched.ownedPaths.add(p);
    matched.primary.priority = higherPriority(matched.primary.priority, candidate.priority);
    if (matched.primary.source === "ai_worker" && candidate.source !== "ai_worker") {
      matched.primary.source = candidate.source;
      matched.primary.lens = candidate.lens;
    }
    if (!matched.primary.snippet && candidate.snippet) {
      matched.primary.snippet = candidate.snippet;
    }
    if (candidate.description.length > matched.primary.description.length) {
      matched.primary.description = candidate.description;
    }
    if (!matched.primary.staticCode && candidate.staticCode) {
      matched.primary.staticCode = candidate.staticCode;
    }
    if (candidate.line < matched.primary.line) {
      matched.primary.line = candidate.line;
    }
    if (candidate.lineEnd !== null) {
      matched.primary.lineEnd =
        matched.primary.lineEnd === null
          ? candidate.lineEnd
          : Math.max(matched.primary.lineEnd, candidate.lineEnd);
    }
  }

  const records: AuditFindingRecord[] = clusters.map((cluster, clusterIndex) => {
    const p = cluster.primary;
    const rootCauseKey = buildAutoRootCauseKey(p);
    const idHash = createHash("sha1")
      .update(`${input.runId}\0${rootCauseKey}\0${p.file}\0${p.line}\0${p.title}\0${clusterIndex}`)
      .digest("hex")
      .slice(0, 12);
    const ownedPaths = Array.from(cluster.ownedPaths).sort();
    if (!ownedPaths.includes(p.file)) {
      ownedPaths.unshift(p.file);
    }

    return {
      id: `af-${idHash}`,
      runId: input.runId,
      threadId: input.threadId ?? null,
      source: p.source,
      lens: p.lens,
      priority: p.priority,
      status: "open",
      selected: true,
      rootCauseKey,
      title: p.title,
      description: p.description,
      file: p.file,
      line: p.line,
      lineEnd: p.lineEnd,
      snippet: p.snippet,
      ownedPaths,
      evidenceVerified: true,
      mergedCount: cluster.mergedCount,
      lenses: Array.from(cluster.lenses).sort(),
      reportedBy: Array.from(cluster.reportedBy).sort(),
      swarmId: null,
      waveIndex: null,
      reopenedReason: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  });

  records.sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.line !== b.line) return a.line - b.line;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return records;
}

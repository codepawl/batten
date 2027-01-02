import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AuditArchitectureReportSchema,
  type AuditArchitectureReport,
  type AuditFindingRecord,
  type AuditInventory,
  type AuditRepoGraph,
} from "@batten/protocol";

export interface BuildArchitectPromptInput {
  workingDirectory: string;
  inventory: AuditInventory;
  repoGraph: AuditRepoGraph;
  findings?: AuditFindingRecord[];
}

function readReadmeExcerpt(workingDirectory: string, maxChars = 3500): string {
  const readmePath = join(workingDirectory, "README.md");
  if (!existsSync(readmePath)) {
    return "(no README.md found)";
  }
  try {
    return readFileSync(readmePath, "utf8").slice(0, maxChars).trim();
  } catch {
    return "(unreadable README.md)";
  }
}

export function buildArchitectPrompt(input: BuildArchitectPromptInput): string {
  const { workingDirectory, inventory, repoGraph } = input;
  const findings = input.findings ?? [];

  const topDirs = [...inventory.tree]
    .sort((a, b) => b.totalLoc - a.totalLoc)
    .slice(0, 20)
    .map((entry) => `- ${entry.dir}: ${entry.fileCount} files, ${entry.totalLoc} LOC (${entry.hotspotCount} hotspots)`)
    .join("\n");

  const hotspots = [...inventory.hotspots]
    .sort((a, b) => b.loc - a.loc)
    .slice(0, 15)
    .map((h) => `- ${h.path} (${h.loc} LOC, ${h.language})`)
    .join("\n");

  const orphans = repoGraph.orphanFiles
    .slice(0, 20)
    .map((o) => `- ${o.path} (${o.loc} LOC)`)
    .join("\n");

  const unusedExports = repoGraph.unusedExports
    .slice(0, 25)
    .map((e) => `- ${e.file}:${e.line} ${e.kind} ${e.symbol}`)
    .join("\n");

  const unusedDeps = repoGraph.unusedDependencies
    .slice(0, 20)
    .map((d) => `- ${d.manifest}: ${d.name}`)
    .join("\n");

  const wiring = repoGraph.wiringGaps
    .slice(0, 25)
    .map((g) => `- [${g.kind}] ${g.target} (${g.definedIn}): ${g.detail}`)
    .join("\n");

  const topFindings = findings
    .slice(0, 20)
    .map((f) => `- [${f.priority}] ${f.lens} ${f.file}:${f.line} - ${f.title}`)
    .join("\n");

  const readme = readReadmeExcerpt(workingDirectory);

  return [
    "You are performing a WHOLE-REPO ARCHITECT & PRODUCT STRATEGY review (READ-ONLY).",
    "Your job is NOT to re-list small line bugs. Synthesize across the entire repository to identify: (1) disconnected wiring gaps between layers/modules, (2) dead/unused/bloated files, exports, or dependencies to delete/merge/offload/lazy-load, (3) system-level performance or structural bottlenecks, and (4) high-leverage new feature proposals that connect existing capabilities cleanly.",
    "RULES:",
    "1. Do NOT modify files and do NOT run any shell/terminal commands (not even rg, grep, git, or ls; shell execution is denied and terminates the turn). Rely on the dossier below and read-only file reads only if you must verify a single file.",
    "2. Ground every item in real file paths, symbols, routes, or stats from the dossier. Do NOT invent modules or metrics.",
    "3. Keep each list concise, specific, and high-signal (3 to 8 strongest items per section; empty array if none).",
    '4. Return ONLY a single valid JSON object matching this exact schema (no prose or markdown outside JSON): {"generatedAt":"ISO-timestamp","model":"model-name","summary":"2-4 sentence candid verdict","wiringGaps":[{"title":"...","severity":"high|medium|low","modules":["..."],"evidence":"...","recommendation":"..."}],"pruneAndOffload":[{"title":"...","impact":"high|medium|low","targets":["..."],"evidence":"...","action":"delete|merge|offload|lazy_load"}],"systemOptimizations":[{"title":"...","impact":"high|medium|low","modules":["..."],"evidence":"...","recommendation":"..."}],"featureProposals":[{"title":"...","leverage":"high|medium|low","connectsModules":["..."],"userPain":"...","minimalScope":"..."}]}',
    `Repository summary: ${inventory.summary.totalFiles} files, ${inventory.summary.totalLoc} LOC, ${inventory.summary.hotspotCount} hotspots, ${inventory.summary.todoCount} TODO/FIXME markers. Static repoGraph scanned ${repoGraph.scannedFiles} files in ${repoGraph.durationMs}ms (${repoGraph.orphanFiles.length} orphan files, ${repoGraph.unusedExports.length} unused exports, ${repoGraph.unusedDependencies.length} unused deps, ${repoGraph.wiringGaps.length} wiring gaps).`,
    `Top directories by LOC:\n${topDirs || "(none)"}`,
    `Top hotspots:\n${hotspots || "(none)"}`,
    `Static orphan files (0 inbound imports):\n${orphans || "(none)"}`,
    `Static unused exports (<= 1 file reference across repo):\n${unusedExports || "(none)"}`,
    `Static unused dependencies:\n${unusedDeps || "(none)"}`,
    `Static cross-layer wiring gaps:\n${wiring || "(none)"}`,
    topFindings ? `Shard/static findings summary:\n${topFindings}` : "",
    `README excerpt:\n${readme}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function extractCandidateJsonObjects(raw: string): string[] {
  const candidates: string[] = [];
  const trimmed = raw.trim();
  if (!trimmed) return candidates;
  candidates.push(trimmed);

  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  return candidates;
}

export function parseArchitectJson(
  rawText: string,
  model: string,
): { ok: true; report: AuditArchitectureReport } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: "Empty architect response." };
  }
  const now = new Date().toISOString();
  let lastError = "Architect response did not contain valid JSON.";
  for (const candidate of extractCandidateJsonObjects(trimmed)) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(candidate);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      continue;
    }
    if (!parsedJson || typeof parsedJson !== "object") {
      lastError = "Architect JSON root must be an object.";
      continue;
    }
    const record = parsedJson as Record<string, unknown>;
    const normalized = {
      generatedAt: typeof record["generatedAt"] === "string" && record["generatedAt"].trim() ? record["generatedAt"] : now,
      model: typeof record["model"] === "string" && record["model"].trim() ? record["model"] : model,
      summary: typeof record["summary"] === "string" ? record["summary"] : "",
      wiringGaps: Array.isArray(record["wiringGaps"]) ? record["wiringGaps"] : [],
      pruneAndOffload: Array.isArray(record["pruneAndOffload"]) ? record["pruneAndOffload"] : [],
      systemOptimizations: Array.isArray(record["systemOptimizations"]) ? record["systemOptimizations"] : [],
      featureProposals: Array.isArray(record["featureProposals"]) ? record["featureProposals"] : [],
    };
    const validated = AuditArchitectureReportSchema.safeParse(normalized);
    if (validated.success) {
      return { ok: true, report: validated.data };
    }
    lastError = validated.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  }
  return { ok: false, error: lastError };
}

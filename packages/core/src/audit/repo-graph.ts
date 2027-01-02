import { readFileSync, statSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";
import type {
  AuditInventory,
  AuditRepoGraph,
  AuditRepoGraphOrphanFile,
  AuditRepoGraphUnusedDep,
  AuditRepoGraphUnusedExport,
  AuditRepoGraphWiringGap,
} from "@batten/protocol";

const MAX_READ_BYTES = 512 * 1024;
const MAX_REPORT_ITEMS = 60;
const CODE_EXT_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py)$/i;
const JS_TS_EXT_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const TEST_OR_FIXTURE_RE =
  /(?:^|\/)(?:__tests__|__fixtures__|__mocks__|fixtures|testdata|benchmarks|scripts)(?:\/|$)|\.(?:test|spec|d)\.[^/]+$|(?:^|\/)test_[^/]+\.py$/i;
const CONFIG_FILE_RE = /(?:^|\/)(?:[^/]*\.config\.[^/]+|tsconfig[^/]*\.json|vite\.config\.[^/]+)$/i;
const BARREL_FILE_RE = /(?:^|\/)index\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const ROUTE_FILE_RE = /(?:^|\/)(?:routes\/|server\.ts$|http[^/]*\.ts$)/i;
const SETTINGS_DEF_EXEMPT_RE =
  /(?:^|\/)(?:settings\.ts|schemas\.ts|dom-preferences\.ts|codec\.ts|types\/)/i;

const STATIC_SPECIFIER_RE =
  /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[^;"']*?\s+from\s+)["']([^"']+)["']|(?:^|[\s;])import\s+["']([^"']+)["']/gm;
const DYNAMIC_SPECIFIER_RE =
  /\b(?:import|require)\(\s*["']([^"']+)["']\s*\)|new\s+URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;
const EXPORT_DECL_RE =
  /^\s*export\s+(?:async\s+)?(function|class|const|let|type|interface|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/;
const IDENT_RE = /[A-Za-z_$][A-Za-z0-9_$]*/g;
const API_ROUTE_RE = /["'`](\/api\/[a-zA-Z0-9/_:-]+)["'`]/g;
const RESOLVE_EXTS = ["", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js"];

interface ManifestInfo {
  manifestPath: string;
  pkgDir: string;
  name: string | null;
  entryFiles: string[];
  scriptsText: string;
  dependencies: string[];
}

function toPosix(rel: string): string {
  return rel.replaceAll("\\", "/").replace(/^\.\//, "");
}

function normalizeBarePackageName(specifier: string): string | null {
  if (!specifier || specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("#")) {
    return null;
  }
  if (/^(?:node|bun|virtual|https?|data):/i.test(specifier)) {
    return null;
  }
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
  }
  return specifier.split("/")[0] || null;
}

function safeReadText(absPath: string): string | null {
  try {
    const st = statSync(absPath);
    if (!st.isFile() || st.size > MAX_READ_BYTES) {
      return null;
    }
    return readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

function collectSpecifiers(content: string): string[] {
  const out: string[] = [];
  STATIC_SPECIFIER_RE.lastIndex = 0;
  for (let match = STATIC_SPECIFIER_RE.exec(content); match !== null; match = STATIC_SPECIFIER_RE.exec(content)) {
    const spec = match[1] ?? match[2];
    if (spec) out.push(spec);
  }
  DYNAMIC_SPECIFIER_RE.lastIndex = 0;
  for (let match = DYNAMIC_SPECIFIER_RE.exec(content); match !== null; match = DYNAMIC_SPECIFIER_RE.exec(content)) {
    const spec = match[1] ?? match[2];
    if (spec) out.push(spec);
  }
  return out;
}

function resolveRelativeTarget(fromFile: string, specifier: string, allFiles: Set<string>): string | null {
  const cleanSpec = specifier.replace(/[?#].*$/, "");
  const baseDir = dirname(fromFile) === "." ? "" : toPosix(dirname(fromFile));
  const raw = baseDir ? posix.normalize(posix.join(baseDir, cleanSpec)) : posix.normalize(cleanSpec);
  const candidates = [raw];
  if (raw.endsWith(".js") || raw.endsWith(".jsx")) {
    const stem = raw.replace(/\.jsx?$/i, "");
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  }
  for (const cand of candidates) {
    for (const ext of RESOLVE_EXTS) {
      const full = toPosix(`${cand}${ext}`);
      if (allFiles.has(full)) {
        return full;
      }
    }
  }
  return null;
}

function extractManifestInfo(manifestPath: string, content: string, allFiles: Set<string>): ManifestInfo | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(content) as Record<string, unknown>;
  } catch {
    return null;
  }
  const pkgDir = dirname(manifestPath) === "." ? "" : toPosix(dirname(manifestPath));
  const name = typeof parsed["name"] === "string" ? parsed["name"] : null;
  const entryCandidates: string[] = [];
  const pushEntry = (raw: unknown) => {
    if (typeof raw !== "string" || raw.trim().length === 0) return;
    const cleaned = toPosix(pkgDir ? posix.join(pkgDir, raw) : raw);
    for (const ext of RESOLVE_EXTS) {
      const full = `${cleaned}${ext}`;
      if (allFiles.has(full)) {
        entryCandidates.push(full);
        return;
      }
    }
  };

  pushEntry(parsed["main"]);
  pushEntry(parsed["module"]);
  if (typeof parsed["bin"] === "string") {
    pushEntry(parsed["bin"]);
  } else if (parsed["bin"] && typeof parsed["bin"] === "object") {
    for (const val of Object.values(parsed["bin"] as Record<string, unknown>)) {
      pushEntry(val);
    }
  }
  if (parsed["exports"] && typeof parsed["exports"] === "object") {
    for (const val of Object.values(parsed["exports"] as Record<string, unknown>)) {
      if (typeof val === "string") {
        pushEntry(val);
      } else if (val && typeof val === "object") {
        const rec = val as Record<string, unknown>;
        pushEntry(rec["import"]);
        pushEntry(rec["default"]);
        pushEntry(rec["types"]);
      }
    }
  }

  const scriptsObj =
    parsed["scripts"] && typeof parsed["scripts"] === "object"
      ? (parsed["scripts"] as Record<string, unknown>)
      : {};
  const scriptsText = Object.values(scriptsObj)
    .filter((v): v is string => typeof v === "string")
    .join("\n");
  for (const match of scriptsText.matchAll(/(?:^|[\s"'])([A-Za-z0-9_./-]+\.(?:ts|tsx|js|mjs|cjs|py))/g)) {
    if (match[1]) pushEntry(match[1]);
  }

  const depsObj =
    parsed["dependencies"] && typeof parsed["dependencies"] === "object"
      ? (parsed["dependencies"] as Record<string, unknown>)
      : {};
  const dependencies = Object.keys(depsObj);

  return {
    manifestPath,
    pkgDir,
    name,
    entryFiles: Array.from(new Set(entryCandidates)),
    scriptsText,
    dependencies,
  };
}

function normalizeRoutePrefix(rawRoute: string): string {
  const withoutQuery = rawRoute.split("?", 1)[0] ?? rawRoute;
  const paramIdx = withoutQuery.indexOf("/:");
  const prefix = (paramIdx > 0 ? withoutQuery.slice(0, paramIdx) : withoutQuery).replace(/\/+$/, "");
  return prefix;
}

function extractAppSettingsKeys(content: string): string[] {
  const startMatch = /AppSettingsSchema\s*=\s*z\.object\(\s*\{/.exec(content);
  if (!startMatch) return [];
  const openIdx = content.indexOf("{", startMatch.index);
  if (openIdx < 0) return [];
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < content.length; i += 1) {
    const ch = content[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        closeIdx = i;
        break;
      }
    }
  }
  if (closeIdx < 0) return [];
  const body = content.slice(openIdx + 1, closeIdx);
  const keys: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = /^\s{2}([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(line);
    if (match?.[1]) keys.push(match[1]);
  }
  return keys;
}

export function analyzeRepoGraph(
  workingDirectory: string,
  inventory: AuditInventory,
): AuditRepoGraph {
  const startedAt = performance.now();
  const rootDir = resolve(workingDirectory);
  const allFileSet = new Set(inventory.files.map((f) => toPosix(f.path)));
  const fileLocByPath = new Map(inventory.files.map((f) => [toPosix(f.path), f.loc]));
  const contentsByPath = new Map<string, string>();
  const manifests: ManifestInfo[] = [];
  const entrypoints = new Set<string>();
  const workspaceEntryByName = new Map<string, string>();
  const allReferencedBareDeps = new Set<string>();
  const identFileCounts = new Map<string, number>();
  const inboundCount = new Map<string, number>();
  const allScriptsAndHtml = new Set<string>();
  const htmlScriptRefs: string[] = [];

  for (const file of inventory.files) {
    const rel = toPosix(file.path);
    const content = safeReadText(resolve(rootDir, rel));
    if (content === null) continue;
    contentsByPath.set(rel, content);

    if (rel === "package.json" || rel.endsWith("/package.json")) {
      const info = extractManifestInfo(rel, content, allFileSet);
      if (info) {
        manifests.push(info);
        allScriptsAndHtml.add(info.scriptsText);
        for (const ep of info.entryFiles) entrypoints.add(ep);
        if (info.name) {
          const pkgIndex = [`${info.pkgDir}/src/index.ts`, `${info.pkgDir}/src/index.tsx`, `${info.pkgDir}/index.ts`, `${info.pkgDir}/src/main.ts`]
            .map((p) => toPosix(p.replace(/^\//, "")))
            .find((p) => allFileSet.has(p));
          if (pkgIndex) {
            workspaceEntryByName.set(info.name, pkgIndex);
            entrypoints.add(pkgIndex);
          } else if (info.entryFiles[0]) {
            workspaceEntryByName.set(info.name, info.entryFiles[0]);
          }
        }
      }
      continue;
    }

    if (rel.endsWith(".html")) {
      allScriptsAndHtml.add(content);
      for (const match of content.matchAll(/src=["']\.?\/?([^"'?]+)["']/gi)) {
        if (match[1]) htmlScriptRefs.push(toPosix(match[1]));
      }
    }

    if (!CODE_EXT_RE.test(rel) && !CONFIG_FILE_RE.test(rel) && !rel.endsWith(".css")) {
      continue;
    }

    const seenIdents = new Set<string>();
    IDENT_RE.lastIndex = 0;
    for (let match = IDENT_RE.exec(content); match !== null; match = IDENT_RE.exec(content)) {
      const id = match[0];
      if (id.length >= 3) seenIdents.add(id);
    }
    for (const id of seenIdents) {
      identFileCounts.set(id, (identFileCounts.get(id) ?? 0) + 1);
    }
  }

  for (const rel of allFileSet) {
    if (/(?:^|\/)(?:apps|packages)\/[^/]+\/src\/(?:main|index|preload)\.(?:ts|tsx|js|jsx|mjs|cjs)$|^src\/(?:main|index)\.(?:ts|tsx|js|py)$/.test(rel)) {
      entrypoints.add(rel);
    }
    if (CONFIG_FILE_RE.test(rel) || TEST_OR_FIXTURE_RE.test(rel)) {
      continue;
    }
    if (htmlScriptRefs.some((ref) => rel.endsWith(ref))) {
      entrypoints.add(rel);
    }
  }

  // Pass 2: build import graph and collect bare dependency usage.
  for (const [rel, content] of contentsByPath) {
    if (!JS_TS_EXT_RE.test(rel) && !rel.endsWith(".css")) continue;
    const specifiers = collectSpecifiers(content);
    for (const spec of specifiers) {
      if (spec.startsWith(".")) {
        const resolved = resolveRelativeTarget(rel, spec, allFileSet);
        if (resolved && resolved !== rel) {
          inboundCount.set(resolved, (inboundCount.get(resolved) ?? 0) + 1);
        }
        continue;
      }
      const bare = normalizeBarePackageName(spec);
      if (bare) {
        allReferencedBareDeps.add(bare);
        const wsTarget = workspaceEntryByName.get(bare);
        if (wsTarget && wsTarget !== rel) {
          inboundCount.set(wsTarget, (inboundCount.get(wsTarget) ?? 0) + 1);
        }
      }
    }
  }

  const combinedMetaText = Array.from(allScriptsAndHtml).join("\n");

  // 1. Orphan files (non-test, non-config, non-entrypoint, 0 inbound imports).
  const orphanFiles: AuditRepoGraphOrphanFile[] = [];
  for (const rel of allFileSet) {
    if (!JS_TS_EXT_RE.test(rel)) continue;
    if (entrypoints.has(rel) || TEST_OR_FIXTURE_RE.test(rel) || CONFIG_FILE_RE.test(rel)) continue;
    if ((inboundCount.get(rel) ?? 0) > 0) continue;
    const baseName = rel.split("/").pop() ?? rel;
    if (baseName.length > 4 && combinedMetaText.includes(baseName)) continue;
    orphanFiles.push({
      path: rel,
      loc: fileLocByPath.get(rel) ?? 0,
      reason: "0 inbound imports from any source, test, or entrypoint file",
    });
  }
  orphanFiles.sort((a, b) => b.loc - a.loc);

  // 2. Unused exports (appear in <= 1 file across entire repo).
  const unusedExports: AuditRepoGraphUnusedExport[] = [];
  for (const [rel, content] of contentsByPath) {
    if (!JS_TS_EXT_RE.test(rel) || TEST_OR_FIXTURE_RE.test(rel) || CONFIG_FILE_RE.test(rel)) continue;
    if (BARREL_FILE_RE.test(rel) && entrypoints.has(rel)) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const match = EXPORT_DECL_RE.exec(lines[i]!);
      if (!match?.[1] || !match[2]) continue;
      const symbol = match[2];
      if (symbol.length < 3 || symbol === "default") continue;
      if ((identFileCounts.get(symbol) ?? 0) <= 1) {
        unusedExports.push({ file: rel, symbol, line: i + 1, kind: match[1] });
      }
    }
  }

  // 3. Unused runtime dependencies across package.json manifests.
  const unusedDependencies: AuditRepoGraphUnusedDep[] = [];
  const workspaceNames = new Set(manifests.map((m) => m.name).filter((n): n is string => Boolean(n)));
  for (const info of manifests) {
    for (const dep of info.dependencies) {
      if (dep.startsWith("@types/") || workspaceNames.has(dep)) continue;
      if (allReferencedBareDeps.has(dep)) continue;
      if (combinedMetaText.includes(dep)) continue;
      unusedDependencies.push({ manifest: info.manifestPath, name: dep, section: "dependencies" });
    }
  }

  // 4. Cross-layer wiring gaps: uncalled /api/* routes & unread AppSettings keys.
  const wiringGaps: AuditRepoGraphWiringGap[] = [];
  const definedRoutes = new Map<string, string>();
  const nonRouteClientText: string[] = [];
  let settingsDefFile: string | null = null;
  let settingsKeys: string[] = [];
  const nonSettingsRuntimeText: string[] = [];

  for (const [rel, content] of contentsByPath) {
    if (!JS_TS_EXT_RE.test(rel) || TEST_OR_FIXTURE_RE.test(rel)) continue;
    if (ROUTE_FILE_RE.test(rel)) {
      API_ROUTE_RE.lastIndex = 0;
      for (let match = API_ROUTE_RE.exec(content); match !== null; match = API_ROUTE_RE.exec(content)) {
        const prefix = normalizeRoutePrefix(match[1]!);
        if (prefix.length >= 6 && prefix !== "/api/ws" && !definedRoutes.has(prefix)) {
          definedRoutes.set(prefix, rel);
        }
      }
    } else {
      nonRouteClientText.push(content);
    }
    if (rel.endsWith("settings.ts") && settingsKeys.length === 0) {
      const parsedKeys = extractAppSettingsKeys(content);
      if (parsedKeys.length > 0) {
        settingsDefFile = rel;
        settingsKeys = parsedKeys;
      }
    }
    if (!SETTINGS_DEF_EXEMPT_RE.test(rel)) {
      nonSettingsRuntimeText.push(content);
    }
  }

  const clientCorpus = nonRouteClientText.join("\n");
  for (const [routePrefix, definedIn] of definedRoutes) {
    if (!clientCorpus.includes(routePrefix)) {
      wiringGaps.push({
        kind: "uncalled_route",
        target: routePrefix,
        definedIn,
        detail: "Defined in server routes but no non-test client/CLI file references this route prefix",
      });
    }
  }

  if (settingsDefFile) {
    for (const key of settingsKeys) {
      const keyPattern = new RegExp(`\\b${key}\\b`);
      const usedOutsideSchema = nonSettingsRuntimeText.some((text) => keyPattern.test(text));
      if (!usedOutsideSchema) {
        wiringGaps.push({
          kind: "unread_setting",
          target: key,
          definedIn: settingsDefFile,
          detail: "Declared in AppSettingsSchema but not referenced in non-test runtime code outside schema/types",
        });
      }
    }
  }

  return {
    scannedFiles: contentsByPath.size,
    entrypoints: Array.from(entrypoints).sort(),
    orphanFiles: orphanFiles.slice(0, MAX_REPORT_ITEMS),
    unusedExports: unusedExports.slice(0, MAX_REPORT_ITEMS),
    unusedDependencies: unusedDependencies.slice(0, MAX_REPORT_ITEMS),
    wiringGaps: wiringGaps.slice(0, MAX_REPORT_ITEMS),
    durationMs: Number((performance.now() - startedAt).toFixed(1)),
  };
}

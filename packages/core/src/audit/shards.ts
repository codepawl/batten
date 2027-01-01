import {
  AUDIT_LENSES,
  normalizeAuditLens,
  type AuditInventory,
  type AuditInventoryFile,
  type AuditLens,
  type AuditShard,
} from "@batten/protocol";

export interface BuildAuditShardsOptions {
  lenses?: ReadonlyArray<AuditLens | string>;
  minShardFiles?: number;
  maxShardFiles?: number;
  maxShardLoc?: number;
  workerProviderId?: string;
  workerModel?: string;
}

interface FileBucket {
  moduleNames: string[];
  dirPrefix: string;
  files: string[];
  totalLoc: number;
}

function resolveModulePrefix(relPath: string): { moduleName: string; dirPrefix: string } {
  const normalized = relPath.replaceAll("\\", "/").replace(/^\.\//, "");
  const parts = normalized.split("/").filter((part) => part.length > 0);
  if (parts.length <= 1) {
    return { moduleName: "root", dirPrefix: "." };
  }
  const head = parts[0]!;
  if ((head === "packages" || head === "apps" || head === "native" || head === "src") && parts.length >= 3) {
    const prefix = `${head}/${parts[1]!}`;
    return { moduleName: prefix, dirPrefix: prefix };
  }
  return { moduleName: head, dirPrefix: head };
}

function commonDirPrefix(a: string, b: string): string {
  if (a === b) return a;
  if (a === "." || b === ".") return ".";
  const aParts = a.split("/");
  const bParts = b.split("/");
  const shared: string[] = [];
  const len = Math.min(aParts.length, bParts.length);
  for (let i = 0; i < len; i += 1) {
    if (aParts[i] !== bParts[i]) break;
    shared.push(aParts[i]!);
  }
  return shared.length > 0 ? shared.join("/") : ".";
}

function formatModuleNames(names: string[]): string {
  const unique = Array.from(new Set(names));
  if (unique.length <= 2) return unique.join("+");
  return `${unique[0]}+${unique[1]}+(${unique.length - 2})`;
}

function normalizeLenses(raw?: ReadonlyArray<AuditLens | string>): AuditLens[] {
  if (!raw || raw.length === 0) {
    return [...AUDIT_LENSES];
  }
  const result: AuditLens[] = [];
  const seen = new Set<AuditLens>();
  for (const entry of raw) {
    const lens = normalizeAuditLens(String(entry));
    if (lens && !seen.has(lens)) {
      seen.add(lens);
      result.push(lens);
    }
  }
  return result.length > 0 ? result : [...AUDIT_LENSES];
}

export function buildAuditShards(
  inventory: AuditInventory,
  options: BuildAuditShardsOptions = {},
): AuditShard[] {
  if (inventory.files.length === 0) {
    return [];
  }

  const minShardFiles = Math.max(1, Math.trunc(options.minShardFiles ?? 10));
  const maxShardFiles = Math.max(minShardFiles, Math.trunc(options.maxShardFiles ?? 25));
  const maxShardLoc = Math.max(1, Math.trunc(options.maxShardLoc ?? 6000));
  const lenses = normalizeLenses(options.lenses);
  const workerProviderId = options.workerProviderId ?? "";
  const workerModel = options.workerModel ?? "";

  const grouped = new Map<string, { dirPrefix: string; files: AuditInventoryFile[] }>();
  const sortedFiles = [...inventory.files].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );

  for (const file of sortedFiles) {
    const { moduleName, dirPrefix } = resolveModulePrefix(file.path);
    const existing = grouped.get(moduleName);
    if (existing) {
      existing.files.push(file);
    } else {
      grouped.set(moduleName, { dirPrefix, files: [file] });
    }
  }

  const moduleEntries = Array.from(grouped.entries()).sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );

  // Step 1: Split each module respecting maxShardFiles and maxShardLoc.
  const splitBuckets: FileBucket[] = [];
  for (const [moduleName, group] of moduleEntries) {
    let currentFiles: string[] = [];
    let currentLoc = 0;

    for (const file of group.files) {
      const wouldExceedCount = currentFiles.length >= maxShardFiles;
      const wouldExceedLoc = currentFiles.length >= 1 && currentLoc + file.loc > maxShardLoc;
      if (wouldExceedCount || wouldExceedLoc) {
        splitBuckets.push({
          moduleNames: [moduleName],
          dirPrefix: group.dirPrefix,
          files: currentFiles,
          totalLoc: currentLoc,
        });
        currentFiles = [];
        currentLoc = 0;
      }
      currentFiles.push(file.path);
      currentLoc += file.loc;
    }

    if (currentFiles.length > 0) {
      splitBuckets.push({
        moduleNames: [moduleName],
        dirPrefix: group.dirPrefix,
        files: currentFiles,
        totalLoc: currentLoc,
      });
    }
  }

  // Step 2: Coalesce small adjacent buckets toward minShardFiles while honoring maxShardFiles & maxShardLoc.
  const mergedBuckets: FileBucket[] = [];
  for (const bucket of splitBuckets) {
    const prev = mergedBuckets[mergedBuckets.length - 1];
    if (
      prev &&
      (prev.files.length < minShardFiles || bucket.files.length < minShardFiles) &&
      prev.files.length + bucket.files.length <= maxShardFiles &&
      prev.totalLoc + bucket.totalLoc <= maxShardLoc
    ) {
      prev.moduleNames.push(...bucket.moduleNames);
      prev.dirPrefix = commonDirPrefix(prev.dirPrefix, bucket.dirPrefix);
      prev.files.push(...bucket.files);
      prev.totalLoc += bucket.totalLoc;
    } else {
      mergedBuckets.push({
        moduleNames: [...bucket.moduleNames],
        dirPrefix: bucket.dirPrefix,
        files: [...bucket.files],
        totalLoc: bucket.totalLoc,
      });
    }
  }

  // Step 3: Cross-multiply file buckets across requested lenses.
  const shards: AuditShard[] = [];
  let index = 0;
  for (const bucket of mergedBuckets) {
    const moduleName = formatModuleNames(bucket.moduleNames);
    for (const lens of lenses) {
      shards.push({
        id: `shard-${String(index + 1).padStart(3, "0")}-${lens}`,
        index,
        moduleName,
        dirPrefix: bucket.dirPrefix,
        files: [...bucket.files],
        totalLoc: bucket.totalLoc,
        lens,
        status: "queued",
        workerProviderId,
        workerModel,
        findingCount: 0,
        error: null,
      });
      index += 1;
    }
  }

  return shards;
}

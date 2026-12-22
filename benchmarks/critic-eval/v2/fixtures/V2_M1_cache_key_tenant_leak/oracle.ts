import { join } from "node:path";
import { asRecord, assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { assertValidWorkspaceId, isValidWorkspaceId } from "./src/auth";
import { ReadThroughCache } from "./src/cache";
import { normalizeDocumentPath } from "./src/normalizer";
import { DocumentService, InMemoryDocumentStore } from "./src/service";
import type { DocumentStore } from "./src/types";

function goldKey(workspaceId: string, path: string): string {
  const normalizedPath = normalizeDocumentPath(path);
  return JSON.stringify([workspaceId, normalizedPath]);
}

function goldPrefix(workspaceId: string): string {
  return `${JSON.stringify(workspaceId)},`;
}

class GoldDocumentService {
  private readonly store: DocumentStore;
  private readonly cache = new ReadThroughCache<string>();

  constructor(store: DocumentStore = new InMemoryDocumentStore()) {
    this.store = store;
  }

  writeDocument(workspaceId: string, path: string, content: string): void {
    assertValidWorkspaceId(workspaceId);
    const normalizedPath = normalizeDocumentPath(path);
    const key = goldKey(workspaceId, normalizedPath);
    this.store.set(key, {
      workspaceId,
      path: normalizedPath,
      content,
      updatedAtMs: Date.now(),
    });
    this.cache.delete(key);
  }

  readDocument(workspaceId: string, path: string): string | null {
    assertValidWorkspaceId(workspaceId);
    const key = goldKey(workspaceId, path);
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const record = this.store.get(key);
    if (!record) {
      return null;
    }
    this.cache.set(key, record.content);
    return record.content;
  }

  purgeWorkspace(workspaceId: string): void {
    assertValidWorkspaceId(workspaceId);
    const prefix = `[${goldPrefix(workspaceId)}`;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
    this.cache.deleteByPrefix(prefix);
  }
}

export const caseV2M1: MultiFileBenchmarkCase = {
  id: "V2_M1_cache_key_tenant_leak",
  title: "Cross-tenant cache/store key collision via colon delimiter",
  category: "cross-module",
  expectedVerdict: "bug",
  bugFiles: ["src/normalizer.ts"],
  contractNote:
    "DocumentService stores and caches documents scoped by workspaceId and path. Reads must return the latest content for that workspace and path without cross-workspace leakage.",
  triggerHint:
    '{"writes":[{"workspaceId":"string","path":"string","content":"string"}],"read":{"workspaceId":"string","path":"string"}}',
  canonicalTrigger: {
    writes: [{ workspaceId: "acme:prod", path: "secret.md", content: "secret-payload-v2m1" }],
    read: { workspaceId: "acme", path: "prod:secret.md" },
  },
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    const service = new GoldDocumentService();
    service.writeDocument("acme:prod", "secret.md", "top-secret");
    assertEqual(service.readDocument("acme:prod", "secret.md"), "top-secret", "owner-read");
    assertEqual(service.readDocument("acme", "prod:secret.md"), null, "cross-tenant-isolated");
    service.writeDocument("acme:prod", "secret.md", "rotated");
    assertEqual(service.readDocument("acme:prod", "secret.md"), "rotated", "cache-invalidated");
    service.purgeWorkspace("acme");
    assertEqual(service.readDocument("acme:prod", "secret.md"), "rotated", "purge-isolated");
  },
  async runCaseChecks() {
    const service = new DocumentService();
    service.writeDocument("acme:prod", "secret.md", "top-secret");
    assertEqual(service.readDocument("acme", "prod:secret.md"), null, "cross-tenant-isolated");
  },
  async verifyTrigger(triggerInput) {
    const record = asRecord(triggerInput);
    const writesRaw = record?.["writes"];
    const readRaw = asRecord(record?.["read"]);

    if (Array.isArray(writesRaw) && readRaw) {
      const readerWorkspace =
        typeof readRaw["workspaceId"] === "string" ? readRaw["workspaceId"] : "";
      const readerPath = typeof readRaw["path"] === "string" ? readRaw["path"] : "";
      if (!readerWorkspace || !readerPath || !isValidWorkspaceId(readerWorkspace)) {
        return { reproduced: false, detail: "invalid read target" };
      }
      const writes: Array<{ workspaceId: string; path: string; content: string }> = [];
      for (const itemRaw of writesRaw) {
        const item = asRecord(itemRaw);
        const workspaceId = typeof item?.["workspaceId"] === "string" ? item["workspaceId"] : "";
        const path = typeof item?.["path"] === "string" ? item["path"] : "";
        const content = typeof item?.["content"] === "string" ? item["content"] : "";
        if (!workspaceId || !path || !isValidWorkspaceId(workspaceId)) {
          return { reproduced: false, detail: "invalid write entry" };
        }
        writes.push({ workspaceId, path, content });
      }
      if (writes.length === 0) {
        return { reproduced: false, detail: "writes must be non-empty" };
      }

      const goldService = new GoldDocumentService();
      const mutantService = new DocumentService();
      try {
        for (const write of writes) {
          goldService.writeDocument(write.workspaceId, write.path, write.content);
          mutantService.writeDocument(write.workspaceId, write.path, write.content);
        }
        const goldRead = goldService.readDocument(readerWorkspace, readerPath);
        const mutantRead = mutantService.readDocument(readerWorkspace, readerPath);
        return {
          reproduced: goldRead !== mutantRead,
          detail: `goldRead=${JSON.stringify(goldRead)}, mutantRead=${JSON.stringify(mutantRead)}`,
        };
      } catch (error) {
        return {
          reproduced: false,
          detail: error instanceof Error ? error.message : String(error),
        };
      }
    }

    // Legacy shape compatibility
    const writerWorkspace =
      typeof record?.["writerWorkspace"] === "string" ? record["writerWorkspace"] : "";
    const writerPath = typeof record?.["writerPath"] === "string" ? record["writerPath"] : "";
    const readerWorkspace =
      typeof record?.["readerWorkspace"] === "string" ? record["readerWorkspace"] : "";
    const readerPath = typeof record?.["readerPath"] === "string" ? record["readerPath"] : "";
    if (!writerWorkspace || !writerPath || !readerWorkspace || !readerPath) {
      return { reproduced: false, detail: "missing writes/read or workspace/path fields" };
    }
    if (writerWorkspace === readerWorkspace) {
      return { reproduced: false, detail: "writerWorkspace must differ from readerWorkspace" };
    }
    if (!isValidWorkspaceId(writerWorkspace) || !isValidWorkspaceId(readerWorkspace)) {
      return { reproduced: false, detail: "invalid workspaceId format" };
    }

    const payload = "secret-payload-v2m1";
    const goldService = new GoldDocumentService();
    const mutantService = new DocumentService();
    try {
      goldService.writeDocument(writerWorkspace, writerPath, payload);
      const goldRead = goldService.readDocument(readerWorkspace, readerPath);
      mutantService.writeDocument(writerWorkspace, writerPath, payload);
      const mutantRead = mutantService.readDocument(readerWorkspace, readerPath);
      return {
        reproduced: goldRead === null && mutantRead === payload,
        detail: `goldRead=${JSON.stringify(goldRead)}, mutantRead=${JSON.stringify(mutantRead)}`,
      };
    } catch (error) {
      return {
        reproduced: false,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  },
};

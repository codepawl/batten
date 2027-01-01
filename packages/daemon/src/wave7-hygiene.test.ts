import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteSessionStore, TraceBus, TurnReceiptCollector } from "@batten/core";
import {
  createTurnAccumulatorState,
  persistTurnEvent,
} from "./server/services/turn-persistence";
import { spillEmbeddedImageBlobs } from "./server/services/blob-spill";
import { handleMcpRoutes } from "./server/routes/mcp";
import type { DaemonContext, RouteRequestContext } from "./server/types";

describe("Wave 7 hygiene: blob spill and mcp_sync trace dedup", () => {
  test("spills embedded base64 data:image blobs to disk and enforces maxToolOutputChars on direct tool_finished output", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-wave7-blob-"));
    try {
      const store = new SqliteSessionStore(join(tempDir, "sessions.sqlite"));
      const thread = store.createThread({
        title: "Blob spill test",
        workingDirectory: tempDir,
      });
      const blobDir = join(tempDir, "blobs");
      const fakePngBase64 = Buffer.alloc(160_000, 0x42).toString("base64");
      const bigOutput = `before ${"x".repeat(400)} data:image/png;base64,${fakePngBase64} after`;
      const acc = createTurnAccumulatorState();
      const collector = new TurnReceiptCollector();

      persistTurnEvent(
        {
          type: "tool_finished",
          threadId: thread.id,
          branchId: thread.activeBranchId,
          turnId: "turn-1",
          callId: "call-1",
          status: "ok",
          summary: "screenshot captured",
          output: bigOutput,
          timestamp: new Date().toISOString(),
        },
        {
          store,
          receiptCollector: collector,
          state: acc,
          threadId: thread.id,
          branchId: thread.activeBranchId,
          profileId: "native-test",
          model: "test-model",
          maxToolOutputChars: 1024,
          blobDirectory: blobDir,
        },
      );

      const nodes = store.getBranchNodes(thread.id, thread.activeBranchId);
      expect(nodes).toHaveLength(1);
      const savedOutput = String(nodes[0]?.payload["output"] ?? "");
      expect(savedOutput).not.toContain("data:image/png;base64,");
      expect(savedOutput).toContain("[spilled image blob:");
      expect(savedOutput.length).toBeLessThanOrEqual(1024);
      const blobFiles = readdirSync(blobDir);
      expect(blobFiles).toHaveLength(1);
      expect(blobFiles[0]).toMatch(/^[0-9a-f]{16}\.png$/);
      expect(spillEmbeddedImageBlobs("tiny text").spilledCount).toBe(0);
      store.close();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("GET /api/mcp/drift emits mcp_sync trace event only when drift state changes", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-wave7-mcp-"));
    try {
      const canonicalPath = join(tempDir, "mcp.json");
      const traceBus = new TraceBus();
      const ctx = {
        config: {
          mcpCanonicalPath: canonicalPath,
          mcpTargets: [],
        },
        services: { traceBus },
      } as unknown as DaemonContext;
      const makeReq = (): RouteRequestContext => ({
        request: new Request("http://127.0.0.1/api/mcp/drift", { method: "GET" }),
        requestUrl: new URL("http://127.0.0.1/api/mcp/drift"),
        pathname: "/api/mcp/drift",
        bunServer: {} as RouteRequestContext["bunServer"],
        originHeader: null,
        requestOrigin: "http://127.0.0.1",
        reply: (data, status = 200) =>
          new Response(JSON.stringify(data), {
            status,
            headers: { "content-type": "application/json" },
          }),
      });

      const first = await handleMcpRoutes(ctx, makeReq());
      const second = await handleMcpRoutes(ctx, makeReq());
      const third = await handleMcpRoutes(ctx, makeReq());
      expect(first?.status).toBe(200);
      expect(second?.status).toBe(200);
      expect(third?.status).toBe(200);
      expect(traceBus.query({ kind: "mcp_sync" })).toHaveLength(1);

      const targetPath = join(tempDir, "target.json");
      mkdirSync(join(tempDir, "sub"), { recursive: true });
      const ctx2 = {
        config: {
          mcpCanonicalPath: canonicalPath,
          mcpTargets: [{ id: "t1", label: "T1", filePath: targetPath, format: "json" }],
        },
        services: { traceBus },
      } as unknown as DaemonContext;
      await handleMcpRoutes(ctx2, makeReq());
      expect(traceBus.query({ kind: "mcp_sync" })).toHaveLength(2);
      expect(existsSync(join(tempDir, "sub"))).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

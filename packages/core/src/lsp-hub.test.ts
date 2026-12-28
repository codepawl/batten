import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LspHub, type LspServerSpec } from "./lsp-hub";
import { TraceBus } from "./trace-bus";

const MOCK_LSP_SCRIPT = `
const decoder = new TextDecoder();
let buffer = Buffer.alloc(0);
const sep = Buffer.from("\\r\\n\\r\\n", "ascii");

function send(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.from("Content-Length: " + body.byteLength + "\\r\\n\\r\\n", "ascii");
  process.stdout.write(Buffer.concat([header, body]));
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
  while (true) {
    const headerEnd = buffer.indexOf(sep);
    if (headerEnd === -1) break;
    const headerText = buffer.subarray(0, headerEnd).toString("ascii");
    const match = /content-length:\\s*(\\d+)/i.exec(headerText);
    if (!match) {
      buffer = buffer.subarray(headerEnd + sep.byteLength);
      continue;
    }
    const len = Number.parseInt(match[1], 10);
    const start = headerEnd + sep.byteLength;
    const end = start + len;
    if (buffer.byteLength < end) break;
    const payload = JSON.parse(buffer.subarray(start, end).toString("utf8"));
    buffer = buffer.subarray(end);
    handle(payload);
  }
});

function handle(requestMessage) {
  if (requestMessage.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: requestMessage.id,
      result: {
        capabilities: {
          definitionProvider: true,
          referencesProvider: true,
          documentSymbolProvider: true,
          workspaceSymbolProvider: true,
        },
      },
    });
    return;
  }
  if (requestMessage.method === "textDocument/didOpen" || requestMessage.method === "textDocument/didChange") {
    const uri = requestMessage.params.textDocument.uri;
    const text = requestMessage.method === "textDocument/didOpen"
      ? requestMessage.params.textDocument.text
      : requestMessage.params.contentChanges[0].text;
    const hasError = text.includes("BROKEN");
    const diagnostics = hasError
      ? [{
          range: { start: { line: 0, character: 6 }, end: { line: 0, character: 12 } },
          severity: 1,
          source: "mock-lsp",
          code: "E42",
          message: "Lỗi kiểu dữ liệu tiếng Việt: không hợp lệ",
        }]
      : [];
    send({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: { uri, diagnostics },
    });
    return;
  }
  if (requestMessage.method === "textDocument/definition") {
    const uri = requestMessage.params.textDocument.uri;
    send({
      jsonrpc: "2.0",
      id: requestMessage.id,
      result: [{
        targetUri: uri,
        targetRange: { start: { line: 1, character: 0 }, end: { line: 1, character: 10 } },
        targetSelectionRange: { start: { line: 1, character: 2 }, end: { line: 1, character: 8 } },
      }],
    });
    return;
  }
  if (requestMessage.method === "textDocument/references") {
    const uri = requestMessage.params.textDocument.uri;
    send({
      jsonrpc: "2.0",
      id: requestMessage.id,
      result: [
        { uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } } },
        { uri, range: { start: { line: 2, character: 4 }, end: { line: 2, character: 8 } } },
      ],
    });
    return;
  }
  if (requestMessage.method === "textDocument/documentSymbol") {
    send({
      jsonrpc: "2.0",
      id: requestMessage.id,
      result: [{
        name: "MockClass",
        kind: 5,
        range: { start: { line: 0, character: 0 }, end: { line: 4, character: 1 } },
        selectionRange: { start: { line: 0, character: 6 }, end: { line: 0, character: 15 } },
        children: [{
          name: "runTask",
          kind: 6,
          range: { start: { line: 1, character: 2 }, end: { line: 2, character: 3 } },
          selectionRange: { start: { line: 1, character: 2 }, end: { line: 1, character: 9 } },
        }],
      }],
    });
    return;
  }
  if (requestMessage.method === "workspace/symbol") {
    const fileUri = requestMessage.params.query === "run" ? "file:///workspace/sample.ts" : "";
    send({
      jsonrpc: "2.0",
      id: requestMessage.id,
      result: fileUri ? [{
        name: "runTask",
        kind: 6,
        containerName: "MockClass",
        location: {
          uri: fileUri,
          range: { start: { line: 1, character: 2 }, end: { line: 1, character: 9 } },
        },
      }] : [],
    });
    return;
  }
  if (requestMessage.method === "shutdown") {
    send({ jsonrpc: "2.0", id: requestMessage.id, result: null });
    return;
  }
  if (requestMessage.method === "exit") {
    process.exit(0);
  }
}
`;

describe("LspHub", () => {
  test("handles UTF-8 Content-Length framing, diagnostics, definition, references, symbols, stats, and graceful missing server", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "batten-lsp-hub-"));
    const mockScriptPath = join(workDir, "mock-lsp.js");
    const sampleFile = join(workDir, "sample.ts");
    writeFileSync(mockScriptPath, MOCK_LSP_SCRIPT, "utf8");
    writeFileSync(sampleFile, "const BROKEN = 1;\nexport function ok() {}\n", "utf8");

    const specs: LspServerSpec[] = [
      {
        id: "mock-ts",
        label: "Mock TypeScript",
        extensions: [".ts"],
        languageIdByExt: { ".ts": "typescript" },
        candidates: [{ command: process.execPath, args: [mockScriptPath] }],
        installHint: "mock",
      },
      {
        id: "missing-go",
        label: "Missing Go",
        extensions: [".go"],
        languageIdByExt: { ".go": "go" },
        candidates: [{ command: "definitely-not-installed-lsp-binary-xyz", args: [] }],
        installHint: "go install gopls",
      },
    ];

    const traceBus = new TraceBus();
    const hub = new LspHub({ specs, traceBus, requestTimeoutMs: 5000 });

    try {
      const initialStatuses = hub.detectServers(workDir);
      expect(initialStatuses.find((entry) => entry.id === "mock-ts")?.available).toBe(true);
      expect(initialStatuses.find((entry) => entry.id === "mock-ts")?.running).toBe(false);
      expect(initialStatuses.find((entry) => entry.id === "missing-go")?.available).toBe(false);

      // Missing server returns available: false gracefully
      const missingResult = await hub.getDiagnostics(workDir, "main.go");
      expect(missingResult.available).toBe(false);
      expect(missingResult.serverId).toBe("missing-go");

      // Multi-byte Vietnamese UTF-8 diagnostic arrives cleanly via publishDiagnostics
      const diagBroken = await hub.getDiagnostics(workDir, "sample.ts", { waitMs: 2000 });
      expect(diagBroken.available).toBe(true);
      expect(diagBroken.serverId).toBe("mock-ts");
      expect(diagBroken.diagnostics).toHaveLength(1);
      expect(diagBroken.diagnostics[0]?.severity).toBe("error");
      expect(diagBroken.diagnostics[0]?.message).toBe("Lỗi kiểu dữ liệu tiếng Việt: không hợp lệ");
      expect(diagBroken.formatted).toContain("sample.ts:1:7 [error] mock-lsp: Lỗi kiểu dữ liệu tiếng Việt: không hợp lệ (E42)");

      // didChange clears diagnostics when fixed
      const diagFixed = await hub.getDiagnostics(workDir, "sample.ts", {
        syncContent: "const FIXED = 1;\n",
        waitMs: 2000,
      });
      expect(diagFixed.available).toBe(true);
      expect(diagFixed.diagnostics).toHaveLength(0);
      expect(diagFixed.formatted).toBe("");

      // Definition (LocationLink normalization, 1-based line/character)
      const defResult = await hub.getDefinition(workDir, "sample.ts", 1, 7);
      expect(defResult.available).toBe(true);
      expect(defResult.locations).toHaveLength(1);
      expect(defResult.locations[0]?.line).toBe(2);
      expect(defResult.locations[0]?.character).toBe(3);
      expect(defResult.formatted).toContain("sample.ts:2:3");

      // References
      const refResult = await hub.getReferences(workDir, "sample.ts", 1, 1, true, 10);
      expect(refResult.available).toBe(true);
      expect(refResult.locations).toHaveLength(2);
      expect(refResult.formatted).toContain("sample.ts:3:5");

      // Document symbols (hierarchical flattening)
      const docSymbols = await hub.getSymbols(workDir, { filePath: "sample.ts" });
      expect(docSymbols.available).toBe(true);
      expect(docSymbols.symbols.map((symbol) => symbol.name)).toEqual(["MockClass", "runTask"]);
      expect(docSymbols.symbols[1]?.containerName).toBe("MockClass");

      // Workspace symbols
      const wsSymbols = await hub.getSymbols(workDir, { query: "run" });
      expect(wsSymbols.available).toBe(true);
      expect(wsSymbols.symbols).toHaveLength(1);
      expect(wsSymbols.symbols[0]?.name).toBe("runTask");

      // Live stats populated
      const activeStatuses = hub.detectServers(workDir);
      const mockStatus = activeStatuses.find((entry) => entry.id === "mock-ts");
      expect(mockStatus?.running).toBe(true);
      expect(mockStatus?.requestCount).toBeGreaterThanOrEqual(5);
      expect(mockStatus?.lastLatencyMs).not.toBeNull();
    } finally {
      await hub.dispose();
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});

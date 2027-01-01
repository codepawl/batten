import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LspHub } from "@batten/core";
import { handleLspDiagnostics } from "./native-llm/tools/lsp-tools";
import {
  collectPostEditSiblingHints,
  extractChangedExportedSymbols,
} from "./native-llm/utils/diagnostics";
import type { ToolExecutionContext } from "./native-llm/types";

describe("Wave 7 LSP workspace diagnostics and sibling hints", () => {
  test("extractChangedExportedSymbols detects changed TS/Rust exported declarations only", () => {
    const before = [
      "export function unchanged(a: number) { return a; }",
      "export function parseToken(raw: string): string { return raw; }",
      "export interface Config { host: string; }",
      "pub fn compute(x: i32) -> i32 { x }",
    ].join("\n");
    const after = [
      "export function unchanged(a: number) { return a; }",
      "export function parseToken(raw: string, strict: boolean): string { return raw; }",
      "export interface Config { host: string; port: number; }",
      "pub fn compute(x: i32, y: i32) -> i32 { x + y }",
    ].join("\n");

    const changed = extractChangedExportedSymbols(before, after, 5);
    expect(changed.map((item) => item.name)).toEqual(["parseToken", "Config", "compute"]);
    expect(changed[0]?.line).toBe(2);
    expect(changed[0]?.character).toBeGreaterThan(1);
  });

  test("collectPostEditSiblingHints filters self references and formats external callers", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-sibling-"));
    try {
      const target = join(tempDir, "src", "api.ts");
      const mockLsp = {
        async getReferences() {
          return {
            available: true,
            serverId: "ts",
            locations: [
              { filePath: "src/api.ts", line: 1, character: 17 },
              { filePath: "src/caller-a.ts", line: 12, character: 5 },
              { filePath: "src/caller-b.ts", line: 44, character: 9 },
            ],
            formatted: "",
            durationMs: 2,
          };
        },
      } as unknown as LspHub;

      const hint = await collectPostEditSiblingHints({
        enabled: true,
        lspHub: mockLsp,
        workingDirectory: tempDir,
        resolvedPath: target,
        beforeContent: "export function run(x: number) { return x; }",
        afterContent: "export function run(x: number, y: number) { return x + y; }",
      });
      expect(hint).toContain("Sibling references for run:");
      expect(hint).toContain("src/caller-a.ts:12");
      expect(hint).toContain("src/caller-b.ts:44");
      expect(hint).not.toContain("src/api.ts");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("handleLspDiagnostics calls getWorkspaceDiagnostics when path is omitted", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "batten-ws-diag-"));
    try {
      writeFileSync(join(tempDir, "a.ts"), "export const a = 1;\n", "utf8");
      let calledWorkspace = false;
      const mockLsp = {
        async getWorkspaceDiagnostics() {
          calledWorkspace = true;
          return {
            available: true,
            serverId: "typescript",
            diagnostics: [
              {
                filePath: "a.ts",
                line: 1,
                character: 1,
                severity: "error" as const,
                message: "Type mismatch",
              },
            ],
            formatted: "a.ts:1:1 [error] Type mismatch",
            durationMs: 3,
          };
        },
      } as unknown as LspHub;

      const res = await handleLspDiagnostics({
        call: { id: "c1", name: "lsp_diagnostics", arguments: {} },
        input: { threadId: "t1", branchId: "b1", prompt: "", workingDirectory: tempDir },
        rawPath: "",
        resolvedPath: "",
        lspHub: mockLsp,
      } as unknown as ToolExecutionContext);

      expect(calledWorkspace).toBe(true);
      expect(res.status).toBe("ok");
      expect(res.summary).toBe("lsp_diagnostics workspace (1)");
      expect(res.content).toContain("a.ts:1:1 [error] Type mismatch");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

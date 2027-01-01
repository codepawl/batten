import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TraceBus } from "@batten/core";
import { GuardClient } from "./guard-client";

const EXE_NAME = process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
const NATIVE_BINARY_PATH = join(
  import.meta.dir,
  "../../../native/batten-exec/target/release",
  EXE_NAME,
);

function createFixtureWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "batten-audit-guard-"));
  mkdirSync(join(root, "src/nested"), { recursive: true });
  mkdirSync(join(root, "node_modules/pkg"), { recursive: true });
  writeFileSync(join(root, ".gitignore"), "ignored.ts\n", "utf8");
  writeFileSync(
    join(root, "index.ts"),
    "// TODO: wire entry\nexport function bootApp() {\n  return true;\n}\n",
    "utf8",
  );
  writeFileSync(
    join(root, "src/lib.rs"),
    "pub struct Ledger;\npub fn verify_entry() {}\n// FIXME: check bounds\n",
    "utf8",
  );
  writeFileSync(
    join(root, "src/nested/hotspot.ts"),
    [
      "export const a = 1;",
      "export const b = 2;",
      "export const c = 3;",
      "export const d = 4;",
      "export const e = 5;",
      "// HA" + "CK: split this file",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(join(root, "ignored.ts"), "export const secret = 1;\n", "utf8");
  writeFileSync(join(root, "node_modules/pkg/dep.ts"), "export const dep = 1;\n", "utf8");
  writeFileSync(join(root, "src/binary.dat"), Buffer.from([0x41, 0x00, 0x42, 0x43]));
  return root;
}

describe("GuardClient.inventory", () => {
  test("returns clean unavailable fallback when native binary is missing", async () => {
    const missingBinary = join(tmpdir(), `missing-batten-exec-${Date.now()}`);
    const traceBus = new TraceBus();
    const client = new GuardClient(missingBinary, { traceBus });
    try {
      const result = await client.inventory({ root: tmpdir() });
      expect(result).toEqual({
        available: false,
        inventory: null,
        durationUs: 0,
        roundTripMs: 0,
      });
    } finally {
      await client.dispose();
    }
  });

  test("serves persistent guard-server inventory and CLI inventory via batten-exec", async () => {
    if (!existsSync(NATIVE_BINARY_PATH)) {
      return;
    }
    const workspace = createFixtureWorkspace();
    const traceBus = new TraceBus();
    const client = new GuardClient(NATIVE_BINARY_PATH, {
      traceBus,
      requestTimeoutMs: 5000,
    });

    try {
      const result = await client.inventory({
        root: workspace,
        hotspotLoc: 6,
        maxFiles: 100,
        maxSymbolsPerFile: 16,
        maxTodos: 50,
      });

      expect(result.available).toBe(true);
      expect(result.durationUs).toBeGreaterThanOrEqual(0);
      expect(result.roundTripMs).toBeGreaterThanOrEqual(0);
      expect(result.inventory).not.toBeNull();

      const inv = result.inventory!;
      expect(inv.hotspotThresholdLoc).toBe(6);
      expect(inv.summary.truncated).toBe(false);
      // .gitignore, index.ts, src/lib.rs, src/nested/hotspot.ts
      expect(inv.summary.totalFiles).toBe(4);
      expect(inv.summary.hotspotCount).toBe(1);
      expect(inv.summary.todoCount).toBe(3);

      expect(inv.files.map((f) => f.path)).toEqual([
        ".gitignore",
        "index.ts",
        "src/lib.rs",
        "src/nested/hotspot.ts",
      ]);

      const indexEntry = inv.files.find((f) => f.path === "index.ts")!;
      expect(indexEntry.dir).toBe(".");
      expect(indexEntry.language).toBe("typescript");
      expect(indexEntry.symbols[0]).toEqual({
        name: "bootApp",
        kind: "function",
        line: 2,
      });

      expect(inv.hotspots).toEqual([
        {
          path: "src/nested/hotspot.ts",
          loc: 6,
          bytes: expect.any(Number),
          language: "typescript",
        },
      ]);

      expect(inv.todos.map((t) => ({ file: t.file, kind: t.kind, line: t.line }))).toEqual([
        { file: "index.ts", kind: "TODO", line: 1 },
        { file: "src/lib.rs", kind: "FIXME", line: 3 },
        { file: "src/nested/hotspot.ts", kind: "HACK", line: 6 },
      ]);

      const truncated = await client.inventory({
        root: workspace,
        maxFiles: 2,
        maxSymbolsPerFile: 2,
        maxTodos: 1,
      });
      expect(truncated.available).toBe(true);
      expect(truncated.inventory?.summary.truncated).toBe(true);
      expect(truncated.inventory?.files).toHaveLength(2);
      expect(truncated.inventory?.todos).toHaveLength(1);

      const errorFallback = await client.inventory({
        root: join(workspace, "does-not-exist"),
      });
      expect(errorFallback.available).toBe(false);
      expect(errorFallback.inventory).toBeNull();
      expect(errorFallback.durationUs).toBe(0);

      // Verify CLI `batten-exec inventory` parity.
      const cliProc = Bun.spawnSync(
        [
          NATIVE_BINARY_PATH,
          "inventory",
          "--root",
          workspace,
          "--hotspot-loc",
          "6",
          "--max-files",
          "100",
          "--max-symbols",
          "16",
          "--max-todos",
          "50",
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(cliProc.exitCode).toBe(0);
      const cliJson = JSON.parse(new TextDecoder().decode(cliProc.stdout));
      expect(cliJson.summary.totalFiles).toBe(4);
      expect(cliJson.hotspots[0].path).toBe("src/nested/hotspot.ts");
    } finally {
      await client.dispose();
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExtensionManager } from "./extensions-loader";

describe("ExtensionManager", () => {
  test("discovers .batten/extensions/*.ts, runs custom tool, and hot-reloads on edit", async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "batten-ext-"));
    const extDir = join(projectDir, ".batten", "extensions");
    mkdirSync(extDir, { recursive: true });
    const extFile = join(extDir, "demo.ts");

    try {
      writeFileSync(
        extFile,
        `export const tools = [{
  name: "greet",
  description: "Return version 1 greeting",
  execute: async (args) => "v1:" + String(args.name ?? "world"),
}];\n`,
        "utf8",
      );

      const manager = new ExtensionManager();
      const firstDiscovery = await manager.discover({ workingDirectory: projectDir });
      expect(firstDiscovery.errors).toEqual([]);
      expect(firstDiscovery.tools.map((tool) => `${tool.extensionName}/${tool.toolName}`)).toEqual(["demo/greet"]);

      const firstCall = await manager.callTool({
        workingDirectory: projectDir,
        extensionName: "demo",
        toolName: "greet",
        args: { name: "batten" },
      });
      expect(firstCall).toEqual({ content: "v1:batten", isError: false });

      // Update file with strictly newer mtime to verify hot-reload without restarting manager.
      writeFileSync(
        extFile,
        `export const tools = [{
  name: "greet",
  description: "Return version 2 greeting",
  execute: async (args) => "v2:" + String(args.name ?? "world"),
}];\n`,
        "utf8",
      );
      const futureTime = new Date(Date.now() + 2000);
      utimesSync(extFile, futureTime, futureTime);

      const secondCall = await manager.callTool({
        workingDirectory: projectDir,
        extensionName: "demo",
        toolName: "greet",
        args: { name: "batten" },
      });
      expect(secondCall).toEqual({ content: "v2:batten", isError: false });

      // Respects projectTrusted: false gate.
      const untrusted = await manager.discover({ workingDirectory: projectDir, projectTrusted: false });
      expect(untrusted.tools).toEqual([]);
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

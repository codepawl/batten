import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzeRepoGraph,
  collectRepoInventoryFallback,
  parseArchitectJson,
} from "./audit";

describe("Wave 9A static repo graph and cross-shard architect", () => {
  test("detects orphan files, unused exports, unused dependencies, and wiring gaps", () => {
    const root = mkdtempSync(join(tmpdir(), "batten-repo-graph-"));
    try {
      mkdirSync(join(root, "src/routes"), { recursive: true });
      mkdirSync(join(root, "src/client"), { recursive: true });
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({
          name: "demo-app",
          main: "src/index.ts",
          dependencies: {
            "used-pkg": "^1.0.0",
            "unused-pkg": "^1.0.0",
          },
        }),
        "utf8",
      );
      writeFileSync(
        join(root, "src/index.ts"),
        `import "used-pkg";\nimport { usedHelper } from "./used";\nconsole.log(usedHelper());\n`,
        "utf8",
      );
      writeFileSync(
        join(root, "src/used.ts"),
        `export function usedHelper() { return 1; }\nexport function trulyDeadExport() { return 2; }\n`,
        "utf8",
      );
      writeFileSync(
        join(root, "src/orphan.ts"),
        `export function lonelyFn() { return "orphan"; }\n`,
        "utf8",
      );
      writeFileSync(
        join(root, "src/settings.ts"),
        `import { z } from "zod";\nexport const AppSettingsSchema = z.object({\n  activeFlag: z.boolean().default(true),\n  forgottenFlag: z.boolean().default(false),\n});\n`,
        "utf8",
      );
      writeFileSync(
        join(root, "src/routes/server.ts"),
        `export const r1 = "/api/live";\nexport const r2 = "/api/dead-endpoint";\n`,
        "utf8",
      );
      writeFileSync(
        join(root, "src/client/app.ts"),
        `export async function run(activeFlag: boolean) {\n  if (activeFlag) await fetch("/api/live");\n}\n`,
        "utf8",
      );

      const inventory = collectRepoInventoryFallback(root);
      const graph = analyzeRepoGraph(root, inventory);

      expect(graph.entrypoints).toContain("src/index.ts");
      expect(graph.orphanFiles.map((o) => o.path)).toContain("src/orphan.ts");
      expect(graph.orphanFiles.map((o) => o.path)).not.toContain("src/used.ts");
      expect(graph.unusedExports.map((e) => e.symbol)).toContain("trulyDeadExport");
      expect(graph.unusedExports.map((e) => e.symbol)).not.toContain("usedHelper");
      expect(graph.unusedDependencies.map((d) => d.name)).toEqual(["unused-pkg"]);
      expect(graph.wiringGaps.some((g) => g.kind === "uncalled_route" && g.target === "/api/dead-endpoint")).toBe(true);
      expect(graph.wiringGaps.some((g) => g.kind === "uncalled_route" && g.target === "/api/live")).toBe(false);
      expect(graph.wiringGaps.some((g) => g.kind === "unread_setting" && g.target === "forgottenFlag")).toBe(true);
      expect(graph.wiringGaps.some((g) => g.kind === "unread_setting" && g.target === "activeFlag")).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("parseArchitectJson parses clean, fenced, and prose-wrapped JSON and rejects invalid output", () => {
    const sample = {
      summary: "Solid core with two wiring gaps.",
      wiringGaps: [
        {
          title: "Uncalled route",
          severity: "medium",
          modules: ["daemon", "web"],
          evidence: "/api/dead-endpoint has 0 callers",
          recommendation: "Remove or wire it into UI",
        },
      ],
      pruneAndOffload: [],
      systemOptimizations: [],
      featureProposals: [],
    };
    const raw = JSON.stringify(sample);
    expect(parseArchitectJson(raw, "gemini-helium").ok).toBe(true);
    expect(parseArchitectJson(`Here is the report:\n\`\`\`json\n${raw}\n\`\`\``, "gemini-helium").ok).toBe(true);
    expect(parseArchitectJson(`Prefix text ${raw} trailing text`, "gemini-helium").ok).toBe(true);
    expect(parseArchitectJson("", "gemini-helium").ok).toBe(false);
    expect(parseArchitectJson("not json at all", "gemini-helium").ok).toBe(false);
  });
});

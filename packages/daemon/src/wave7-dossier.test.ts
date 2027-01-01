import { describe, expect, test } from "bun:test";
import type { AuditInventory } from "@batten/protocol";
import {
  buildTurnSystemPromptAppend,
  formatCompactRepoDossier,
} from "./server/helpers/turn-prompt";

function makeInventory(totalFiles: number): AuditInventory {
  return {
    root: "/repo",
    hotspotThresholdLoc: 400,
    summary: {
      totalFiles,
      totalLoc: totalFiles * 120,
      totalBytes: totalFiles * 3000,
      hotspotCount: 2,
      todoCount: 3,
      truncated: false,
      languages: {
        typescript: { files: totalFiles - 2, loc: (totalFiles - 2) * 120 },
        rust: { files: 2, loc: 240 },
      },
    },
    tree: [{ dir: "src", fileCount: totalFiles, totalLoc: totalFiles * 120, hotspotCount: 2 }],
    files: [],
    hotspots: [
      { path: "src/engine.ts", loc: 520, bytes: 18_000, language: "typescript" },
    ],
    todos: [],
  };
}

describe("Wave 7 external CLI repo dossier injection", () => {
  test("skips repos below 15 files and formats compact dossier above threshold", () => {
    expect(formatCompactRepoDossier(makeInventory(10))).toBe("");
    const dossier = formatCompactRepoDossier(makeInventory(25));
    expect(dossier).toContain("Repo snapshot: 25 files");
    expect(dossier).toContain("typescript(23f/");
    expect(dossier).toContain("src/engine.ts(520L)");
  });

  test("injects repoDossier only for non-native drivers", () => {
    const dossier = formatCompactRepoDossier(makeInventory(25));
    const cliAppend = buildTurnSystemPromptAppend({
      profileId: "codex-personal",
      driver: "codex-rpc",
      prompt: "fix bug",
      workingDirectory: "/repo",
      repoDossier: dossier,
    });
    const nativeAppend = buildTurnSystemPromptAppend({
      profileId: "native-openai",
      driver: "native-llm",
      prompt: "fix bug",
      workingDirectory: "/repo",
      repoDossier: dossier,
    });
    expect(cliAppend).toContain("Repo snapshot: 25 files");
    expect(nativeAppend).not.toContain("Repo snapshot: 25 files");
  });
});

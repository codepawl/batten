import { describe, expect, test } from "bun:test";
import {
  buildPresetUpsertPayload,
  MCP_CONNECTOR_PRESETS,
} from "./mcp-presets";

describe("mcp-presets", () => {
  test("builds 1-click HTTP preset without requiring extra input", () => {
    const context7 = MCP_CONNECTOR_PRESETS.find((p) => p.id === "context7")!;
    expect(buildPresetUpsertPayload(context7)).toEqual({
      name: "context7",
      url: "https://mcp.context7.com/mcp",
      enabled: true,
    });
  });

  test("builds Bearer Authorization header for HTTP token presets without double-prefixing", () => {
    const github = MCP_CONNECTOR_PRESETS.find((p) => p.id === "github")!;
    expect(buildPresetUpsertPayload(github, { value: "ghp_secret123" })).toEqual({
      name: "github",
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: "Bearer ghp_secret123" },
      enabled: true,
    });
    expect(buildPresetUpsertPayload(github, { value: "Bearer already_prefixed" })).toEqual({
      name: "github",
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: "Bearer already_prefixed" },
      enabled: true,
    });
  });

  test("preserves spaces in Obsidian vault folder paths as a single stdio arg", () => {
    const obsidian = MCP_CONNECTOR_PRESETS.find((p) => p.id === "obsidian")!;
    const payload = buildPresetUpsertPayload(obsidian, {
      value: "/vaults/My Obsidian Vault",
      isWindows: true,
    });
    expect(payload).toEqual({
      name: "obsidian",
      command: "npx.cmd",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "/vaults/My Obsidian Vault"],
      enabled: true,
    });
  });
});

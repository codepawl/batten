import { describe, expect, test } from "bun:test";
import {
  formatCompactMcpCommand,
  resolveMcpClientBrand,
  resolveMcpServerCategory,
} from "./mcp-format";

describe("mcp-format helpers", () => {
  test("compacts verbose Windows executable, npx, node, and URL commands", () => {
    expect(
      formatCompactMcpCommand(
        "C:\\Apps\\Tools\\ChatCut\\chatcut-mcp.cmd",
      ),
    ).toBe("ChatCut/chatcut-mcp.cmd");

    expect(
      formatCompactMcpCommand(
        "npx.cmd -y chrome-devtools-mcp@latest --autoConnect --workspace",
      ),
    ).toBe("npx chrome-devtools-mcp@latest");

    expect(
      formatCompactMcpCommand(null, {
        command: "C:\\Program Files\\nodejs\\node.exe",
        args: ["C:\\work\\projects\\crucible\\scripts\\mcp-server.mjs"],
      }),
    ).toBe("node scripts/mcp-server.mjs");

    expect(
      formatCompactMcpCommand("https://mcp.example.com/v1/stream/"),
    ).toBe("mcp.example.com/v1/stream");
  });

  test("maps server names to semantic icon categories", () => {
    expect(resolveMcpServerCategory("chrome-devtools")).toBe("browser");
    expect(resolveMcpServerCategory("gh-fast")).toBe("git");
    expect(resolveMcpServerCategory("workspace-fast")).toBe("workspace");
    expect(resolveMcpServerCategory("x-bridge")).toBe("social");
    expect(resolveMcpServerCategory("node_repl")).toBe("terminal");
    expect(resolveMcpServerCategory("chatcut_desktop")).toBe("media");
    expect(resolveMcpServerCategory("crucible")).toBe("cube");
    expect(resolveMcpServerCategory("custom-tool")).toBe("plug");
  });

  test("maps client source labels to brand identifiers", () => {
    expect(resolveMcpClientBrand("batten")).toBe("batten");
    expect(resolveMcpClientBrand("Antigravity")).toBe("antigravity");
    expect(resolveMcpClientBrand("Codex")).toBe("openai");
    expect(resolveMcpClientBrand("Claude Desktop")).toBe("claude");
    expect(resolveMcpClientBrand("Cursor")).toBe("cursor");
    expect(resolveMcpClientBrand("Unknown")).toBe("generic");
  });
});

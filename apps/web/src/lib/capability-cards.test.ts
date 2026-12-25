import { describe, expect, test } from "bun:test";
import {
  extractValidCapabilityIds,
  isKnownCapabilityId,
  resolveCapabilityStatus,
} from "./capability-cards";

describe("capability-cards helpers", () => {
  test("validates and deduplicates known capability IDs", () => {
    expect(isKnownCapabilityId("tavily_search")).toBe(true);
    expect(isKnownCapabilityId("browser_connector")).toBe(true);
    expect(isKnownCapabilityId("unknown_card")).toBe(false);
    expect(
      extractValidCapabilityIds([
        "tavily_search",
        "bad_id",
        "exa_mcp",
        "tavily_search",
        42,
      ]),
    ).toEqual(["tavily_search", "exa_mcp"]);
  });

  test("resolves connected/added state from live settings, keys, and MCP servers", () => {
    expect(
      resolveCapabilityStatus("tavily_search", { configuredKeys: { TAVILY_API_KEY: true } }),
    ).toEqual({ connected: true, statusLabel: "Added" });
    expect(resolveCapabilityStatus("tavily_search", { configuredKeys: {} })).toEqual({
      connected: false,
      statusLabel: null,
    });
    expect(
      resolveCapabilityStatus("searxng_search", { searxngUrl: "http://127.0.0.1:8080" }),
    ).toEqual({ connected: true, statusLabel: "Connected" });
    expect(resolveCapabilityStatus("exa_mcp", { webSearchProvider: "exa_mcp" })).toEqual({
      connected: true,
      statusLabel: "Added",
    });
    expect(
      resolveCapabilityStatus("browser_connector", { enabledMcpServerNames: ["chrome-devtools"] }),
    ).toEqual({ connected: true, statusLabel: "Connected" });
    expect(
      resolveCapabilityStatus("context7_mcp", { enabledMcpServerNames: ["context7"] }),
    ).toEqual({ connected: true, statusLabel: "Added" });
  });
});

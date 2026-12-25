export type CapabilityCardId =
  | "tavily_search"
  | "searxng_search"
  | "exa_mcp"
  | "browser_connector"
  | "context7_mcp"
  | "github_mcp";

export type CapabilityIconKind =
  | "search"
  | "server"
  | "sparkle"
  | "globe"
  | "plug";

export interface CapabilityCardSpec {
  id: CapabilityCardId;
  title: string;
  description: string;
  icon: CapabilityIconKind;
  actionLabel: string;
  connectedLabel: "Added" | "Connected";
}

export interface CapabilityStatusContext {
  webSearchProvider?: string | null;
  searxngUrl?: string | null;
  configuredKeys?: Partial<Record<"TAVILY_API_KEY" | "EXA_API_KEY" | "PERPLEXITY_API_KEY" | "BRAVE_API_KEY", boolean>>;
  enabledMcpServerNames?: string[];
}

export const CAPABILITY_CARD_CATALOG: Record<CapabilityCardId, CapabilityCardSpec> = {
  tavily_search: {
    id: "tavily_search",
    title: "Tavily Search",
    description: "1,000 free/mo, no card",
    icon: "search",
    actionLabel: "Configure",
    connectedLabel: "Added",
  },
  searxng_search: {
    id: "searxng_search",
    title: "SearXNG (Local)",
    description: "Self-hosted metasearch URL",
    icon: "server",
    actionLabel: "Configure",
    connectedLabel: "Connected",
  },
  exa_mcp: {
    id: "exa_mcp",
    title: "Exa MCP (Zero-Key)",
    description: "Keyless semantic web search",
    icon: "sparkle",
    actionLabel: "Enable",
    connectedLabel: "Added",
  },
  browser_connector: {
    id: "browser_connector",
    title: "Browser Connector",
    description: "Opt-in Chrome for SPA pages",
    icon: "globe",
    actionLabel: "Setup",
    connectedLabel: "Connected",
  },
  context7_mcp: {
    id: "context7_mcp",
    title: "Context7 Docs MCP",
    description: "Up-to-date library docs",
    icon: "plug",
    actionLabel: "Setup",
    connectedLabel: "Added",
  },
  github_mcp: {
    id: "github_mcp",
    title: "GitHub MCP",
    description: "Search repos, issues, and PRs",
    icon: "plug",
    actionLabel: "Setup",
    connectedLabel: "Added",
  },
};

export function isKnownCapabilityId(value: string): value is CapabilityCardId {
  return Object.prototype.hasOwnProperty.call(CAPABILITY_CARD_CATALOG, value);
}

export function resolveCapabilityStatus(
  id: CapabilityCardId,
  context: CapabilityStatusContext,
): { connected: boolean; statusLabel: "Added" | "Connected" | null } {
  const mcpNames = new Set(
    (context.enabledMcpServerNames ?? []).map((name) => name.trim().toLowerCase()),
  );
  const spec = CAPABILITY_CARD_CATALOG[id];
  let connected = false;

  if (id === "tavily_search") {
    connected = Boolean(context.configuredKeys?.TAVILY_API_KEY);
  } else if (id === "searxng_search") {
    connected = Boolean(context.searxngUrl?.trim());
  } else if (id === "exa_mcp") {
    connected = context.webSearchProvider === "exa_mcp";
  } else if (id === "browser_connector") {
    connected = mcpNames.has("chrome-devtools") || mcpNames.has("playwright");
  } else if (id === "context7_mcp") {
    connected = mcpNames.has("context7");
  } else if (id === "github_mcp") {
    connected = mcpNames.has("github") || mcpNames.has("gh-fast");
  }

  return {
    connected,
    statusLabel: connected ? spec.connectedLabel : null,
  };
}

export function extractValidCapabilityIds(rawValues: unknown): CapabilityCardId[] {
  if (!Array.isArray(rawValues)) {
    return [];
  }
  const unique = new Set<CapabilityCardId>();
  for (const value of rawValues) {
    if (typeof value === "string" && isKnownCapabilityId(value)) {
      unique.add(value);
    }
  }
  return Array.from(unique);
}

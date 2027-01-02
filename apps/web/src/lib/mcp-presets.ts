export type McpPresetSetupKind = "instant" | "folder" | "token" | "url_arg";

export interface McpConnectorPreset {
  id: string;
  name: string;
  label: string;
  description: string;
  category: "docs" | "notes" | "git" | "workspace" | "browser" | "database";
  transport: "http" | "stdio";
  setupKind: McpPresetSetupKind;
  defaultUrl?: string;
  defaultArgs?: string[];
  inputLabel?: string;
  inputPlaceholder?: string;
  inputHint?: string;
  tokenTarget?: "bearer" | { envKey: string };
}

export function resolveNpxCommand(isWindows?: boolean): string {
  if (typeof isWindows === "boolean") {
    return isWindows ? "npx.cmd" : "npx";
  }
  if (typeof window !== "undefined") {
    if (window.battenDesktop?.platform === "win32") {
      return "npx.cmd";
    }
    if (typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent)) {
      return "npx.cmd";
    }
  }
  return "npx";
}

export const MCP_CONNECTOR_PRESETS: ReadonlyArray<McpConnectorPreset> = [
  {
    id: "obsidian",
    name: "obsidian",
    label: "Obsidian Vault",
    description: "Read, search, and edit notes in your local Obsidian vault.",
    category: "notes",
    transport: "stdio",
    setupKind: "folder",
    defaultArgs: ["-y", "@modelcontextprotocol/server-filesystem"],
    inputLabel: "Vault folder",
    inputPlaceholder: "~/Documents/notes",
    inputHint: "Pick your Obsidian vault folder. No API key needed.",
  },
  {
    id: "context7",
    name: "context7",
    label: "Context7 Docs",
    description: "Live, version-accurate docs for popular libraries and frameworks.",
    category: "docs",
    transport: "http",
    setupKind: "instant",
    defaultUrl: "https://mcp.context7.com/mcp",
  },
  {
    id: "github",
    name: "github",
    label: "GitHub",
    description: "Inspect issues, pull requests, and repositories over remote MCP.",
    category: "git",
    transport: "http",
    setupKind: "token",
    defaultUrl: "https://api.githubcopilot.com/mcp/",
    tokenTarget: "bearer",
    inputLabel: "GitHub personal access token",
    inputPlaceholder: "ghp_... or github_pat_...",
    inputHint: "Paste a GitHub PAT (stored in ~/.batten/mcp.json as a Bearer header).",
  },
  {
    id: "notion",
    name: "notion",
    label: "Notion",
    description: "Search and update Notion pages and databases.",
    category: "docs",
    transport: "http",
    setupKind: "token",
    defaultUrl: "https://mcp.notion.com/mcp",
    tokenTarget: "bearer",
    inputLabel: "Notion integration token",
    inputPlaceholder: "ntn_... or secret_...",
    inputHint: "Paste your Notion internal integration token.",
  },
  {
    id: "linear",
    name: "linear",
    label: "Linear",
    description: "Read and manage Linear issues, projects, and cycles.",
    category: "workspace",
    transport: "http",
    setupKind: "token",
    defaultUrl: "https://mcp.linear.app/mcp",
    tokenTarget: "bearer",
    inputLabel: "Linear API key",
    inputPlaceholder: "lin_api_...",
    inputHint: "Paste a personal API key from Linear Settings > API.",
  },
  {
    id: "playwright",
    name: "playwright",
    label: "Playwright Browser",
    description: "Drive a real browser to inspect pages and verify UI flows.",
    category: "browser",
    transport: "stdio",
    setupKind: "instant",
    defaultArgs: ["-y", "@playwright/mcp@latest"],
  },
  {
    id: "postgres",
    name: "postgres",
    label: "PostgreSQL",
    description: "Inspect schemas and run read-only SQL queries.",
    category: "database",
    transport: "stdio",
    setupKind: "url_arg",
    defaultArgs: ["-y", "@modelcontextprotocol/server-postgres"],
    inputLabel: "PostgreSQL connection URL",
    inputPlaceholder: "postgresql://user:pass@localhost:5432/mydb",
    inputHint: "Passed directly to @modelcontextprotocol/server-postgres.",
  },
  {
    id: "filesystem",
    name: "filesystem",
    label: "Local Folder",
    description: "Give tools scoped access to an extra folder outside the workspace.",
    category: "workspace",
    transport: "stdio",
    setupKind: "folder",
    defaultArgs: ["-y", "@modelcontextprotocol/server-filesystem"],
    inputLabel: "Folder path",
    inputPlaceholder: "~/Documents/docs",
    inputHint: "Choose any local directory to expose via MCP.",
  },
];

export interface BuiltPresetPayload {
  name: string;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  enabled: boolean;
}

export function buildPresetUpsertPayload(
  preset: McpConnectorPreset,
  options: {
    name?: string;
    value?: string;
    isWindows?: boolean;
    enabled?: boolean;
  } = {},
): BuiltPresetPayload {
  const cleanName = (options.name ?? preset.name).trim() || preset.name;
  const cleanValue = (options.value ?? "").trim();
  const enabled = options.enabled ?? true;

  if (preset.transport === "http") {
    const headers: Record<string, string> = {};
    if (cleanValue && preset.tokenTarget === "bearer") {
      headers["Authorization"] = /^bearer\s+/i.test(cleanValue)
        ? cleanValue
        : `Bearer ${cleanValue}`;
    }
    return {
      name: cleanName,
      url: preset.defaultUrl ?? "",
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      enabled,
    };
  }

  const command = resolveNpxCommand(options.isWindows);
  const args = [...(preset.defaultArgs ?? [])];
  if ((preset.setupKind === "folder" || preset.setupKind === "url_arg") && cleanValue) {
    args.push(cleanValue);
  }
  const env: Record<string, string> = {};
  if (
    cleanValue &&
    preset.tokenTarget &&
    typeof preset.tokenTarget === "object" &&
    preset.tokenTarget.envKey
  ) {
    env[preset.tokenTarget.envKey] = cleanValue;
  }

  return {
    name: cleanName,
    command,
    ...(args.length > 0 ? { args } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    enabled,
  };
}

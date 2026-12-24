export type McpServerCategory =
  | "browser"
  | "git"
  | "workspace"
  | "social"
  | "terminal"
  | "media"
  | "cube"
  | "plug";

export type McpClientBrand =
  | "batten"
  | "antigravity"
  | "openai"
  | "claude"
  | "cursor"
  | "generic";

function truncateTail(value: string, maxLength = 42): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength - 3)}...`;
}

function compactFilePath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length <= 2) {
    return normalized;
  }
  return `${segments[segments.length - 2]}/${segments[segments.length - 1]}`;
}

export function formatCompactMcpCommand(
  preview: string | null,
  options?: { command?: string | null; args?: string[]; url?: string | null },
): string {
  const url = options?.url ?? (preview && /^https?:\/\//i.test(preview.trim()) ? preview.trim() : null);
  if (url) {
    return truncateTail(url.replace(/^https?:\/\//i, "").replace(/\/+$/, ""), 42);
  }

  const command = options?.command?.trim();
  const args = options?.args ?? [];
  const tokens =
    command && command.length > 0
      ? [command, ...args]
      : (preview ?? "").trim().split(/\s+/).filter(Boolean);

  if (tokens.length === 0) {
    return "";
  }

  const rawExecutable = tokens[0]!;
  const executableName = rawExecutable.replace(/\\/g, "/").split("/").pop() ?? rawExecutable;
  const lowerExec = executableName.toLowerCase();

  if (lowerExec === "npx" || lowerExec === "npx.cmd") {
    const rest = tokens.slice(1).filter((token) => token !== "-y" && token !== "--yes");
    return truncateTail(`npx ${rest[0] ?? ""}`.trim(), 42);
  }

  if (
    lowerExec === "node" ||
    lowerExec === "node.exe" ||
    lowerExec === "bun" ||
    lowerExec === "bun.exe" ||
    lowerExec === "python" ||
    lowerExec === "python.exe" ||
    lowerExec === "uv" ||
    lowerExec === "uv.exe"
  ) {
    const scriptToken = tokens.slice(1).find((token) => !token.startsWith("-") && token !== "run");
    const label = lowerExec.replace(/\.exe$/i, "");
    if (!scriptToken) {
      return label;
    }
    return truncateTail(`${label} ${compactFilePath(scriptToken)}`, 42);
  }

  if (rawExecutable.includes("\\") || rawExecutable.includes("/")) {
    return truncateTail(compactFilePath(rawExecutable), 42);
  }

  return truncateTail(tokens.slice(0, 2).join(" "), 42);
}

export function resolveMcpServerCategory(serverName: string): McpServerCategory {
  const lowered = serverName.toLowerCase();
  if (lowered.includes("chrome") || lowered.includes("browser") || lowered.includes("playwright") || lowered.includes("tab")) {
    return "browser";
  }
  if (lowered.includes("gh-") || lowered.includes("github") || lowered.includes("git")) {
    return "git";
  }
  if (lowered.includes("workspace") || lowered.includes("fs") || lowered.includes("file") || lowered.includes("folder")) {
    return "workspace";
  }
  if (lowered.includes("thread") || lowered.includes("x-bridge") || lowered.includes("social") || lowered.includes("twitter")) {
    return "social";
  }
  if (lowered.includes("repl") || lowered.includes("node") || lowered.includes("shell") || lowered.includes("bash") || lowered.includes("term")) {
    return "terminal";
  }
  if (lowered.includes("chatcut") || lowered.includes("video") || lowered.includes("audio") || lowered.includes("media") || lowered.includes("image")) {
    return "media";
  }
  if (lowered.includes("crucible") || lowered.includes("blender") || lowered.includes("3d") || lowered.includes("scene")) {
    return "cube";
  }
  return "plug";
}

export function resolveMcpClientBrand(sourceLabel: string): McpClientBrand {
  const lowered = sourceLabel.toLowerCase();
  if (lowered.includes("batten")) {
    return "batten";
  }
  if (lowered.includes("antigravity") || lowered.includes("agy")) {
    return "antigravity";
  }
  if (lowered.includes("codex") || lowered.includes("openai")) {
    return "openai";
  }
  if (lowered.includes("claude") || lowered.includes("anthropic")) {
    return "claude";
  }
  if (lowered.includes("cursor")) {
    return "cursor";
  }
  return "generic";
}

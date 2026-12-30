import type { SettingsTab } from "../../lib/types";

export const SEARCH_KIND_LABELS: Record<string, string> = {
  assistant_message: "Reply",
  user_message: "Message",
  handoff_checkpoint: "Handoff",
  file_diff: "Diff",
  tool_call: "Tool",
  tool_result: "Result",
  approval: "Approval",
  system_note: "Note",
};

export const SETTINGS_SEARCH_ITEMS: Array<{
  id: string;
  tab: SettingsTab;
  scrollTarget?: string;
  label: string;
  keywords: string;
}> = [
  { id: "providers", tab: "providers", label: "Providers", keywords: "provider model api key antigravity codex claude ollama openai local" },
  { id: "usage", tab: "usage", label: "Usage", keywords: "usage tokens billing quota limits turns activity latency share" },
  { id: "mcp", tab: "mcp", label: "MCP & Tools", keywords: "mcp tools sync drift config servers loupe" },
  { id: "permissions", tab: "permissions", label: "Permissions", keywords: "permissions approval rules always allow guard safety" },
  { id: "environments", tab: "environments", label: "Environments", keywords: "environments shell python tools env vars" },
  { id: "project", tab: "project", label: "Project & Budget", keywords: "project budget agents.md instructions context" },
  { id: "general", tab: "general", label: "General", keywords: "general permissions approval mode full access checks verify workspace folder default effort" },
  { id: "remote-access", tab: "general", scrollTarget: "settings-remote-access", label: "Remote access / Connections", keywords: "remote access connections pairing qr lan tailscale mobile" },
  { id: "automation", tab: "general", scrollTarget: "settings-automation", label: "Checks & Verification", keywords: "checks verification verify.toml auto-run automation" },
  { id: "appearance", tab: "appearance", label: "Appearance", keywords: "appearance theme light dark system" },
  { id: "notifications", tab: "notifications", label: "Notifications", keywords: "notifications alerts desktop browser sound" },
  { id: "shortcuts", tab: "shortcuts", label: "Keyboard shortcuts", keywords: "keyboard shortcuts hotkeys keybindings rebind" },
  { id: "storage", tab: "storage", label: "Data & Storage", keywords: "storage archived threads export compact sqlite daemon health guard latency" },
];

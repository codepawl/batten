import { DEFAULT_KEYBINDINGS, type ShortcutActionId } from "@batten/protocol";
import { isMacPlatform } from "./platform";

export type ShortcutCategory = "chat" | "navigation" | "tools";

export interface ShortcutDefinition {
  id: ShortcutActionId;
  label: string;
  description: string;
  category: ShortcutCategory;
  defaultCombo: string;
}

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  {
    id: "newThread",
    label: "New thread",
    description: "Start a fresh thread in your workspace",
    category: "chat",
    defaultCombo: DEFAULT_KEYBINDINGS.newThread,
  },
  {
    id: "forkThread",
    label: "Fork thread",
    description: "Branch the current conversation from its latest turn",
    category: "chat",
    defaultCombo: DEFAULT_KEYBINDINGS.forkThread,
  },
  {
    id: "commandPalette",
    label: "Command palette",
    description: "Jump to any thread, project, or setting",
    category: "navigation",
    defaultCombo: DEFAULT_KEYBINDINGS.commandPalette,
  },
  {
    id: "openSettings",
    label: "Open Settings",
    description: "Open application settings",
    category: "navigation",
    defaultCombo: DEFAULT_KEYBINDINGS.openSettings,
  },
  {
    id: "toggleSidebar",
    label: "Toggle sidebar",
    description: "Show or hide the left sidebar",
    category: "navigation",
    defaultCombo: DEFAULT_KEYBINDINGS.toggleSidebar,
  },
  {
    id: "zoomIn",
    label: "Zoom in",
    description: "Increase interface zoom level",
    category: "navigation",
    defaultCombo: DEFAULT_KEYBINDINGS.zoomIn,
  },
  {
    id: "zoomOut",
    label: "Zoom out",
    description: "Decrease interface zoom level",
    category: "navigation",
    defaultCombo: DEFAULT_KEYBINDINGS.zoomOut,
  },
  {
    id: "zoomReset",
    label: "Reset zoom",
    description: "Reset interface zoom back to 100%",
    category: "navigation",
    defaultCombo: DEFAULT_KEYBINDINGS.zoomReset,
  },
  {
    id: "toggleInspector",
    label: "Toggle inspector",
    description: "Show or hide diffs, checks, and traces",
    category: "tools",
    defaultCombo: DEFAULT_KEYBINDINGS.toggleInspector,
  },
  {
    id: "toggleTerminal",
    label: "Toggle terminal",
    description: "Open or close the integrated terminal",
    category: "tools",
    defaultCombo: DEFAULT_KEYBINDINGS.toggleTerminal,
  },
];

const CODE_TO_KEY: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  NumpadAdd: "=",
  NumpadSubtract: "-",
  Numpad0: "0",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Backslash: "\\",
  Space: "Space",
};

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta"]);
const FUNCTION_KEY_PATTERN = /^F([1-9]|1[0-2])$/i;

function normalizeKeyToken(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed === " ") {
    return "Space";
  }
  if (trimmed.length === 1) {
    return trimmed.toUpperCase();
  }
  if (FUNCTION_KEY_PATTERN.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function keyTokenFromEvent(event: Pick<KeyboardEvent, "key" | "code">): string {
  if (event.code && event.code.startsWith("Key") && event.code.length === 4) {
    return event.code.slice(3).toUpperCase();
  }
  if (event.code && event.code.startsWith("Digit") && event.code.length === 6) {
    return event.code.slice(5);
  }
  if (event.code && CODE_TO_KEY[event.code]) {
    return CODE_TO_KEY[event.code] as string;
  }
  if (event.code && FUNCTION_KEY_PATTERN.test(event.code)) {
    return event.code.toUpperCase();
  }
  return normalizeKeyToken(event.key);
}

interface ParsedCombo {
  mod: boolean;
  control: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

function parseShortcutCombo(combo: string): ParsedCombo {
  const parts = combo.split("+").map((segment) => segment.trim()).filter(Boolean);
  let mod = false;
  let control = false;
  let alt = false;
  let shift = false;
  let key = "";
  for (const part of parts) {
    const lowered = part.toLowerCase();
    if (lowered === "mod" || lowered === "cmd" || lowered === "meta" || lowered === "command") {
      mod = true;
    } else if (lowered === "ctrl" || lowered === "control") {
      control = true;
    } else if (lowered === "alt" || lowered === "option") {
      alt = true;
    } else if (lowered === "shift") {
      shift = true;
    } else {
      key = normalizeKeyToken(part);
    }
  }
  return { mod, control, alt, shift, key };
}

export function normalizeShortcutCombo(raw: string): string {
  const parsed = parseShortcutCombo(raw);
  const tokens: string[] = [];
  if (parsed.mod) {
    tokens.push("Mod");
  }
  if (parsed.control) {
    tokens.push("Ctrl");
  }
  if (parsed.alt) {
    tokens.push("Alt");
  }
  if (parsed.shift) {
    tokens.push("Shift");
  }
  if (parsed.key) {
    tokens.push(parsed.key);
  }
  return tokens.join("+");
}

export function resolveShortcut(
  actionId: ShortcutActionId,
  overrides?: Record<string, string>,
): string {
  const custom = overrides?.[actionId];
  if (custom && custom.trim().length > 0) {
    return normalizeShortcutCombo(custom);
  }
  return normalizeShortcutCombo(DEFAULT_KEYBINDINGS[actionId]);
}

export function formatBindingForDisplay(combo: string, mac = isMacPlatform()): string {
  const parsed = parseShortcutCombo(combo);
  if (mac) {
    const tokens: string[] = [];
    if (parsed.control) {
      tokens.push("⌃");
    }
    if (parsed.alt) {
      tokens.push("⌥");
    }
    if (parsed.shift) {
      tokens.push("⇧");
    }
    if (parsed.mod) {
      tokens.push("⌘");
    }
    tokens.push(parsed.key);
    return tokens.join("");
  }
  const tokens: string[] = [];
  if (parsed.mod || parsed.control) {
    tokens.push("Ctrl");
  }
  if (parsed.alt) {
    tokens.push("Alt");
  }
  if (parsed.shift) {
    tokens.push("Shift");
  }
  tokens.push(parsed.key);
  return tokens.join("+");
}

export function matchesKeyboardEvent(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  combo: string,
  mac = isMacPlatform(),
): boolean {
  const parsed = parseShortcutCombo(combo);
  if (!parsed.key) {
    return false;
  }
  const expectedCtrl = mac ? parsed.control : parsed.mod || parsed.control;
  const expectedMeta = mac ? parsed.mod : false;
  if (event.ctrlKey !== expectedCtrl) {
    return false;
  }
  if (event.metaKey !== expectedMeta) {
    return false;
  }
  if (event.altKey !== parsed.alt) {
    return false;
  }
  const allowShiftPlus =
    parsed.key === "=" && !parsed.shift && event.shiftKey && event.key === "+";
  if (event.shiftKey !== parsed.shift && !allowShiftPlus) {
    return false;
  }
  return keyTokenFromEvent(event) === parsed.key;
}

export type CaptureShortcutResult =
  | { kind: "ignore" }
  | { kind: "cancel" }
  | { kind: "invalid"; reason: string }
  | { kind: "captured"; combo: string };

export function captureKeyboardEvent(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  mac = isMacPlatform(),
): CaptureShortcutResult {
  if (MODIFIER_KEYS.has(event.key)) {
    return { kind: "ignore" };
  }
  if (
    event.key === "Escape" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey
  ) {
    return { kind: "cancel" };
  }
  const keyToken = keyTokenFromEvent(event);
  const hasPrimaryModifier = mac
    ? event.metaKey || event.ctrlKey || event.altKey
    : event.ctrlKey || event.altKey;
  if (!hasPrimaryModifier && !FUNCTION_KEY_PATTERN.test(keyToken)) {
    return {
      kind: "invalid",
      reason: mac ? "Include ⌘/Ctrl/Option or use F1-F12" : "Include Ctrl/Alt or use F1-F12",
    };
  }
  const tokens: string[] = [];
  if (mac ? event.metaKey : event.ctrlKey) {
    tokens.push("Mod");
  }
  if (mac && event.ctrlKey) {
    tokens.push("Ctrl");
  }
  if (event.altKey) {
    tokens.push("Alt");
  }
  if (event.shiftKey) {
    tokens.push("Shift");
  }
  tokens.push(keyToken);
  return { kind: "captured", combo: tokens.join("+") };
}

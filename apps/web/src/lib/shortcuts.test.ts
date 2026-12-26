import { DEFAULT_KEYBINDINGS } from "@batten/protocol";
import { describe, expect, test } from "bun:test";
import {
  captureKeyboardEvent,
  formatBindingForDisplay,
  matchesKeyboardEvent,
  normalizeShortcutCombo,
  resolveShortcut,
  SHORTCUT_DEFINITIONS,
} from "./shortcuts";

describe("shortcuts helpers", () => {
  test("formats combos for Windows/Linux and macOS", () => {
    expect(formatBindingForDisplay("Mod+K", false)).toBe("Ctrl+K");
    expect(formatBindingForDisplay("Mod+K", true)).toBe("⌘K");
    expect(formatBindingForDisplay("Mod+Shift+F", false)).toBe("Ctrl+Shift+F");
    expect(formatBindingForDisplay("Mod+Shift+F", true)).toBe("⇧⌘F");
    expect(formatBindingForDisplay("Alt+T", false)).toBe("Alt+T");
  });

  test("normalizes and resolves overrides", () => {
    expect(normalizeShortcutCombo("shift+mod+p")).toBe("Mod+Shift+P");
    expect(resolveShortcut("commandPalette", {})).toBe("Mod+K");
    expect(resolveShortcut("commandPalette", { commandPalette: "mod+shift+p" })).toBe(
      "Mod+Shift+P",
    );
    expect(resolveShortcut("newThread", {})).toBe(
      normalizeShortcutCombo(DEFAULT_KEYBINDINGS.newThread),
    );
    expect(resolveShortcut("newThread", { newThread: "alt+shift+n" })).toBe(
      "Alt+Shift+N",
    );
    const newThreadDef = SHORTCUT_DEFINITIONS.find((entry) => entry.id === "newThread");
    expect(newThreadDef?.defaultCombo).toBe(DEFAULT_KEYBINDINGS.newThread);
  });

  test("captures valid shortcuts, ignores bare modifiers, cancels on Escape", () => {
    expect(
      captureKeyboardEvent(
        { key: "Control", code: "ControlLeft", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        false,
      ),
    ).toEqual({ kind: "ignore" });

    expect(
      captureKeyboardEvent(
        { key: "Escape", code: "Escape", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
        false,
      ),
    ).toEqual({ kind: "cancel" });

    const bare = captureKeyboardEvent(
      { key: "k", code: "KeyK", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
      false,
    );
    expect(bare.kind).toBe("invalid");

    expect(
      captureKeyboardEvent(
        { key: "P", code: "KeyP", ctrlKey: true, metaKey: false, altKey: false, shiftKey: true },
        false,
      ),
    ).toEqual({ kind: "captured", combo: "Mod+Shift+P" });

    expect(
      captureKeyboardEvent(
        { key: "F2", code: "F2", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
        false,
      ),
    ).toEqual({ kind: "captured", combo: "F2" });
  });

  test("matches keyboard events using key and code fallback and rejects extra modifiers", () => {
    expect(
      matchesKeyboardEvent(
        { key: "P", code: "KeyP", ctrlKey: true, metaKey: false, altKey: false, shiftKey: true },
        "Mod+Shift+P",
        false,
      ),
    ).toBe(true);

    expect(
      matchesKeyboardEvent(
        { key: ",", code: "Comma", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        "Mod+,",
        false,
      ),
    ).toBe(true);

    expect(
      matchesKeyboardEvent(
        { key: "`", code: "Backquote", ctrlKey: false, metaKey: true, altKey: false, shiftKey: false },
        "Mod+`",
        true,
      ),
    ).toBe(true);

    expect(
      matchesKeyboardEvent(
        { key: "k", code: "KeyK", ctrlKey: true, metaKey: false, altKey: true, shiftKey: false },
        "Mod+K",
        false,
      ),
    ).toBe(false);
  });

  test("matches zoom shortcuts across =, Shift+Plus, -, 0, and numpad keys", () => {
    expect(
      matchesKeyboardEvent(
        { key: "=", code: "Equal", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        "Mod+=",
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyboardEvent(
        { key: "+", code: "Equal", ctrlKey: true, metaKey: false, altKey: false, shiftKey: true },
        "Mod+=",
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyboardEvent(
        { key: "+", code: "NumpadAdd", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        "Mod+=",
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyboardEvent(
        { key: "-", code: "Minus", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        "Mod+-",
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyboardEvent(
        { key: "-", code: "NumpadSubtract", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        "Mod+-",
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyboardEvent(
        { key: "0", code: "Digit0", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        "Mod+0",
        false,
      ),
    ).toBe(true);
    expect(
      matchesKeyboardEvent(
        { key: "0", code: "Numpad0", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        "Mod+0",
        false,
      ),
    ).toBe(true);
  });
});

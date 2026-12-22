export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

export function formatShortcut(keyCombo: string): string {
  const mac = isMacPlatform();
  const normalized = keyCombo.trim();
  if (normalized.startsWith("Shift+")) {
    const key = normalized.slice("Shift+".length);
    return mac ? `⌘⇧${key}` : `Ctrl+Shift+${key}`;
  }
  return mac ? `⌘${normalized}` : `Ctrl+${normalized}`;
}

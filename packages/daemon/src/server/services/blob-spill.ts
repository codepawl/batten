import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DATA_IMAGE_BASE64_RE = /data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]{4096,})/gi;

function imageExtensionFromMimeSubtype(subtype: string): string {
  const normalized = subtype.toLowerCase();
  if (normalized === "jpeg" || normalized === "jpg") {
    return "jpg";
  }
  if (normalized === "svg+xml") {
    return "svg";
  }
  if (/^[a-z0-9]{2,5}$/.test(normalized)) {
    return normalized;
  }
  return "bin";
}

export function spillEmbeddedImageBlobs(
  text: string,
  blobDirectory?: string,
): { text: string; spilledCount: number; spilledBytes: number } {
  if (!blobDirectory || !text || !text.includes("data:image/")) {
    return { text, spilledCount: 0, spilledBytes: 0 };
  }
  let spilledCount = 0;
  let spilledBytes = 0;
  const replaced = text.replace(
    DATA_IMAGE_BASE64_RE,
    (fullMatch, rawSubtype: string, rawBase64: string) => {
      const compactBase64 = rawBase64.replace(/\s+/g, "");
      if (compactBase64.length < 4096) {
        return fullMatch;
      }
      try {
        const buffer = Buffer.from(compactBase64, "base64");
        if (buffer.byteLength === 0) {
          return fullMatch;
        }
        const hash = createHash("sha256").update(buffer).digest("hex").slice(0, 16);
        const ext = imageExtensionFromMimeSubtype(rawSubtype);
        mkdirSync(blobDirectory, { recursive: true });
        const targetPath = join(blobDirectory, `${hash}.${ext}`);
        if (!existsSync(targetPath)) {
          writeFileSync(targetPath, buffer);
        }
        spilledCount += 1;
        spilledBytes += buffer.byteLength;
        return `[spilled image blob: ${targetPath} (${buffer.byteLength} bytes)]`;
      } catch {
        return fullMatch;
      }
    },
  );
  return { text: replaced, spilledCount, spilledBytes };
}

export function sanitizeToolArgsForStorage(
  args: Record<string, unknown>,
  blobDirectory?: string,
  maxStringChars = 16_000,
): Record<string, unknown> {
  if (!args || typeof args !== "object") {
    return {};
  }
  const sanitizeValue = (value: unknown, depth: number): unknown => {
    if (depth > 6) {
      return "[nested]";
    }
    if (typeof value === "string") {
      const spilled = spillEmbeddedImageBlobs(value, blobDirectory).text;
      if (spilled.length > maxStringChars) {
        return `${spilled.slice(0, maxStringChars)}\n... [truncated ${spilled.length - maxStringChars} chars]`;
      }
      return spilled;
    }
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeValue(item, depth + 1));
    }
    if (value && typeof value === "object") {
      const next: Record<string, unknown> = {};
      for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        next[key] = sanitizeValue(nested, depth + 1);
      }
      return next;
    }
    return value;
  };
  return sanitizeValue(args, 0) as Record<string, unknown>;
}

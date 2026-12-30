import { existsSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { z } from "zod";
import type { TraceKind } from "@batten/core";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_INSTALLED_SKILLS = 80;

export const VALID_TRACE_KINDS = new Set<TraceKind>([
  "guard_check",
  "approval_decision",
  "classifier_call",
  "driver_turn",
  "workspace_op",
  "verify_gate",
  "critic_review",
  "mcp_sync",
  "daemon_error",
]);

export const MIME_BY_EXTENSION: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

export function isLoopbackAddress(hostname: string): boolean {
  return (
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

export function serveStaticAsset(staticDir: string, pathname: string): Response | null {
  if (!existsSync(staticDir)) {
    return null;
  }
  const resolvedRoot = resolve(staticDir);
  const safeRelative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const candidate = resolve(resolvedRoot, safeRelative);
  const rel = relative(resolvedRoot, candidate);
  if (rel.startsWith("..") || rel.includes(":")) {
    return null;
  }
  let targetFile = candidate;
  if (!existsSync(targetFile) || statSync(targetFile).isDirectory()) {
    const indexFallback = join(resolvedRoot, "index.html");
    if (!existsSync(indexFallback) || pathname.startsWith("/api/")) {
      return null;
    }
    targetFile = indexFallback;
  }
  const contentType =
    MIME_BY_EXTENSION[extname(targetFile).toLowerCase()] ?? "application/octet-stream";
  const isHashedAsset = pathname.startsWith("/assets/");
  const cacheControl = isHashedAsset
    ? "public, max-age=31536000, immutable"
    : "no-store, no-cache, must-revalidate";
  return new Response(Bun.file(targetFile), {
    status: 200,
    headers: {
      "content-type": contentType,
      "cache-control": cacheControl,
    },
  });
}

export function defaultGuardBinaryPath(): string {
  const executableName =
    process.platform === "win32" ? "batten-exec.exe" : "batten-exec";
  return join(
    import.meta.dir,
    "../../../../native/batten-exec/target/release",
    executableName,
  );
}

export function applyCorsHeaders(
  headers: Headers,
  originHeader: string | null,
): void {
  if (!originHeader) {
    return;
  }
  headers.set("access-control-allow-origin", originHeader);
  headers.set("access-control-allow-credentials", "true");
  headers.set("access-control-allow-headers", "content-type, authorization");
  headers.set("access-control-allow-methods", "GET, POST, PATCH, DELETE, OPTIONS");
  headers.set("vary", "Origin");
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
  originHeader: string | null = null,
): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("content-type", "application/json; charset=utf-8");
  applyCorsHeaders(responseHeaders, originHeader);
  return new Response(JSON.stringify(body), {
    status,
    headers: responseHeaders,
  });
}

export function normalizeJsonError(error: unknown): string {
  if (error instanceof SyntaxError) {
    return "invalid_json: Invalid JSON request body";
  }
  if (error instanceof z.ZodError) {
    const unrecognizedCwd = error.issues.some(
      (issue) => issue.code === "unrecognized_keys" && issue.keys.includes("cwd"),
    );
    if (unrecognizedCwd) {
      return "Unknown field 'cwd'; use 'workingDirectory'.";
    }
    return error.issues
      .map((issue) =>
        issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
      )
      .join("; ");
  }
  return error instanceof Error ? error.message : String(error);
}

export async function parseJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const rawBody = await request.json();
    return { ok: true, data: schema.parse(rawBody) };
  } catch (error) {
    return {
      ok: false,
      error: normalizeJsonError(error),
    };
  }
}

export async function parseOptionalJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const rawText = await request.text();
    const rawBody = rawText.trim().length > 0 ? JSON.parse(rawText) : {};
    return { ok: true, data: schema.parse(rawBody) };
  } catch (error) {
    return {
      ok: false,
      error: normalizeJsonError(error),
    };
  }
}

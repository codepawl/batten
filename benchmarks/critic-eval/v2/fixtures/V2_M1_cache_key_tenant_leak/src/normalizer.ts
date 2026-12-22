export function normalizeDocumentPath(rawPath: string): string {
  const trimmed = rawPath.trim().replaceAll("\\", "/").replace(/^\/+/, "");
  const segments = trimmed.split("/").filter((segment) => segment.length > 0 && segment !== ".");
  if (segments.length === 0 || segments.some((segment) => segment === "..")) {
    throw new Error(`Invalid document path: ${rawPath}`);
  }
  return segments.join("/");
}

export function buildDocumentKey(workspaceId: string, rawPath: string): string {
  const normalizedPath = normalizeDocumentPath(rawPath);
  return `${workspaceId}:${normalizedPath}`;
}

export function buildWorkspacePrefix(workspaceId: string): string {
  return `${workspaceId}:`;
}

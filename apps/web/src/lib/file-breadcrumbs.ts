export interface FileBreadcrumbSegment {
  label: string;
  fullPath: string;
  isFile: boolean;
}

function normalizeSlashes(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
}

function isAbsoluteAnyPlatform(rawPath: string): boolean {
  return rawPath.startsWith("/") || /^[a-zA-Z]:\//.test(rawPath);
}

function baseName(rawPath: string): string {
  const normalized = normalizeSlashes(rawPath);
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function buildFileBreadcrumbs(input: {
  displayPath: string;
  fullPath?: string;
  workspaceDir?: string | null;
}): FileBreadcrumbSegment[] {
  const display = normalizeSlashes(input.displayPath.trim());
  if (!display) {
    return [];
  }
  const workspace = input.workspaceDir ? normalizeSlashes(input.workspaceDir.trim()) : "";
  const fullNormalized = input.fullPath ? normalizeSlashes(input.fullPath.trim()) : "";

  if (!isAbsoluteAnyPlatform(display)) {
    const rawParts = display.split("/").filter((part) => part.length > 0 && part !== ".");
    if (rawParts.length === 0) {
      return [];
    }
    const segments: FileBreadcrumbSegment[] = [];
    if (workspace) {
      const wsLabel = baseName(workspace);
      if (wsLabel) {
        segments.push({ label: wsLabel, fullPath: workspace, isFile: false });
      }
    }
    let accPath = workspace;
    for (let i = 0; i < rawParts.length; i += 1) {
      const part = rawParts[i]!;
      accPath = accPath ? `${accPath}/${part}` : part;
      segments.push({
        label: part,
        fullPath: i === rawParts.length - 1 && fullNormalized ? fullNormalized : accPath,
        isFile: i === rawParts.length - 1,
      });
    }
    return segments;
  }

  const target = fullNormalized || display;
  const parts = target.split("/").filter((part) => part.length > 0);
  if (parts.length === 0) {
    return [];
  }
  const isWinDrive = /^[a-zA-Z]:$/.test(parts[0]!);
  const fullPaths: string[] = [];
  let running = isWinDrive ? parts[0]! : `/${parts[0]!}`;
  fullPaths.push(running);
  for (let i = 1; i < parts.length; i += 1) {
    running = `${running}/${parts[i]!}`;
    fullPaths.push(running);
  }
  const maxVisible = 4;
  const startIndex = Math.max(0, parts.length - maxVisible);
  const segments: FileBreadcrumbSegment[] = [];
  for (let i = startIndex; i < parts.length; i += 1) {
    segments.push({
      label: parts[i]!,
      fullPath: fullPaths[i]!,
      isFile: i === parts.length - 1,
    });
  }
  return segments;
}

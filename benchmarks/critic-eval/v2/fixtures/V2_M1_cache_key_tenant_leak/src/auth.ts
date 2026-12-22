const WORKSPACE_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,63}$/;

export function isValidWorkspaceId(workspaceId: string): boolean {
  return WORKSPACE_ID_PATTERN.test(workspaceId);
}

export function assertValidWorkspaceId(workspaceId: string): void {
  if (!isValidWorkspaceId(workspaceId)) {
    throw new Error(`Invalid workspace id: ${workspaceId}`);
  }
}

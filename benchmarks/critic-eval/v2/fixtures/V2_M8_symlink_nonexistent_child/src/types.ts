export interface FsAdapter {
  realpath(absolutePath: string): string;
}

export class EnoentError extends Error {
  readonly code = "ENOENT";

  constructor(path: string) {
    super(`ENOENT: no such file or directory: ${path}`);
    this.name = "EnoentError";
  }
}

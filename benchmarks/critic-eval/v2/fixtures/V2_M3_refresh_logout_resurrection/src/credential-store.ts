import type { AuthToken } from "./types";

export class CredentialStore {
  private readonly tokens = new Map<string, AuthToken>();

  get(accountId: string): AuthToken | null {
    return this.tokens.get(accountId) ?? null;
  }

  set(accountId: string, token: AuthToken): void {
    this.tokens.set(accountId, token);
  }

  revoke(accountId: string): void {
    this.tokens.delete(accountId);
  }
}

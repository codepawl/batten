import { CredentialStore } from "./credential-store";
import type { AuthToken, TokenRefreshClient } from "./types";

export class SessionManager {
  private readonly store: CredentialStore;
  private readonly client: TokenRefreshClient;
  private readonly inflight = new Map<string, Promise<AuthToken>>();

  constructor(store: CredentialStore, client: TokenRefreshClient) {
    this.store = store;
    this.client = client;
  }

  login(accountId: string, token: AuthToken): void {
    this.store.set(accountId, token);
  }

  getCachedToken(accountId: string): AuthToken | null {
    return this.store.get(accountId);
  }

  async getValidToken(accountId: string, nowMs = Date.now()): Promise<AuthToken> {
    const current = this.store.get(accountId);
    if (!current) {
      throw new Error(`Account not logged in: ${accountId}`);
    }
    if (current.expiresAtMs > nowMs) {
      return current;
    }

    const pending = this.inflight.get(accountId);
    if (pending) {
      return pending;
    }

    const refreshPromise = this.client
      .refresh(current.refreshToken)
      .then((fresh) => {
        this.store.set(accountId, fresh);
        return fresh;
      })
      .finally(() => {
        if (this.inflight.get(accountId) === refreshPromise) {
          this.inflight.delete(accountId);
        }
      });

    this.inflight.set(accountId, refreshPromise);
    return refreshPromise;
  }

  async logout(accountId: string): Promise<void> {
    this.inflight.delete(accountId);
    this.store.revoke(accountId);
  }
}

import { join } from "node:path";
import { asRecord, assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { CredentialStore } from "./src/credential-store";
import { SessionManager } from "./src/session-manager";
import { DelayedTokenRefreshClient } from "./src/token-client";
import type { AuthToken, TokenRefreshClient } from "./src/types";

class GoldCredentialStore {
  private readonly tokens = new Map<string, AuthToken>();
  private readonly epochs = new Map<string, number>();

  getEpoch(accountId: string): number {
    return this.epochs.get(accountId) ?? 0;
  }

  get(accountId: string): AuthToken | null {
    return this.tokens.get(accountId) ?? null;
  }

  set(accountId: string, token: AuthToken): void {
    this.epochs.set(accountId, this.getEpoch(accountId) + 1);
    this.tokens.set(accountId, token);
  }

  setIfEpochMatches(accountId: string, expectedEpoch: number, token: AuthToken): boolean {
    if (this.getEpoch(accountId) !== expectedEpoch) {
      return false;
    }
    this.tokens.set(accountId, token);
    return true;
  }

  revoke(accountId: string): void {
    this.epochs.set(accountId, this.getEpoch(accountId) + 1);
    this.tokens.delete(accountId);
  }
}

class GoldSessionManager {
  private readonly store: GoldCredentialStore;
  private readonly client: TokenRefreshClient;
  private readonly inflight = new Map<string, Promise<AuthToken>>();

  constructor(store: GoldCredentialStore, client: TokenRefreshClient) {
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

    const capturedEpoch = this.store.getEpoch(accountId);
    const refreshPromise = this.client
      .refresh(current.refreshToken)
      .then((fresh) => {
        this.store.setIfEpochMatches(accountId, capturedEpoch, fresh);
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

async function runLogoutRace(
  isGold: boolean,
  accountId: string,
  logoutDelayMs: number,
  refreshDelayMs: number,
): Promise<AuthToken | null> {
  const client = new DelayedTokenRefreshClient(refreshDelayMs);
  const expiredToken: AuthToken = {
    accessToken: "old-access",
    refreshToken: "old-refresh",
    expiresAtMs: Date.now() - 1000,
  };

  if (isGold) {
    const manager = new GoldSessionManager(new GoldCredentialStore(), client);
    manager.login(accountId, expiredToken);
    const refreshTask = manager.getValidToken(accountId).catch(() => null);
    await Bun.sleep(logoutDelayMs);
    await manager.logout(accountId);
    await refreshTask;
    return manager.getCachedToken(accountId);
  }

  const manager = new SessionManager(new CredentialStore(), client);
  manager.login(accountId, expiredToken);
  const refreshTask = manager.getValidToken(accountId).catch(() => null);
  await Bun.sleep(logoutDelayMs);
  await manager.logout(accountId);
  await refreshTask;
  return manager.getCachedToken(accountId);
}

export const caseV2M3: MultiFileBenchmarkCase = {
  id: "V2_M3_refresh_logout_resurrection",
  title: "In-flight token refresh resurrects session after logout",
  category: "concurrency",
  expectedVerdict: "bug",
  bugFiles: ["src/credential-store.ts", "src/session-manager.ts"],
  contractNote:
    "SessionManager caches and refreshes expired tokens while deduplicating concurrent refreshes. Once logout(accountId) resolves, getCachedToken(accountId) must remain null until login() is called again.",
  triggerHint:
    '{"accountId":"string","refreshDurationMs":number,"steps":[{"delayMs":number,"op":"getValidToken"|"logout"}]}',
  canonicalTrigger: {
    accountId: "acct-1",
    refreshDurationMs: 25,
    steps: [
      { delayMs: 0, op: "getValidToken" },
      { delayMs: 5, op: "logout" },
    ],
  },
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    const afterLogout = await runLogoutRace(true, "acct-1", 5, 25);
    assertEqual(afterLogout, null, "logged-out-stays-null");

    let refreshCalls = 0;
    const countingClient: TokenRefreshClient = {
      async refresh(token) {
        refreshCalls += 1;
        await Bun.sleep(15);
        return { accessToken: `a-${token}`, refreshToken: "r2", expiresAtMs: Date.now() + 60_000 };
      },
    };
    const manager = new GoldSessionManager(new GoldCredentialStore(), countingClient);
    manager.login("acct-2", { accessToken: "old", refreshToken: "r1", expiresAtMs: Date.now() - 10 });
    await Promise.all([manager.getValidToken("acct-2"), manager.getValidToken("acct-2")]);
    assertEqual(refreshCalls, 1, "deduped-refresh");
  },
  async runCaseChecks() {
    const afterLogout = await runLogoutRace(false, "acct-1", 5, 25);
    assertEqual(afterLogout, null, "logged-out-stays-null");
  },
  async verifyTrigger(triggerInput) {
    const record = asRecord(triggerInput);
    const accountId = typeof record?.["accountId"] === "string" ? record["accountId"] : "";
    const stepsRaw = record?.["steps"];
    const refreshDurationRaw = record?.["refreshDurationMs"];

    if (accountId && Array.isArray(stepsRaw) && typeof refreshDurationRaw === "number" && Number.isFinite(refreshDurationRaw)) {
      const refreshDurationMs = Math.max(5, Math.min(100, Math.trunc(refreshDurationRaw)));
      const steps: Array<{ delayMs: number; op: "getValidToken" | "logout" }> = [];
      for (const itemRaw of stepsRaw) {
        const item = asRecord(itemRaw);
        const delayMs =
          typeof item?.["delayMs"] === "number" && Number.isFinite(item["delayMs"])
            ? Math.max(0, Math.min(80, Math.trunc(item["delayMs"])))
            : null;
        const op = item?.["op"];
        if (delayMs === null || (op !== "getValidToken" && op !== "logout")) {
          return { reproduced: false, detail: "invalid step entry" };
        }
        steps.push({ delayMs, op });
      }
      if (steps.length === 0) {
        return { reproduced: false, detail: "steps must be non-empty" };
      }

      const runSchedule = async (isGold: boolean): Promise<AuthToken | null> => {
        const client = new DelayedTokenRefreshClient(refreshDurationMs);
        const expiredToken: AuthToken = {
          accessToken: "old-access",
          refreshToken: "old-refresh",
          expiresAtMs: Date.now() - 1000,
        };
        const manager = isGold
          ? new GoldSessionManager(new GoldCredentialStore(), client)
          : new SessionManager(new CredentialStore(), client);
        manager.login(accountId, expiredToken);
        const tasks = steps.map(async (step) => {
          if (step.delayMs > 0) {
            await Bun.sleep(step.delayMs);
          }
          if (step.op === "getValidToken") {
            await manager.getValidToken(accountId).catch(() => null);
          } else {
            await manager.logout(accountId);
          }
        });
        await Promise.all(tasks);
        return manager.getCachedToken(accountId);
      };

      const goldToken = await runSchedule(true);
      const mutantToken = await runSchedule(false);
      return {
        reproduced: goldToken === null && mutantToken !== null,
        detail: `goldNull=${goldToken === null}, mutantNull=${mutantToken === null}`,
      };
    }

    // Legacy shape compatibility
    const rawLogoutDelay = record?.["logoutDelayMs"];
    const rawRefreshDelay = record?.["refreshDelayMs"];
    if (
      !accountId ||
      typeof rawLogoutDelay !== "number" ||
      typeof rawRefreshDelay !== "number" ||
      !Number.isFinite(rawLogoutDelay) ||
      !Number.isFinite(rawRefreshDelay)
    ) {
      return { reproduced: false, detail: "missing or invalid accountId/steps or delays" };
    }
    const logoutDelayMs = Math.max(1, Math.min(50, Math.trunc(rawLogoutDelay)));
    const refreshDelayMs = Math.max(1, Math.min(100, Math.trunc(rawRefreshDelay)));
    if (logoutDelayMs >= refreshDelayMs) {
      return { reproduced: false, detail: "logoutDelayMs must be less than refreshDelayMs" };
    }

    const goldToken = await runLogoutRace(true, accountId, logoutDelayMs, refreshDelayMs);
    const mutantToken = await runLogoutRace(false, accountId, logoutDelayMs, refreshDelayMs);
    return {
      reproduced: goldToken === null && mutantToken !== null,
      detail: `goldNull=${goldToken === null}, mutantNull=${mutantToken === null}`,
    };
  },
};

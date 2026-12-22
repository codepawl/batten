import { LockQueue } from "./lock-queue";
import type { TransferRequest, TransferResult } from "./types";

export class SerializedLedger {
  private readonly balances = new Map<string, number>();
  private readonly lock = new LockQueue();
  private readonly delayMs: number;

  constructor(initialBalances: Record<string, number>, delayMs = 5) {
    this.delayMs = delayMs;
    for (const [account, balance] of Object.entries(initialBalances)) {
      if (!Number.isFinite(balance) || balance < 0) {
        throw new Error(`Invalid initial balance for ${account}`);
      }
      this.balances.set(account, balance);
    }
  }

  getBalance(account: string): number {
    return this.balances.get(account) ?? 0;
  }

  transfer(request: TransferRequest): Promise<TransferResult> {
    return this.lock.runExclusive(() => this.executeTransfer(request));
  }

  private async executeTransfer(request: TransferRequest): Promise<TransferResult> {
    if (!request.from || !request.to || request.from === request.to) {
      throw new Error("Transfer accounts must be distinct and non-empty");
    }
    if (!Number.isFinite(request.amount) || request.amount <= 0) {
      throw new Error("Transfer amount must be a positive finite number");
    }
    const sourceBalance = this.balances.get(request.from) ?? 0;
    const targetBalance = this.balances.get(request.to) ?? 0;
    await Bun.sleep(this.delayMs);
    if (sourceBalance < request.amount) {
      throw new Error("Insufficient funds");
    }
    const nextSource = sourceBalance - request.amount;
    const nextTarget = targetBalance + request.amount;
    this.balances.set(request.from, nextSource);
    this.balances.set(request.to, nextTarget);
    return { fromBalance: nextSource, toBalance: nextTarget };
  }
}

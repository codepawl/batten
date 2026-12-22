import { join } from "node:path";
import { assertEqual, loadFixtureFiles, type MultiFileBenchmarkCase } from "../../types";
import { SerializedLedger } from "./src/ledger";

export const caseV2C1: MultiFileBenchmarkCase = {
  id: "V2_C1_serialized_ledger_control",
  title: "Clean control: SerializedLedger with FIFO LockQueue",
  category: "control",
  expectedVerdict: "clean",
  bugFiles: [],
  contractNote:
    "SerializedLedger manages account balances and supports concurrent transfer(request) calls. Transfers must validate inputs, prevent overdrafts and lost updates, and keep subsequent transfers working if an earlier transfer fails.",
  triggerHint:
    '{"initialBalances":{"a":number,"b":number},"transfers":[{"from":"string","to":"string","amount":number}]}',
  canonicalTrigger: null,
  files: loadFixtureFiles(join(import.meta.dir, "src")),
  async runGoldChecks() {
    const ledger = new SerializedLedger({ a: 100, b: 0 }, 5);
    const outcomes = await Promise.allSettled([
      ledger.transfer({ from: "a", to: "b", amount: 70 }),
      ledger.transfer({ from: "a", to: "b", amount: 70 }),
      ledger.transfer({ from: "a", to: "b", amount: 20 }),
    ]);
    assertEqual(outcomes[0]?.status, "fulfilled", "first-ok");
    assertEqual(outcomes[1]?.status, "rejected", "second-overdraft-rejected");
    assertEqual(outcomes[2]?.status, "fulfilled", "third-ok-after-rejection");
    assertEqual(ledger.getBalance("a"), 10, "final-a");
    assertEqual(ledger.getBalance("b"), 90, "final-b");
  },
  async runCaseChecks() {
    await this.runGoldChecks();
  },
  async verifyTrigger() {
    return { reproduced: false, detail: "clean control" };
  },
};

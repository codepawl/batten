import { join } from "node:path";
import {
  AcpDriver,
  CodexRpcDriver,
  DriverRegistry,
  NativeLlmDriver,
  StreamCliDriver,
} from "@batten/adapters";
import {
  AutoApprovalEngine,
  loadProviderProfiles,
  loadSecretEnvFile,
  TraceBus,
} from "@batten/core";
import { GuardClient } from "@batten/daemon";
import type { RuntimeProfile } from "@batten/protocol";
import { defaultGuardBinaryPath } from "./flags";

export interface CliDriverContextOptions {
  dataDirectory: string;
  profileId: string;
  disablePersistence?: boolean;
  traceApprovals?: boolean;
}

export type CliDriverContextResult =
  | {
      ok: true;
      profile: RuntimeProfile;
      traceBus: TraceBus;
      guardClient: GuardClient;
      approvalEngine: AutoApprovalEngine;
      registry: DriverRegistry;
    }
  | {
      ok: false;
      error: string;
      availableProfiles: string[];
    };

export function createCliDriverContext(
  options: CliDriverContextOptions,
): CliDriverContextResult {
  loadSecretEnvFile(join(options.dataDirectory, "secrets.env"));
  const providerDirectories = [
    join(import.meta.dir, "../../../../templates/providers"),
    join(options.dataDirectory, "providers"),
  ];
  const loaded = loadProviderProfiles(providerDirectories);
  const profile = loaded.profiles.find((entry) => entry.id === options.profileId);
  if (!profile) {
    return {
      ok: false,
      error: `Profile '${options.profileId}' not found.`,
      availableProfiles: loaded.profiles.map((entry) => entry.id),
    };
  }

  const traceBus = options.disablePersistence
    ? new TraceBus()
    : new TraceBus({
        filePath: join(options.dataDirectory, "logs", "trace.jsonl"),
      });
  const guardBinaryPath = defaultGuardBinaryPath();
  const guardClient = new GuardClient(guardBinaryPath, { traceBus });
  const approvalEngine = new AutoApprovalEngine({
    guardEvaluator: guardClient,
    ...(options.traceApprovals
      ? {
          onDecision: ({ input, outcome, durationMs }) => {
            traceBus.emit({
              kind: "approval_decision",
              threadId: input.threadId,
              branchId: input.branchId,
              durationMs,
              outcome: outcome.outcome,
              rule: outcome.rule,
              detail: `${input.toolName} (L${outcome.layer}/${outcome.decidedBy})`,
            });
          },
        }
      : {}),
  });

  const registry = new DriverRegistry();
  registry.register(new AcpDriver({ approvalEngine }));
  registry.register(new CodexRpcDriver({ approvalEngine }));
  registry.register(new StreamCliDriver({ guardBinaryPath }));
  registry.register(
    new NativeLlmDriver({
      approvalEngine,
      guardBinaryPath,
    }),
  );

  return {
    ok: true,
    profile,
    traceBus,
    guardClient,
    approvalEngine,
    registry,
  };
}

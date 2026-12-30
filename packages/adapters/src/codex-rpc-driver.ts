import type { AutoApprovalEngine } from "@batten/core";
import type {
  DriverKind,
  RuntimeDriver,
  RuntimeInstance,
  RuntimeProfile,
} from "@batten/protocol";
import { CodexRpcInstance } from "./codex/instance";
import type { CodexModelEntry } from "./codex/protocol";
import { JsonRpcStdioClient } from "./json-rpc-stdio";

export { CodexRpcInstance, type CodexModelEntry };

export class CodexRpcDriver implements RuntimeDriver {
  readonly kind: DriverKind = "codex-rpc";
  private readonly approvalEngine: AutoApprovalEngine | null;

  constructor(options?: { approvalEngine?: AutoApprovalEngine | null }) {
    this.approvalEngine = options?.approvalEngine ?? null;
  }

  async createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance> {
    if (!profile.command || profile.command.length === 0) {
      throw new Error(`Codex RPC profile '${profile.id}' requires a command array`);
    }
    const client = new JsonRpcStdioClient({
      command: profile.command,
      cwd: options.workingDirectory,
      includeJsonRpcHeader: true,
    });
    const instance = new CodexRpcInstance(profile, client, this.approvalEngine);
    try {
      await instance.initializeSession(
        options.workingDirectory,
        options.vendorSessionId,
      );
      return instance;
    } catch (error) {
      await instance.dispose();
      throw error;
    }
  }
}

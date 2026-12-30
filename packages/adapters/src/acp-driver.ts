import type { AutoApprovalEngine } from "@batten/core";
import type {
  DriverKind,
  RuntimeDriver,
  RuntimeInstance,
  RuntimeProfile,
} from "@batten/protocol";
import { AcpInstance } from "./acp/instance";
import type { AcpModelEntry } from "./acp/protocol";
import { JsonRpcStdioClient } from "./json-rpc-stdio";

export { AcpInstance, type AcpModelEntry };

export class AcpDriver implements RuntimeDriver {
  readonly kind: DriverKind = "acp";
  private readonly approvalEngine: AutoApprovalEngine | null;

  constructor(options?: { approvalEngine?: AutoApprovalEngine | null }) {
    this.approvalEngine = options?.approvalEngine ?? null;
  }

  async createInstance(
    profile: RuntimeProfile,
    options: { workingDirectory: string; vendorSessionId?: string },
  ): Promise<RuntimeInstance> {
    if (!profile.command || profile.command.length === 0) {
      throw new Error(`ACP profile '${profile.id}' requires a command array`);
    }
    const client = new JsonRpcStdioClient({
      command: profile.command,
      cwd: options.workingDirectory,
      includeJsonRpcHeader: true,
    });
    const instance = new AcpInstance(profile, client, this.approvalEngine);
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

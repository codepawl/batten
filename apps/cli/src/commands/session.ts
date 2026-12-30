import {
  extractPositionalArgs,
  hasHelpFlag,
  readFlagValue,
  resolveDaemonConnection,
  resolveDataDirFromArgs,
} from "../cli/flags";
import { printSubcommandHelp } from "../cli/help";

export async function runSessionCommand(args: string[]): Promise<void> {
  const subcommand = args[0];
  if (!subcommand || hasHelpFlag(args)) {
    printSubcommandHelp("session");
    return;
  }
  const actionArgs = args.slice(1);
  const asJson = actionArgs.includes("--json");
  const dataDirResult = resolveDataDirFromArgs(actionArgs);
  if (!dataDirResult.ok) {
    console.error(asJson ? JSON.stringify({ error: dataDirResult.error }) : dataDirResult.error);
    process.exitCode = 2;
    return;
  }
  const connection = resolveDaemonConnection(dataDirResult.dataDirectory);
  if (!connection.ok) {
    console.error(asJson ? JSON.stringify({ error: connection.error }) : connection.error);
    process.exitCode = 1;
    return;
  }
  const authHeaders = {
    authorization: `Bearer ${connection.token}`,
    "content-type": "application/json",
  };

  if (subcommand === "list") {
    const query = (readFlagValue(actionArgs, "--query") ?? "").trim().toLowerCase();
    const project = (readFlagValue(actionArgs, "--project") ?? "").trim().toLowerCase();
    const rawLimit = Number(readFlagValue(actionArgs, "--limit") ?? "20");
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.trunc(rawLimit))) : 20;
    const response = await fetch(`${connection.url}/api/threads`, { headers: authHeaders });
    const payload = (await response.json()) as {
      threads?: Array<{ id: string; title: string; workingDirectory: string; updatedAt: string; archived?: boolean }>;
      error?: string;
    };
    if (!response.ok) {
      console.error(asJson ? JSON.stringify(payload) : payload.error ?? "Failed to list sessions.");
      process.exitCode = 1;
      return;
    }
    const filtered = (payload.threads ?? [])
      .filter((thread) => !thread.archived)
      .filter((thread) => !query || thread.title.toLowerCase().includes(query))
      .filter((thread) => !project || thread.workingDirectory.toLowerCase().includes(project))
      .slice(0, limit);
    if (asJson) {
      console.log(JSON.stringify({ count: filtered.length, threads: filtered }, null, 2));
    } else if (filtered.length === 0) {
      console.log("No matching sessions.");
    } else {
      for (const thread of filtered) {
        console.log(`${thread.id}  ${thread.updatedAt.slice(0, 19)}  ${thread.title}  (${thread.workingDirectory})`);
      }
    }
    return;
  }

  if (subcommand === "read") {
    const positionalsResult = extractPositionalArgs(
      actionArgs,
      new Set(["--include", "--limit", "--before", "--search", "--branch", "--data-dir"]),
      new Set(["--json"]),
    );
    if (!positionalsResult.ok || !positionalsResult.positionals[0]) {
      const errorText = positionalsResult.ok
        ? "Usage: batten session read <threadId>"
        : positionalsResult.error;
      console.error(asJson ? JSON.stringify({ error: errorText }) : errorText);
      process.exitCode = 2;
      return;
    }
    const targetThreadId = positionalsResult.positionals[0];
    const searchParams = new URLSearchParams();
    const include = readFlagValue(actionArgs, "--include");
    const limit = readFlagValue(actionArgs, "--limit");
    const before = readFlagValue(actionArgs, "--before");
    const search = readFlagValue(actionArgs, "--search");
    const branch = readFlagValue(actionArgs, "--branch");
    if (include) searchParams.set("include", include);
    if (limit) searchParams.set("limit", limit);
    if (before) searchParams.set("beforeIndex", before);
    if (search) searchParams.set("search", search);
    if (branch) searchParams.set("branchId", branch);
    const querySuffix = searchParams.toString() ? `?${searchParams.toString()}` : "";
    const response = await fetch(
      `${connection.url}/api/threads/${encodeURIComponent(targetThreadId)}/snapshot${querySuffix}`,
      { headers: authHeaders },
    );
    const payload = (await response.json()) as { text?: string; error?: string };
    if (!response.ok) {
      console.error(asJson ? JSON.stringify(payload) : payload.error ?? "Failed to read session.");
      process.exitCode = 1;
      return;
    }
    console.log(asJson ? JSON.stringify(payload, null, 2) : payload.text ?? "");
    return;
  }

  if (subcommand === "message") {
    const positionalsResult = extractPositionalArgs(
      actionArgs,
      new Set(["--from", "--mode", "--timeout", "--data-dir"]),
      new Set(["--wait", "--notify", "--json"]),
    );
    if (!positionalsResult.ok || positionalsResult.positionals.length < 2) {
      const errorText = positionalsResult.ok
        ? "Usage: batten session message <threadId> <message>"
        : positionalsResult.error;
      console.error(asJson ? JSON.stringify({ error: errorText }) : errorText);
      process.exitCode = 2;
      return;
    }
    const targetThreadId = positionalsResult.positionals[0]!;
    const messageText = positionalsResult.positionals.slice(1).join(" ");
    const fromThreadId = readFlagValue(actionArgs, "--from");
    const mode = readFlagValue(actionArgs, "--mode") ?? "send";
    const rawTimeout = Number(readFlagValue(actionArgs, "--timeout") ?? "120");
    const timeoutSeconds = Number.isFinite(rawTimeout)
      ? Math.max(5, Math.min(300, Math.trunc(rawTimeout)))
      : 120;
    const response = await fetch(
      `${connection.url}/api/threads/${encodeURIComponent(targetThreadId)}/cross-message`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          ...(fromThreadId ? { fromThreadId } : {}),
          message: messageText,
          mode,
          waitForReply: actionArgs.includes("--wait"),
          notifyOnComplete: actionArgs.includes("--notify"),
          timeoutSeconds,
        }),
      },
    );
    const payload = (await response.json()) as { content?: string; error?: string };
    if (!response.ok) {
      console.error(asJson ? JSON.stringify(payload) : payload.content ?? payload.error ?? "Failed to message session.");
      process.exitCode = 1;
      return;
    }
    console.log(asJson ? JSON.stringify(payload, null, 2) : payload.content ?? "");
    return;
  }

  if (subcommand === "operate") {
    const positionalsResult = extractPositionalArgs(
      actionArgs,
      new Set(["--from", "--label", "--direction", "--data-dir"]),
      new Set(["--json"]),
    );
    if (!positionalsResult.ok || positionalsResult.positionals.length < 2) {
      const errorText = positionalsResult.ok
        ? "Usage: batten session operate <threadId> <status|cancel|fork|sync_context|copy_tasks>"
        : positionalsResult.error;
      console.error(asJson ? JSON.stringify({ error: errorText }) : errorText);
      process.exitCode = 2;
      return;
    }
    const targetThreadId = positionalsResult.positionals[0]!;
    const operationAction = positionalsResult.positionals[1]!;
    const fromThreadId = readFlagValue(actionArgs, "--from");
    const label = readFlagValue(actionArgs, "--label");
    const direction = readFlagValue(actionArgs, "--direction") ?? "pull";
    const response = await fetch(
      `${connection.url}/api/threads/${encodeURIComponent(targetThreadId)}/cross-operate`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          ...(fromThreadId ? { fromThreadId } : {}),
          action: operationAction,
          ...(label ? { label } : {}),
          direction,
        }),
      },
    );
    const payload = (await response.json()) as { content?: string; error?: string };
    if (!response.ok) {
      console.error(asJson ? JSON.stringify(payload) : payload.content ?? payload.error ?? "Failed to operate session.");
      process.exitCode = 1;
      return;
    }
    console.log(asJson ? JSON.stringify(payload, null, 2) : payload.content ?? "");
    return;
  }

  printSubcommandHelp("session");
  process.exitCode = 2;
}

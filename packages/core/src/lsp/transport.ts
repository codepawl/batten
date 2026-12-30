import { existsSync, readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import {
  HEADER_SEPARATOR,
  canonicalizeUri,
  encodeJsonRpcFrame,
  filePathToCanonicalUri,
  parseRawDiagnostics,
} from "./protocol";
import type {
  JsonRpcMessage,
  LspDiagnosticItem,
  LspServerSession,
  RequestStatsCallback,
} from "./types";

export async function consumeStdout(
  session: LspServerSession,
  onRequestStats: RequestStatsCallback,
  onClosed: () => void,
): Promise<void> {
  const reader = session.subprocess.stdout.getReader();
  let buffer: Buffer = Buffer.alloc(0);

  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      buffer = Buffer.concat([buffer, Buffer.from(chunk.value)]);

      while (true) {
        const headerEnd = buffer.indexOf(HEADER_SEPARATOR);
        if (headerEnd === -1) {
          break;
        }
        const headerText = buffer.subarray(0, headerEnd).toString("ascii");
        const lengthMatch = /content-length:\s*(\d+)/i.exec(headerText);
        if (!lengthMatch) {
          buffer = buffer.subarray(headerEnd + HEADER_SEPARATOR.byteLength);
          continue;
        }
        const contentLength = Number.parseInt(lengthMatch[1] ?? "0", 10);
        const messageStart = headerEnd + HEADER_SEPARATOR.byteLength;
        const messageEnd = messageStart + contentLength;
        if (buffer.byteLength < messageEnd) {
          break;
        }
        const bodyBuffer = buffer.subarray(messageStart, messageEnd);
        buffer = buffer.subarray(messageEnd);
        try {
          const message = JSON.parse(bodyBuffer.toString("utf8")) as JsonRpcMessage;
          handleIncomingMessage(session, message, onRequestStats);
        } catch {
          // Skip malformed JSON-RPC frame.
        }
      }
    }
  } finally {
    reader.releaseLock();
    session.disposed = true;
    onClosed();
    failPendingRequests(session, new Error(`LSP server '${session.spec.id}' closed stdout`));
  }
}

export function handleIncomingMessage(
  session: LspServerSession,
  message: JsonRpcMessage,
  onRequestStats: RequestStatsCallback,
): void {
  // Server notification (no id, has method)
  if (message.method && (message.id === undefined || message.id === null)) {
    if (message.method === "textDocument/publishDiagnostics" && message.params) {
      const rawUri = typeof message.params["uri"] === "string" ? message.params["uri"] : "";
      if (!rawUri) {
        return;
      }
      const keyUri = canonicalizeUri(rawUri);
      const parsed = parseRawDiagnostics(
        session.workspaceRoot,
        rawUri,
        message.params["diagnostics"],
      );
      session.diagnosticsByUri.set(keyUri, parsed);
      session.diagnosticSeq.set(keyUri, (session.diagnosticSeq.get(keyUri) ?? 0) + 1);
      const waiters = session.diagnosticWaiters.get(keyUri);
      if (waiters && waiters.length > 0) {
        session.diagnosticWaiters.delete(keyUri);
        for (const resolveWaiter of waiters) {
          resolveWaiter(parsed);
        }
      }
    }
    return;
  }

  // Server-to-client request (has both method and id)
  if (message.method && message.id !== undefined && message.id !== null) {
    const responseFrame = encodeJsonRpcFrame({
      jsonrpc: "2.0",
      id: message.id,
      result: null,
    });
    try {
      session.subprocess.stdin.write(responseFrame);
      session.subprocess.stdin.flush();
    } catch {
      // Ignore broken pipe during shutdown.
    }
    return;
  }

  // Response to client request
  if (typeof message.id === "number") {
    const waiter = session.pending.get(message.id);
    if (!waiter) {
      return;
    }
    session.pending.delete(message.id);
    clearTimeout(waiter.timer);
    const durationMs = performance.now() - waiter.startedAt;
    if (message.error) {
      const errorMessage = message.error.message ?? `LSP error ${message.error.code ?? -1}`;
      onRequestStats(session.spec.id, waiter.method, durationMs, "error", errorMessage);
      waiter.reject(new Error(errorMessage));
    } else {
      onRequestStats(session.spec.id, waiter.method, durationMs, "ok");
      waiter.resolve(message.result);
    }
  }
}

export function failPendingRequests(session: LspServerSession, error: Error): void {
  for (const [, waiter] of session.pending) {
    clearTimeout(waiter.timer);
    waiter.reject(error);
  }
  session.pending.clear();
  for (const [uri, waiters] of session.diagnosticWaiters) {
    const cached = session.diagnosticsByUri.get(uri) ?? [];
    for (const resolveWaiter of waiters) {
      resolveWaiter(cached);
    }
  }
  session.diagnosticWaiters.clear();
}

export function sendNotification(
  session: LspServerSession,
  method: string,
  params: Record<string, unknown>,
): void {
  if (session.disposed || session.subprocess.exitCode !== null) {
    return;
  }
  const frame = encodeJsonRpcFrame({
    jsonrpc: "2.0",
    method,
    params,
  });
  try {
    session.subprocess.stdin.write(frame);
    session.subprocess.stdin.flush();
  } catch {
    // Ignore write errors during shutdown.
  }
}

export function sendRequest(
  session: LspServerSession,
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
  onRequestStats: RequestStatsCallback,
): Promise<unknown> {
  if (session.disposed || session.subprocess.exitCode !== null) {
    return Promise.reject(new Error(`LSP server '${session.spec.id}' is not running`));
  }
  const requestId = session.nextId;
  session.nextId += 1;
  const frame = encodeJsonRpcFrame({
    jsonrpc: "2.0",
    id: requestId,
    method,
    params,
  });
  return new Promise((resolvePromise, rejectPromise) => {
    const startedAt = performance.now();
    const timer = setTimeout(() => {
      session.pending.delete(requestId);
      const errorMessage = `LSP '${session.spec.id}' ${method} timed out after ${timeoutMs}ms`;
      onRequestStats(
        session.spec.id,
        method,
        performance.now() - startedAt,
        "error",
        errorMessage,
      );
      rejectPromise(new Error(errorMessage));
    }, timeoutMs);

    session.pending.set(requestId, {
      method,
      startedAt,
      timer,
      resolve: resolvePromise,
      reject: rejectPromise,
    });
    try {
      session.subprocess.stdin.write(frame);
      session.subprocess.stdin.flush();
    } catch (writeError) {
      clearTimeout(timer);
      session.pending.delete(requestId);
      rejectPromise(writeError instanceof Error ? writeError : new Error(String(writeError)));
    }
  });
}

export function syncDocument(
  session: LspServerSession,
  filePath: string,
  overrideContent?: string,
): { uri: string; version: number; changed: boolean } {
  const resolvedFile = resolve(filePath);
  const uri = filePathToCanonicalUri(resolvedFile);
  const content =
    overrideContent !== undefined
      ? overrideContent
      : existsSync(resolvedFile)
        ? readFileSync(resolvedFile, "utf8")
        : "";
  const extension = extname(resolvedFile).toLowerCase();
  const languageId = session.spec.languageIdByExt[extension] ?? "plaintext";
  const existing = session.openDocuments.get(uri);

  if (!existing) {
    session.openDocuments.set(uri, { version: 1, text: content });
    sendNotification(session, "textDocument/didOpen", {
      textDocument: {
        uri,
        languageId,
        version: 1,
        text: content,
      },
    });
    return { uri, version: 1, changed: true };
  }
  if (existing.text !== content) {
    const nextVersion = existing.version + 1;
    session.openDocuments.set(uri, { version: nextVersion, text: content });
    sendNotification(session, "textDocument/didChange", {
      textDocument: { uri, version: nextVersion },
      contentChanges: [{ text: content }],
    });
    return { uri, version: nextVersion, changed: true };
  }
  return { uri, version: existing.version, changed: false };
}

function sendRequestRawShutdown(session: LspServerSession): Promise<void> {
  return new Promise((resolvePromise) => {
    const frame = encodeJsonRpcFrame({
      jsonrpc: "2.0",
      id: session.nextId,
      method: "shutdown",
      params: null,
    });
    session.nextId += 1;
    try {
      session.subprocess.stdin.write(frame);
      session.subprocess.stdin.flush();
    } catch {
      // Ignore write error.
    }
    resolvePromise();
  });
}

export function waitForDiagnostics(
  session: LspServerSession,
  uri: string,
  waitMs: number,
): Promise<LspDiagnosticItem[]> {
  return new Promise<LspDiagnosticItem[]>((resolveWaiter) => {
    const timer = setTimeout(() => {
      const list = session.diagnosticWaiters.get(uri) ?? [];
      const filtered = list.filter((entry) => entry !== finish);
      if (filtered.length > 0) {
        session.diagnosticWaiters.set(uri, filtered);
      } else {
        session.diagnosticWaiters.delete(uri);
      }
      resolveWaiter(session.diagnosticsByUri.get(uri) ?? []);
    }, waitMs);

    const finish = (items: LspDiagnosticItem[]) => {
      clearTimeout(timer);
      resolveWaiter(items);
    };

    const list = session.diagnosticWaiters.get(uri) ?? [];
    list.push(finish);
    session.diagnosticWaiters.set(uri, list);
  });
}

export async function shutdownSession(session: LspServerSession): Promise<void> {
  if (session.idleTimer) {
    clearTimeout(session.idleTimer);
    session.idleTimer = null;
  }
  if (session.disposed) {
    return;
  }
  session.disposed = true;
  try {
    if (session.initialized && session.subprocess.exitCode === null) {
      await Promise.race([
        sendRequestRawShutdown(session),
        new Promise<void>((resolveWait) => setTimeout(resolveWait, 400)),
      ]);
      session.subprocess.stdin.write(encodeJsonRpcFrame({ jsonrpc: "2.0", method: "exit" }));
      session.subprocess.stdin.flush();
    }
  } catch {
    // Ignore shutdown send failures.
  }
  try {
    session.subprocess.stdin.end();
  } catch {
    // Ignore already-closed stdin.
  }
  try {
    session.subprocess.kill();
  } catch {
    // Ignore already-exited subprocess.
  }
  await session.readLoopPromise.catch(() => {});
}

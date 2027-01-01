import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { EffectiveSandboxMode } from "@batten/protocol";
import type { BackgroundBashJob, ToolExecutionContext, ToolExecutionResult } from "../types";
import { spillOversizedBashOutput } from "../utils/context";

const MAX_BACKGROUND_OUTPUT_BYTES = 256 * 1024;
const decoder = new TextDecoder();

export function buildShellCommand(
  command: string,
  guardBinaryPath?: string,
  shellPrefix?: string[],
  sandbox?: {
    mode: EffectiveSandboxMode;
    workspace: string;
    additionalDirectories?: string[];
  },
): string[] {
  const baseShell =
    shellPrefix && shellPrefix.length > 0
      ? [...shellPrefix, command]
      : process.platform === "win32"
        ? ["powershell.exe", "-NoProfile", "-Command", command]
        : ["sh", "-c", command];
  if (guardBinaryPath && existsSync(guardBinaryPath)) {
    const wrapped = [guardBinaryPath, "run", "--parent-pid", String(process.pid)];
    if (sandbox && sandbox.mode !== "off") {
      wrapped.push("--sandbox", sandbox.mode, "--workspace", sandbox.workspace);
      for (const extraDirectory of sandbox.additionalDirectories ?? []) {
        wrapped.push("--allow-dir", extraDirectory);
      }
    }
    wrapped.push("--", ...baseShell);
    return wrapped;
  }
  return baseShell;
}

export async function handleBashOutput(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, backgroundJobs } = ctx;
  const jobId = typeof call.arguments["jobId"] === "string" ? call.arguments["jobId"].trim() : "";
  const job = backgroundJobs.get(jobId);
  if (!job) {
    return {
      status: "error",
      content: `No background job found for jobId '${jobId}'.`,
      summary: "job_not_found",
    };
  }
  const offset =
    typeof call.arguments["offset"] === "number" && call.arguments["offset"] >= 0
      ? Math.trunc(call.arguments["offset"])
      : 0;
  const limit =
    typeof call.arguments["limit"] === "number" && call.arguments["limit"] > 0
      ? Math.min(24_000, Math.trunc(call.arguments["limit"]))
      : 8_000;
  const combined = [job.stdout, job.stderr].filter(Boolean).join("\n");
  const slice = combined.slice(offset, offset + limit);
  const statusLabel = job.done ? `done (exit ${job.exitCode ?? "unknown"})` : "running";
  return {
    status: "ok",
    content: `[job ${jobId}] status=${statusLabel} elapsedMs=${Date.now() - job.startedAtMs} totalChars=${combined.length}\n${slice || "(no output yet)"}`,
    summary: `bash_output ${jobId} ${statusLabel}`,
  };
}

export async function handleBashKill(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, backgroundJobs } = ctx;
  const jobId = typeof call.arguments["jobId"] === "string" ? call.arguments["jobId"].trim() : "";
  const job = backgroundJobs.get(jobId);
  if (!job) {
    return {
      status: "error",
      content: `No background job found for jobId '${jobId}'.`,
      summary: "job_not_found",
    };
  }
  try {
    job.subprocess.kill();
  } catch {
    // Ignore already exited background job.
  }
  job.done = true;
  backgroundJobs.delete(jobId);
  return {
    status: "ok",
    content: `Killed background job '${jobId}' (${job.command.slice(0, 80)}).`,
    summary: `bash_kill ${jobId}`,
  };
}

export async function handleBash(ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { call, commandText, input, onEvent, signal, turnId } = ctx;
  if (!commandText || commandText.trim().length === 0) {
    return { status: "error", content: "Missing shell command", summary: "invalid_args" };
  }
  const runInBackground = Boolean(call.arguments["run_in_background"]);
  const waitMsBeforeAsync =
    typeof call.arguments["waitMsBeforeAsync"] === "number" &&
    call.arguments["waitMsBeforeAsync"] >= 0
      ? Math.min(60_000, Math.trunc(call.arguments["waitMsBeforeAsync"]))
      : undefined;
  const notificationTimeoutSeconds =
    typeof call.arguments["notificationTimeoutSeconds"] === "number" &&
    call.arguments["notificationTimeoutSeconds"] > 0
      ? Math.trunc(call.arguments["notificationTimeoutSeconds"])
      : undefined;
  const isDaemon = Boolean(call.arguments["isDaemon"]);
  const watchPattern =
    typeof call.arguments["watchPattern"] === "string" &&
    call.arguments["watchPattern"].trim().length > 0
      ? call.arguments["watchPattern"].trim()
      : undefined;
  const watchCooldownSeconds =
    typeof call.arguments["watchCooldownSeconds"] === "number" &&
    call.arguments["watchCooldownSeconds"] >= 0
      ? Math.min(3600, call.arguments["watchCooldownSeconds"])
      : undefined;
  if (ctx.startBackgroundCommand && (runInBackground || waitMsBeforeAsync !== undefined)) {
    const started = await ctx.startBackgroundCommand({
      threadId: input.threadId,
      branchId: input.branchId,
      command: commandText,
      workingDirectory: input.workingDirectory,
      isDaemon,
      waitMsBeforeAsync,
      notificationTimeoutSeconds,
      watchPattern,
      watchCooldownSeconds,
    });
    if (started.finished) {
      ctx.clearReadCache?.();
      const exitCode = started.exitCode ?? 0;
      return {
        status: exitCode === 0 ? "ok" : "error",
        content: started.output || `(exit ${exitCode})`,
        summary: `exit ${exitCode}`,
        exitCode,
      };
    }
    ctx.clearReadCache?.();
    return {
      status: "ok",
      content: `Started background task ${started.taskId} (${started.status ?? "running"})${started.logPath ? `, log: ${started.logPath}` : ""}.`,
      summary: `bg ${started.taskId}`,
    };
  }
  const timeoutMs =
    typeof call.arguments["timeoutMs"] === "number" && call.arguments["timeoutMs"] > 0
      ? Math.min(300_000, Math.trunc(call.arguments["timeoutMs"]))
      : 60_000;
  const activeGuardPath = ctx.getGuardBinaryPath ? ctx.getGuardBinaryPath() : ctx.guardBinaryPath;
  const activeSandboxMode = ctx.getSandboxMode?.() ?? "off";
  const activeShellPrefix = ctx.getShellPrefix ? ctx.getShellPrefix() : undefined;
  const activeEnv = ctx.getEnv ? ctx.getEnv() : undefined;
  const argv = buildShellCommand(commandText, activeGuardPath, activeShellPrefix, {
    mode: activeSandboxMode,
    workspace: input.workingDirectory,
    additionalDirectories: input.additionalDirectories,
  });
  const subprocess = Bun.spawn(argv, {
    cwd: input.workingDirectory,
    env: activeEnv,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  if (runInBackground) {
    const jobId = `bg-${randomUUID().slice(0, 8)}`;
    const job: BackgroundBashJob = {
      jobId,
      command: commandText,
      subprocess,
      stdout: "",
      stderr: "",
      exitCode: null,
      done: false,
      startedAtMs: Date.now(),
    };
    ctx.backgroundJobs.set(jobId, job);
    const pumpStream = async (
      stream: ReadableStream<Uint8Array> | null,
      channel: "stdout" | "stderr",
    ): Promise<void> => {
      if (!stream) {
        return;
      }
      const reader = stream.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          const chunk = decoder.decode(value);
          const nextValue = (channel === "stdout" ? job.stdout : job.stderr) + chunk;
          const capped =
            nextValue.length > MAX_BACKGROUND_OUTPUT_BYTES
              ? nextValue.slice(-MAX_BACKGROUND_OUTPUT_BYTES)
              : nextValue;
          if (channel === "stdout") {
            job.stdout = capped;
          } else {
            job.stderr = capped;
          }
        }
      } catch {
        // Stream closed on termination.
      } finally {
        reader.releaseLock();
      }
    };
    void Promise.all([
      pumpStream(subprocess.stdout, "stdout"),
      pumpStream(subprocess.stderr, "stderr"),
      subprocess.exited.then((code) => {
        job.exitCode = code;
        job.done = true;
      }),
    ]);
    return {
      status: "ok",
      content: `Started background job ${jobId} for: ${commandText.slice(0, 120)}. Use bash_output to inspect or bash_kill to stop.`,
      summary: `started ${jobId}`,
    };
  }

  ctx.setActiveSubprocess(subprocess);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    subprocess.kill();
  }, timeoutMs);
  const abortListener = () => subprocess.kill();
  signal.addEventListener("abort", abortListener, { once: true });

  try {
    const [exitCode, stdoutBytes, stderrBytes] = await Promise.all([
      subprocess.exited,
      new Response(subprocess.stdout).arrayBuffer(),
      new Response(subprocess.stderr).arrayBuffer(),
    ]);
    const stdoutText = ctx.scrubOutputText(decoder.decode(stdoutBytes));
    const stderrText = ctx.scrubOutputText(decoder.decode(stderrBytes));
    if (stdoutText.length > 0) {
      onEvent({
        type: "tool_output",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        callId: call.id,
        stream: "stdout",
        chunk: stdoutText.slice(0, 16_000),
        timestamp: new Date().toISOString(),
      });
    }
    if (stderrText.length > 0) {
      onEvent({
        type: "tool_output",
        threadId: input.threadId,
        branchId: input.branchId,
        turnId,
        callId: call.id,
        stream: "stderr",
        chunk: stderrText.slice(0, 16_000),
        timestamp: new Date().toISOString(),
      });
    }
    const rawCombined = [stdoutText, stderrText].filter(Boolean).join("\n");
    const spilled = spillOversizedBashOutput(
      rawCombined,
      input.threadId,
      call.id,
      ctx.spillDirectory,
    );
    ctx.clearReadCache?.();
    if (timedOut) {
      return {
        status: "error",
        content: `Command timed out after ${timeoutMs}ms\n${spilled.text}`,
        summary: `timeout after ${timeoutMs}ms`,
      };
    }
    return {
      status: exitCode === 0 ? "ok" : "error",
      exitCode,
      content: spilled.text || `(exit ${exitCode})`,
      summary: `exit ${exitCode}`,
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abortListener);
    if (ctx.getActiveSubprocess() === subprocess) {
      ctx.setActiveSubprocess(null);
    }
  }
}

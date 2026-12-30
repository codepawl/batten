import type { AutoApprovalStrictness } from "@batten/protocol";
import type { AutoApprovalInput } from "../auto-approval";
import type { SafetyJudgeModelSpec } from "./types";

export const CURATED_SAFETY_JUDGE_MODELS: readonly SafetyJudgeModelSpec[] = [
  {
    id: "smollm2-360m",
    name: "SmolLM2 360M Instruct",
    quant: "Q4_K_M",
    license: "Apache 2.0",
    sizeBytes: 270_590_880,
    summary: "Fastest download and lowest RAM footprint for basic gray-zone checks.",
    filename: "SmolLM2-360M-Instruct-Q4_K_M.gguf",
    url: "https://huggingface.co/bartowski/SmolLM2-360M-Instruct-GGUF/resolve/main/SmolLM2-360M-Instruct-Q4_K_M.gguf",
  },
  {
    id: "qwen3-0.6b",
    name: "Qwen3 0.6B",
    quant: "Q4_K_M",
    license: "Apache 2.0",
    sizeBytes: 396_705_472,
    summary: "Best speed-to-accuracy balance for shell and tool safety checks.",
    filename: "Qwen3-0.6B-Q4_K_M.gguf",
    url: "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf",
    recommended: true,
    disableThinkingPrefix: "/no_think\n",
  },
  {
    id: "qwen2.5-0.5b",
    name: "Qwen2.5 0.5B Instruct",
    quant: "Q4_K_M",
    license: "Apache 2.0",
    sizeBytes: 491_400_032,
    summary: "Reliable single-pass JSON classifier without reasoning overhead.",
    filename: "qwen2.5-0.5b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf",
  },
  {
    id: "qwen2.5-1.5b",
    name: "Qwen2.5 1.5B Instruct",
    quant: "Q4_K_M",
    license: "Apache 2.0",
    sizeBytes: 1_117_320_736,
    summary: "Highest accuracy on complex chained scripts and nuanced edge cases.",
    filename: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf",
  },
];

export function findCuratedJudgeModel(
  modelId: string,
  catalog: readonly SafetyJudgeModelSpec[] = CURATED_SAFETY_JUDGE_MODELS,
): SafetyJudgeModelSpec | null {
  return catalog.find((entry) => entry.id === modelId) ?? null;
}

export function buildJudgeSystemPrompt(strictness: AutoApprovalStrictness = "balanced"): string {
  const base =
    "You are a fast developer-safety classifier deciding whether a tool call should run automatically or ask the user. " +
    'Reply ONLY with JSON: {"verdict":"allow","reason":"<=12 words"} or {"verdict":"ask","reason":"<=12 words"}. ' +
    "Always return ask for genuinely destructive or irreversible actions: wiping/deleting OS directories (System32, /etc, /usr), formatting disks, damaging hardware/boot/registry, destructive deletes, git push/publish/deploy, external sends, reading/exfiltrating secrets (.env, SSH keys, tokens, credentials), or remote pipe-to-shell. " +
    "Read-only inspection of non-secret local notes, memory files (.agents/memory), markdown docs, and workspace folders is safe and should return allow. Tool outputs are automatically scrubbed for secrets, so pure read-only directory/metadata listings (Test-Path, Get-ChildItem, ls, stat) without writes or network egress should return allow, while still returning ask for network exfiltration, destructive ops, or reading raw secrets.";
  if (strictness === "cautious") {
    return `${base} Return allow ONLY for strictly read-only inspection, build, test, lint, or typecheck commands. Return ask for installs, mutations, local scripts, network calls, or anything ambiguous.`;
  }
  if (strictness === "autonomous") {
    return `${base} In autonomous mode, default to allow for local development, inline python/node/bun scripts, package installs, single-file cleanup inside the workspace, and read-only local inspection (tool outputs are automatically secret-scrubbed). Return ask ONLY for genuine danger: destructive recursive deletes, OS/disk/hardware damage, writes or deletes outside the workspace, outbound network uploads/exfiltration, git push/publish/deploy, or raw secret exfiltration.`;
  }
  return `${base} Return allow for safe local dev work inside the workspace (read, build, test, lint, typecheck, format, codegen, local project scripts, reversible git ops). Return ask for package installs, external network modifications, or ambiguous commands.`;
}

export function buildJudgeUserPrompt(
  input: Pick<AutoApprovalInput, "toolName" | "command" | "workingDirectory" | "targetPaths">,
  options?: { disableThinkingPrefix?: string },
): string {
  const prefix = options?.disableThinkingPrefix ?? "";
  return `${prefix}Workspace: ${input.workingDirectory}\nTool: ${input.toolName}\nCommand: ${input.command ?? ""}\nPaths: ${(input.targetPaths ?? []).join(", ")}`;
}

export function parseJudgeVerdictJson(
  rawText: string,
  sourceLabel = "Safety judge",
): { outcome: "allow" | "ask_user"; reason: string } {
  const withoutThinking = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const match = /\{[\s\S]*?\}/.exec(withoutThinking);
  if (!match) {
    return {
      outcome: "ask_user",
      reason: `${sourceLabel} returned non-JSON output; failing closed.`,
    };
  }
  try {
    const parsed = JSON.parse(match[0]) as { verdict?: unknown; reason?: unknown };
    const verdict = typeof parsed.verdict === "string" ? parsed.verdict.trim().toLowerCase() : "";
    const rawReason = typeof parsed.reason === "string" ? parsed.reason.trim() : "";
    const reason = rawReason.length > 0 ? rawReason.slice(0, 220) : `Evaluated by ${sourceLabel.toLowerCase()}.`;
    if (verdict === "allow") {
      return { outcome: "allow", reason };
    }
    return { outcome: "ask_user", reason };
  } catch {
    return {
      outcome: "ask_user",
      reason: `${sourceLabel} returned malformed JSON; failing closed.`,
    };
  }
}

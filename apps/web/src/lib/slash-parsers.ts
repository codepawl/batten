export interface ParsedLoopCommand {
  ok: true;
  cronExpression: string;
  prompt: string;
  executionMode: "in_thread" | "isolated";
  expiresInHours: number | null;
}

export interface ParsedGoalCommand {
  ok: true;
  goal: string;
  replayFork: boolean;
  maxRounds?: number;
  maxBudgetUsd?: number;
  maxDurationMinutes?: number;
}

export interface ParsedSwarmCommand {
  ok: true;
  goal: string;
  maxParallelWorkers?: number;
  preset?: "guided_auto" | "builder_balanced" | "pro_custom";
  plannerProviderId?: string;
  plannerModel?: string;
  workerProviderId?: string;
  workerModel?: string;
  verifierProviderId?: string;
  verifierModel?: string;
}

export interface SlashParseError {
  ok: false;
  error: string;
}

function intervalToCron(token: string, now: Date): string | null {
  const match = /^(\d+)([mhd])$/i.exec(token.trim());
  if (!match) {
    return null;
  }
  const amount = Number.parseInt(match[1] ?? "0", 10);
  const unit = (match[2] ?? "").toLowerCase();
  if (!Number.isInteger(amount) || amount <= 0) {
    return null;
  }
  if (unit === "m") {
    if (amount > 59) {
      return null;
    }
    return amount === 1 ? "* * * * *" : `*/${amount} * * * *`;
  }
  if (unit === "h") {
    if (amount > 23) {
      return null;
    }
    return amount === 1 ? "0 * * * *" : `0 */${amount} * * *`;
  }
  if (unit === "d") {
    if (amount > 30) {
      return null;
    }
    const minute = now.getMinutes();
    const hour = now.getHours();
    return amount === 1 ? `${minute} ${hour} * * *` : `${minute} ${hour} */${amount} * *`;
  }
  return null;
}

export function parseLoopSlashCommand(
  rawText: string,
  now: Date = new Date(),
): ParsedLoopCommand | SlashParseError {
  const body = rawText.trim().replace(/^\/loop\b/i, "").trim();
  if (!body) {
    return {
      ok: false,
      error: "Usage: /loop <interval e.g. 5m|1h|1d> [--isolated|--in-thread] [--no-expire] <prompt>",
    };
  }
  const tokens = body.split(/\s+/);
  let executionMode: "in_thread" | "isolated" = "isolated";
  let expiresInHours: number | null = 72;
  let cronExpression: string | null = null;
  const promptParts: string[] = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (promptParts.length === 0) {
      if (token === "--isolated") {
        executionMode = "isolated";
        continue;
      }
      if (token === "--in-thread") {
        executionMode = "in_thread";
        continue;
      }
      if (token === "--no-expire") {
        expiresInHours = null;
        continue;
      }
      if (cronExpression === null) {
        const parsedCron = intervalToCron(token, now);
        if (parsedCron) {
          cronExpression = parsedCron;
          continue;
        }
        return {
          ok: false,
          error: `Invalid interval '${token}'. Use e.g. 5m, 15m, 1h, or 1d.`,
        };
      }
    }
    promptParts.push(token);
  }

  if (!cronExpression) {
    return {
      ok: false,
      error: "Missing interval. Example: /loop 5m check CI status",
    };
  }
  const prompt = promptParts.join(" ").trim();
  if (!prompt) {
    return {
      ok: false,
      error: "Missing prompt after interval. Example: /loop 5m check CI status",
    };
  }

  return {
    ok: true,
    cronExpression,
    prompt,
    executionMode,
    expiresInHours,
  };
}

export function parseGoalSlashCommand(
  rawText: string,
): ParsedGoalCommand | SlashParseError {
  const body = rawText.trim().replace(/^\/goal\b/i, "").trim();
  if (!body) {
    return {
      ok: false,
      error: "Usage: /goal [--fork] [--rounds N] [--budget USD] [--minutes N] <objective>",
    };
  }
  const tokens = body.split(/\s+/);
  let replayFork = false;
  let maxRounds: number | undefined;
  let maxBudgetUsd: number | undefined;
  let maxDurationMinutes: number | undefined;
  const objectiveParts: string[] = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (objectiveParts.length === 0) {
      if (token === "--fork") {
        replayFork = true;
        continue;
      }
      if (token === "--rounds" && index + 1 < tokens.length) {
        const parsed = Number.parseInt(tokens[index + 1]!, 10);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20) {
          return { ok: false, error: "--rounds must be an integer between 1 and 20." };
        }
        maxRounds = parsed;
        index += 1;
        continue;
      }
      if (token === "--budget" && index + 1 < tokens.length) {
        const parsed = Number.parseFloat(tokens[index + 1]!);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          return { ok: false, error: "--budget must be a positive USD number." };
        }
        maxBudgetUsd = parsed;
        index += 1;
        continue;
      }
      if (token === "--minutes" && index + 1 < tokens.length) {
        const parsed = Number.parseFloat(tokens[index + 1]!);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          return { ok: false, error: "--minutes must be a positive number." };
        }
        maxDurationMinutes = parsed;
        index += 1;
        continue;
      }
    }
    objectiveParts.push(token);
  }

  const goal = objectiveParts.join(" ").trim();
  if (!goal) {
    return {
      ok: false,
      error: "Missing goal objective after flags.",
    };
  }
  return {
    ok: true,
    goal,
    replayFork,
    ...(maxRounds !== undefined ? { maxRounds } : {}),
    ...(maxBudgetUsd !== undefined ? { maxBudgetUsd } : {}),
    ...(maxDurationMinutes !== undefined ? { maxDurationMinutes } : {}),
  };
}

function splitProviderModel(token: string): { providerId: string; model?: string } {
  const colonIndex = token.indexOf(":");
  if (colonIndex <= 0) {
    return { providerId: token.trim() };
  }
  const providerId = token.slice(0, colonIndex).trim();
  const model = token.slice(colonIndex + 1).trim();
  return model ? { providerId, model } : { providerId };
}

export function parseSwarmSlashCommand(
  rawText: string,
): ParsedSwarmCommand | SlashParseError {
  const body = rawText.trim().replace(/^\/swarm\b/i, "").trim();
  if (!body) {
    return {
      ok: false,
      error:
        "Usage: /swarm [--workers N] [--preset guided|balanced|pro] [--planner provider[:model]] [--worker provider[:model]] [--verifier provider[:model]] <goal>",
    };
  }
  const tokens = body.split(/\s+/);
  let maxParallelWorkers: number | undefined;
  let preset: ParsedSwarmCommand["preset"];
  let plannerProviderId: string | undefined;
  let plannerModel: string | undefined;
  let workerProviderId: string | undefined;
  let workerModel: string | undefined;
  let verifierProviderId: string | undefined;
  let verifierModel: string | undefined;
  const goalParts: string[] = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (goalParts.length === 0) {
      if (token === "--workers" && index + 1 < tokens.length) {
        const parsed = Number.parseInt(tokens[index + 1]!, 10);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 6) {
          return { ok: false, error: "--workers must be an integer between 1 and 6." };
        }
        maxParallelWorkers = parsed;
        index += 1;
        continue;
      }
      if (token === "--preset" && index + 1 < tokens.length) {
        const presetToken = (tokens[index + 1] ?? "").toLowerCase();
        if (presetToken === "guided" || presetToken === "guided_auto") {
          preset = "guided_auto";
        } else if (presetToken === "balanced" || presetToken === "builder_balanced") {
          preset = "builder_balanced";
        } else if (presetToken === "pro" || presetToken === "pro_custom") {
          preset = "pro_custom";
        } else {
          return { ok: false, error: "--preset must be guided, balanced, or pro." };
        }
        index += 1;
        continue;
      }
      if (token === "--planner" && index + 1 < tokens.length) {
        const parsed = splitProviderModel(tokens[index + 1]!);
        plannerProviderId = parsed.providerId;
        plannerModel = parsed.model;
        index += 1;
        continue;
      }
      if (token === "--worker" && index + 1 < tokens.length) {
        const parsed = splitProviderModel(tokens[index + 1]!);
        workerProviderId = parsed.providerId;
        workerModel = parsed.model;
        index += 1;
        continue;
      }
      if (token === "--verifier" && index + 1 < tokens.length) {
        const parsed = splitProviderModel(tokens[index + 1]!);
        verifierProviderId = parsed.providerId;
        verifierModel = parsed.model;
        index += 1;
        continue;
      }
    }
    goalParts.push(token);
  }

  const goal = goalParts.join(" ").trim();
  if (!goal) {
    return { ok: false, error: "Missing swarm goal after flags." };
  }
  return {
    ok: true,
    goal,
    ...(maxParallelWorkers !== undefined ? { maxParallelWorkers } : {}),
    ...(preset ? { preset } : {}),
    ...(plannerProviderId ? { plannerProviderId } : {}),
    ...(plannerModel ? { plannerModel } : {}),
    ...(workerProviderId ? { workerProviderId } : {}),
    ...(workerModel ? { workerModel } : {}),
    ...(verifierProviderId ? { verifierProviderId } : {}),
    ...(verifierModel ? { verifierModel } : {}),
  };
}

import type { AppSettings, ExperienceProfile } from "@batten/protocol";
import type { SettingsTab } from "./types";

export interface ExperienceProfileMeta {
  id: ExperienceProfile;
  label: string;
  tagline: string;
  highlights: [string, string, string];
  recommendedSettings: Partial<
    Pick<
      AppSettings,
      | "autoVerifyAfterEdit"
      | "defaultMode"
      | "autoApprovalStrictness"
      | "confirmMoveThreadBetweenProjects"
      | "chatWidth"
    >
  >;
}

export interface GuidedStarterPrompt {
  id: string;
  title: string;
  description: string;
  prompt: string;
}

export const EXPERIENCE_PROFILE_ORDER: readonly ExperienceProfile[] = [
  "guided",
  "builder",
  "pro",
];

export const EXPERIENCE_PROFILE_META: Record<ExperienceProfile, ExperienceProfileMeta> = {
  guided: {
    id: "guided",
    label: "Guided",
    tagline: "Plain language, safer defaults, and starter templates for non-specialists.",
    highlights: [
      "Starter cards and plain-language summaries",
      "Auto-verify and balanced safety checks enabled",
      "Hides deep harness settings until you ask",
    ],
    recommendedSettings: {
      autoVerifyAfterEdit: true,
      defaultMode: "auto",
      autoApprovalStrictness: "balanced",
      confirmMoveThreadBetweenProjects: true,
      chatWidth: "compact",
    },
  },
  builder: {
    id: "builder",
    label: "Builder",
    tagline: "Balanced defaults with live diffs, tasks, goals, and background checks.",
    highlights: [
      "Core slash actions and visual diff workflow",
      "Balanced safety checks with clear summaries",
      "Compact settings with quick access to all tabs",
    ],
    recommendedSettings: {
      autoVerifyAfterEdit: true,
      defaultMode: "auto",
      autoApprovalStrictness: "balanced",
      confirmMoveThreadBetweenProjects: true,
      chatWidth: "default",
    },
  },
  pro: {
    id: "pro",
    label: "Pro",
    tagline: "Full harness controls, telemetry, cross-session tools, and terse output.",
    highlights: [
      "All 12 settings tabs and every slash command",
      "Full receipts, traces, tokens, and cost metrics",
      "Autonomous safety preset and wider reading pane",
    ],
    recommendedSettings: {
      autoVerifyAfterEdit: true,
      defaultMode: "auto",
      autoApprovalStrictness: "autonomous",
      confirmMoveThreadBetweenProjects: false,
      chatWidth: "wide",
    },
  },
};

export function getExperienceProfileMeta(profile: ExperienceProfile): ExperienceProfileMeta {
  return EXPERIENCE_PROFILE_META[profile];
}

export const GUIDED_STARTER_PROMPTS: readonly GuidedStarterPrompt[] = [
  {
    id: "build-app",
    title: "Build an app or page",
    description: "Describe an idea and let batten plan, build, and test it.",
    prompt:
      "Build a clean web app for ... Ask me 1 quick question first if anything is unclear, then build and verify it.",
  },
  {
    id: "fix-problem",
    title: "Fix a problem in this folder",
    description: "Find what is broken, make a minimal fix, and check it works.",
    prompt:
      "Inspect this folder, find why ... is not working, fix it safely, and verify the result.",
  },
  {
    id: "explain-folder",
    title: "Explain this folder",
    description: "Get a plain-language summary of what files do and how to run them.",
    prompt:
      "Read the main files in this folder and explain in plain language what this project does and how to run it.",
  },
  {
    id: "safety-check",
    title: "Safety check before sharing",
    description: "Scan for leaked keys, broken files, or mistakes before publishing.",
    prompt:
      "Check this project for leaked secrets, broken files, or obvious mistakes before I share or publish it.",
  },
];

const GUIDED_SLASH_COMMANDS = new Set(["/undo", "/checks", "/new", "/clear", "/settings"]);
const BUILDER_SLASH_COMMANDS = new Set([
  "/code",
  "/research",
  "/goal",
  "/swarm",
  "/loop",
  "/checks",
  "/review",
  "/undo",
  "/redo",
  "/compact",
  "/tasks",
  "/new",
  "/settings",
  "/clear",
]);

export function isSlashActionDefaultVisible(
  command: string,
  profile: ExperienceProfile,
): boolean {
  if (profile === "pro") {
    return true;
  }
  if (profile === "guided") {
    return GUIDED_SLASH_COMMANDS.has(command);
  }
  return BUILDER_SLASH_COMMANDS.has(command);
}

const GUIDED_SETTINGS_TABS = new Set<SettingsTab>([
  "general",
  "providers",
  "appearance",
  "notifications",
  "permissions",
]);

const BUILDER_HIDDEN_SETTINGS_TABS = new Set<SettingsTab>(["environments", "storage"]);

export function isSettingsTabVisible(
  tab: SettingsTab,
  profile: ExperienceProfile,
  showAll: boolean,
): boolean {
  if (showAll || profile === "pro") {
    return true;
  }
  if (profile === "guided") {
    return GUIDED_SETTINGS_TABS.has(tab);
  }
  return !BUILDER_HIDDEN_SETTINGS_TABS.has(tab);
}

export function isAdvancedGeneralSettingVisible(
  profile: ExperienceProfile,
  showAdvanced: boolean,
): boolean {
  return profile !== "guided" || showAdvanced;
}

export function formatGuidedReceiptSummary(receipt: {
  filesEdited?: Array<{ path: string }>;
  verifyStatus?: "passed" | "failed" | "unverified" | "skipped" | "none" | null;
  commandsRun?: Array<{ exitCode?: number | null }>;
}): string {
  const parts: string[] = [];
  const editedCount = receipt.filesEdited?.length ?? 0;
  if (editedCount > 0) {
    parts.push(`Updated ${editedCount} ${editedCount === 1 ? "file" : "files"}`);
  }
  if (receipt.verifyStatus === "passed") {
    parts.push("checks passed");
  } else if (receipt.verifyStatus === "failed") {
    parts.push("checks need attention");
  } else if ((receipt.commandsRun?.length ?? 0) > 0) {
    const hasFailure = (receipt.commandsRun ?? []).some(
      (entry) => typeof entry.exitCode === "number" && entry.exitCode !== 0,
    );
    parts.push(hasFailure ? "some commands failed" : "commands finished");
  }
  return parts.length > 0 ? parts.join(", ") : "Completed";
}

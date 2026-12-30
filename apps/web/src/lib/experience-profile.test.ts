import { describe, expect, test } from "bun:test";
import {
  EXPERIENCE_PROFILE_ORDER,
  formatGuidedReceiptSummary,
  getExperienceProfileMeta,
  GUIDED_STARTER_PROMPTS,
  isAdvancedGeneralSettingVisible,
  isSettingsTabVisible,
  isSlashActionDefaultVisible,
} from "./experience-profile";

describe("experience-profile helpers", () => {
  test("defines metadata and recommended defaults for all 3 profiles", () => {
    expect(EXPERIENCE_PROFILE_ORDER).toEqual(["guided", "builder", "pro"]);
    expect(getExperienceProfileMeta("guided").label).toBe("Guided");
    expect(getExperienceProfileMeta("builder").label).toBe("Builder");
    expect(getExperienceProfileMeta("pro").label).toBe("Pro");
    expect(getExperienceProfileMeta("guided").recommendedSettings.autoVerifyAfterEdit).toBe(true);
    expect(getExperienceProfileMeta("pro").recommendedSettings.autoApprovalStrictness).toBe(
      "autonomous",
    );
    expect(GUIDED_STARTER_PROMPTS).toHaveLength(4);
  });

  test("filters default slash commands by experience profile", () => {
    expect(isSlashActionDefaultVisible("/undo", "guided")).toBe(true);
    expect(isSlashActionDefaultVisible("/checks", "guided")).toBe(true);
    expect(isSlashActionDefaultVisible("/schedule", "guided")).toBe(false);
    expect(isSlashActionDefaultVisible("/goal", "builder")).toBe(true);
    expect(isSlashActionDefaultVisible("/schedule", "builder")).toBe(false);
    expect(isSlashActionDefaultVisible("/schedule", "pro")).toBe(true);
  });

  test("filters settings tabs without locking out users when showAll is true", () => {
    expect(isSettingsTabVisible("providers", "guided", false)).toBe(true);
    expect(isSettingsTabVisible("mcp", "guided", false)).toBe(false);
    expect(isSettingsTabVisible("mcp", "guided", true)).toBe(true);
    expect(isSettingsTabVisible("environments", "builder", false)).toBe(false);
    expect(isSettingsTabVisible("environments", "builder", true)).toBe(true);
    expect(isSettingsTabVisible("memory", "guided", false)).toBe(false);
    expect(isSettingsTabVisible("memory", "guided", true)).toBe(true);
    expect(isSettingsTabVisible("memory", "builder", false)).toBe(true);
    expect(isSettingsTabVisible("memory", "pro", false)).toBe(true);
    expect(isSettingsTabVisible("environments", "pro", false)).toBe(true);
    expect(isAdvancedGeneralSettingVisible("guided", false)).toBe(false);
    expect(isAdvancedGeneralSettingVisible("guided", true)).toBe(true);
    expect(isAdvancedGeneralSettingVisible("builder", false)).toBe(true);
  });

  test("formats plain-language Guided receipt summaries", () => {
    expect(
      formatGuidedReceiptSummary({
        filesEdited: [{ path: "a.ts" }, { path: "b.ts" }],
        verifyStatus: "passed",
      }),
    ).toBe("Updated 2 files, checks passed");
    expect(
      formatGuidedReceiptSummary({
        filesEdited: [{ path: "a.ts" }],
        verifyStatus: "failed",
      }),
    ).toBe("Updated 1 file, checks need attention");
    expect(formatGuidedReceiptSummary({})).toBe("Completed");
  });
});

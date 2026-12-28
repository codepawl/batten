import { describe, expect, test } from "bun:test";
import { parseAlwaysAllowRuleDisplay } from "./always-allow-display";

describe("parseAlwaysAllowRuleDisplay", () => {
  test("parses prefix, cmd, and tool keys into concise scope labels", () => {
    expect(parseAlwaysAllowRuleDisplay({ key: "prefix:git status" })).toEqual({
      scopeLabel: "Prefix",
      summaryText: "git status",
      fullPattern: "git status",
      isLong: false,
    });
    expect(parseAlwaysAllowRuleDisplay({ key: "cmd:bun test" })).toEqual({
      scopeLabel: "Command",
      summaryText: "bun test",
      fullPattern: "bun test",
      isLong: false,
    });
    expect(parseAlwaysAllowRuleDisplay({ key: "tool:read_file" })).toEqual({
      scopeLabel: "Tool",
      summaryText: "read_file",
      fullPattern: "read_file",
      isLong: false,
    });
  });

  test("formats long classifier rules without duplicating raw prefix and marks isLong", () => {
    const longCommand =
      '$m="$env:userprofile\\.agents\\memory"; if (test-path $m) { get-childitem $m -recurse -file | sort-object lastwritetime -descending }';
    const parsed = parseAlwaysAllowRuleDisplay({
      key: `rule:classifier:cmd:${longCommand}`,
      label: `Allow (classifier): ${longCommand}`,
    });
    expect(parsed.scopeLabel).toBe("Auto-approved");
    expect(parsed.fullPattern).toBe(longCommand);
    expect(parsed.isLong).toBe(true);
  });

  test("handles guard prefix rules with wildcard suffix", () => {
    const parsed = parseAlwaysAllowRuleDisplay({ key: "rule:guard:prefix:cargo build" });
    expect(parsed.scopeLabel).toBe("guard");
    expect(parsed.fullPattern).toBe("cargo build*");
    expect(parsed.isLong).toBe(false);
  });
});

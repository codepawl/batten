export interface AlwaysAllowRuleDisplay {
  scopeLabel: string;
  summaryText: string;
  fullPattern: string;
  isLong: boolean;
}

const LONG_RULE_THRESHOLD = 76;

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function parseAlwaysAllowRuleDisplay(entry: {
  key: string;
  label?: string;
}): AlwaysAllowRuleDisplay {
  const rawKey = entry.key.trim();
  let scopeLabel = "Rule";
  let fullPattern = entry.label?.trim() || rawKey;

  if (rawKey.startsWith("prefix:")) {
    scopeLabel = "Prefix";
    fullPattern = rawKey.slice("prefix:".length).trim();
  } else if (rawKey.startsWith("cmd:")) {
    scopeLabel = "Command";
    fullPattern = rawKey.slice("cmd:".length).trim();
  } else if (rawKey.startsWith("tool:")) {
    scopeLabel = "Tool";
    fullPattern = rawKey.slice("tool:".length).trim();
  } else {
    const ruleMatch = /^rule:([^:]+):(prefix|cmd|paths|tool):([\s\S]*)$/.exec(rawKey);
    if (ruleMatch) {
      const ruleName = (ruleMatch[1] ?? "rule").trim();
      const kind = ruleMatch[2] ?? "cmd";
      const value = (ruleMatch[3] ?? "").trim();
      scopeLabel = ruleName === "classifier" ? "Auto-approved" : ruleName;
      fullPattern = kind === "prefix" ? `${value}*` : value;
    }
  }

  const summaryText = collapseWhitespace(fullPattern);
  return {
    scopeLabel,
    summaryText,
    fullPattern,
    isLong: summaryText.length > LONG_RULE_THRESHOLD,
  };
}

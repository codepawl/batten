import { describe, expect, test } from "bun:test";
import { collectRuntimeSecrets, hashSecretTag, scrubSecrets } from "./secret-scrubber";

describe("secret-scrubber", () => {
  test("redacts exact runtime secrets deterministically with 6-char sha256 tags", () => {
    const firstToken = ["nuc", "ak", "alpha0123456789"].join("_");
    const secondToken = ["daemon", "tok", "beta9876543210"].join("_");
    const sample = `first=${firstToken} again=${firstToken} other=${secondToken}`;

    const result = scrubSecrets(sample, {
      exactSecrets: [
        { name: "OPENMATH_API_KEY", value: firstToken },
        { name: "DAEMON_TOKEN", value: secondToken },
        { name: "SHORT_VAL", value: "abc123" },
      ],
    });

    const firstTag = hashSecretTag(firstToken);
    const secondTag = hashSecretTag(secondToken);
    expect(firstTag).toHaveLength(6);
    expect(firstTag).not.toBe(secondTag);
    expect(result.redactedCount).toBe(3);
    expect(result.text).toBe(
      `first=[REDACTED:OPENMATH_API_KEY#${firstTag}] again=[REDACTED:OPENMATH_API_KEY#${firstTag}] other=[REDACTED:DAEMON_TOKEN#${secondTag}]`,
    );
    expect(result.text).not.toContain(firstToken);
    expect(result.text).not.toContain(secondToken);
  });

  test("redacts PEM private key blocks and lone headers", () => {
    const block = [
      ["-----BEGIN ", "PRIVATE KEY-----"].join(""),
      "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSk",
      ["-----END ", "PRIVATE KEY-----"].join(""),
    ].join("\n");
    const sample = `before\n${block}\nafter\n${["-----BEGIN RSA ", "PRIVATE KEY-----"].join("")}`;
    const result = scrubSecrets(sample);

    expect(result.redactedCount).toBe(2);
    expect(result.text).not.toContain("MIIEvgIBADAN");
    expect(result.text).not.toContain("BEGIN RSA PRIVATE KEY");
    expect(result.text).toContain(`[REDACTED:PRIVATE_KEY#${hashSecretTag(block)}]`);
  });

  test("redacts known provider key formats", () => {
    const openaiKey = ["sk", "proj", "0123456789abcdefghij1234"].join("-");
    const anthropicKey = ["sk", "ant", "0123456789abcdefghij1234"].join("-");
    const githubToken = ["ghp", "0123456789abcdefghij0123456789ab"].join("_");
    const googleKey = ["AIza", "0123456789abcdefghij0123456789abcde"].join("");
    const awsKey = ["AKIA", "0123456789ABCDEF"].join("");
    const slackToken = ["xoxb", "0123456789", "abcdefghij0123456789"].join("-");

    const sample = [openaiKey, anthropicKey, githubToken, googleKey, awsKey, slackToken].join("\n");
    const result = scrubSecrets(sample);

    expect(result.redactedCount).toBe(6);
    expect(result.text).toContain(`[REDACTED:OPENAI_KEY#${hashSecretTag(openaiKey)}]`);
    expect(result.text).toContain(`[REDACTED:ANTHROPIC_KEY#${hashSecretTag(anthropicKey)}]`);
    expect(result.text).toContain(`[REDACTED:GITHUB_TOKEN#${hashSecretTag(githubToken)}]`);
    expect(result.text).toContain(`[REDACTED:GOOGLE_API_KEY#${hashSecretTag(googleKey)}]`);
    expect(result.text).toContain(`[REDACTED:AWS_ACCESS_KEY#${hashSecretTag(awsKey)}]`);
    expect(result.text).toContain(`[REDACTED:SLACK_TOKEN#${hashSecretTag(slackToken)}]`);
  });

  test("scrubs generic secret assignments while preserving key name, separator, and quotes", () => {
    const customSecret = "super_real_value_987654";
    const sample = [
      `MY_CUSTOM_API_KEY="${customSecret}"`,
      "db_password: anotherSecretValue1234",
      "NORMAL_SETTING=some_regular_long_config_value",
      "API_KEY=your_example_key_here",
      "AUTH_TOKEN=process.env.AUTH_TOKEN_VALUE",
      "API_SECRET=aaaaaaaaaaaaaaaaaaaaaaaa",
      "SHORT_KEY=abc123",
    ].join("\n");

    const result = scrubSecrets(sample);
    expect(result.text).toContain(
      `MY_CUSTOM_API_KEY="[REDACTED:SECRET#${hashSecretTag(customSecret)}]"`,
    );
    expect(result.text).toContain(
      `db_password: [REDACTED:SECRET#${hashSecretTag("anotherSecretValue1234")}]`,
    );
    expect(result.text).toContain("NORMAL_SETTING=some_regular_long_config_value");
    expect(result.text).toContain("API_KEY=your_example_key_here");
    expect(result.text).toContain("AUTH_TOKEN=process.env.AUTH_TOKEN_VALUE");
    expect(result.text).toContain("API_SECRET=aaaaaaaaaaaaaaaaaaaaaaaa");
    expect(result.text).toContain("SHORT_KEY=abc123");
    expect(result.text).not.toContain(customSecret);
  });

  test("collectRuntimeSecrets gathers extra secrets >= 8 chars and matching env keys >= 12 chars", () => {
    const entries = collectRuntimeSecrets(
      {
        OPENAI_API_KEY: "env_openai_value_123",
        SHORT_TOKEN: "short12",
        HOME: "/tmp/some-very-long-home-path",
        SERVICE_PASSWORD: "env_password_12345",
      },
      {
        DAEMON_TOKEN: "tok12345",
        TINY: "1234567",
      },
    );

    expect(entries).toEqual([
      { name: "DAEMON_TOKEN", value: "tok12345" },
      { name: "OPENAI_API_KEY", value: "env_openai_value_123" },
      { name: "SERVICE_PASSWORD", value: "env_password_12345" },
    ]);
  });
});

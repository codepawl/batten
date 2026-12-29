import { describe, expect, test } from "bun:test";
import { highlightShellCommandHtml, shouldUseCliHighlighter } from "./shell-highlight";

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

describe("shell-highlight", () => {
  test("highlights uv command, flags, and numeric args while preserving raw text", () => {
    const cmd = "uv run --no-project python plasma.py -e tunnel --fps 60";
    expect(shouldUseCliHighlighter(cmd, "powershell")).toBe(true);
    expect(shouldUseCliHighlighter(cmd, "bash")).toBe(true);
    const html = highlightShellCommandHtml(cmd);
    expect(html).toContain('color:var(--shiki-token-function)">uv</span>');
    expect(html).toContain('color:var(--shiki-token-parameter)">--no-project</span>');
    expect(html).toContain('color:var(--shiki-token-parameter)">-e</span>');
    expect(html).toContain('color:var(--shiki-token-parameter)">--fps</span>');
    expect(html).toContain('color:var(--shiki-token-constant)">60</span>');
    expect(stripTags(html)).toBe(cmd);
  });

  test("highlights git command, quoted strings, and flags", () => {
    const cmd = 'git commit -m "feat: add pty" --amend';
    const html = highlightShellCommandHtml(cmd);
    expect(html).toContain('color:var(--shiki-token-function)">git</span>');
    expect(html).toContain('color:var(--shiki-token-parameter)">-m</span>');
    expect(html).toContain('color:var(--shiki-token-string)">&quot;feat: add pty&quot;</span>');
    expect(html).toContain('color:var(--shiki-token-parameter)">--amend</span>');
    expect(stripTags(html)).toBe(cmd);
  });

  test("highlights piped PowerShell cmdlets, parameters, operators, and numbers", () => {
    const cmd = "Get-ChildItem -Recurse | Select-Object -First 5";
    const html = highlightShellCommandHtml(cmd);
    expect(html).toContain('color:var(--shiki-token-function)">Get-ChildItem</span>');
    expect(html).toContain('color:var(--shiki-token-parameter)">-Recurse</span>');
    expect(html).toContain('color:var(--shiki-token-keyword)">|</span>');
    expect(html).toContain('color:var(--shiki-token-function)">Select-Object</span>');
    expect(html).toContain('color:var(--shiki-token-parameter)">-First</span>');
    expect(html).toContain('color:var(--shiki-token-constant)">5</span>');
    expect(stripTags(html)).toBe(cmd);
  });

  test("defers real scripts with control flow or braces to Shiki", () => {
    expect(shouldUseCliHighlighter("function Foo { Write-Output 'hi' }", "powershell")).toBe(false);
    expect(shouldUseCliHighlighter("if ($x -eq 1) {\n  echo ok\n}", "powershell")).toBe(false);
    expect(shouldUseCliHighlighter("const x = 1;", "typescript")).toBe(false);
  });
});

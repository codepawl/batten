const CLI_LANGS = new Set(["bash", "powershell", "bat"]);

const SCRIPT_KEYWORD_RE = /\b(?:function|param|foreach|while|until|elif|esac|done|fi|trap|class)\b/i;
const SCRIPT_BLOCK_START_RE = /^\s*(?:if|for|switch|try|catch)\b/m;
const PROMPT_RE = /^(PS\s+[^>]+>\s*|PS>\s*|\$\s+)/;
const WRAPPER_COMMANDS = new Set(["sudo", "env", "time", "nohup", "command", "exec"]);
const NUMBER_RE = /^\d+(?:\.\d+)?$/;
const FLAG_WITH_VALUE_RE = /^(--?[a-zA-Z0-9][a-zA-Z0-9_-]*)=([\s\S]*)$/;
const FLAG_RE = /^(?:--?[a-zA-Z0-9][a-zA-Z0-9_-]*|\/[a-zA-Z?][a-zA-Z0-9_-]*)$/;
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function wrapToken(text: string, cssVar: string | null): string {
  const escaped = escapeHtml(text);
  if (!cssVar) {
    return escaped;
  }
  return `<span style="color:var(${cssVar})">${escaped}</span>`;
}

export function shouldUseCliHighlighter(code: string, lang: string): boolean {
  if (!CLI_LANGS.has(lang)) {
    return false;
  }
  if (!code.trim()) {
    return false;
  }
  if (SCRIPT_KEYWORD_RE.test(code) || SCRIPT_BLOCK_START_RE.test(code) || /[{}]/.test(code)) {
    return false;
  }
  return true;
}

function highlightLine(line: string): string {
  if (!line) {
    return "";
  }
  let index = 0;
  const parts: string[] = [];

  const leadingWsMatch = line.match(/^\s+/);
  if (leadingWsMatch) {
    parts.push(escapeHtml(leadingWsMatch[0]));
    index = leadingWsMatch[0].length;
  }

  const afterIndent = line.slice(index);
  if (afterIndent.startsWith("#")) {
    parts.push(wrapToken(afterIndent, "--shiki-token-comment"));
    return parts.join("");
  }

  const promptMatch = afterIndent.match(PROMPT_RE);
  if (promptMatch) {
    parts.push(wrapToken(promptMatch[0], "--shiki-token-comment"));
    index += promptMatch[0].length;
  }

  let expectCommand = true;

  while (index < line.length) {
    const rest = line.slice(index);

    const wsMatch = rest.match(/^\s+/);
    if (wsMatch) {
      parts.push(escapeHtml(wsMatch[0]));
      index += wsMatch[0].length;
      continue;
    }

    if (rest.startsWith("#")) {
      parts.push(wrapToken(rest, "--shiki-token-comment"));
      break;
    }

    const opMatch = rest.match(/^(?:2>&1|>>|&&|\|\||[|;><])/);
    if (opMatch) {
      const op = opMatch[0];
      parts.push(wrapToken(op, "--shiki-token-keyword"));
      index += op.length;
      if (op === "|" || op === "&&" || op === "||" || op === ";") {
        expectCommand = true;
      }
      continue;
    }

    const quoteChar = rest[0];
    if (quoteChar === '"' || quoteChar === "'" || quoteChar === "`") {
      let end = 1;
      while (end < rest.length) {
        if (rest[end] === "\\" && quoteChar !== "'") {
          end += 2;
          continue;
        }
        if (rest[end] === quoteChar) {
          end += 1;
          break;
        }
        end += 1;
      }
      parts.push(wrapToken(rest.slice(0, end), "--shiki-token-string"));
      index += end;
      expectCommand = false;
      continue;
    }

    const varMatch = rest.match(/^(?:\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_:]*|%[A-Za-z_][A-Za-z0-9_]*%)/);
    if (varMatch) {
      parts.push(wrapToken(varMatch[0], "--shiki-token-keyword"));
      index += varMatch[0].length;
      expectCommand = false;
      continue;
    }

    const wordMatch = rest.match(/^[^\s|;><"'`]+/);
    if (wordMatch) {
      const token = wordMatch[0];
      index += token.length;

      if (expectCommand) {
        if (ENV_ASSIGN_RE.test(token)) {
          const eqIdx = token.indexOf("=");
          parts.push(wrapToken(token.slice(0, eqIdx), "--shiki-token-parameter"));
          parts.push(wrapToken("=", "--shiki-token-keyword"));
          const value = token.slice(eqIdx + 1);
          if (value) {
            parts.push(
              wrapToken(value, NUMBER_RE.test(value) ? "--shiki-token-constant" : "--shiki-token-string"),
            );
          }
          continue;
        }
        parts.push(wrapToken(token, "--shiki-token-function"));
        expectCommand = WRAPPER_COMMANDS.has(token.toLowerCase());
        continue;
      }

      const flagEqMatch = token.match(FLAG_WITH_VALUE_RE);
      if (flagEqMatch) {
        parts.push(wrapToken(flagEqMatch[1] ?? "", "--shiki-token-parameter"));
        parts.push(wrapToken("=", "--shiki-token-keyword"));
        const val = flagEqMatch[2] ?? "";
        if (val) {
          parts.push(
            wrapToken(val, NUMBER_RE.test(val) ? "--shiki-token-constant" : "--shiki-token-string"),
          );
        }
        continue;
      }

      if (FLAG_RE.test(token)) {
        parts.push(wrapToken(token, "--shiki-token-parameter"));
        continue;
      }

      if (NUMBER_RE.test(token)) {
        parts.push(wrapToken(token, "--shiki-token-constant"));
        continue;
      }

      parts.push(wrapToken(token, "--shiki-foreground"));
      continue;
    }

    parts.push(escapeHtml(rest[0] ?? ""));
    index += 1;
  }

  return parts.join("");
}

export function highlightShellCommandHtml(code: string): string {
  const lines = code.replace(/\r\n/g, "\n").split("\n");
  const renderedLines = lines
    .map((line) => `<span class="line">${highlightLine(line)}</span>`)
    .join("\n");
  return `<pre class="shiki batten-css-vars" style="background-color:var(--shiki-background);color:var(--shiki-foreground)" tabindex="0"><code>${renderedLines}</code></pre>`;
}

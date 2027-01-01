import type { NativeToolDefinition } from "../types";

export const FS_AND_BASH_TOOL_SCHEMAS: NativeToolDefinition[] = [
  {
    name: "bash",
    description: "Execute a shell command inside the workspace directory.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run." },
        timeoutMs: { type: "integer", description: "Timeout in milliseconds (default 60000)." },
        run_in_background: {
          type: "boolean",
          description: "Run detached in background and return a jobId immediately.",
        },
        waitMsBeforeAsync: {
          type: "integer",
          description: "Wait up to this many ms before moving the command into the background queue.",
        },
        notificationTimeoutSeconds: {
          type: "integer",
          description: "Emit a reactive progress notification if still running after this many seconds.",
        },
        isDaemon: {
          type: "boolean",
          description: "Mark as a long-running daemon process (dev server/watcher).",
        },
        watchPattern: {
          type: "string",
          description: "Optional regex pattern to monitor output lines and wake only on matches.",
        },
        watchCooldownSeconds: {
          type: "integer",
          description: "Minimum seconds between watchPattern wakeup notifications (default 5).",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "bash_kill",
    description: "Terminate a background bash job started with run_in_background.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "Background job ID returned by bash." },
      },
      required: ["jobId"],
    },
  },
  {
    name: "bash_output",
    description: "Read status and output of a background bash job started with run_in_background.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "Background job ID returned by bash." },
        offset: { type: "integer", description: "Character offset (default 0)." },
        limit: { type: "integer", description: "Max characters to return (default 8000)." },
      },
      required: ["jobId"],
    },
  },
  {
    name: "browser_check",
    description:
      "Inspect a loopback URL (localhost, 127.0.0.1, ::1) in headless Chrome/Edge via CDP. Reports page title, console errors, page errors, and desktop/mobile horizontal overflow.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Loopback HTTP/HTTPS URL to inspect." },
        mobileCheck: { type: "boolean", description: "Also measure overflow at 390x844 mobile viewport (default true)." },
        width: { type: "integer", description: "Desktop viewport width in pixels (default 1280)." },
        height: { type: "integer", description: "Desktop viewport height in pixels (default 800)." },
        timeoutMs: { type: "integer", description: "Timeout in milliseconds (default 12000)." },
      },
      required: ["url"],
    },
  },
  {
    name: "edit",
    description:
      "Replace text in an existing file. Pass target/replacement for search-replace, or startHash/endHash/replacement (with optional operation replace|insert_after|delete) in hashline mode.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Target file path." },
        target: { type: "string", description: "Exact existing text to replace (search-replace mode)." },
        replacement: { type: "string", description: "Replacement text." },
        startHash: { type: "string", description: "Line hash anchor such as '12#a9f1' (hashline mode)." },
        endHash: { type: "string", description: "Optional inclusive ending line hash anchor (hashline mode)." },
        operation: { type: "string", enum: ["replace", "insert_after", "delete"], description: "Hashline edit operation (default replace)." },
      },
      required: ["path"],
    },
  },
  {
    name: "glob",
    description: "Find files matching a glob pattern inside the workspace (skips .git and node_modules).",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern (for example **/*.ts)." },
        cwd: { type: "string", description: "Optional subdirectory relative to workspace." },
        limit: { type: "integer", description: "Max files to return (default 200, max 2000)." },
      },
      required: ["pattern"],
    },
  },
  {
    name: "grep",
    description: "Search UTF-8 text files inside the workspace for a literal or regex pattern.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regex or literal string to search for." },
        path: { type: "string", description: "Optional file or subdirectory relative to workspace." },
        caseSensitive: { type: "boolean", description: "Case-sensitive match (default false)." },
        limit: { type: "integer", description: "Max matches to return (default 200, max 2000)." },
      },
      required: ["pattern"],
    },
  },
  {
    name: "lsp_definition",
    description:
      "Go to the symbol definition using the workspace language server (1-based line and character).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace or absolute." },
        line: { type: "integer", description: "1-based line number of the symbol." },
        character: { type: "integer", description: "1-based column character of the symbol." },
      },
      required: ["path", "line", "character"],
    },
  },
  {
    name: "lsp_diagnostics",
    description:
      "Fetch type and compiler diagnostics for a file using the workspace language server (omit path to fetch cached workspace-wide diagnostics across active LSP sessions).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional file path relative to workspace or absolute. Omit for workspace-wide diagnostics." },
      },
    },
  },
  {
    name: "lsp_references",
    description:
      "Find all references to a symbol using the workspace language server (1-based line and character).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace or absolute." },
        line: { type: "integer", description: "1-based line number of the symbol." },
        character: { type: "integer", description: "1-based column character of the symbol." },
        includeDeclaration: { type: "boolean", description: "Include declaration site (default true)." },
        limit: { type: "integer", description: "Max locations to return (default 40)." },
      },
      required: ["path", "line", "character"],
    },
  },
  {
    name: "lsp_symbols",
    description:
      "List document symbols for a file or search workspace symbols when path is omitted.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional file path for document symbols." },
        query: { type: "string", description: "Optional workspace symbol query string." },
        limit: { type: "integer", description: "Max symbols to return (default 60)." },
      },
    },
  },
  {
    name: "read",
    description: "Read a UTF-8 text file relative to the workspace root (optional line range, capped at 2000 lines / 50 KiB).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspace or absolute." },
        startLine: { type: "integer", description: "1-based start line (inclusive)." },
        endLine: { type: "integer", description: "1-based end line (inclusive)." },
        force: { type: "boolean", description: "Bypass active-window read dedup and re-read from disk." },
      },
      required: ["path"],
    },
  },
  {
    name: "repo_inventory",
    description:
      "Return a zero-token structural snapshot of the repository (file counts, LOC by language, top hotspots with symbols, top directories, and TODO/FIXME count).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional subdirectory relative to workspace." },
        hotspotLoc: { type: "integer", description: "Minimum LOC to flag a file as a hotspot (default 400)." },
        maxHotspots: { type: "integer", description: "Max hotspot entries to show (default 15, max 40)." },
      },
    },
  },
  {
    name: "spawn_reader",
    description:
      "Run an isolated read-only subagent to inspect a slice of the repository (using glob, grep, read, repo_inventory) and return a concise summary without bloating the main context window.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Focused read-only research question for the subagent." },
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Optional relevant file or directory hints (up to 10).",
        },
        maxSteps: { type: "integer", description: "Max tool steps for the reader subagent (4 to 16, default 10)." },
      },
      required: ["prompt"],
    },
  },
  {
    name: "write",
    description: "Create or overwrite a UTF-8 file in the workspace.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Destination file path." },
        content: { type: "string", description: "Full file content." },
      },
      required: ["path", "content"],
    },
  },
];

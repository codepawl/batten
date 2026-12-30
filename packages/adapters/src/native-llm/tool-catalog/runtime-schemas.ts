import type { NativeToolDefinition } from "../types";

export const RUNTIME_TOOL_SCHEMAS: NativeToolDefinition[] = [
  {
    name: "consult_advisor",
    description:
      "Consult a stronger backup model (read-only) when stuck on a hard bug, subtle edge case, or architectural tradeoff, without switching the current model or breaking prompt cache. Returns concise guidance and which files to check next.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "Specific problem or question to ask the advisor." },
        context: { type: "string", description: "Brief summary of what you tried and what failed." },
        files: {
          type: "array",
          items: { type: "string" },
          description: "Optional relevant file paths (up to 6).",
        },
      },
      required: ["question"],
    },
  },
  {
    name: "ask_user",
    description:
      "Ask the user a clarifying question (always allows a custom typed answer) and wait indefinitely for their response. Always use this tool when asking the user to choose between options or decide what to do next instead of listing options in plain text or inventing a countdown/auto-select. Prefer asking 1 question at a time when follow-up questions depend on the user's answer (for example, goal before stack, stack before scope) so you can adapt the next question and its options to what they picked. Only batch 2 to 4 questions in 'questions' when they are genuinely independent. When offering multiple choices, put the best option first prefixed with '(Recommended) '.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "Clear, concise question for the user (single-question mode)." },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Optional suggested choices (up to 6 concise labels; prefix your recommended choice with '(Recommended) ').",
        },
        allowFreeText: { type: "boolean", description: "Custom typed answer is always enabled." },
        multiSelect: { type: "boolean", description: "Allow selecting multiple options (default false)." },
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          description: "Optional batch of 2 to 4 genuinely independent questions. Omit and use 'question' when a later question depends on the previous answer.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              question: { type: "string" },
              options: {
                type: "array",
                items: { type: "string" },
                description: "Concise choice labels; prefix the recommended option with '(Recommended) '.",
              },
              multiSelect: { type: "boolean" },
              allowFreeText: { type: "boolean" },
            },
            required: ["question"],
          },
        },
      },
    },
  },
  {
    name: "list_sessions",
    description:
      "List batten sessions (threads) so you can discover IDs, titles, projects, and active status.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional title/keyword filter." },
        project: { type: "string", description: "Optional project directory or folder name filter." },
        limit: { type: "integer", description: "Maximum sessions to return (default 15, max 40)." },
      },
    },
  },
  {
    name: "manage_task",
    description:
      "Inspect, send input to, or kill background tasks managed by the batten daemon (queued or running).",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "status", "send_input", "kill"],
          description: "Operation to perform.",
        },
        taskId: { type: "string", description: "Target task ID for status, send_input, or kill." },
        input: { type: "string", description: "Text sent to stdin when action is send_input." },
      },
      required: ["action"],
    },
  },
  {
    name: "mcp_call",
    description: "Invoke an MCP server tool discovered via tool_search.",
    inputSchema: {
      type: "object",
      properties: {
        server: { type: "string", description: "MCP server name returned by tool_search." },
        tool: { type: "string", description: "MCP tool name returned by tool_search." },
        arguments: { type: "object", description: "Arguments object for the MCP tool." },
      },
      required: ["server", "tool"],
    },
  },
  {
    name: "memory",
    description:
      "Persist durable notes to MEMORY.md (environment facts and conventions) or USER.md (user preferences). Writes take effect on the next session to preserve KV prefix caching.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", enum: ["memory", "user"], description: "Target file: memory (MEMORY.md) or user (USER.md)." },
        action: { type: "string", enum: ["add", "patch", "remove"], description: "Operation to perform." },
        text: { type: "string", description: "Text to add or replacement text for patch." },
        oldText: { type: "string", description: "Exact existing snippet to match for patch or remove." },
      },
      required: ["target", "action"],
    },
  },
  {
    name: "message_session",
    description:
      "Send a message, instruction, or note to another batten session. Use waitForReply=true when you need the target session's answer back in this turn; use waitForReply=false with notifyOnComplete=true for delegated background work.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Target session (thread) ID." },
        message: { type: "string", description: "Message or instruction to deliver." },
        mode: {
          type: "string",
          enum: ["send", "interrupt", "note"],
          description: "send (default), interrupt running turn then run, or note (passive context only).",
        },
        waitForReply: {
          type: "boolean",
          description: "Wait for the target session's reply before returning (default false).",
        },
        notifyOnComplete: {
          type: "boolean",
          description: "When async, wake this session back up with the target's result when it finishes.",
        },
        timeoutSeconds: {
          type: "integer",
          description: "Max seconds to wait when waitForReply=true (default 120, max 300).",
        },
      },
      required: ["threadId", "message"],
    },
  },
  {
    name: "operate_session",
    description:
      "Inspect or operate on another batten session: check live status, cancel an active turn, fork a branch, pull a context bridge packet, or copy tasks.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Target session (thread) ID." },
        action: {
          type: "string",
          enum: ["status", "cancel", "fork", "sync_context", "copy_tasks"],
          description: "Operation to perform on the target session.",
        },
        label: { type: "string", description: "Optional branch label when action is fork." },
        direction: {
          type: "string",
          enum: ["pull", "push"],
          description: "For copy_tasks: pull from target into current session (default) or push current tasks to target.",
        },
      },
      required: ["threadId", "action"],
    },
  },
  {
    name: "read_session",
    description:
      "Read transcript messages, recent diffs, and tasks from another batten session with optional pagination or keyword search.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "Target session (thread) ID." },
        branchId: { type: "string", description: "Optional branch ID (defaults to active branch)." },
        include: {
          type: "string",
          enum: ["messages", "diffs", "tasks", "all"],
          description: "Section to include (default all).",
        },
        limit: { type: "integer", description: "Max messages to return (default 20, max 60)." },
        beforeIndex: { type: "integer", description: "Pagination cursor for older messages." },
        search: { type: "string", description: "Optional keyword filter across messages." },
      },
      required: ["threadId"],
    },
  },
  {
    name: "read_widget_guide",
    description:
      "Load widget theme tokens, CSP, canvas theme sync, and layout budget rules before calling show_widget.",
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          enum: ["all", "layout", "svg", "canvas", "tokens", "csp"],
          description: "Widget rule section to load (default 'all').",
        },
      },
    },
  },
  {
    name: "schedule",
    description:
      "Schedule a reactive one-shot timer (durationSeconds) or recurring 5-field cron job (cronExpression) that wakes this thread without polling.",
    inputSchema: {
      type: "object",
      properties: {
        durationSeconds: {
          type: "number",
          description: "Seconds to wait for a one-shot timer (mutually exclusive with cronExpression).",
        },
        cronExpression: {
          type: "string",
          description: "Standard 5-field cron expression (mutually exclusive with durationSeconds).",
        },
        prompt: { type: "string", description: "Message delivered when the timer or cron fires." },
        timerCondition: {
          type: "string",
          description: "For timers: 'never' (default), 'any', or a task ID that cancels the timer early.",
        },
        exactTiming: { type: "boolean", description: "Disable default cron jitter when true." },
        isDaemon: { type: "boolean", description: "Mark recurring schedule as a standing job." },
        maxIterations: { type: "integer", description: "Optional max trigger count for cron." },
        executionMode: {
          type: "string",
          enum: ["in_thread", "isolated"],
          description: "Run in main thread context (in_thread) or detached background check (isolated).",
        },
        model: {
          type: "string",
          description: "Optional model override (useful for cheap isolated cron checks).",
        },
        expiresInHours: {
          type: "number",
          description: "Optional TTL in hours after which the schedule expires automatically.",
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "session_search",
    description:
      "Search past conversation turns using local SQLite FTS5 BM25 ranking (zero LLM cost). Use to recall earlier decisions, commands, or fixes from this thread or workspace.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or phrase to search." },
        scope: {
          type: "string",
          enum: ["workspace", "thread", "all"],
          description: "Search scope (default 'workspace').",
        },
        limit: {
          type: "integer",
          description: "Maximum hits to return (1 to 20, default 8).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "show_native_widget",
    description:
      "Render a structured flat-JSON Tier 1 native widget (kpi_strip, comparison_table, decision_matrix, bar_line_chart, or checklist_card) in chat.",
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: [
            "kpi_strip",
            "comparison_table",
            "decision_matrix",
            "bar_line_chart",
            "checklist_card",
          ],
          description: "Tier 1 native widget primitive kind.",
        },
        title: { type: "string", description: "Short widget heading." },
        summary: { type: "string", description: "Concise non-duplicated caption." },
        icon: { type: "string", description: "Semantic icon name." },
        hasTabsOrFilters: { type: "boolean" },
        actions: {
          type: "array",
          maxItems: 2,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              prompt: { type: "string" },
              variant: { type: "string", enum: ["primary", "secondary"] },
            },
            required: ["id", "label"],
          },
        },
        items: { type: "array", items: { type: "object" } },
        columns: { type: "array", items: { type: "string" } },
        rows: { type: "array", items: { type: "array" } },
        highlightColumn: { type: "integer" },
        options: { type: "array", items: { type: "string" } },
        criteria: { type: "array", items: { type: "object" } },
        recommendedOptionIndex: { type: "integer" },
        chartType: { type: "string", enum: ["bar", "line"] },
        labels: { type: "array", items: { type: "string" } },
        series: { type: "array", items: { type: "object" } },
        unit: { type: "string" },
        interactive: { type: "boolean" },
      },
      required: ["kind"],
    },
  },
  {
    name: "show_widget",
    description:
      "Render a sandboxed Tier 3 HTML, SVG, or MCP App (ui://) widget. Call read_widget_guide in an earlier step before emitting HTML or SVG.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Widget title." },
        summary: { type: "string", description: "Concise non-duplicated caption." },
        icon: { type: "string", description: "Semantic icon name." },
        kind: { type: "string", enum: ["html", "svg", "mcp_app"] },
        html: { type: "string", description: "Self-contained HTML or SVG markup." },
        resourceUri: { type: "string", description: "MCP App ui:// resource URI." },
        serverName: { type: "string", description: "MCP server name hosting the ui:// resource." },
        initialData: { type: "object", description: "Initial structured data for MCP App tool-input." },
        allowedConnectOrigins: { type: "array", items: { type: "string" } },
        widthHint: { type: "string", enum: ["inline", "wide"] },
        hasTabsOrFilters: { type: "boolean" },
        actions: {
          type: "array",
          maxItems: 2,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              prompt: { type: "string" },
              variant: { type: "string", enum: ["primary", "secondary"] },
            },
            required: ["id", "label"],
          },
        },
      },
      required: ["title", "kind"],
    },
  },
  {
    name: "skill_manage",
    description:
      "Create or patch a reusable SKILL.md playbook in the current trusted workspace (.batten/skills/<slug>/SKILL.md) with automatic rollback ledger and SHA-256 human-edit protection. Global writes require explicit user approval via Settings or API.",
    inputSchema: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          description: "Kebab-case skill identifier (2-64 chars, e.g. 'deploy-check').",
        },
        scope: {
          type: "string",
          enum: ["project", "global"],
          description: "Target scope (default 'project').",
        },
        action: {
          type: "string",
          enum: ["create", "patch"],
          description: "Create a new SKILL.md or patch an existing one.",
        },
        content: {
          type: "string",
          description: "Full SKILL.md markdown content (required when action is 'create').",
        },
        oldText: {
          type: "string",
          description: "Exact existing snippet to replace (required when action is 'patch').",
        },
        text: {
          type: "string",
          description: "Replacement snippet (required when action is 'patch').",
        },
      },
      required: ["slug", "action"],
    },
  },
  {
    name: "tool_search",
    description: "Search deferred MCP tool metadata by keyword without loading all MCP schemas into the prefix.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword to search in registered MCP tool names and descriptions." },
      },
      required: ["query"],
    },
  },
  {
    name: "update_tasks",
    description:
      "Update the live task checklist shown inline in chat and in the Tasks panel for multi-step work (3 to 12 steps). Send the full ordered list on each call; mark the active step in_progress and completed steps passed.",
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              status: { type: "string", enum: ["pending", "in_progress", "passed", "failed"] },
              note: { type: "string" },
            },
            required: ["title", "status"],
            additionalProperties: false,
          },
        },
      },
      required: ["tasks"],
      additionalProperties: false,
    },
  },
  {
    name: "web_fetch",
    description: "Fetch a public HTTP(S) webpage and convert it to clean Markdown (blocks private/local IPs, 40 KB cap with offset pagination).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public http:// or https:// URL to fetch." },
        offset: { type: "integer", description: "Character offset for paginated reads (default 0)." },
        maxChars: { type: "integer", description: "Max characters to return (default 40000, max 40000)." },
      },
      required: ["url"],
    },
  },
  {
    name: "web_search",
    description: "Search the public web for up-to-date facts, docs, releases, or citations.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query string." },
        maxResults: { type: "integer", description: "Max results to return (default 5, max 10)." },
        allowedDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional allowlist of hostnames or domains.",
        },
        blockedDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional blocklist of hostnames or domains.",
        },
      },
      required: ["query"],
    },
  },
];

import type { z } from "zod";
import type { ToolExecutionResult } from "../types";

export function parseToolArgs<S extends z.ZodTypeAny>(
  schema: S,
  args: unknown,
  label: string,
): { ok: true; data: z.output<S> } | { ok: false; error: ToolExecutionResult } {
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    const issueMessage = parsed.error.issues
      .map((issue) =>
        issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
      )
      .join("; ");
    return {
      ok: false,
      error: {
        status: "error",
        content: `Invalid ${label} arguments: ${issueMessage}`,
        summary: "invalid_args",
      },
    };
  }
  return { ok: true, data: parsed.data };
}

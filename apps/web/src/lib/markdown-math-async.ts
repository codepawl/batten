let mathModulePromise: Promise<typeof import("./markdown-math")> | null = null;

export async function renderMathExpressionAsync(
  expression: string,
  displayMode: boolean,
): Promise<string> {
  if (!expression.trim()) {
    return "";
  }
  mathModulePromise ??= import("./markdown-math");
  const mod = await mathModulePromise;
  return mod.renderMathExpression(expression, displayMode);
}

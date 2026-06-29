import type { Tool, ToolContext, ToolResultBlock, ToolUseBlock } from "./types.ts";

/**
 * Execute a single tool_use against the available tools. Always resolves to a
 * tool_result block — on missing tool or thrown error it produces an
 * `is_error: true` result with a descriptive message rather than rejecting.
 */
export async function dispatchToolUse(
  block: ToolUseBlock,
  tools: Tool[],
  ctx: ToolContext,
): Promise<ToolResultBlock> {
  const tool = tools.find((t) => t.spec.name === block.name);

  if (!tool) {
    return {
      type: "tool_result",
      tool_use_id: block.id,
      content: `Error: no tool named "${block.name}" is available.`,
      is_error: true,
    };
  }

  try {
    const output = await tool.call(block.input as never, ctx);
    return {
      type: "tool_result",
      tool_use_id: block.id,
      content: typeof output === "string" ? output : String(output),
      is_error: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      type: "tool_result",
      tool_use_id: block.id,
      content: `Error running tool "${block.name}": ${message}`,
      is_error: true,
    };
  }
}

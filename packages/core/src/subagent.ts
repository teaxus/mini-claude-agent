import { defineTool } from "./defineTool.ts";
import type { Tool } from "./types.ts";

interface TaskInput {
  description: string;
  subagent_type: string;
  prompt: string;
}

const taskSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    description: {
      type: "string",
      description: "A short (3-5 word) description of the task.",
    },
    subagent_type: {
      type: "string",
      description: "The registered subagent type to dispatch the task to.",
    },
    prompt: {
      type: "string",
      description: "The full task instructions for the subagent.",
    },
  },
  required: ["description", "subagent_type", "prompt"],
  additionalProperties: false,
};

/**
 * Build a `Task` tool that delegates work to a subagent via `ctx.spawn`. If the
 * runtime did not provide `spawn` (no subagents configured), it returns an error
 * string instead of throwing.
 */
export function createTaskTool(): Tool<TaskInput> {
  return defineTool({
    name: "Task",
    description:
      "Delegate a self-contained task to a specialized subagent. The subagent " +
      "runs autonomously and returns a single final text report.",
    inputSchema: taskSchema,
  }).implement<TaskInput>(async (input, ctx) => {
    if (!ctx.spawn) {
      return "Error: no subagents are configured; the Task tool is unavailable.";
    }
    return await ctx.spawn(input.subagent_type, input.prompt);
  });
}

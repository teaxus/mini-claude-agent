// @mca/core — public API surface.

// Types (message / tool / model / agent contracts).
export type {
  Agent,
  AgentConfig,
  AgentEvent,
  ContentBlock,
  ImageBlock,
  Message,
  ModelClient,
  ModelRequest,
  ModelResponse,
  Role,
  RunResult,
  SubagentConfig,
  TextBlock,
  Tool,
  ToolContext,
  ToolDef,
  ToolHandler,
  ToolResultBlock,
  ToolSpec,
  ToolUseBlock,
} from "./types.ts";

// Tool definition helper.
export { defineTool } from "./defineTool.ts";

// Agent factory + minimal system prompt.
export { createAgent, MINIMAL_SYSTEM_PROMPT } from "./createAgent.ts";

// Built-in tool factories.
export { createTodoTool } from "./todo.ts";
export type { TodoItem, TodoStatus } from "./todo.ts";
export { createTaskTool } from "./subagent.ts";

// Context utilities (handy for tests / advanced callers).
export { compactMessages, estimateChars } from "./context.ts";
export { dispatchToolUse } from "./dispatch.ts";

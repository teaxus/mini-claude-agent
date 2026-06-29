import type { Tool, ToolDef, ToolHandler, ToolSpec } from "./types.ts";

/**
 * Declare a tool contract (name/description/JSON-Schema input). The framework
 * owns the model-visible part; the actual `call()` implementation is injected by
 * the developer via `.implement()`.
 */
export function defineTool(spec: ToolSpec): ToolDef {
  return {
    spec,
    implement<I = any>(handler: ToolHandler<I>): Tool<I> {
      return { spec, call: handler };
    },
  };
}

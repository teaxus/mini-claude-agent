// @mca/core — public type contracts.
//
// Zero platform dependencies: standard JS + fetch only. No node builtins, no DOM,
// no npm runtime deps. Message shapes are compatible with the Anthropic Messages
// API so a ModelClient can map to/from it with minimal translation.

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export type Role = "user" | "assistant";

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;

export interface Message {
  role: Role;
  content: ContentBlock[];
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/**
 * The model-visible part of a tool. `inputSchema` is a plain JSON Schema object
 * (the same shape as Anthropic's `input_schema`).
 */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * Runtime context handed to a tool when it is invoked. Everything is optional so
 * tools degrade gracefully across platforms.
 */
export interface ToolContext {
  signal?: AbortSignal;
  cwd?: string;
  spawn?: (subagentType: string, prompt: string) => Promise<string>;
  log?: (msg: string) => void;
}

export type ToolHandler<I> = (input: I, ctx: ToolContext) => Promise<string> | string;

export interface Tool<I = any> {
  spec: ToolSpec;
  call: ToolHandler<I>;
}

/**
 * A tool contract awaiting an implementation. Produced by `defineTool`.
 */
export interface ToolDef {
  spec: ToolSpec;
  implement<I = any>(handler: ToolHandler<I>): Tool<I>;
}

// ---------------------------------------------------------------------------
// Model client (implemented by @mca/model-anthropic; core only declares it)
// ---------------------------------------------------------------------------

export interface ModelRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ModelResponse {
  content: ContentBlock[];
  stopReason: string | null;
  usage?: { inputTokens: number; outputTokens: number };
}

export interface ModelClient {
  complete(req: ModelRequest): Promise<ModelResponse>;
  /**
   * Optional streaming variant. Emits incremental assistant text via `onText`
   * as it arrives, and resolves with the fully-assembled ModelResponse (so the
   * agent loop can still detect tool_use / usage). When absent, the agent loop
   * falls back to `complete`.
   */
  streamComplete?(
    req: ModelRequest,
    onText: (delta: string) => void,
  ): Promise<ModelResponse>;
}

// ---------------------------------------------------------------------------
// Agent
// ---------------------------------------------------------------------------

export interface SubagentConfig {
  systemPrompt?: string;
  tools: Tool[];
  model?: string;
  maxSteps?: number;
}

export type AgentEvent =
  | { type: "assistant"; content: ContentBlock[] }
  | { type: "text_delta"; text: string }
  | { type: "tool_use"; name: string; input: unknown }
  | { type: "tool_result"; name: string; output: string; isError: boolean }
  | { type: "done"; text: string };

export interface AgentConfig {
  client: ModelClient;
  model: string;
  systemPrompt?: string;
  tools: Tool[];
  maxSteps?: number;
  subagents?: Record<string, SubagentConfig>;
  onEvent?: (e: AgentEvent) => void;
  maxContextChars?: number;
}

export interface RunResult {
  text: string;
  messages: Message[];
  steps: number;
  /**
   * Token usage summed across every model turn in this run. Always present;
   * fields are 0 when the model client reports no usage.
   */
  usage: { inputTokens: number; outputTokens: number };
}

export interface Agent {
  run(
    input: string,
    opts?: { signal?: AbortSignal; history?: Message[] },
  ): Promise<RunResult>;
}

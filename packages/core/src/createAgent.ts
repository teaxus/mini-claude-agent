import { compactMessages } from "./context.ts";
import { dispatchToolUse } from "./dispatch.ts";
import type {
  Agent,
  AgentConfig,
  AgentEvent,
  ContentBlock,
  ImageBlock,
  Message,
  ModelClient,
  RunResult,
  SubagentConfig,
  Tool,
  ToolContext,
  ToolResultBlock,
  ToolUseBlock,
} from "./types.ts";

/** Core's minimal built-in system prompt. Richer prompts live in @mca/prompts. */
export const MINIMAL_SYSTEM_PROMPT =
  "You are a coding agent that gets work done by using the tools available to you.";

// Runaway-loop backstop, set far above any realistic single task (most finish
// in well under ~30 turns). Callers can override via `AgentConfig.maxSteps`.
// When the loop hits this ceiling it returns `stopReason: "max_steps"` so the
// caller can detect truncation and resume, rather than mistake it for a finish.
const DEFAULT_MAX_STEPS = 500;
const DEFAULT_MAX_CONTEXT_CHARS = 600_000;

function collectText(content: ContentBlock[]): string {
  return content
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
}

function collectToolUses(content: ContentBlock[]): ToolUseBlock[] {
  return content.filter((b): b is ToolUseBlock => b.type === "tool_use");
}

/**
 * Build a `spawn(type, prompt)` function from a subagent registry, sharing the
 * parent's model client. Returns undefined if no subagents are configured.
 */
function makeSpawn(
  client: ModelClient,
  parentModel: string,
  subagents: Record<string, SubagentConfig> | undefined,
  onEvent?: (e: AgentEvent) => void,
): ToolContext["spawn"] | undefined {
  if (!subagents || Object.keys(subagents).length === 0) return undefined;

  return async (subagentType: string, prompt: string): Promise<string> => {
    const cfg = subagents[subagentType];
    if (!cfg) {
      return `Error: unknown subagent_type "${subagentType}".`;
    }
    // Bubble the subagent's activity up to the parent's onEvent so callers can
    // observe — and surface in a UI — what a dispatched subagent actually did.
    // Tool events are prefixed with `subagentType▸`; the subagent's assistant
    // text and streaming deltas are forwarded as-is so its step-by-step work is
    // visible in the chat (transparency), rather than collapsing to an opaque
    // single Task result. `done` is not forwarded (the parent owns the lifecycle).
    const childOnEvent = onEvent
      ? (e: AgentEvent) => {
          if (e.type === "tool_use") {
            onEvent({ type: "tool_use", name: `${subagentType}▸${e.name}`, input: e.input });
          } else if (e.type === "tool_result") {
            onEvent({ type: "tool_result", name: `${subagentType}▸${e.name}`, output: e.output, isError: e.isError });
          } else if (e.type === "assistant") {
            onEvent({ type: "assistant", content: e.content });
          } else if (e.type === "text_delta") {
            onEvent({ type: "text_delta", text: e.text });
          } else if (e.type === "usage") {
            // Subagent token usage counts toward the same shared key — bubble it
            // up so the live token meter includes subagent consumption too.
            onEvent({ type: "usage", inputTokens: e.inputTokens, outputTokens: e.outputTokens });
          }
        }
      : undefined;
    const child = createAgent({
      client,
      model: cfg.model ?? parentModel,
      systemPrompt: cfg.systemPrompt,
      tools: cfg.tools,
      maxSteps: cfg.maxSteps,
      onEvent: childOnEvent,
      // Subagents do not recursively expose the registry by default.
    });
    const result = await child.run(prompt);
    return result.text;
  };
}

export function createAgent(config: AgentConfig): Agent {
  const {
    client,
    model,
    systemPrompt,
    tools,
    subagents,
    onEvent,
    maxSteps = DEFAULT_MAX_STEPS,
    maxContextChars = DEFAULT_MAX_CONTEXT_CHARS,
  } = config;

  const system = systemPrompt ?? MINIMAL_SYSTEM_PROMPT;
  const toolSpecs = tools.map((t) => t.spec);

  async function run(
    input: string,
    opts?: { signal?: AbortSignal; history?: Message[]; images?: ImageBlock[] },
  ): Promise<RunResult> {
    const signal = opts?.signal;

    // Build the new user turn: the text prompt plus any attached images. Images
    // ride in the same content array (multimodal) so a vision-capable model sees
    // them directly — no separate OCR/describe pass needed on the host side.
    const userContent: ContentBlock[] = [{ type: "text", text: input }];
    if (opts?.images?.length) userContent.push(...opts.images);

    // Seed the conversation with prior history (if any), then append the new
    // user turn. Without history this is identical to the single-shot path,
    // so the change is fully backward-compatible.
    let messages: Message[] = (opts?.history ? [...opts.history] : []).concat([
      { role: "user", content: userContent },
    ]);

    const spawn = makeSpawn(client, model, subagents, onEvent);

    let steps = 0;
    let lastText = "";
    // Accumulate token usage across every turn of this multi-turn run.
    const usage = { inputTokens: 0, outputTokens: 0 };

    // `maxSteps < 0` (canonically -1, also satisfied by Infinity) disables the
    // ceiling: the loop runs until the model stops emitting tool_use (a natural
    // "done") or `signal` aborts. This removes the runaway backstop entirely —
    // a stuck model can only be stopped via the AbortSignal.
    while (maxSteps < 0 || steps < maxSteps) {
      steps++;

      // Prefer streaming when the client supports it: text deltas are emitted
      // live via `text_delta`, and the fully-assembled response still comes back
      // so tool_use / usage handling below is unchanged.
      const response = client.streamComplete
        ? await client.streamComplete(
            { model, system, messages, tools: toolSpecs, signal },
            (delta) => {
              if (delta) onEvent?.({ type: "text_delta", text: delta });
            },
          )
        : await client.complete({ model, system, messages, tools: toolSpecs, signal });

      if (response.usage) {
        usage.inputTokens += response.usage.inputTokens;
        usage.outputTokens += response.usage.outputTokens;
        // Emit this turn's usage delta so callers can update a live token meter
        // as the (possibly many-step) run progresses, not only at the very end.
        onEvent?.({
          type: "usage",
          inputTokens: response.usage.inputTokens,
          outputTokens: response.usage.outputTokens,
        });
      }

      const assistantContent = response.content;
      messages.push({ role: "assistant", content: assistantContent });
      onEvent?.({ type: "assistant", content: assistantContent });

      lastText = collectText(assistantContent);

      const toolUses = collectToolUses(assistantContent);
      if (toolUses.length === 0) {
        onEvent?.({ type: "done", text: lastText });
        return { text: lastText, messages, steps, usage, stopReason: "done" };
      }

      const toolResults: ToolResultBlock[] = [];
      for (const use of toolUses) {
        onEvent?.({ type: "tool_use", name: use.name, input: use.input });

        const ctx: ToolContext = {
          signal,
          log: (msg: string) => onEvent?.({ type: "assistant", content: [{ type: "text", text: msg }] }),
        };
        if (spawn) ctx.spawn = spawn;

        const result = await runTool(use, tools, ctx);
        toolResults.push(result);
        onEvent?.({
          type: "tool_result",
          name: use.name,
          output: result.content,
          isError: result.is_error === true,
        });
      }

      messages.push({ role: "user", content: toolResults });

      // Per-turn context compaction.
      messages = compactMessages(messages, maxContextChars);
    }

    // Hit the step ceiling: the model still wanted to continue. Surface this as
    // `max_steps` so callers can tell truncation apart from a clean finish.
    onEvent?.({ type: "done", text: lastText });
    return { text: lastText, messages, steps, usage, stopReason: "max_steps" };
  }

  return { run };
}

async function runTool(
  use: ToolUseBlock,
  tools: Tool[],
  ctx: ToolContext,
): Promise<ToolResultBlock> {
  return dispatchToolUse(use, tools, ctx);
}

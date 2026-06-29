import { compactMessages } from "./context.ts";
import { dispatchToolUse } from "./dispatch.ts";
import type {
  Agent,
  AgentConfig,
  ContentBlock,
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

const DEFAULT_MAX_STEPS = 50;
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
): ToolContext["spawn"] | undefined {
  if (!subagents || Object.keys(subagents).length === 0) return undefined;

  return async (subagentType: string, prompt: string): Promise<string> => {
    const cfg = subagents[subagentType];
    if (!cfg) {
      return `Error: unknown subagent_type "${subagentType}".`;
    }
    const child = createAgent({
      client,
      model: cfg.model ?? parentModel,
      systemPrompt: cfg.systemPrompt,
      tools: cfg.tools,
      maxSteps: cfg.maxSteps,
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
    opts?: { signal?: AbortSignal; history?: Message[] },
  ): Promise<RunResult> {
    const signal = opts?.signal;

    // Seed the conversation with prior history (if any), then append the new
    // user turn. Without history this is identical to the single-shot path,
    // so the change is fully backward-compatible.
    let messages: Message[] = (opts?.history ? [...opts.history] : []).concat([
      { role: "user", content: [{ type: "text", text: input }] },
    ]);

    const spawn = makeSpawn(client, model, subagents);

    let steps = 0;
    let lastText = "";
    // Accumulate token usage across every turn of this multi-turn run.
    const usage = { inputTokens: 0, outputTokens: 0 };

    while (steps < maxSteps) {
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
      }

      const assistantContent = response.content;
      messages.push({ role: "assistant", content: assistantContent });
      onEvent?.({ type: "assistant", content: assistantContent });

      lastText = collectText(assistantContent);

      const toolUses = collectToolUses(assistantContent);
      if (toolUses.length === 0) {
        onEvent?.({ type: "done", text: lastText });
        return { text: lastText, messages, steps, usage };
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

    // Hit the step ceiling.
    onEvent?.({ type: "done", text: lastText });
    return { text: lastText, messages, steps, usage };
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

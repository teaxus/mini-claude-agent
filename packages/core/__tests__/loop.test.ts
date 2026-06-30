import { describe, expect, test } from "bun:test";
import { createAgent, createTaskTool, defineTool } from "../src/index.ts";
import type {
  AgentEvent,
  ModelClient,
  ModelRequest,
  ModelResponse,
} from "../src/index.ts";

/**
 * A scripted ModelClient: returns each queued ModelResponse in order, recording
 * every request it received.
 */
class MockModelClient implements ModelClient {
  public requests: ModelRequest[] = [];
  private queue: ModelResponse[];

  constructor(responses: ModelResponse[]) {
    this.queue = [...responses];
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(req);
    const next = this.queue.shift();
    if (!next) {
      // Safety net: terminate the loop if the script runs dry.
      return { content: [{ type: "text", text: "" }], stopReason: "end_turn" };
    }
    return next;
  }
}

describe("createAgent main loop", () => {
  test("calls a tool then finishes with text", async () => {
    const client = new MockModelClient([
      // Turn 1: ask to use the echo tool.
      {
        content: [
          { type: "text", text: "let me use a tool" },
          { type: "tool_use", id: "tu_1", name: "echo", input: { value: "hi" } },
        ],
        stopReason: "tool_use",
      },
      // Turn 2: plain text, no tools -> loop ends.
      {
        content: [{ type: "text", text: "all done" }],
        stopReason: "end_turn",
      },
    ]);

    let calledWith: unknown = undefined;
    const echo = defineTool({
      name: "echo",
      description: "echoes its input value",
      inputSchema: {
        type: "object",
        properties: { value: { type: "string" } },
        required: ["value"],
      },
    }).implement<{ value: string }>((input) => {
      calledWith = input;
      return `echo:${input.value}`;
    });

    const events: AgentEvent[] = [];
    const agent = createAgent({
      client,
      model: "mock-model",
      tools: [echo],
      onEvent: (e) => events.push(e),
    });

    const result = await agent.run("please echo hi");

    // The tool was actually invoked with the model-provided input.
    expect(calledWith).toEqual({ value: "hi" });

    // Loop ran exactly two model turns and finished cleanly.
    expect(result.steps).toBe(2);
    expect(result.text).toBe("all done");
    expect(result.stopReason).toBe("done");

    // Tool result was fed back as a user message.
    const toolResultMsg = result.messages.find(
      (m) => m.role === "user" && m.content.some((b) => b.type === "tool_result"),
    );
    expect(toolResultMsg).toBeDefined();
    const trBlock = toolResultMsg?.content.find((b) => b.type === "tool_result");
    expect(trBlock).toMatchObject({
      type: "tool_result",
      tool_use_id: "tu_1",
      content: "echo:hi",
      is_error: false,
    });

    // Second request to the model includes the prior assistant + tool result.
    expect(client.requests.length).toBe(2);
    expect(client.requests[1]?.messages.length).toBeGreaterThanOrEqual(3);

    // Events: at least one assistant, one tool_use, one tool_result, one done.
    expect(events.some((e) => e.type === "tool_use" && e.name === "echo")).toBe(true);
    expect(
      events.some((e) => e.type === "tool_result" && e.name === "echo" && !e.isError),
    ).toBe(true);
    expect(events.some((e) => e.type === "done")).toBe(true);
  });

  test("sums per-turn token usage across the run into RunResult.usage", async () => {
    const client = new MockModelClient([
      {
        content: [{ type: "tool_use", id: "tu_1", name: "noop", input: {} }],
        stopReason: "tool_use",
        usage: { inputTokens: 10, outputTokens: 5 },
      },
      {
        content: [{ type: "text", text: "done" }],
        stopReason: "end_turn",
        usage: { inputTokens: 20, outputTokens: 7 },
      },
    ]);

    const noop = defineTool({
      name: "noop",
      description: "does nothing",
      inputSchema: { type: "object", properties: {} },
    }).implement(() => "ok");

    const agent = createAgent({ client, model: "mock-model", tools: [noop] });
    const result = await agent.run("go");

    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 12 });
  });

  test("RunResult.usage defaults to zero when the client reports no usage", async () => {
    const client = new MockModelClient([
      { content: [{ type: "text", text: "hi" }], stopReason: "end_turn" },
    ]);
    const agent = createAgent({ client, model: "mock-model", tools: [] });
    const result = await agent.run("hello");
    expect(result.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  test("seeds the conversation with prior history when opts.history is given", async () => {
    const client = new MockModelClient([
      { content: [{ type: "text", text: "answer" }], stopReason: "end_turn" },
    ]);

    const agent = createAgent({ client, model: "mock-model", tools: [] });

    const history = [
      { role: "user" as const, content: [{ type: "text" as const, text: "first question" }] },
      { role: "assistant" as const, content: [{ type: "text" as const, text: "first answer" }] },
    ];

    const result = await agent.run("second question", { history });

    // The model received the prior history followed by the new user turn.
    // (The loop reuses the same messages array, so check the leading prefix
    // rather than the exact length.)
    const sent = client.requests[0]?.messages ?? [];
    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(sent[0]).toEqual(history[0]);
    expect(sent[1]).toEqual(history[1]);
    expect(sent[2]).toEqual({
      role: "user",
      content: [{ type: "text", text: "second question" }],
    });

    expect(result.text).toBe("answer");
  });

  test("missing tool yields an is_error tool_result instead of throwing", async () => {
    const client = new MockModelClient([
      {
        content: [
          { type: "tool_use", id: "tu_x", name: "nope", input: {} },
        ],
        stopReason: "tool_use",
      },
      { content: [{ type: "text", text: "recovered" }], stopReason: "end_turn" },
    ]);

    const agent = createAgent({ client, model: "mock-model", tools: [] });
    const result = await agent.run("do something");

    expect(result.text).toBe("recovered");
    const trBlock = result.messages
      .flatMap((m) => m.content)
      .find((b) => b.type === "tool_result");
    expect(trBlock).toMatchObject({ is_error: true });
  });

  test("stops with stopReason 'max_steps' when the step ceiling is hit", async () => {
    // The model wants to call a tool on every turn, so it never self-terminates;
    // only the maxSteps ceiling can end the loop.
    const client = new MockModelClient([
      { content: [{ type: "tool_use", id: "tu_1", name: "noop", input: {} }], stopReason: "tool_use" },
      { content: [{ type: "tool_use", id: "tu_2", name: "noop", input: {} }], stopReason: "tool_use" },
    ]);

    const noop = defineTool({
      name: "noop",
      description: "does nothing",
      inputSchema: { type: "object", properties: {} },
    }).implement(() => "ok");

    const agent = createAgent({ client, model: "mock-model", tools: [noop], maxSteps: 2 });
    const result = await agent.run("loop forever");

    // Ran right up to the ceiling and reported truncation, not completion.
    expect(result.steps).toBe(2);
    expect(result.stopReason).toBe("max_steps");
  });

  test("a run truncated by max_steps can be resumed via opts.history", async () => {
    // Turn 1 hits the ceiling (maxSteps: 1) mid-tool-loop; turn 2 resumes from
    // the returned messages and finishes cleanly.
    const client = new MockModelClient([
      { content: [{ type: "tool_use", id: "tu_1", name: "noop", input: {} }], stopReason: "tool_use" },
      { content: [{ type: "text", text: "finished" }], stopReason: "end_turn" },
    ]);

    const noop = defineTool({
      name: "noop",
      description: "does nothing",
      inputSchema: { type: "object", properties: {} },
    }).implement(() => "ok");

    const agent = createAgent({ client, model: "mock-model", tools: [noop], maxSteps: 1 });

    const first = await agent.run("start");
    expect(first.stopReason).toBe("max_steps");

    const second = await agent.run("Continue.", { history: first.messages });
    expect(second.stopReason).toBe("done");
    expect(second.text).toBe("finished");
  });

  test("maxSteps: -1 disables the ceiling and runs until the model stops", async () => {
    // Three tool turns then a plain-text finish. A positive cap below 4 would
    // truncate; -1 must let every turn through and end with a natural "done".
    // (It also proves -1 does NOT bail out immediately, which the old
    // `steps < maxSteps` condition would have done.)
    const client = new MockModelClient([
      { content: [{ type: "tool_use", id: "t1", name: "noop", input: {} }], stopReason: "tool_use" },
      { content: [{ type: "tool_use", id: "t2", name: "noop", input: {} }], stopReason: "tool_use" },
      { content: [{ type: "tool_use", id: "t3", name: "noop", input: {} }], stopReason: "tool_use" },
      { content: [{ type: "text", text: "all done" }], stopReason: "end_turn" },
    ]);

    const noop = defineTool({
      name: "noop",
      description: "does nothing",
      inputSchema: { type: "object", properties: {} },
    }).implement(() => "ok");

    const agent = createAgent({ client, model: "mock-model", tools: [noop], maxSteps: -1 });
    const result = await agent.run("run unbounded");

    expect(result.steps).toBe(4);
    expect(result.stopReason).toBe("done");
  });
});

describe("Task tool + subagents", () => {
  test("createTaskTool spawns a subagent via ctx.spawn and returns its text", async () => {
    // Parent and subagent share one client (per the spawn contract). The queue
    // is consumed in call order:
    //   1) parent turn 1 -> dispatch Task
    //   2) child's single turn (during the Task tool's ctx.spawn)
    //   3) parent turn 2 -> finish
    const parentClient = new MockModelClient([
      {
        content: [
          {
            type: "tool_use",
            id: "tu_task",
            name: "Task",
            input: {
              description: "do research",
              subagent_type: "researcher",
              prompt: "find the answer",
            },
          },
        ],
        stopReason: "tool_use",
      },
      {
        content: [{ type: "text", text: "child answer: 42" }],
        stopReason: "end_turn",
      },
      {
        content: [{ type: "text", text: "parent finished" }],
        stopReason: "end_turn",
      },
    ]);

    const task = createTaskTool();

    const agent = createAgent({
      client: parentClient,
      model: "mock-model",
      tools: [task],
      subagents: {
        researcher: {
          systemPrompt: "You research things.",
          tools: [],
        },
      },
    });

    const result = await agent.run("delegate the research");

    // Parent ends with its final text.
    expect(result.text).toBe("parent finished");

    // The Task tool_result carries the child's returned text.
    const trBlock = result.messages
      .flatMap((m) => m.content)
      .find((b) => b.type === "tool_result");
    expect(trBlock).toMatchObject({
      type: "tool_result",
      tool_use_id: "tu_task",
      content: "child answer: 42",
      is_error: false,
    });
  });

  test("Task tool returns an error string when no subagents are configured", async () => {
    const client = new MockModelClient([
      {
        content: [
          {
            type: "tool_use",
            id: "tu_task",
            name: "Task",
            input: { description: "x", subagent_type: "y", prompt: "z" },
          },
        ],
        stopReason: "tool_use",
      },
      { content: [{ type: "text", text: "ok" }], stopReason: "end_turn" },
    ]);

    const agent = createAgent({
      client,
      model: "mock-model",
      tools: [createTaskTool()],
      // no subagents -> ctx.spawn is undefined
    });

    const result = await agent.run("try to delegate");
    const trBlock = result.messages
      .flatMap((m) => m.content)
      .find((b) => b.type === "tool_result");
    expect(trBlock?.type === "tool_result" && trBlock.content).toContain(
      "no subagents are configured",
    );
  });
});

describe("multimodal images + host observability", () => {
  test("run(..., { images }) attaches image blocks to the first user turn", async () => {
    const client = new MockModelClient([
      { content: [{ type: "text", text: "i see a red square" }], stopReason: "end_turn" },
    ]);
    const agent = createAgent({ client, model: "mock-model", tools: [] });

    const img = {
      type: "image" as const,
      source: { type: "base64" as const, media_type: "image/png", data: "AAAA" },
    };
    await agent.run("what is this?", { images: [img] });

    // The image rides in the same content array as the text prompt, so a
    // vision model sees it directly (no separate describe/OCR pass on the host).
    // (The loop mutates its messages array in place, so assert on the user turn
    // at its stable index 0 rather than the end.)
    const firstTurn = client.requests[0]?.messages[0];
    expect(firstTurn?.role).toBe("user");
    expect(firstTurn?.content).toEqual([{ type: "text", text: "what is this?" }, img]);
  });

  test("emits a per-turn usage event for each model turn (for a live token meter)", async () => {
    const client = new MockModelClient([
      { content: [{ type: "tool_use", id: "t1", name: "noop", input: {} }], stopReason: "tool_use", usage: { inputTokens: 10, outputTokens: 5 } },
      { content: [{ type: "text", text: "done" }], stopReason: "end_turn", usage: { inputTokens: 20, outputTokens: 7 } },
    ]);
    const noop = defineTool({
      name: "noop",
      description: "does nothing",
      inputSchema: { type: "object", properties: {} },
    }).implement(() => "ok");

    const events: AgentEvent[] = [];
    const agent = createAgent({ client, model: "mock-model", tools: [noop], onEvent: (e) => events.push(e) });
    await agent.run("go");

    expect(events.filter((e) => e.type === "usage")).toEqual([
      { type: "usage", inputTokens: 10, outputTokens: 5 },
      { type: "usage", inputTokens: 20, outputTokens: 7 },
    ]);
  });

  test("subagent activity bubbles to the parent onEvent with a `subagentType▸` prefix", async () => {
    // Shared queue consumed in call order: parent(1) -> child(2) -> child(3) -> parent(4).
    const client = new MockModelClient([
      { content: [{ type: "tool_use", id: "tu_task", name: "Task", input: { description: "d", subagent_type: "researcher", prompt: "p" } }], stopReason: "tool_use" },
      { content: [{ type: "tool_use", id: "c1", name: "echo", input: { value: "x" } }], stopReason: "tool_use", usage: { inputTokens: 3, outputTokens: 1 } },
      { content: [{ type: "text", text: "child done" }], stopReason: "end_turn" },
      { content: [{ type: "text", text: "parent done" }], stopReason: "end_turn" },
    ]);
    const echo = defineTool({
      name: "echo",
      description: "echoes",
      inputSchema: { type: "object", properties: { value: { type: "string" } } },
    }).implement(() => "ok");

    const events: AgentEvent[] = [];
    const agent = createAgent({
      client,
      model: "mock-model",
      tools: [createTaskTool(), echo],
      subagents: { researcher: { systemPrompt: "you research", tools: [echo] } },
      onEvent: (e) => events.push(e),
    });
    await agent.run("delegate");

    // The child's tool calls surface under a prefixed name (transparency in a UI).
    expect(events.some((e) => e.type === "tool_use" && e.name === "researcher▸echo")).toBe(true);
    expect(events.some((e) => e.type === "tool_result" && e.name === "researcher▸echo")).toBe(true);
    // The child's token usage bubbles up too, so the meter includes subagents.
    expect(events.some((e) => e.type === "usage" && e.inputTokens === 3)).toBe(true);
  });
});

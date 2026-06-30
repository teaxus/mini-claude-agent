import { describe, expect, test } from "bun:test";
import { createOpenAICompatModel } from "../src/index.ts";

// Build a mock fetch that records the request and returns a canned response.
function mockFetch(captured: Record<string, unknown>, responseBody: unknown) {
  return (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    captured.url = url;
    captured.headers = init.headers;
    captured.body = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => responseBody,
      text: async () => JSON.stringify(responseBody),
    };
  }) as unknown as typeof fetch;
}

// A representative multi-turn request in @mca/core (Anthropic) shape.
const req = {
  model: "deepseek-chat",
  system: "you are helpful",
  messages: [
    { role: "user", content: [{ type: "text", text: "hi" }] },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "call_1", name: "Read", input: { file_path: "a.ts" } }],
    },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "file body" }] },
  ],
  tools: [
    {
      name: "Read",
      description: "read a file",
      inputSchema: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] },
    },
  ],
} as unknown as Parameters<ReturnType<typeof createOpenAICompatModel>["complete"]>[0];

// Build a fake STREAMING Response: SSE content-type + body.getReader() yielding chunks.
function sseFetch(chunks: string[]) {
  return (async () => {
    const enc = new TextEncoder();
    let i = 0;
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "text/event-stream" : null) },
      body: {
        getReader() {
          return {
            read() {
              return i < chunks.length
                ? Promise.resolve({ done: false, value: enc.encode(chunks[i++]) })
                : Promise.resolve({ done: true, value: undefined });
            },
          };
        },
      },
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

describe("createOpenAICompatModel", () => {
  test("POSTs to {baseUrl}/chat/completions with Bearer auth (DeepSeek base has no /v1)", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      baseUrl: "https://api.deepseek.com",
      fetchImpl: mockFetch(cap, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
    });
    await client.complete(req);
    expect(cap.url).toBe("https://api.deepseek.com/chat/completions");
    expect((cap.headers as Record<string, string>).authorization).toBe("Bearer sk-x");
  });

  test("preserves a /v1 base and converts messages + tools to OpenAI shape", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      baseUrl: "https://api.deepseek.com/v1/",
      fetchImpl: mockFetch(cap, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
    });
    await client.complete(req);
    expect(cap.url).toBe("https://api.deepseek.com/v1/chat/completions");
    const body = cap.body as { messages: Array<Record<string, unknown>>; tools: Array<Record<string, unknown>>; tool_choice: string };
    expect(body.messages[0]).toEqual({ role: "system", content: "you are helpful" });
    expect(body.messages[1]).toEqual({ role: "user", content: "hi" });
    expect(body.messages[2].role).toBe("assistant");
    const tc = (body.messages[2].tool_calls as Array<Record<string, unknown>>)[0];
    expect(tc.id).toBe("call_1");
    expect((tc.function as Record<string, string>).name).toBe("Read");
    expect(JSON.parse((tc.function as Record<string, string>).arguments)).toEqual({ file_path: "a.ts" });
    expect(body.messages[3]).toEqual({ role: "tool", tool_call_id: "call_1", content: "file body" });
    expect((body.tools[0].function as Record<string, string>).name).toBe("Read");
    expect(body.tool_choice).toBe("auto");
  });

  test("translates an image block to an OpenAI image_url part (base64 -> data URL)", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      baseUrl: "https://api.example.com/v1",
      fetchImpl: mockFetch(cap, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
    });
    const visionReq = {
      model: "gpt-4o",
      system: "",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "what is this?" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
          ],
        },
      ],
      tools: [],
    } as unknown as Parameters<ReturnType<typeof createOpenAICompatModel>["complete"]>[0];
    await client.complete(visionReq);
    const body = cap.body as { messages: Array<{ role: string; content: unknown }> };
    // A turn with an image becomes the multimodal array form.
    expect(body.messages[0]).toEqual({
      role: "user",
      content: [
        { type: "text", text: "what is this?" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      ],
    });
  });

  test("passes through an image block with a url source unchanged", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      baseUrl: "https://api.example.com/v1",
      fetchImpl: mockFetch(cap, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
    });
    const urlReq = {
      model: "gpt-4o",
      system: "",
      messages: [{ role: "user", content: [{ type: "image", source: { type: "url", url: "https://x/y.png" } }] }],
      tools: [],
    } as unknown as Parameters<ReturnType<typeof createOpenAICompatModel>["complete"]>[0];
    await client.complete(urlReq);
    const body = cap.body as { messages: Array<{ content: unknown }> };
    expect(body.messages[0].content).toEqual([{ type: "image_url", image_url: { url: "https://x/y.png" } }]);
  });

  test("a text-only user turn stays a plain string (non-vision endpoints reject arrays)", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      baseUrl: "https://api.example.com/v1",
      fetchImpl: mockFetch(cap, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
    });
    const textReq = {
      model: "gpt-4o",
      system: "",
      messages: [{ role: "user", content: [{ type: "text", text: "just text" }] }],
      tools: [],
    } as unknown as Parameters<ReturnType<typeof createOpenAICompatModel>["complete"]>[0];
    await client.complete(textReq);
    const body = cap.body as { messages: Array<{ content: unknown }> };
    expect(body.messages[0].content).toBe("just text");
  });

  test("parses response text + tool_use + usage", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      fetchImpl: mockFetch(cap, {
        choices: [
          {
            message: {
              content: "hello",
              tool_calls: [{ id: "call_2", type: "function", function: { name: "Bash", arguments: '{"command":"ls"}' } }],
            },
            finish_reason: "tool_calls",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    });
    const out = await client.complete(req);
    expect(out.content[0]).toEqual({ type: "text", text: "hello" });
    expect(out.content[1]).toEqual({ type: "tool_use", id: "call_2", name: "Bash", input: { command: "ls" } });
    expect(out.stopReason).toBe("tool_calls");
    expect(out.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  test("proxy mode omits the API key", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      proxyUrl: "https://my.proxy/llm",
      fetchImpl: mockFetch(cap, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
    });
    await client.complete(req);
    expect(cap.url).toBe("https://my.proxy/llm");
    expect((cap.headers as Record<string, string>).authorization).toBeUndefined();
  });

  test("falls back to reasoning_content when content is empty (reasoning models)", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      fetchImpl: mockFetch(cap, {
        choices: [{ message: { content: "", reasoning_content: "想清楚后的答案" }, finish_reason: "stop" }],
      }),
    });
    const out = await client.complete(req);
    expect(out.content[0]).toEqual({ type: "text", text: "想清楚后的答案" });
  });

  test("extracts text from a flat {finish_reason, text} response (non-standard MaaS)", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      fetchImpl: mockFetch(cap, { finish_reason: "stop", text: "你好！有什么可以帮助你的吗？" }),
    });
    const out = await client.complete(req);
    expect(out.content[0]).toEqual({ type: "text", text: "你好！有什么可以帮助你的吗？" });
    expect(out.stopReason).toBe("stop");
  });

  test("maps a legacy function_call (no tool_calls) to a tool_use", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      fetchImpl: mockFetch(cap, {
        choices: [
          {
            message: { content: null, function_call: { name: "Read", arguments: '{"file_path":"a.ts"}' } },
            finish_reason: "function_call",
          },
        ],
      }),
    });
    const out = await client.complete(req);
    expect(out.content[0]).toEqual({ type: "tool_use", id: "call_legacy_0", name: "Read", input: { file_path: "a.ts" } });
  });

  test("streamComplete emits text deltas and assembles the final response", async () => {
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      fetchImpl: sseFetch([
        'data: {"choices":[{"delta":{"content":"你"}}]}\n',
        'data: {"choices":[{"delta":{"content":"好"}}]}\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n',
        "data: [DONE]\n",
      ]),
    });
    const deltas: string[] = [];
    const out = await client.streamComplete!(req, (d) => deltas.push(d));
    expect(deltas).toEqual(["你", "好"]);
    expect(out.content[0]).toEqual({ type: "text", text: "你好" });
    expect(out.stopReason).toBe("stop");
    expect(out.usage).toEqual({ inputTokens: 3, outputTokens: 2 });
  });

  test("streamComplete falls back to one-shot when the server returns non-SSE", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      fetchImpl: mockFetch(cap, { finish_reason: "stop", text: "你好！" }),
    });
    const deltas: string[] = [];
    const out = await client.streamComplete!(req, (d) => deltas.push(d));
    expect(out.content[0]).toEqual({ type: "text", text: "你好！" });
    expect(deltas).toEqual(["你好！"]);
  });

  test("streamComplete assembles streamed tool_calls across chunks", async () => {
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      fetchImpl: sseFetch([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"Bash","arguments":"{\\"x\\":"}}]}}]}\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]}}]}\n',
        'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n',
        "data: [DONE]\n",
      ]),
    });
    const out = await client.streamComplete!(req, () => {});
    expect(out.content[0]).toEqual({ type: "tool_use", id: "call_1", name: "Bash", input: { x: 1 } });
    expect(out.stopReason).toBe("tool_calls");
  });

  test("is idempotent when a full endpoint is configured (no double /chat/completions)", async () => {
    const cap: Record<string, unknown> = {};
    const client = createOpenAICompatModel({
      apiKey: "sk-x",
      baseUrl: "https://api.deepseek.com/chat/completions",
      fetchImpl: mockFetch(cap, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
    });
    await client.complete(req);
    expect(cap.url).toBe("https://api.deepseek.com/chat/completions");
  });
});

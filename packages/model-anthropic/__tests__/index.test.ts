import { describe, expect, test } from "bun:test";
import type {
  ModelRequest,
  ToolSpec,
} from "../../core/src/index.ts";
import { createAnthropicModel } from "../src/index.ts";

/** Captures the args of the most recent fetch call. */
interface FetchCapture {
  url: string;
  init: RequestInit;
}

/**
 * Builds a mock `fetch` that records every call and returns a canned JSON body.
 */
function makeMockFetch(
  responseBody: unknown,
  init: { ok?: boolean; status?: number; statusText?: string } = {},
): { fetchImpl: typeof fetch; calls: FetchCapture[] } {
  const calls: FetchCapture[] = [];
  const ok = init.ok ?? true;
  const status = init.status ?? (ok ? 200 : 500);

  const fetchImpl = (async (input: RequestInfo | URL, reqInit?: RequestInit) => {
    calls.push({ url: String(input), init: reqInit ?? {} });
    return {
      ok,
      status,
      statusText: init.statusText ?? (ok ? "OK" : "Internal Server Error"),
      json: async () => responseBody,
      text: async () => JSON.stringify(responseBody),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  return { fetchImpl, calls };
}

const SAMPLE_TOOLS: ToolSpec[] = [
  {
    name: "echo",
    description: "echoes its input",
    inputSchema: {
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
    },
  },
];

function baseRequest(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    model: "claude-sonnet-4",
    system: "be helpful",
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: SAMPLE_TOOLS,
    ...overrides,
  };
}

const OK_BODY = {
  content: [{ type: "text", text: "hello" }],
  stop_reason: "end_turn",
  usage: { input_tokens: 5, output_tokens: 7 },
};

describe("createAnthropicModel — direct connection", () => {
  test("maps ToolSpec.inputSchema -> input_schema in the request body", async () => {
    const { fetchImpl, calls } = makeMockFetch(OK_BODY);
    const client = createAnthropicModel({ apiKey: "sk-test", fetchImpl });

    await client.complete(baseRequest());

    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.tools).toEqual([
      {
        name: "echo",
        description: "echoes its input",
        input_schema: SAMPLE_TOOLS[0]!.inputSchema,
      },
    ]);
    // Make sure we did not leak the core's `inputSchema` key.
    expect(body.tools[0].inputSchema).toBeUndefined();
  });

  test("passes image content blocks through unchanged (Anthropic-native shape)", async () => {
    const { fetchImpl, calls } = makeMockFetch(OK_BODY);
    const client = createAnthropicModel({ apiKey: "sk-test", fetchImpl });

    const imageMsg = {
      role: "user" as const,
      content: [
        { type: "image" as const, source: { type: "base64" as const, media_type: "image/png", data: "AAAA" } },
        { type: "text" as const, text: "what is this?" },
      ],
    };
    await client.complete(baseRequest({ messages: [imageMsg] }));

    // core's ImageBlock IS the Anthropic image shape, so no translation needed.
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.messages).toEqual([imageMsg]);
  });

  test("sends x-api-key, anthropic-version, content-type and hits /v1/messages", async () => {
    const { fetchImpl, calls } = makeMockFetch(OK_BODY);
    const client = createAnthropicModel({ apiKey: "sk-test", fetchImpl });

    await client.complete(baseRequest());

    expect(calls[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-test");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers["content-type"]).toBe("application/json");
  });

  test("respects custom baseUrl and version", async () => {
    const { fetchImpl, calls } = makeMockFetch(OK_BODY);
    const client = createAnthropicModel({
      apiKey: "sk-test",
      baseUrl: "https://example.test",
      version: "2099-01-01",
      fetchImpl,
    });

    await client.complete(baseRequest());

    expect(calls[0]!.url).toBe("https://example.test/v1/messages");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["anthropic-version"]).toBe("2099-01-01");
  });

  test("builds the body with model, system, messages and max_tokens precedence", async () => {
    const { fetchImpl, calls } = makeMockFetch(OK_BODY);
    const client = createAnthropicModel({
      apiKey: "sk-test",
      maxTokens: 1000,
      fetchImpl,
    });

    // req.maxTokens wins over opts.maxTokens.
    await client.complete(baseRequest({ maxTokens: 2048 }));

    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.model).toBe("claude-sonnet-4");
    expect(body.system).toBe("be helpful");
    expect(body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ]);
    expect(body.max_tokens).toBe(2048);
  });

  test("falls back to opts.maxTokens then 4096", async () => {
    {
      const { fetchImpl, calls } = makeMockFetch(OK_BODY);
      const client = createAnthropicModel({
        apiKey: "sk-test",
        maxTokens: 1234,
        fetchImpl,
      });
      await client.complete(baseRequest());
      expect(JSON.parse(calls[0]!.init.body as string).max_tokens).toBe(1234);
    }
    {
      const { fetchImpl, calls } = makeMockFetch(OK_BODY);
      const client = createAnthropicModel({ apiKey: "sk-test", fetchImpl });
      await client.complete(baseRequest());
      expect(JSON.parse(calls[0]!.init.body as string).max_tokens).toBe(4096);
    }
  });

  test("parses the response into ModelResponse", async () => {
    const { fetchImpl } = makeMockFetch(OK_BODY);
    const client = createAnthropicModel({ apiKey: "sk-test", fetchImpl });

    const res = await client.complete(baseRequest());

    expect(res.content).toEqual([{ type: "text", text: "hello" }]);
    expect(res.stopReason).toBe("end_turn");
    expect(res.usage).toEqual({ inputTokens: 5, outputTokens: 7 });
  });
});

describe("createAnthropicModel — proxy mode", () => {
  test("POSTs to proxyUrl without the API key but with the same body", async () => {
    const { fetchImpl, calls } = makeMockFetch(OK_BODY);
    const client = createAnthropicModel({
      apiKey: "sk-secret",
      proxyUrl: "https://proxy.test/anthropic",
      fetchImpl,
    });

    await client.complete(baseRequest());

    expect(calls[0]!.url).toBe("https://proxy.test/anthropic");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBeUndefined();
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers["content-type"]).toBe("application/json");

    // Body is identical to a direct call (tools mapped, etc.).
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.model).toBe("claude-sonnet-4");
    expect(body.tools[0].input_schema).toEqual(SAMPLE_TOOLS[0]!.inputSchema);
  });
});

describe("createAnthropicModel — errors", () => {
  test("throws with the response body on non-2xx", async () => {
    const { fetchImpl } = makeMockFetch(
      { error: { type: "invalid_request_error", message: "bad" } },
      { ok: false, status: 400, statusText: "Bad Request" },
    );
    const client = createAnthropicModel({ apiKey: "sk-test", fetchImpl });

    await expect(client.complete(baseRequest())).rejects.toThrow(/400/);
    await expect(client.complete(baseRequest())).rejects.toThrow(
      /invalid_request_error/,
    );
  });
});

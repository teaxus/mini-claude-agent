// @mca/model-openai — a ModelClient for OpenAI-compatible Chat Completions APIs.
//
// Works with OpenAI, DeepSeek, OpenRouter, Moonshot/Kimi, Zhipu/GLM,
// Qwen/DashScope (compatible-mode), and any other "OpenAI-compatible" endpoint.
//
// Zero runtime dependencies: uses only the Fetch API (injectable for tests / RN).
// Non-streaming. It POSTs to `{baseUrl}/chat/completions` with Bearer auth and
// translates between @mca/core's Anthropic-shaped Message[] and OpenAI's chat
// format (system/user/assistant/tool messages + function tool_calls).

import type {
  ContentBlock,
  ImageBlock,
  Message,
  ModelClient,
  ModelRequest,
  ModelResponse,
  ToolSpec,
} from "@mca/core";

/** Options for {@link createOpenAICompatModel}. */
export interface OpenAIModelOptions {
  /** API key. Sent as `Authorization: Bearer` for direct connections; omitted in proxy mode. */
  apiKey?: string;
  /**
   * Base URL. Request path is `{baseUrl}/chat/completions`. Examples:
   *   OpenAI     https://api.openai.com/v1
   *   DeepSeek   https://api.deepseek.com        (-> /chat/completions; /v1 optional)
   *   OpenRouter https://openrouter.ai/api/v1
   *   Moonshot   https://api.moonshot.cn/v1
   *   Zhipu GLM  https://open.bigmodel.cn/api/paas/v4
   *   Qwen       https://dashscope.aliyuncs.com/compatible-mode/v1
   */
  baseUrl?: string;
  /** Proxy URL. When set, POSTs here and the API key is NOT attached (backend supplies it). */
  proxyUrl?: string;
  /** Default `max_tokens`. Overridden per-request by `req.maxTokens`. */
  maxTokens?: number;
  /** Custom fetch implementation. Defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch;
  /**
   * Optional diagnostics hook. Called once per response with a summary of the
   * raw assistant message shape (which fields were present). Lets a host log
   * without the adapter depending on `console`.
   */
  onDebug?: (info: Record<string, unknown>) => void;
}

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MAX_TOKENS = 4096;

interface OpenAIToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
// A user message can be a plain string (text-only) or an array of multimodal
// parts (when an image is present) — the OpenAI vision content format.
type OpenAIContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };
interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | OpenAIContentPart[] | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
}

/** core ImageBlock (Anthropic shape) -> the `url` field of an OpenAI image part. */
function imageUrlFromBlock(b: ImageBlock): string {
  const s = b.source;
  return s.type === "base64" ? `data:${s.media_type};base64,${s.data}` : s.url;
}
interface OpenAIResponseBody {
  choices?: Array<{
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: OpenAIToolCall[];
      function_call?: { name?: string; arguments?: string } | null;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
  };
  // Non-standard "compatible" deployments (e.g. some Aliyun MaaS dedicated
  // endpoints) flatten the response to {finish_reason, text} with no `choices`,
  // or use DashScope-native {output:{...}}. Handled as fallbacks.
  text?: string | null;
  finish_reason?: string | null;
  output?: {
    text?: string | null;
    finish_reason?: string | null;
    choices?: Array<{ message?: { content?: string | null } }>;
  };
}

/** Translate @mca/core messages (Anthropic shape) into OpenAI chat messages. */
function toOpenAIMessages(system: string, messages: Message[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = [];
  if (system && system.trim()) out.push({ role: "system", content: system });

  for (const msg of messages) {
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    if (msg.role === "assistant") {
      let text = "";
      const toolCalls: OpenAIToolCall[] = [];
      for (const b of blocks) {
        if (b.type === "text") text += b.text;
        else if (b.type === "tool_use") {
          toolCalls.push({
            id: b.id,
            type: "function",
            function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
          });
        }
      }
      const m: OpenAIMessage = {
        role: "assistant",
        content: text || (toolCalls.length ? null : ""),
      };
      if (toolCalls.length) m.tool_calls = toolCalls;
      out.push(m);
    } else {
      // user turn: tool_result blocks -> tool messages; text/image blocks -> a user message
      const parts: OpenAIContentPart[] = [];
      for (const b of blocks) {
        if (b.type === "tool_result") {
          out.push({
            role: "tool",
            tool_call_id: b.tool_use_id,
            content: String(b.content ?? ""),
          });
        } else if (b.type === "text") {
          parts.push({ type: "text", text: b.text });
        } else if (b.type === "image") {
          parts.push({ type: "image_url", image_url: { url: imageUrlFromBlock(b) } });
        }
      }
      if (parts.length) {
        // Keep text-only turns as a plain string: it's the simplest payload and
        // some non-vision OpenAI-compatible endpoints reject the array form.
        // Switch to the multimodal array only when an image is actually present.
        const hasImage = parts.some((p) => p.type === "image_url");
        const content: string | OpenAIContentPart[] = hasImage
          ? parts
          : parts.map((p) => (p.type === "text" ? p.text : "")).join("\n");
        out.push({ role: "user", content });
      }
    }
  }
  return out;
}

/** Translate core ToolSpec[] into OpenAI function tools. */
function toOpenAITools(tools: ToolSpec[]): unknown[] | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));
}

/** Parse an OpenAI chat completion into a core ModelResponse. */
function parseResponse(data: OpenAIResponseBody): ModelResponse {
  const choice = data.choices?.[0];
  const m = choice?.message ?? {};
  const content: ContentBlock[] = [];
  // Extract the text reply across shapes:
  //  1. standard OpenAI:   choices[0].message.content
  //  2. reasoning models:  choices[0].message.reasoning_content
  //  3. flat "compatible": top-level {text}  (some Aliyun MaaS deployments)
  //  4. DashScope-native:  output.text / output.choices[0].message.content
  let text = "";
  if (m.content) text = String(m.content);
  else if (m.reasoning_content) text = String(m.reasoning_content);
  else if (typeof data.text === "string" && data.text) text = data.text;
  else if (data.output && typeof data.output.text === "string" && data.output.text)
    text = data.output.text;
  else if (data.output?.choices?.[0]?.message?.content)
    text = String(data.output.choices[0].message.content);
  if (text) content.push({ type: "text", text });
  for (const tc of m.tool_calls ?? []) {
    let input: unknown = {};
    try {
      input = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
    } catch {
      input = {};
    }
    content.push({
      type: "tool_use",
      id: tc.id,
      name: tc.function?.name ?? "",
      input,
    });
  }
  // Legacy single `function_call` shape (older OpenAI-compatible servers return
  // this instead of `tool_calls` when given tools) — map it to one tool_use.
  if (!(m.tool_calls && m.tool_calls.length) && m.function_call && m.function_call.name) {
    let input: unknown = {};
    try {
      input = m.function_call.arguments ? JSON.parse(m.function_call.arguments) : {};
    } catch {
      input = {};
    }
    content.push({ type: "tool_use", id: "call_legacy_0", name: m.function_call.name, input });
  }
  const usage = data.usage ?? {};
  return {
    content,
    stopReason:
      choice?.finish_reason ?? data.finish_reason ?? data.output?.finish_reason ?? null,
    usage: {
      inputTokens: usage.prompt_tokens ?? usage.input_tokens ?? 0,
      outputTokens: usage.completion_tokens ?? usage.output_tokens ?? 0,
    },
  };
}

/** Shape of a streaming chunk (`data:` line) in an OpenAI SSE response. */
interface OpenAIStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
  };
}

/** Read an SSE response body line-by-line (uses the WHATWG ReadableStream + TextDecoder). */
async function* sseLines(res: Response): AsyncGenerator<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield line;
    }
  }
  const tail = buf.trim();
  if (tail) yield tail;
}

/**
 * Creates a {@link ModelClient} backed by an OpenAI-compatible Chat Completions API.
 *
 * Direct connection: sends `Authorization: Bearer <apiKey>`.
 * Proxy connection (when `opts.proxyUrl` is set): POSTs to the proxy without the key.
 * Supports both non-streaming (`complete`) and streaming (`streamComplete`).
 */
export function createOpenAICompatModel(
  opts: OpenAIModelOptions = {},
): ModelClient {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const useProxy = typeof opts.proxyUrl === "string" && opts.proxyUrl.length > 0;
  // Callers configure only the base URL (e.g. https://api.deepseek.com); the
  // adapter appends the endpoint path. Idempotent: if a full endpoint was
  // pasted (already ends in /chat/completions), don't append it twice.
  const base = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const endpoint = /\/chat\/completions$/.test(base)
    ? base
    : `${base}/chat/completions`;
  const url = useProxy ? (opts.proxyUrl as string) : endpoint;

  // Shared headers + body (without `stream`), used by both paths.
  function buildReq(req: ModelRequest): {
    headers: Record<string, string>;
    body: Record<string, unknown>;
  } {
    const tools = toOpenAITools(req.tools);
    const body: Record<string, unknown> = {
      model: req.model,
      messages: toOpenAIMessages(req.system, req.messages),
      max_tokens: req.maxTokens ?? opts.maxTokens ?? DEFAULT_MAX_TOKENS,
    };
    if (tools) {
      body.tools = tools;
      body.tool_choice = "auto";
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (!useProxy && opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
    return { headers, body };
  }

  async function post(
    body: Record<string, unknown>,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      let detail = "";
      try {
        detail = await res.text();
      } catch {
        detail = "<unreadable response body>";
      }
      throw new Error(
        `OpenAI-compatible API error ${res.status} ${res.statusText}: ${detail}`,
      );
    }
    return res;
  }

  function debugLog(data: OpenAIResponseBody): void {
    if (!opts.onDebug) return;
    try {
      const msg = data?.choices?.[0]?.message ?? {};
      opts.onDebug({
        keys: Object.keys(msg),
        contentLen: (msg.content ?? "").length,
        reasoningLen: (msg.reasoning_content ?? "").length,
        toolCalls: (msg.tool_calls ?? []).length,
        functionCall: msg.function_call?.name ?? null,
        finish: data?.choices?.[0]?.finish_reason ?? null,
        raw: msg,
      });
    } catch {
      /* ignore */
    }
  }

  return {
    async complete(req: ModelRequest): Promise<ModelResponse> {
      const { headers, body } = buildReq(req);
      const res = await post(body, headers, req.signal);
      const data = (await res.json()) as OpenAIResponseBody;
      debugLog(data);
      return parseResponse(data);
    },

    async streamComplete(
      req: ModelRequest,
      onText: (delta: string) => void,
    ): Promise<ModelResponse> {
      const { headers, body } = buildReq(req);
      body.stream = true;
      body.stream_options = { include_usage: true };
      const res = await post(body, headers, req.signal);

      // If the server ignored `stream:true` and returned a normal JSON body
      // (some non-standard "compatible" deployments do), fall back to one-shot
      // parsing and emit the whole text once.
      const ctype = (res.headers?.get?.("content-type") ?? "").toLowerCase();
      const streamable =
        ctype.includes("event-stream") &&
        !!res.body &&
        typeof res.body.getReader === "function";
      if (!streamable) {
        const data = (await res.json()) as OpenAIResponseBody;
        debugLog(data);
        const resp = parseResponse(data);
        const t = resp.content.map((b) => (b.type === "text" ? b.text : "")).join("");
        if (t) onText(t);
        return resp;
      }

      let textAcc = "";
      let reasoningAcc = "";
      const toolAcc = new Map<number, { id: string; name: string; args: string }>();
      let finish: string | null = null;
      let inTok = 0;
      let outTok = 0;

      for await (const line of sseLines(res)) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") break;
        let chunk: OpenAIStreamChunk;
        try {
          chunk = JSON.parse(payload) as OpenAIStreamChunk;
        } catch {
          continue;
        }
        const choice = chunk.choices?.[0];
        const delta = choice?.delta;
        if (delta) {
          if (typeof delta.content === "string" && delta.content) {
            textAcc += delta.content;
            onText(delta.content);
          } else if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
            reasoningAcc += delta.reasoning_content;
            onText(delta.reasoning_content);
          }
          for (const tc of delta.tool_calls ?? []) {
            const idx = tc.index ?? 0;
            const cur = toolAcc.get(idx) ?? { id: "", name: "", args: "" };
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name = tc.function.name;
            if (tc.function?.arguments) cur.args += tc.function.arguments;
            toolAcc.set(idx, cur);
          }
        }
        if (choice?.finish_reason) finish = choice.finish_reason;
        if (chunk.usage) {
          inTok = chunk.usage.prompt_tokens ?? chunk.usage.input_tokens ?? inTok;
          outTok = chunk.usage.completion_tokens ?? chunk.usage.output_tokens ?? outTok;
        }
      }

      const content: ContentBlock[] = [];
      const finalText = textAcc || reasoningAcc;
      if (finalText) content.push({ type: "text", text: finalText });
      for (const { id, name, args } of toolAcc.values()) {
        if (!name) continue;
        let input: unknown = {};
        try {
          input = args ? JSON.parse(args) : {};
        } catch {
          input = {};
        }
        content.push({ type: "tool_use", id: id || `call_${name}`, name, input });
      }
      if (opts.onDebug) {
        try {
          opts.onDebug({
            stream: true,
            textLen: textAcc.length,
            reasoningLen: reasoningAcc.length,
            toolCalls: toolAcc.size,
            finish,
          });
        } catch {
          /* ignore */
        }
      }
      return {
        content,
        stopReason: finish,
        usage: { inputTokens: inTok, outputTokens: outTok },
      };
    },
  };
}

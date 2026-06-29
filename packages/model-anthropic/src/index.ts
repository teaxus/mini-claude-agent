// @mca/model-anthropic — a ModelClient implementation for the Anthropic
// Messages API.
//
// Zero runtime dependencies: uses only the Fetch API (injectable for tests /
// React Native). Implements the non-streaming path; the streaming path is left
// as a TODO (React Native first uses non-streaming).

import type {
  ContentBlock,
  ModelClient,
  ModelRequest,
  ModelResponse,
} from "@mca/core";

/**
 * Options for {@link createAnthropicModel}.
 */
export interface AnthropicModelOptions {
  /** API key. Sent as `x-api-key` for direct connections; omitted in proxy mode. */
  apiKey?: string;
  /** Base URL for the Anthropic API. Defaults to `https://api.anthropic.com`. */
  baseUrl?: string;
  /**
   * Proxy URL. When set, requests POST here and the API key is NOT sent
   * (the backend is expected to attach credentials).
   */
  proxyUrl?: string;
  /** `anthropic-version` header value. Defaults to `2023-06-01`. */
  version?: string;
  /** Default `max_tokens`. Overridden per-request by `req.maxTokens`. */
  maxTokens?: number;
  /** Custom fetch implementation. Defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch;
}

/** Default Anthropic API base URL. */
const DEFAULT_BASE_URL = "https://api.anthropic.com";
/** Default `anthropic-version` header value. */
const DEFAULT_VERSION = "2023-06-01";
/** Default `max_tokens` when none is provided. */
const DEFAULT_MAX_TOKENS = 4096;

/** Shape of the (subset of the) Anthropic Messages API JSON response we consume. */
interface AnthropicResponseBody {
  content?: ContentBlock[];
  stop_reason?: string | null;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

/** A parsed `data:` event in an Anthropic streaming (SSE) response. */
interface AnthropicStreamEvent {
  type: string;
  index?: number;
  message?: { usage?: { input_tokens?: number } };
  content_block?: { type?: string; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
    stop_reason?: string | null;
  };
  usage?: { output_tokens?: number };
}

/** Read an SSE response body line-by-line (WHATWG ReadableStream + TextDecoder). */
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
 * Creates a {@link ModelClient} backed by the Anthropic Messages API.
 *
 * Direct connection: sends `x-api-key`, `anthropic-version`, `content-type`.
 * Proxy connection (when `opts.proxyUrl` is set): POSTs to the proxy with the
 * same body but does NOT attach the API key (the backend supplies it).
 * Supports both non-streaming (`complete`) and streaming (`streamComplete`).
 */
export function createAnthropicModel(
  opts: AnthropicModelOptions = {},
): ModelClient {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const version = opts.version ?? DEFAULT_VERSION;

  const useProxy = typeof opts.proxyUrl === "string" && opts.proxyUrl.length > 0;
  const url = useProxy
    ? (opts.proxyUrl as string)
    : `${opts.baseUrl ?? DEFAULT_BASE_URL}/v1/messages`;

  // Shared headers + body (without `stream`), used by both paths.
  function buildReq(req: ModelRequest): {
    headers: Record<string, string>;
    body: Record<string, unknown>;
  } {
    const body: Record<string, unknown> = {
      model: req.model,
      system: req.system,
      max_tokens: req.maxTokens ?? opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      // Messages are already in Anthropic shape — pass through unchanged.
      messages: req.messages,
      // Map ToolSpec -> Anthropic tool definition (inputSchema -> input_schema).
      tools: req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      })),
    };
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "anthropic-version": version,
    };
    if (!useProxy && opts.apiKey) headers["x-api-key"] = opts.apiKey;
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
        `Anthropic API error ${res.status} ${res.statusText}: ${detail}`,
      );
    }
    return res;
  }

  return {
    async complete(req: ModelRequest): Promise<ModelResponse> {
      const { headers, body } = buildReq(req);
      const res = await post(body, headers, req.signal);
      const data = (await res.json()) as AnthropicResponseBody;
      return {
        content: data.content ?? [],
        stopReason: data.stop_reason ?? null,
        usage: {
          inputTokens: data.usage?.input_tokens ?? 0,
          outputTokens: data.usage?.output_tokens ?? 0,
        },
      };
    },

    async streamComplete(
      req: ModelRequest,
      onText: (delta: string) => void,
    ): Promise<ModelResponse> {
      const { headers, body } = buildReq(req);
      body.stream = true;
      const res = await post(body, headers, req.signal);

      // Fall back to one-shot if the server didn't actually stream.
      const ctype = (res.headers?.get?.("content-type") ?? "").toLowerCase();
      const streamable =
        ctype.includes("event-stream") &&
        !!res.body &&
        typeof res.body.getReader === "function";
      if (!streamable) {
        const data = (await res.json()) as AnthropicResponseBody;
        const content = data.content ?? [];
        const t = content.map((b) => (b.type === "text" ? b.text : "")).join("");
        if (t) onText(t);
        return {
          content,
          stopReason: data.stop_reason ?? null,
          usage: {
            inputTokens: data.usage?.input_tokens ?? 0,
            outputTokens: data.usage?.output_tokens ?? 0,
          },
        };
      }

      const blocks = new Map<
        number,
        { type: string; text: string; id: string; name: string; partial: string }
      >();
      let stopReason: string | null = null;
      let inTok = 0;
      let outTok = 0;

      for await (const line of sseLines(res)) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        let ev: AnthropicStreamEvent;
        try {
          ev = JSON.parse(payload) as AnthropicStreamEvent;
        } catch {
          continue;
        }
        if (ev.type === "message_start") {
          inTok = ev.message?.usage?.input_tokens ?? inTok;
        } else if (ev.type === "content_block_start" && ev.index != null) {
          const cb = ev.content_block ?? {};
          blocks.set(ev.index, {
            type: cb.type ?? "text",
            text: "",
            id: cb.id ?? "",
            name: cb.name ?? "",
            partial: "",
          });
        } else if (ev.type === "content_block_delta" && ev.index != null) {
          const blk =
            blocks.get(ev.index) ?? { type: "text", text: "", id: "", name: "", partial: "" };
          if (ev.delta?.type === "text_delta" && ev.delta.text) {
            blk.text += ev.delta.text;
            onText(ev.delta.text);
          } else if (ev.delta?.type === "input_json_delta" && ev.delta.partial_json) {
            blk.partial += ev.delta.partial_json;
          }
          blocks.set(ev.index, blk);
        } else if (ev.type === "message_delta") {
          if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason;
          outTok = ev.usage?.output_tokens ?? outTok;
        } else if (ev.type === "message_stop") {
          break;
        }
      }

      const content: ContentBlock[] = [];
      for (const i of [...blocks.keys()].sort((a, b) => a - b)) {
        const blk = blocks.get(i)!;
        if (blk.type === "tool_use") {
          let input: unknown = {};
          try {
            input = blk.partial ? JSON.parse(blk.partial) : {};
          } catch {
            input = {};
          }
          content.push({ type: "tool_use", id: blk.id || `call_${blk.name}`, name: blk.name, input });
        } else if (blk.text) {
          content.push({ type: "text", text: blk.text });
        }
      }
      return { content, stopReason, usage: { inputTokens: inTok, outputTokens: outTok } };
    },
  };
}

# mcagent

**Mini Claude Code** — a small, portable agent SDK. The "brain" (a Claude-Code-style
agent loop) plus pluggable model adapters and tools, bundled into one zero-runtime-dependency
package.

This package re-exports and **bundles in** the `@mca/*` workspace packages
(`core` + `model-anthropic` + `model-openai` + `prompts` + `tools-node` / `tools-rn`),
so consumers install only `mcagent`.

## Install

```bash
npm i mcagent        # or: bun add mcagent / pnpm add mcagent
```

## Use (Node / Bun)

```ts
import { createAgent, createOpenAICompatModel, nodeTools, DEFAULT_SYSTEM_PROMPT } from "mcagent";

const client = createOpenAICompatModel({ apiKey: process.env.LLM_KEY, baseUrl: "https://api.deepseek.com" });
const agent = createAgent({
  client,
  model: "deepseek-chat",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  tools: nodeTools,                       // Read / Write / Edit / Bash / Glob / Grep
  onEvent: (e) => { if (e.type === "tool_use") console.log(e.name, e.input); },
});

const { text } = await agent.run("read config.json and bump port to 8080");
```

## Use (browser / React Native)

```ts
// No node:* deps — the browser entry excludes @mca/tools-node.
import { createAgent, createOpenAICompatModel } from "mcagent/browser";
// RN hosts also get createRnTools(fsPort). Route model calls through a backend
// proxy (proxyUrl) so the API key never ships to the client.
```

## Entry points

| import | contents |
|---|---|
| `mcagent` | core loop + model adapters + prompts + **Node tools** (`tools-node`) |
| `mcagent/browser` | core loop + model adapters + prompts + **RN tools** (`tools-rn`), no `node:*` |

## API

See the full manual: [`mini-claude-code使用手册.md`](../../mini-claude-code使用手册.md)
(§4 API reference, §7 multi-agent, §8 tools).

## Build (maintainers)

```bash
bun install
bun run build        # tsup → dist/{index,browser}.{js,cjs,d.ts}
```

`tsup` bundles the `@mca/*` sources in (`noExternal`) and keeps `node:*` external.

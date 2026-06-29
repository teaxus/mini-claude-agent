# mini-claude-code 使用手册

> 本手册同时面向**人类开发者**和**AI 编码代理**。
>
> **AI 代理须知（AGENT NOTE）**：本仓库（`mini-claude-agent`）是一个 Bun workspace monorepo，所有 `@mca/*` 包的入口都直接指向**未编译的 `./src/index.ts`**，且 import 使用 `.ts` 扩展名 —— 因此**只能在 Bun（或显式开启 `allowImportingTsExtensions` 的打包器）下运行**。下文「§4 核心 API 速查」与「§11 机器可读事实表」以**源码**为准（`API.md` 个别处略旧，例如 `ModelClient` 实际含 `streamComplete`、`RunResult` 实际含 `usage`、并已有 `@mca/model-openai`）。引用 API 前请以 §4 / §11 为权威。

---

## 目录

- [1. 它是什么 / 用途](#1-它是什么--用途)
- [2. 心智模型与架构](#2-心智模型与架构)
- [3. 五分钟跑通](#3-五分钟跑通)
- [4. 核心 API 速查（以源码为准）](#4-核心-api-速查以源码为准)
- [5. 开发你自己的 Agent](#5-开发你自己的-agent)
- [6. CS 架构（以 Electron 为例）](#6-cs-架构以-electron-为例)
- [7. 场景一：统筹大 agent + A/B 子 agent](#7-场景一统筹大-agent--ab-子-agent)
- [8. 场景二：给 A/B agent 实现工具](#8-场景二给-ab-agent-实现工具)
- [9. 改造点清单（想改什么去哪改）](#9-改造点清单想改什么去哪改)
- [10. 打包成库 / 供其他项目集成](#10-打包成库--供其他项目集成)
- [11. 给 AI 集成者的速查（机器可读事实表）](#11-给-ai-集成者的速查机器可读事实表)
- [12. 已知边界 / 暂未实现](#12-已知边界--暂未实现)

---

## 1. 它是什么 / 用途

**mini-claude-code（仓库名 `mini-claude-agent`）是一个又小又强、可跨平台移植的 AI agent 框架 —— 一个「mini 版 Claude Code」。**

- **大脑**：抄 Claude Code 的核心 —— 一个「调模型 → 执行工具 → 把结果回灌 → 再调模型 → 直到模型不再请求工具」的循环，加一套高质量系统提示词。
- **手**：所有工具都是「先声明契约（`defineTool`），再注入实现（`.implement`）」。核心不绑定任何平台能力。
- **跨平台**：一套纯 JS/TS 核心（零平台依赖，仅用标准 JS + `fetch`），通过不同的「工具适配器」覆盖 服务器 / 桌面 / 树莓派 / iOS(RN) / 浏览器。

### 用途定位

| 你想要的 | mini-claude-code 给你的 |
|---|---|
| 在自己的产品里嵌一个「会用工具干活」的 agent | 一个 ~体量极小、可读、可改的 agent 主循环 |
| 接任意模型（Claude / DeepSeek / Kimi / GLM / Qwen / OpenRouter…） | 两个 `ModelClient` 适配器（Anthropic 协议 + OpenAI 兼容协议），可再加 |
| 让 agent 操作文件 / 跑命令 / 调你的业务 API | `defineTool` + 现成的 Node 工具集（Read/Write/Edit/Bash/Glob/Grep） |
| 多个专精 agent 协作 | 内置 `subagents` 注册表 + `Task` 工具（§7） |
| 桌面 / 浏览器 / 移动端 | 把工具适配器换掉，核心一行不改（§6） |

### 它**不是**什么

- 不是 Claude Code CLI 的替代品（没有权限系统、没有 MCP 客户端、没有 TUI、没有插件/skill 体系）。
- 不是「开箱即用的产品」，而是「一套可嵌入的 SDK 内核 + 一个 Electron 调试 GUI 示例」。
- 与外层 `open-claude-code` 仓库**完全独立**（各自有 git）。文档里出现的 `src/...` 指的是被参考的来源仓库，不是本项目。

---

## 2. 心智模型与架构

### 2.1 三层结构

```
┌─────────────────────────────────────────────────────────────┐
│  你的宿主 (CLI / Electron 主进程 / 后端服务 / RN App)            │
│   - 持有 API key、会话历史、UI/IPC                              │
│   - 组装并调用 agent.run()                                     │
└───────────────┬─────────────────────────────────────────────┘
                │ createAgent({ client, model, tools, ... })
        ┌───────▼───────────────────────────────────────┐
        │  @mca/core  （纯净内核，零平台依赖）              │
        │   run() 主循环：                                │
        │   ┌──────────────────────────────────────────┐ │
        │   │ 调模型 → 有 tool_use? ──是──→ 执行工具      │ │
        │   │   ▲                              │         │ │
        │   │   └────── 把 tool_result 回灌 ◀──┘         │ │
        │   │      否 → 收尾返回最终文本                  │ │
        │   └──────────────────────────────────────────┘ │
        └───┬───────────────────────┬────────────────────┘
            │ ModelClient 契约        │ Tool 契约
   ┌────────▼─────────┐     ┌────────▼───────────────────────┐
   │ 模型适配器         │     │ 工具适配器                       │
   │ @mca/model-anthropic│   │ @mca/tools-node（fs/shell/rg）   │
   │ @mca/model-openai   │   │ @mca/tools-rn（注入 FileSystemPort）│
   │ （你也可自己写）     │   │ 你的业务工具（defineTool）         │
   └───────────────────┘     └────────────────────────────────┘
```

**一句话**：`@mca/core` 只认两个契约 —— `ModelClient`（怎么跟模型说话）和 `Tool`（怎么干活）。把这两个契约的实现换掉，就能换模型、换平台。

### 2.2 一轮 `run()` 的数据流

```
agent.run("帮我把 config.json 里的 port 改成 8080")
  └─ messages = [history..., {user: "帮我..."}]
     loop（最多 maxSteps=500 步；maxSteps=-1 则无限，靠 signal 中断）:
       1. client.streamComplete / complete({ model, system, messages, tools })
       2. 模型回： [text "我先读一下"], [tool_use Read {file_path:"config.json"}]
       3. 无 tool_use? → 触发 done 事件，return { ...steps, usage, stopReason:"done" }
          （跑满 maxSteps 退出时同样 return，但 stopReason:"max_steps" 表示被截断）
          有 tool_use? → 对每个 tool_use 调 dispatchToolUse → 得到 tool_result
       4. messages.push({ role:"user", content:[tool_result...] })
       5. compactMessages(messages, maxContextChars)  // 上下文压缩
       6. 回到 1
```

每一步都会通过 `onEvent` 回调把过程事件（`assistant` / `text_delta` / `tool_use` / `tool_result` / `done`）发出去，宿主据此更新 UI/日志。

### 2.3 包一览

| 包 | 作用 | 平台依赖 |
|---|---|---|
| `@mca/core` | 主循环、`createAgent`、`defineTool`、子 agent、TodoWrite、上下文压缩、工具分发 | **零依赖**（只用标准 JS + `fetch`） |
| `@mca/model-anthropic` | Anthropic Messages API 适配器（`complete` + `streamComplete`，直连/代理两档） | 仅 `fetch` |
| `@mca/model-openai` | OpenAI 兼容 Chat Completions 适配器（DeepSeek/OpenRouter/Kimi/GLM/Qwen…，`complete` + `streamComplete`） | 仅 `fetch` |
| `@mca/prompts` | `DEFAULT_SYSTEM_PROMPT` + `buildSystemPrompt()` | 无 |
| `@mca/tools-node` | Read/Write/Edit/Bash/Glob/Grep（Node/Bun） | `node:*` |
| `@mca/tools-rn` | iOS/RN 工具，靠注入 `FileSystemPort` | 无（实现由宿主注入） |
| `gui/`（非 `@mca` 包） | Electron 调试 GUI（Vue3 + Element Plus），CS 架构参考实现 | Electron |

---

## 3. 五分钟跑通

> 前置：安装 [Bun](https://bun.sh)。本仓库用 Bun workspaces，**必须在 `mini-claude-agent/` 根目录** `bun install`。

### 3.1 不需要 API key 的 mock 演示

```bash
bun install
bun run examples/mock-demo.ts
```

它用一个「脚本化的假 `ModelClient`」+「假 `Read` 工具」跑通主循环（调模型 → 调工具 → 再调模型 → 结束），直观打印每一步事件。源码见 [`examples/mock-demo.ts`](./examples/mock-demo.ts)。

### 3.2 接真实模型（会产生 token 费用）

```bash
export ANTHROPIC_API_KEY=sk-ant-...
bun run examples/node-real.ts
```

最小组装代码（这就是「用本框架开发」的全部样板）：

```ts
import { createAgent } from "@mca/core";
import { createAnthropicModel } from "@mca/model-anthropic";
import { DEFAULT_SYSTEM_PROMPT } from "@mca/prompts";
import { nodeTools } from "@mca/tools-node";

const client = createAnthropicModel({ apiKey: process.env.ANTHROPIC_API_KEY });

const agent = createAgent({
  client,
  model: "claude-opus-4-8",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  tools: nodeTools,                 // Read/Write/Edit/Bash/Glob/Grep
  onEvent: (e) => {
    if (e.type === "tool_use") console.log("→", e.name, e.input);
    if (e.type === "done") console.log("✓", e.text);
  },
});

const result = await agent.run("读 config.json，把 port 改成 8080，再读回确认");
console.log(result.text);          // 最终文本
console.log(result.steps, result.usage); // 步数 + token 用量
```

接 **DeepSeek / Kimi / GLM / Qwen / OpenRouter** 等：把 `createAnthropicModel` 换成 `createOpenAICompatModel`（见 §4.2、§5.1）。

---

## 4. 核心 API 速查（以源码为准）

> 全部签名与字段名与 `packages/*/src` 源码逐字一致。这是写代码时的权威参考。

### 4.1 `@mca/core`

**消息类型**

```ts
type Role = "user" | "assistant";
interface TextBlock        { type: "text"; text: string; }
interface ToolUseBlock     { type: "tool_use"; id: string; name: string; input: unknown; }
interface ToolResultBlock  { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean; }
type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;
interface Message          { role: Role; content: ContentBlock[]; }
```

**工具契约**

```ts
interface ToolSpec    { name: string; description: string; inputSchema: Record<string, unknown>; }
interface ToolContext {
  signal?: AbortSignal;
  cwd?: string;
  spawn?: (subagentType: string, prompt: string) => Promise<string>; // 配了 subagents 时注入
  log?: (msg: string) => void;
}
type ToolHandler<I> = (input: I, ctx: ToolContext) => Promise<string> | string;
interface Tool<I = any> { spec: ToolSpec; call: ToolHandler<I>; }
interface ToolDef       { spec: ToolSpec; implement<I = any>(handler: ToolHandler<I>): Tool<I>; }

function defineTool(spec: ToolSpec): ToolDef;
```

**模型契约**（核心只声明，由适配器实现）

```ts
interface ModelRequest  { model: string; system: string; messages: Message[]; tools: ToolSpec[]; maxTokens?: number; signal?: AbortSignal; }
interface ModelResponse { content: ContentBlock[]; stopReason: string | null; usage?: { inputTokens: number; outputTokens: number }; }
interface ModelClient {
  complete(req: ModelRequest): Promise<ModelResponse>;
  streamComplete?(req: ModelRequest, onText: (delta: string) => void): Promise<ModelResponse>; // 可选；有则优先用
}
```

**Agent**

```ts
interface SubagentConfig { systemPrompt?: string; tools: Tool[]; model?: string; maxSteps?: number; }

type AgentEvent =
  | { type: "assistant";   content: ContentBlock[] }
  | { type: "text_delta";  text: string }                            // 流式增量
  | { type: "tool_use";    name: string; input: unknown }
  | { type: "tool_result"; name: string; output: string; isError: boolean }
  | { type: "done";        text: string };

interface AgentConfig {
  client: ModelClient;                       // 必填
  model: string;                             // 必填
  tools: Tool[];                             // 必填
  systemPrompt?: string;                     // 缺省 MINIMAL_SYSTEM_PROMPT
  maxSteps?: number;                         // 缺省 500（防失控上限，触顶→"max_steps"）；-1=无上限，靠 signal 中断
  subagents?: Record<string, SubagentConfig>;// 子 agent 注册表（key 即 subagent_type）
  onEvent?: (e: AgentEvent) => void;
  maxContextChars?: number;                  // 缺省 600_000
}

interface RunResult { text: string; messages: Message[]; steps: number; usage: { inputTokens: number; outputTokens: number }; stopReason: "done" | "max_steps"; }
interface Agent     { run(input: string, opts?: { signal?: AbortSignal; history?: Message[] }): Promise<RunResult>; }

function createAgent(config: AgentConfig): Agent;
const MINIMAL_SYSTEM_PROMPT: string;
```

**内置工具工厂 / 工具函数**

```ts
function createTodoTool(): Tool;   // "TodoWrite" —— 有状态（闭包），每次工厂调用得到独立实例
function createTaskTool(): Tool;   // "Task" —— 通过 ctx.spawn 派发子 agent（未配 subagents 时返回错误字符串）
function compactMessages(messages: Message[], maxChars: number, keepRecent?: number): Message[];
function estimateChars(messages: Message[]): number;
function dispatchToolUse(block: ToolUseBlock, tools: Tool[], ctx: ToolContext): Promise<ToolResultBlock>;
```

### 4.2 `@mca/model-anthropic` / `@mca/model-openai`

```ts
// Anthropic 协议（/v1/messages）。Claude 系列。
function createAnthropicModel(opts?: {
  apiKey?: string; baseUrl?: string;   // 缺省 https://api.anthropic.com
  proxyUrl?: string;                   // 设了就 POST 到代理，且不发 apiKey（后端附凭证）
  version?: string;                    // 缺省 2023-06-01
  maxTokens?: number; fetchImpl?: typeof fetch;
}): ModelClient;                       // 含 complete + streamComplete

// OpenAI 兼容协议（/chat/completions）。DeepSeek / OpenRouter / Kimi / GLM / Qwen / vLLM / Ollama …
function createOpenAICompatModel(opts?: {
  apiKey?: string; baseUrl?: string;   // 缺省 https://api.openai.com/v1；路径自动补 /chat/completions
  proxyUrl?: string; maxTokens?: number; fetchImpl?: typeof fetch;
  onDebug?: (info: Record<string, unknown>) => void; // 诊断响应形状
}): ModelClient;                       // 含 complete + streamComplete；自动兼容 reasoning_content / 扁平 text / DashScope output
```

常见 `baseUrl`（OpenAI 兼容）：

| 供应商 | baseUrl |
|---|---|
| OpenAI | `https://api.openai.com/v1` |
| DeepSeek | `https://api.deepseek.com` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| Moonshot/Kimi | `https://api.moonshot.cn/v1` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` |
| 通义千问 Qwen | `https://dashscope.aliyuncs.com/compatible-mode/v1` |

### 4.3 `@mca/prompts`

```ts
const DEFAULT_SYSTEM_PROMPT: string; // Claude Code 风格：先理解再动手 / 改前必读 / 最小改动 / 用 TodoWrite+Task / 改完验证 / 简洁沟通
function buildSystemPrompt(opts?: { base?: string; appendContext?: string }): string;
// appendContext 非空时拼成 `${base}\n\n# Environment & context\n${context}`
```

### 4.4 `@mca/tools-node` / `@mca/tools-rn`

```ts
// Node/Bun：Read / Write / Edit / Bash / Glob / Grep。输入字段名是 file_path。
function createNodeTools(opts?: { cwd?: string }): Tool[]; // ctx.cwd > opts.cwd > process.cwd()
const nodeTools: Tool[];                                   // = createNodeTools()

// iOS/RN：Read / Write / Edit / Glob（+ Bash 存根，iOS 无 shell）。输入字段名是 path。
interface FileSystemPort {
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  readDir(path: string): Promise<string[]>;
}
function createRnTools(fs: FileSystemPort): Tool[]; // 宿主注入 fs（expo-file-system / react-native-fs）
```

> ⚠️ **字段名差异**：`tools-node` 的 Read/Edit/Write 用 `file_path`，`tools-rn` 用 `path`。自定义工具时各自跟随对应平台习惯，或统一你自己的命名。

---

## 5. 开发你自己的 Agent

「开发自己的 agent」= 选好**模型适配器** + 准备好**工具** + 写好**系统提示词**，喂给 `createAgent`，再用 `onEvent` 接管过程。

### 5.1 第一步：选 / 写模型适配器

- 用 Claude → `createAnthropicModel`。
- 用任何 OpenAI 兼容端点 → `createOpenAICompatModel`。
- 用一个**还没适配**的私有协议 → 自己实现 `ModelClient`（只需实现 `complete`，`streamComplete` 可选）：

```ts
import type { ModelClient, ModelRequest, ModelResponse } from "@mca/core";

export function createMyModel(opts: { apiKey: string }): ModelClient {
  return {
    async complete(req: ModelRequest): Promise<ModelResponse> {
      const res = await fetch("https://my-llm/v1/chat", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}` },
        body: JSON.stringify({ model: req.model, system: req.system, messages: req.messages, tools: req.tools }),
        signal: req.signal,
      });
      const data = await res.json();
      // 关键：把你家协议翻译回 core 的 ContentBlock[]（text / tool_use）
      return { content: /* ... */ [], stopReason: data.stop_reason ?? null,
               usage: { inputTokens: 0, outputTokens: 0 } };
    },
  };
}
```

> 适配器的唯一职责：**把 core 的 `Message[]`/`ToolSpec[]` 翻译成你家协议，再把返回翻译回 `ContentBlock[]`**。下游主循环完全不感知协议差异。参考 `packages/model-openai/src/index.ts` 的 `toOpenAIMessages` / `parseResponse`。

### 5.2 第二步：写自定义工具

工具 = `defineTool(契约).implement(实现)`。**实现里要自己 try/catch，把错误变成「能让模型自我纠正」的字符串，不要往外抛裸异常。**

```ts
import { defineTool } from "@mca/core";

export const queryOrder = defineTool({
  name: "query_order",
  description: "按订单号查询订单状态。返回 JSON 文本。",
  inputSchema: {
    type: "object",
    properties: { orderId: { type: "string", description: "订单号，形如 ORD-123" } },
    required: ["orderId"],
    additionalProperties: false,
  },
}).implement<{ orderId: string }>(async (input, ctx) => {
  if (!input?.orderId) return "Error: orderId 必填。";
  try {
    const res = await fetch(`https://api.internal/orders/${encodeURIComponent(input.orderId)}`, { signal: ctx.signal });
    if (!res.ok) return `Error: 查询失败 HTTP ${res.status}。请确认订单号是否存在。`;
    return JSON.stringify(await res.json());
  } catch (e) {
    return `Error: 调用订单服务异常：${e instanceof Error ? e.message : String(e)}`;
  }
});
```

要点：
- `inputSchema` 是普通 **JSON Schema 对象**（不是 zod），字段尽量带清晰 `description` —— 这是模型「学会」怎么用工具的唯一依据。
- 工具返回值**必须是字符串**（非字符串会被 `String()` 兜底）。要返回结构化数据就 `JSON.stringify`。
- `ctx.signal` 透传给你的 `fetch`/子进程，支持用户中断。

### 5.3 第三步：定制系统提示词

```ts
import { buildSystemPrompt, DEFAULT_SYSTEM_PROMPT } from "@mca/prompts";

const system = buildSystemPrompt({
  base: DEFAULT_SYSTEM_PROMPT,                 // 或换成你自己的 base
  appendContext: [
    "# 业务约束",
    "- 你是「订单助手」，只处理订单查询/退款，别的礼貌拒绝。",
    "- 涉及退款金额 > 1000 必须先用 escalate 工具上报。",
    `- 当前时间：${new Date().toISOString()}`,
  ].join("\n"),
});
```

### 5.4 过程控制：事件流 / 取消 / 多轮 / token

```ts
const controller = new AbortController();

const agent = createAgent({
  client, model, tools, systemPrompt,
  maxSteps: 30,                 // 防失控的步数上限
  maxContextChars: 400_000,     // 超过就压缩较旧的 tool_result
  onEvent: (e) => {
    switch (e.type) {
      case "text_delta":  process.stdout.write(e.text); break;     // 流式打字机
      case "tool_use":    ui.showToolStart(e.name, e.input); break;
      case "tool_result": ui.showToolEnd(e.name, e.output, e.isError); break;
      case "done":        ui.finalize(e.text); break;
    }
  },
});

// 多轮对话：自己持有 history（上一轮 run 返回的 messages 即是），下一轮传进去
let history: Message[] = [];
const r1 = await agent.run("查一下 ORD-1", { history, signal: controller.signal });
history = r1.messages;
const r2 = await agent.run("那 ORD-2 呢？", { history }); // 模型能看到上一轮上下文

// 取消：controller.abort() —— 会中断 fetch 与正在跑的工具
```

---

## 6. CS 架构（以 Electron 为例）

> 🧰 **想直接拿 `gui/` 当模版起一个新桌面应用**？用一键脚手架：`bun run scaffold:gui <目标目录> --name "你的应用名"`（拷贝 + 内联 `@mca/*` + 重写品牌，产出自包含可二次编辑的副本）。改造点（seam）速查 + 手动步骤见 [`gui/二次开发模版指南.md`](./gui/二次开发模版指南.md)。

### 6.1 为什么 agent 必须跑在「服务端」

agent 持有 **API key**，并要执行**有副作用的工具**（读写文件、跑命令、调内网 API）。这些**绝不能放在客户端（渲染进程 / 浏览器 / 移动端 UI）**：会泄露密钥、且客户端没有文件/进程能力。

所以标准结构是 **C/S**：

```
   客户端 (Client)                          服务端 (Server)
   渲染层 / 浏览器 / RN UI                    Electron 主进程 / 后端服务
   ──────────────────                       ────────────────────────
   - 收集用户输入、展示消息流                  - 持有 API key
   - 不碰 key、不碰文件                        - 组装 createAgent + 工具
        │   send(text)                        - 跑 agent.run()
        │ ───────────────────────────────▶    - 把过程事件回推客户端
        │                                            │
        │   ◀─────────────────────────────  status/message/tool/delta/error/usage
        ▼                                            ▼
   订阅事件、渲染                              onEvent → 推送
```

本仓库的 `gui/` 就是这套结构的**可运行参考实现**：Electron 主进程 = 服务端，Vue 渲染层 = 客户端，IPC = 传输层。

### 6.2 进程 / 事件契约（取自现有 `gui/`）

**服务端（主进程）**把 agent 包成一个 `sendMessage`，并通过 `webContents.send` 把事件推给渲染层 —— 见 [`gui/src/main/agent.js`](./gui/src/main/agent.js)：

```js
// 主进程：组装 + 跑 + 推事件（简化自 gui/src/main/agent.js）
import { createAgent } from '@mca/core'
import { createOpenAICompatModel } from '@mca/model-openai'
import { createNodeTools } from '@mca/tools-node'
import { DEFAULT_SYSTEM_PROMPT } from '@mca/prompts'

export async function sendMessage(wc, ctx, text) {
  const client = createOpenAICompatModel({ apiKey, baseUrl })
  const tools  = createNodeTools({ cwd: ctx.project })
  const agent  = createAgent({
    client, model, systemPrompt: DEFAULT_SYSTEM_PROMPT, tools,
    onEvent: (e) => {
      if (e.type === 'text_delta')  wc.send('agent:delta',   { text: e.text })
      if (e.type === 'assistant')   wc.send('agent:message', { text: collectText(e.content) })
      if (e.type === 'tool_result') wc.send('agent:tool',    { text: e.name, ok: !e.isError })
    },
  })
  wc.send('agent:status', { state: 'running' })
  const res = await agent.run(text, { history: toMessages(ctx.history), signal })
  wc.send('agent:usage',  { total: res.usage.inputTokens + res.usage.outputTokens })
  wc.send('agent:status', { state: 'idle' })
}
```

**IPC 契约**（取自 [`gui/src/preload/index.js`](./gui/src/preload/index.js)，`contextBridge` 暴露成 `window.mca`）：

| 方向 | 通道 | 含义 |
|---|---|---|
| client → server | `agent:send(ctx, text)` | 发一条用户消息 |
| client → server | `agent:abort(conversationId)` | 中断当前生成 |
| server → client | `agent:status` | `running` / `idle` |
| server → client | `agent:message` | 一段助手文本 |
| server → client | `agent:delta` | 流式增量（对应 `text_delta`） |
| server → client | `agent:tool` | 工具调用结果摘要 |
| server → client | `agent:error` | 错误 / 已停止 |
| server → client | `agent:usage` | 本轮 token 用量 |

> 关键设计：**渲染层每轮都把完整 `history` 传给主进程，主进程不持有会话状态**（`resetConversation` 是空实现）。这让主进程无状态、易横向扩展。

### 6.3 换成真正的后端服务

把「Electron 主进程」换成一台 **Node/Bun 后端**，把「IPC」换成 **WebSocket / SSE**，契约不变：

```
浏览器/小程序/App  ──WebSocket── >  Bun 服务  ──> createAgent().run()
   send {type:"send", text}                       onEvent → ws.send({type:"delta"/"tool"/"done"})
```

- 浏览器/移动端要直连模型时，用适配器的 `proxyUrl` 模式：客户端把请求打到你的后端代理，**API key 只存在后端**（`createAnthropicModel({ proxyUrl })` / `createOpenAICompatModel({ proxyUrl })` 在代理模式下不发 key）。
- 工具在后端执行（`@mca/tools-node`）；若要让浏览器端本地干活，则改用浏览器工具适配器（`@mca/tools-web`，规划中）或 RN 适配器。

---

## 7. 场景一：统筹大 agent + A/B 子 agent

> 需求：有 A、B 两套业务逻辑；要 a、b 两个子 agent 分别处理，再加 1 个统筹大 agent 对接人类、把任务分派给 A/B。

有两种实现路线，**按「谁来决定路由」选**：

### 7.1 路线 A：内置 `subagents` 注册表 + `Task` 工具（让**模型**决定派给谁）—— 推荐

这是框架原生支持的方式。统筹 agent 拿到一个 `Task` 工具，子 agent 注册在 `subagents` 里；模型自己判断「这件事该给 A 还是 B」，调 `Task(subagent_type, prompt)` 派活，子 agent 跑完返回**一段最终报告**给统筹 agent 汇总。

```ts
import { createAgent, createTaskTool } from "@mca/core";
import { createOpenAICompatModel } from "@mca/model-openai";
import { buildSystemPrompt, DEFAULT_SYSTEM_PROMPT } from "@mca/prompts";
import { toolsForDomainA } from "./domainA/tools";   // 见 §8
import { toolsForDomainB } from "./domainB/tools";

const client = createOpenAICompatModel({ apiKey: process.env.LLM_KEY, baseUrl: "https://api.deepseek.com" });
const model = "deepseek-chat";

const coordinator = createAgent({
  client,
  model,
  tools: [createTaskTool()],                 // 统筹 agent 只需要一个「派活」工具
  systemPrompt: buildSystemPrompt({
    base: DEFAULT_SYSTEM_PROMPT,
    appendContext: [
      "你是统筹协调者，负责理解用户意图并把任务拆给专精子 agent，最后汇总结果回复用户。",
      "可用子 agent：",
      "- domain-a：处理 A 业务（订单 / 交易）。",
      "- domain-b：处理 B 业务（内容 / 文案）。",
      "用 Task 工具派活：subagent_type 选 domain-a 或 domain-b，prompt 写清楚独立、自包含的任务说明（子 agent 看不到当前对话）。",
      "需要时可多次派活、并把多个子 agent 的结果整合后再回复。",
    ].join("\n"),
  }),
  subagents: {
    "domain-a": {
      systemPrompt: "你只处理 A 业务（订单/交易）。只用给你的工具，干完用一段话汇报结果。",
      tools: toolsForDomainA,
      // model / maxSteps 可选，缺省继承统筹 agent
    },
    "domain-b": {
      systemPrompt: "你只处理 B 业务（内容/文案）。只用给你的工具，干完用一段话汇报结果。",
      tools: toolsForDomainB,
    },
  },
  onEvent: (e) => { if (e.type === "tool_use" && e.name === "Task") console.log("派活:", e.input); },
});

const { text } = await coordinator.run("帮我查下订单 ORD-9 的状态，再给它写一句催付文案");
// 模型会：Task→domain-a 查订单；Task→domain-b 写文案；汇总后回复
```

**机制**（源码 `createAgent.ts` 的 `makeSpawn`）：`Task` 工具调 `ctx.spawn(type, prompt)` → 框架用注册表里的配置 `createAgent` 出一个子 agent（**共享父模型客户端**）→ 子 agent `run(prompt)` → 返回 `result.text`。子 agent 默认**不**再递归暴露 `subagents`（不会无限嵌套）。

适用：路由逻辑模糊、希望「一个对话里模型自主编排」、子任务边界由模型判断。

### 7.2 路线 B：确定性编排（由**代码**决定派给谁）

当「A 还是 B」是明确的**业务规则**（而非让模型猜）时，直接建两个独立 agent，自己写路由：

```ts
const agentA = createAgent({ client, model, tools: toolsForDomainA, systemPrompt: "你只处理 A 业务……" });
const agentB = createAgent({ client, model, tools: toolsForDomainB, systemPrompt: "你只处理 B 业务……" });

// 路由可以是：关键词规则 / 正则 / 一次便宜的分类调用 / 你已有的意图识别
function route(task: string): "A" | "B" {
  return /订单|退款|交易/.test(task) ? "A" : "B";
}

export async function handleHuman(task: string, history: Message[]) {
  const agent = route(task) === "A" ? agentA : agentB;
  return agent.run(task, { history });
}
```

还可以做「**统筹 agent 用一个自定义 `dispatch` 工具**」的折中：统筹 agent 决定调用 `dispatch`，但 `dispatch` 的实现里由你**用代码**精确控制调哪个子 agent、怎么并行、怎么校验结果：

```ts
const dispatch = defineTool({
  name: "dispatch",
  description: "把一个子任务派给指定业务域处理。",
  inputSchema: {
    type: "object",
    properties: {
      domain: { type: "string", enum: ["A", "B"] },
      task:   { type: "string" },
    },
    required: ["domain", "task"], additionalProperties: false,
  },
}).implement<{ domain: "A" | "B"; task: string }>(async (input) => {
  const agent = input.domain === "A" ? agentA : agentB;
  const r = await agent.run(input.task);
  return r.text;                       // 也可在这里加：超时、重试、结果校验、并行多域
});

const coordinator = createAgent({ client, model, tools: [dispatch], systemPrompt: "……用 dispatch 把活派给 A/B 域……" });
```

适用：路由/并发/校验是硬性流程，需要可测试、可预测的编排（比 `Task` 的「全交给模型」更可控）。

### 7.3 路线对比

| | 路线 A（subagents + Task） | 路线 B（确定性编排 / 自定义 dispatch） |
|---|---|---|
| 谁决定路由 | 模型 | 你的代码 |
| 改动量 | 最小（框架原生） | 略多（自己建 agent + 路由） |
| 可控性 / 可测试 | 一般 | 高 |
| 适合 | 模糊意图、探索性任务 | 明确业务规则、需并发/校验/重试 |

> 落到 §6 的 Electron CS 里：把 `gui/src/main/agent.js` 的 `sendMessage` 中那个单 `createAgent` 换成这里的 `coordinator` 即可，事件契约、IPC 完全不用动。

---

## 8. 场景二：给 A/B agent 实现工具

> 需求：给 mini-claude-code 实现工具，支撑场景一里 a、b 两个 agent；实现方式也可考虑「现成 / 公共」的。

### 8.1 三种来源，按需混用

```
A/B agent 的工具 = ① 自己写的业务工具（defineTool）
                 + ② 现成工具集（@mca/tools-node）
                 + ③ 桥接外部能力（你的 HTTP API / 第三方 SDK / MCP 服务器）
```

### 8.2 ① 自己写业务工具

见 §5.2。按**业务域分组导出**，正好喂给 §7 的两个子 agent：

```ts
// domainA/tools.ts —— A 业务（订单/交易）
import type { Tool } from "@mca/core";
import { queryOrder } from "./queryOrder";
import { refundOrder } from "./refundOrder";
export const toolsForDomainA: Tool[] = [queryOrder, refundOrder];

// domainB/tools.ts —— B 业务（内容/文案）
import { draftCopy } from "./draftCopy";
import { checkBrandTone } from "./checkBrandTone";
export const toolsForDomainB: Tool[] = [draftCopy, checkBrandTone];
```

### 8.3 ② 复用现成工具集

直接用 `@mca/tools-node`（Read/Write/Edit/Bash/Glob/Grep）。可整组给，也可挑选 + 限定工作目录：

```ts
import { createNodeTools } from "@mca/tools-node";

const fileTools = createNodeTools({ cwd: "/srv/workspace-A" }); // 绑定 A 的工作区
// 只想给只读能力？挑出 Read/Glob/Grep：
const readOnly = fileTools.filter(t => ["Read", "Glob", "Grep"].includes(t.spec.name));

export const toolsForDomainA = [...readOnly, queryOrder, refundOrder];
```

> iOS/RN 端：用 `createRnTools(fsPort)` 替代 `createNodeTools`（§4.4）。

### 8.4 ③ 桥接「现成 / 公共」能力

**a) 包一个外部 HTTP API / 第三方 SDK** —— 就是 §5.2 的写法：在 `implement` 里调外部服务，把返回转成字符串。这是把「任意现成服务」变成 agent 工具的标准做法。

**b) 桥接 MCP（Model Context Protocol）服务器** —— 本框架**没有内置 MCP 客户端**，但桥接很简单：用任意 MCP client SDK 连上 server，把它的 `tools/list` 映射成 `defineTool`，`call` 里转发到 `tools/call`：

```ts
import { defineTool } from "@mca/core";
import type { Tool } from "@mca/core";

// mcp 是你用某个 MCP client SDK 建立的连接（伪代码）
export async function toolsFromMcp(mcp: McpClient): Promise<Tool[]> {
  const { tools } = await mcp.listTools();           // MCP: tools/list
  return tools.map((t) =>
    defineTool({
      name: t.name,
      description: t.description ?? "",
      inputSchema: t.inputSchema as Record<string, unknown>, // MCP 的 inputSchema 已是 JSON Schema
    }).implement(async (input) => {
      const res = await mcp.callTool({ name: t.name, arguments: input }); // MCP: tools/call
      // 把 MCP 的 content 数组拍平成字符串
      return (res.content ?? [])
        .map((c: any) => (c.type === "text" ? c.text : JSON.stringify(c)))
        .join("\n");
    }),
  );
}
```

> MCP 工具的 `inputSchema` 与 core 的 `ToolSpec.inputSchema` **同为 JSON Schema**，所以几乎零摩擦。注意把 MCP 的鉴权/进程生命周期管在宿主侧。

**c) 复用 Claude Code / open-claude-code 的工具思路** —— 那边的工具是 Anthropic SDK 形态，不能直接 import，但 schema 与行为可作为你 `defineTool` 的蓝本照抄。

### 8.5 工具设计 checklist（给工具，就是给 agent 能力边界）

- [ ] `description` 和每个参数的 `description` 写清楚「**何时用 / 输入什么 / 返回什么**」—— 模型只靠这个学会用。
- [ ] 输入校验失败时返回**可纠正的错误字符串**，不抛异常。
- [ ] 返回字符串；结构化数据 `JSON.stringify`；超大输出自己截断（参考 tools-node 的 60k 截断）。
- [ ] 透传 `ctx.signal` 给 `fetch`/子进程，支持中断。
- [ ] 有副作用/高风险的工具（删除、转账、发消息）：要么在工具实现里加确认/上限，要么在系统提示词里约束 —— **本框架没有内置权限系统**（§12）。
- [ ] 按业务域分组导出，直接对接 §7 的子 agent。

---

## 9. 改造点清单（想改什么去哪改）

| 你想改 | 去哪改 | 怎么改 |
|---|---|---|
| 换模型 / 加新模型协议 | `packages/model-*` 或自写 `ModelClient` | 实现 `complete`(+`streamComplete`)，翻译消息与工具（§5.1） |
| 加 / 改工具 | 你的代码里 `defineTool` | 见 §5.2、§8 |
| 改系统提示词 | `@mca/prompts` 或 `buildSystemPrompt({ base })` | 传你自己的 base/context（§5.3） |
| 改主循环行为（步数、压缩、事件） | `packages/core/src/createAgent.ts` | 改 `maxSteps`/`compactMessages` 调用，或加事件类型 |
| 改上下文压缩策略 | `packages/core/src/context.ts` | 现在是「折叠旧 tool_result」，可换成摘要式压缩 |
| 多 agent 协作 | `subagents` 配置 / 自定义 dispatch 工具 | 见 §7 |
| 加权限 / 审批 | 自己在工具实现或 `onEvent` 里拦截 | 框架未内置，需自建（§12） |
| 桌面 / 浏览器 / 移动端 | 换工具适配器 + CS 传输 | 见 §6；core 不动 |
| GUI | `gui/`（Vue3 + Element Plus + electron-vite） | 参考 `gui/src/main/agent.js` 的桥接 |

---

## 10. 打包成库 / 供其他项目集成

> ✅ **已落地**：本仓库已新增 `packages/sdk`（发布名 **`mcagent`**），把 `@mca/*` 源码打包成一个**自包含、零运行时依赖**的包，已用 `bun build` 验证可被普通 Node 以 ESM/CJS 加载并跑通 agent 主循环（`@mca/*` 全部内联，浏览器入口零 `node:` 引用）。消费方将来只需：
>
> ```bash
> npm i mcagent
> ```
> ```ts
> import { createAgent, createOpenAICompatModel, nodeTools, DEFAULT_SYSTEM_PROMPT } from "mcagent";   // Node 端（含文件/shell 工具）
> import { createAgent, createOpenAICompatModel } from "mcagent/browser";                              // 浏览器 / RN 端（不含 node 工具）
> ```
> **没有写死路径、不再 vendor。** 还差最后两步（都要在你的环境里跑）：`bun install && bun run build`（用 tsup 出带 `.d.ts` 的正式产物）+ `npm publish`（公开占名不可逆，需你执行）。下面 §10.1–§10.3 是其原理与取舍。

### 10.1 现状评估：**未打包的「原始 `@mca/*` 矩阵」不适合直接被外部项目集成**

诚实结论：**现在这套在「本 Bun monorepo 内部」用得很顺，但要被一个外部项目（尤其是普通 Node/tsc/Vite 项目）直接 `npm install` 使用，是不合适的。** 原因：

| 障碍 | 现状 | 后果 |
|---|---|---|
| 包是私有的 | 全部 `"private": true`、`"version": "0.0.0"` | `npm publish` 会拒绝；无版本语义 |
| 入口指向源码 | `main/module/types` 都是 `./src/index.ts` | 消费方拿到的是**未编译 TS** |
| import 带 `.ts` 后缀 | `from "./types.ts"` | 普通 Node / ts-node / 多数打包器**直接报错**（需 Bun 或 `allowImportingTsExtensions`） |
| 根本没产出 JS | `tsconfig.base.json` 里 `emitDeclarationOnly: true` | `dist/` 里**只有 `.d.ts`，没有任何可运行的 `.js`** |
| 依赖用 workspace 协议 | `"@mca/core": "workspace:*"` | 脱离本 monorepo 装不上 |

也就是说：**它现在只能在 Bun 下、在本仓库内运行**（Bun 能直接跑 `.ts`、能解析 `workspace:*`）。`gui/` 能用，正是因为它也在这棵 Bun 树里。

### 10.2 让它可被集成的三个方案（按推荐度）

#### 方案 A（推荐给「想要单一 SDK」的集成者）：打成一个**捆绑 SDK 包**

把 `core + model-* + prompts + tools-node` 用打包器编译进**一个**发布包（本仓库 `packages/sdk` → `mcagent`），产出标准 ESM `.js` + `.d.ts`，消费方一行安装、一处 import。

`tsup` 配置示例（`tsup` / `unbuild` / `bun build` 均可，它们会解析并**去掉 `.ts` import 后缀**）：

```ts
// tsup.config.ts（新建一个聚合包 packages/sdk，re-export 各 @mca/*）
import { defineConfig } from "tsup";
export default defineConfig({
  entry: { index: "src/index.ts" },        // src/index.ts 里 re-export core/model/prompts/tools-node
  format: ["esm"],                          // 需要 CJS 就加 "cjs"
  dts: true,                                // 产出 .d.ts
  clean: true,
  // tools-node 用到 node:*，仅在 Node/Bun 端用；给浏览器/RN 端单独出一个不含 tools-node 的 entry
});
```

发布包的 `package.json`：

```jsonc
{
  "name": "mcagent",
  "version": "0.1.0",
  "type": "module",
  // 注意：删掉 "private": true
  "exports": {
    ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" }
  },
  "files": ["dist"]
}
```

消费方：`npm i mcagent` → `import { createAgent } from "mcagent"`。✅ 普通 Node/Vite/tsc 项目可用。（本仓库 `packages/sdk` 即此方案的实现。）

> 浏览器/RN 端：再出一个**不含 `@mca/tools-node`** 的 entry（core + model + prompts），避免把 `node:*` 打进前端包。

#### 方案 B（保留模块化、对外发完整的 `@mca/*` 矩阵）

适合想让别人按需 `npm i @your-scope/mca-core` / `@your-scope/mca-tools-node` 的场景。要做的事：

1. 给每个包：删 `"private": true`、给真实 `version`、`exports` 指向**构建产物**而非 `src`。
2. 给每个包加构建步骤（`tsup`/`bun build`），**真正 emit `.js`**（不能只 `emitDeclarationOnly`）。
3. 发布时把 `workspace:*` 换成真实版本范围（用 `changesets` 或 `pnpm publish` 自动替换）。
4. 处理 `.ts` import 后缀（打包器会重写；若发 `.ts` 源码则消费方需配 `allowImportingTsExtensions`，不推荐）。
5. 选一个 npm scope（现在的 `@mca` 大概率已被占，需换成你自己的，如 `@yourorg/mca-core`）。

#### 方案 C（最快、但有耦合）：vendor / git submodule

不发 npm，直接把 `mini-claude-agent` 作为 **git submodule** 引入目标项目，或把 `packages/` 拷进去。**仅当目标项目也用 Bun** 时才省事（否则仍要补构建）。适合内部快速试用，不适合对外分发。

### 10.3 改造步骤清单（落地方案 A，最小代价）

1. 新建 `packages/sdk`，`src/index.ts` 里 `export * from "@mca/core"` 等聚合 re-export。
2. 加 `tsup`（devDep）+ 上面的 `tsup.config.ts`。
3. 改该包 `package.json`：去 `private`、给 `version`、`exports` 指 `dist`、加 `"build": "tsup"`、`"files": ["dist"]`。
4. 把 `@mca/*` 间的 `workspace:*` 在**构建时**内联进 bundle（tsup 默认会把未列入 `external` 的依赖打进来），于是发布包**自包含**，消费方无需装 `@mca/*`。
5. `bun run build` → 检查 `dist/index.js` 能被 `node --input-type=module -e "import('./dist/index.js')"` 加载。
6. `npm publish`（或先 `npm pack` 本地验证）。

> ✅ 方案 A **已实现**：`packages/sdk` → `mcagent`（tsup 配置 + 双入口 `exports` + `bun build` 验证通过）。只剩 `npm publish` 留给你（公开占名不可逆）。GUI 模版可用 `bun run scaffold:gui <dir> --mode sdk` 直接生成「依赖 `mcagent`、零写死路径」的副本。

---

## 11. 给 AI 集成者的速查（机器可读事实表）

```yaml
project: mini-claude-agent  # 又名 "mini-claude-code"
repo_independence: 独立 git 仓库，嵌套在 open-claude-code 工作目录内，与其 VL/vision-delegate 改动无关
runtime: Bun（必须；包入口是未编译 .ts、import 带 .ts 后缀、依赖 workspace:*）
install: cd mini-claude-agent && bun install
run_examples:
  mock:  bun run examples/mock-demo.ts      # 无需 key
  real:  ANTHROPIC_API_KEY=sk-ant-... bun run examples/node-real.ts

packages:
  "@mca/core":           { deps: none, exports: [createAgent, defineTool, createTodoTool, createTaskTool, compactMessages, estimateChars, dispatchToolUse, MINIMAL_SYSTEM_PROMPT] }
  "@mca/model-anthropic": { exports: [createAnthropicModel], protocol: "POST {baseUrl}/v1/messages" }
  "@mca/model-openai":    { exports: [createOpenAICompatModel], protocol: "POST {baseUrl}/chat/completions" }
  "@mca/prompts":         { exports: [DEFAULT_SYSTEM_PROMPT, buildSystemPrompt] }
  "@mca/tools-node":      { exports: [nodeTools, createNodeTools], tools: [Read, Write, Edit, Bash, Glob, Grep], input_field: file_path }
  "@mca/tools-rn":        { exports: [createRnTools, FileSystemPort], tools: [Read, Write, Edit, Glob, "Bash(stub)"], input_field: path }

canonical_assembly: |
  const client = createAnthropicModel({ apiKey });          // 或 createOpenAICompatModel({ apiKey, baseUrl })
  const agent  = createAgent({ client, model, systemPrompt: DEFAULT_SYSTEM_PROMPT, tools: nodeTools, onEvent });
  const { text, messages, steps, usage, stopReason } = await agent.run(input, { history, signal });

agent_events: [assistant, text_delta, tool_use, tool_result, done]
model_client_contract: { required: complete(req), optional: streamComplete(req, onText) }  # 有 streamComplete 则优先用
run_opts: { signal?: AbortSignal, history?: Message[] }   # 多轮把上一轮 run 返回的 messages 传回来
defaults: { maxSteps: 500, maxContextChars: 600000 }   # 触顶 → stopReason="max_steps"（否则 "done"）；maxSteps=-1 关闭上限，靠 signal 中断

multi_agent:
  builtin:  createAgent({ tools: [createTaskTool()], subagents: { "domain-a": {tools, systemPrompt}, "domain-b": {...} } })  # 模型用 Task 派活
  manual:   建独立 agentA/agentB + 代码路由，或自定义 dispatch 工具  # 代码决定路由

custom_tool: |
  defineTool({ name, description, inputSchema /* JSON Schema 对象 */ })
    .implement(async (input, ctx) => { /* try/catch；返回字符串；用 ctx.signal */ })

external_tools:
  http_sdk: 在 implement 里调用，返回字符串
  mcp:      无内置 client；自写桥接 tools/list→defineTool、tools/call→implement（inputSchema 同为 JSON Schema）

cs_architecture:
  reference: gui/  (Electron 主进程=server 跑 agent，Vue 渲染层=client，IPC=agent:* 通道)
  client_to_server: [agent:send, agent:abort, agent:reset]
  server_to_client: [agent:status, agent:message, agent:delta, agent:tool, agent:error, agent:usage]
  key_safety: 浏览器/RN 用适配器 proxyUrl 模式，key 只留后端
  state: 客户端每轮传完整 history；服务端无状态

packaging_status: SDK_BUILT_PENDING_PUBLISH   # raw @mca/* 仍不可直接集成；但 packages/sdk→"mcagent" 已构建+验证
raw_mca_blockers: [private+version0, entry=src/*.ts, .ts-import-suffix, emitDeclarationOnly(无JS产出), workspace:*依赖]
sdk_package:
  name: mcagent
  location: packages/sdk
  entries: { ".": "Node 全量(含 tools-node)", "./browser": "浏览器/RN(不含 node 工具)" }
  build: "bun run build（tsup：ESM+CJS+.d.ts；noExternal 内联 @mca/*）"
  verified: "bun build 产物经 Node ESM/CJS 加载 + 主循环 smoke-run 通过；浏览器入口零 node: 引用"
  consume: 'npm i mcagent → import { createAgent, ... } from "mcagent"（或 "mcagent/browser"）'
  remaining: ["bun install && bun run build (出 .d.ts)", "npm publish (公开占名，需用户执行)"]
gui_integration: 'bun run scaffold:gui <dir> --mode sdk  → GUI 依赖 mcagent，无 vendor、无写死路径'
```

---

## 12. 已知边界 / 暂未实现

- **运行时锁定 Bun**：现形态不能被普通 Node/tsc 项目直接消费（§10）。
- **无权限系统**：工具调用不经审批直接执行；高风险工具要自己在实现里设防或用提示词约束。
- **无内置 MCP 客户端**：可桥接，但要自己写适配（§8.4）。
- **无内置多轮持久化**：`history` 由宿主自己存（`gui/` 存在 Electron userData）。
- **`@mca/tools-web`（浏览器工具）规划中（P3）**，尚未实现；当前浏览器场景靠后端代理 + tools-node。
- **`API.md` 个别条目略旧**：以源码 / 本手册 §4、§11 为准（`ModelClient.streamComplete`、`RunResult.usage`、`run(history)`、`@mca/model-openai`、`AgentEvent.text_delta` 都已存在）。
- **子 agent 不递归暴露注册表**：`Task` 派出的子 agent 默认拿不到 `subagents`，不能再无限往下派（防失控）。

---

*本手册随源码演进；改动 `packages/*/src` 后请同步 §4 / §11 的签名与事实表。*

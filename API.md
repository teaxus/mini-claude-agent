# API 参考 (API.md)

本文档逐个列出 `mini-claude-agent` 下各 workspace 包 (`packages/*/src`) 的**全部导出**：函数、类、类型、接口、常量。所有签名、参数名、字段名、默认值均与源码逐字一致。

包总览：

| 包名 | 路径 | 依赖 | 说明 |
|------|------|------|------|
| `@mca/core` | `packages/core` | 无 | 核心类型契约 + Agent 工厂 + 内置工具 + 上下文工具 |
| `@mca/model-anthropic` | `packages/model-anthropic` | `@mca/core` | Anthropic Messages API 的 `ModelClient` 实现 |
| `@mca/prompts` | `packages/prompts` | `@mca/core` | 默认系统提示词 |
| `@mca/tools-node` | `packages/tools-node` | `@mca/core` | Node/Bun 文件系统 + Shell 工具实现 |
| `@mca/tools-rn` | `packages/tools-rn` | `@mca/core` | iOS / React Native 工具适配器（依赖注入端口） |

所有包均为 `private`、`version: 0.0.0`、`type: module`，入口与类型均指向 `./src/index.ts`。

---

## @mca/core

`packages/core/src/index.ts` 是公开 API 入口。核心设计：零平台依赖，仅用标准 JS + fetch；消息形状与 Anthropic Messages API 兼容。

### 导出清单

类型（来自 `types.ts`）：`Agent`、`AgentConfig`、`AgentEvent`、`ContentBlock`、`Message`、`ModelClient`、`ModelRequest`、`ModelResponse`、`Role`、`RunResult`、`SubagentConfig`、`TextBlock`、`Tool`、`ToolContext`、`ToolDef`、`ToolHandler`、`ToolResultBlock`、`ToolSpec`、`ToolUseBlock`。

函数/常量：`defineTool`、`createAgent`、`MINIMAL_SYSTEM_PROMPT`、`createTodoTool`、`createTaskTool`、`compactMessages`、`estimateChars`、`dispatchToolUse`。

类型（来自 `todo.ts`）：`TodoItem`、`TodoStatus`。

---

### 类型契约 (`types.ts`)

#### `Role`
```ts
type Role = "user" | "assistant";
```
消息角色。

#### `TextBlock`
```ts
interface TextBlock {
  type: "text";
  text: string;
}
```
纯文本内容块。

#### `ToolUseBlock`
```ts
interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}
```
模型发起的工具调用块。`id` 用于关联返回结果，`name` 是工具名，`input` 是工具参数（未做类型约束，`unknown`）。

#### `ToolResultBlock`
```ts
interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}
```
工具执行结果块。`tool_use_id` 对应触发它的 `ToolUseBlock.id`；`content` 始终为字符串；`is_error` 可选，标记是否为错误结果。

#### `ContentBlock`
```ts
type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;
```
内容块联合类型。

#### `Message`
```ts
interface Message {
  role: Role;
  content: ContentBlock[];
}
```
一条对话消息。

#### `ToolSpec`
```ts
interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
```
工具的「模型可见」部分。`inputSchema` 是普通 JSON Schema 对象（与 Anthropic 的 `input_schema` 同形状）。

#### `ToolContext`
```ts
interface ToolContext {
  signal?: AbortSignal;
  cwd?: string;
  spawn?: (subagentType: string, prompt: string) => Promise<string>;
  log?: (msg: string) => void;
}
```
工具被调用时收到的运行时上下文。所有字段可选，工具在不同平台上优雅降级。
- `signal` — 取消信号。
- `cwd` — 当前工作目录。
- `spawn(subagentType, prompt)` — 派发子代理，返回子代理最终文本报告。
- `log(msg)` — 日志回调。

#### `ToolHandler<I>`
```ts
type ToolHandler<I> = (input: I, ctx: ToolContext) => Promise<string> | string;
```
工具实现函数签名。入参 `input`（类型 `I`）与 `ctx`，返回字符串或字符串 Promise。

#### `Tool<I = any>`
```ts
interface Tool<I = any> {
  spec: ToolSpec;
  call: ToolHandler<I>;
}
```
一个完整可执行工具：规格 + 实现。

#### `ToolDef`
```ts
interface ToolDef {
  spec: ToolSpec;
  implement<I = any>(handler: ToolHandler<I>): Tool<I>;
}
```
等待实现的工具契约，由 `defineTool` 产出。调用 `.implement(handler)` 注入实现并得到 `Tool`。

#### `ModelRequest`
```ts
interface ModelRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxTokens?: number;
  signal?: AbortSignal;
}
```
发给模型的请求。

#### `ModelResponse`
```ts
interface ModelResponse {
  content: ContentBlock[];
  stopReason: string | null;
  usage?: { inputTokens: number; outputTokens: number };
}
```
模型返回。`stopReason` 可为 `null`；`usage` 可选。

#### `ModelClient`
```ts
interface ModelClient {
  complete(req: ModelRequest): Promise<ModelResponse>;
}
```
模型客户端契约（core 仅声明，由 `@mca/model-anthropic` 实现）。

#### `SubagentConfig`
```ts
interface SubagentConfig {
  systemPrompt?: string;
  tools: Tool[];
  model?: string;
  maxSteps?: number;
}
```
子代理配置。`tools` 必填，其余可选（`model` 缺省时继承父代理模型）。

#### `AgentEvent`
```ts
type AgentEvent =
  | { type: "assistant"; content: ContentBlock[] }
  | { type: "tool_use"; name: string; input: unknown }
  | { type: "tool_result"; name: string; output: string; isError: boolean }
  | { type: "done"; text: string };
```
Agent 运行过程中通过 `onEvent` 回调发出的事件。

#### `AgentConfig`
```ts
interface AgentConfig {
  client: ModelClient;
  model: string;
  systemPrompt?: string;
  tools: Tool[];
  maxSteps?: number;
  subagents?: Record<string, SubagentConfig>;
  onEvent?: (e: AgentEvent) => void;
  maxContextChars?: number;
}
```
`createAgent` 的配置。`client`、`model`、`tools` 必填。
- `systemPrompt` — 缺省为 `MINIMAL_SYSTEM_PROMPT`。
- `maxSteps` — 缺省 `500`（防失控的步数上限，远高于任何真实任务；触顶时 `RunResult.stopReason` 为 `"max_steps"`）。传 `-1`（任意负数或 `Infinity`）关闭上限、跑到模型自然结束——这会拆掉防失控保险，只能靠 `run` 的 `opts.signal` 中断。
- `subagents` — 子代理注册表（key 为 `subagent_type`）。
- `onEvent` — 事件回调。
- `maxContextChars` — 缺省 `600_000`。

#### `RunResult`
```ts
interface RunResult {
  text: string;
  messages: Message[];
  steps: number;
  usage: { inputTokens: number; outputTokens: number };
  stopReason: "done" | "max_steps";
}
```
`Agent.run` 的返回。
- `text` — 最终助手文本。
- `messages` — 完整对话历史（多轮时把它作为下一轮 `run` 的 `history` 传回）。
- `steps` — 实际循环步数（模型轮数）。
- `usage` — 整个 run 累计的 token 用量；模型未上报时为 `0`。
- `stopReason` — 停止原因：`"done"` 表示模型不再调用工具、任务自然完成；`"max_steps"` 表示触及 `maxSteps` 上限被截断（`text` 是半成品，可用 `messages` 作 `history` 续跑）。

#### `Agent`
```ts
interface Agent {
  run(input: string, opts?: { signal?: AbortSignal; history?: Message[] }): Promise<RunResult>;
}
```
Agent 实例。

---

### `defineTool` (`defineTool.ts`)

```ts
function defineTool(spec: ToolSpec): ToolDef
```
声明一个工具契约（name / description / JSON-Schema 输入）。框架持有模型可见部分；实际 `call()` 实现由开发者通过 `.implement()` 注入。

- **参数** `spec: ToolSpec` — 工具规格。
- **返回** `ToolDef` — 含 `spec` 字段与泛型方法 `implement<I = any>(handler: ToolHandler<I>): Tool<I>`，后者把实现包成 `{ spec, call: handler }`。

---

### `createAgent` 与 `MINIMAL_SYSTEM_PROMPT` (`createAgent.ts`)

#### `MINIMAL_SYSTEM_PROMPT`
```ts
const MINIMAL_SYSTEM_PROMPT =
  "You are a coding agent that gets work done by using the tools available to you.";
```
core 自带的最小内置系统提示词（更丰富的提示词在 `@mca/prompts`）。

#### `createAgent`
```ts
function createAgent(config: AgentConfig): Agent
```
创建一个 Agent。返回的 `Agent` 暴露单个 `run` 方法。

**默认值常量（模块内部）**：`DEFAULT_MAX_STEPS = 500`、`DEFAULT_MAX_CONTEXT_CHARS = 600_000`。

**`run(input, opts?)` 行为（与源码一致）**：
1. 用 `input` 构造首条 user 消息：`[{ role: "user", content: [{ type: "text", text: input }] }]`。
2. 若配置了 `subagents`，构造 `spawn` 函数（共享父客户端；子代理默认不再递归暴露注册表）。
3. 循环（最多 `maxSteps` 步；`maxSteps < 0` 时无上限，只能靠 signal 中断），每步：
   - 调 `client.complete({ model, system, messages, tools, signal })`。
   - 把助手内容 push 进 `messages`，发 `{ type: "assistant", content }` 事件。
   - 收集文本（`lastText`）与 `tool_use` 块。
   - 若无 `tool_use`：发 `{ type: "done", text }`，返回 `{ text, messages, steps, usage, stopReason: "done" }`。
   - 否则逐个执行工具：每个工具调用前发 `{ type: "tool_use", name, input }`；构造 `ToolContext`（含 `signal` 与一个把 `log` 转成 assistant 文本事件的 `log`，若有 `spawn` 则注入）；通过 `dispatchToolUse` 执行；结果 push 进 `toolResults` 并发 `{ type: "tool_result", name, output, isError }`。
   - 把所有 `tool_result` 作为一条 user 消息 push。
   - 每轮调用 `compactMessages(messages, maxContextChars)` 做上下文压缩。
4. 若达到步数上限：发 `{ type: "done", text: lastText }`，返回 `{ text, messages, steps, usage, stopReason: "max_steps" }`（注意 `done` 事件本身不区分两种结束方式，要区分请读 `RunResult.stopReason`）。

**`spawn` 子代理派发逻辑**：`spawn(subagentType, prompt)` 查注册表；未注册返回 `Error: unknown subagent_type "<type>".`；否则用子配置（`model` 缺省继承父 `model`）`createAgent` 并 `run(prompt)`，返回其 `result.text`。

---

### 内置工具：TodoWrite (`todo.ts`)

#### `TodoStatus`
```ts
type TodoStatus = "pending" | "in_progress" | "completed";
```

#### `TodoItem`
```ts
interface TodoItem {
  content: string;
  status: TodoStatus;
  activeForm: string;
}
```
单条 todo。`content` 是祈使式描述，`activeForm` 是 `in_progress` 时显示的进行时标签。

#### `createTodoTool`
```ts
function createTodoTool(): Tool<TodoWriteInput>
```
构造一个 `TodoWrite` 工具。当前列表保存在闭包里，因此**每次调用工厂得到一个独立、有状态的工具实例**。

- **工具名**：`"TodoWrite"`。
- **输入**（`TodoWriteInput`）：`{ todos: TodoItem[] }`，每次传入完整更新后的列表（替换旧列表）。`inputSchema` 要求 `todos` 数组，元素必填 `content`、`status`（enum `pending`/`in_progress`/`completed`）、`activeForm`，`additionalProperties: false`。
- **行为**：把 `current` 替换为 `input.todos`（非数组则置空数组），返回格式化文本。
- **返回文本**：空列表为 `"Todo list is empty."`；否则首行 `"Todos:"`，每条按状态前缀渲染：`[ ]` pending、`[~]` in_progress、`[x]` completed；`in_progress` 显示 `activeForm`，其余显示 `content`。

---

### 内置工具：Task / 子代理 (`subagent.ts`)

#### `createTaskTool`
```ts
function createTaskTool(): Tool<TaskInput>
```
构造一个 `Task` 工具，通过 `ctx.spawn` 把工作委派给子代理。若运行时未提供 `spawn`（未配置子代理），返回错误字符串而非抛异常。

- **工具名**：`"Task"`。
- **输入**（`TaskInput`）：
  - `description: string` — 3-5 词的简短任务描述。
  - `subagent_type: string` — 已注册的子代理类型，任务派发到此类型。
  - `prompt: string` — 给子代理的完整任务指令。
  - 三者全部 `required`，`additionalProperties: false`。
- **行为**：若 `ctx.spawn` 不存在，返回 `"Error: no subagents are configured; the Task tool is unavailable."`；否则 `await ctx.spawn(input.subagent_type, input.prompt)` 并返回其结果。

---

### 上下文工具 (`context.ts`)

#### `estimateChars`
```ts
function estimateChars(messages: Message[]): number
```
估算整段对话的字符数。逐块累加：`text` 块按 `text.length`；`tool_use` 块按 `name.length + JSON.stringify(input ?? "").length`（序列化失败回退为 `name.length`）；`tool_result` 块按 `content.length`；其他为 0。

#### `compactMessages`
```ts
function compactMessages(
  messages: Message[],
  maxChars: number,
  keepRecent = 6,
): Message[]
```
上下文压缩。当 `estimateChars(messages) > maxChars` 时，把较旧的 `tool_result` 块内容（通常体积最大）折叠为短提示语。**始终原样保留首条消息和最近 `keepRecent` 条消息。返回新数组，不修改入参。**

- **参数**：`messages` 原始对话；`maxChars` 触发阈值；`keepRecent` 末尾完整保留条数（缺省 6）。
- **行为**：若未超阈值直接原样返回。受保护边界 `protectedTailStart = Math.max(1, messages.length - keepRecent)`：索引 0 或 `>= protectedTailStart` 的消息不动；其余消息中 `tool_result` 且内容不等于折叠提示语的，其 `content` 替换为常量 `TRUNCATION_NOTICE`（`"[older tool result elided to save context]"`）。
- **返回**：新的 `Message[]`。

---

### 工具分发 (`dispatch.ts`)

#### `dispatchToolUse`
```ts
function dispatchToolUse(
  block: ToolUseBlock,
  tools: Tool[],
  ctx: ToolContext,
): Promise<ToolResultBlock>
```
对可用工具执行单个 `tool_use`。**总是 resolve 成一个 `tool_result` 块**——找不到工具或实现抛错时，产出 `is_error: true` 的描述性结果，而不是 reject。

- **参数**：`block` 待执行的工具调用；`tools` 可用工具列表；`ctx` 运行时上下文。
- **返回**：
  - 工具不存在：`{ type: "tool_result", tool_use_id: block.id, content: 'Error: no tool named "<name>" is available.', is_error: true }`。
  - 成功：`{ ..., content: <输出，非字符串则 String() 转换>, is_error: false }`。
  - 实现抛错：`{ ..., content: 'Error running tool "<name>": <message>', is_error: true }`。

---

## @mca/model-anthropic

`packages/model-anthropic/src/index.ts`。一个面向 Anthropic Messages API 的 `ModelClient` 实现。零运行时依赖，仅用 Fetch API（可注入，便于测试 / React Native）。实现非流式路径；流式路径为 TODO。

### 导出清单
- 函数：`createAnthropicModel`
- 接口：`AnthropicModelOptions`

### `AnthropicModelOptions`
```ts
interface AnthropicModelOptions {
  apiKey?: string;
  baseUrl?: string;
  proxyUrl?: string;
  version?: string;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
}
```
`createAnthropicModel` 的选项，全部可选。
- `apiKey` — API key。直连时作为 `x-api-key` 头发送；代理模式下不发送。
- `baseUrl` — Anthropic API 基址。缺省 `https://api.anthropic.com`。
- `proxyUrl` — 代理 URL。设置后请求 POST 到此地址，**不发送 API key**（由后端附加凭证）。
- `version` — `anthropic-version` 头的值。缺省 `2023-06-01`。
- `maxTokens` — 默认 `max_tokens`，被每请求的 `req.maxTokens` 覆盖。
- `fetchImpl` — 自定义 fetch 实现。缺省 `globalThis.fetch`。

**模块内部常量**：`DEFAULT_BASE_URL = "https://api.anthropic.com"`、`DEFAULT_VERSION = "2023-06-01"`、`DEFAULT_MAX_TOKENS = 4096`。

### `createAnthropicModel`
```ts
function createAnthropicModel(opts: AnthropicModelOptions = {}): ModelClient
```
创建一个由 Anthropic Messages API 支撑的 `ModelClient`。
- 直连：发送 `x-api-key`、`anthropic-version`、`content-type` 头。
- 代理（设了 `opts.proxyUrl`）：POST 到代理，相同 body，但**不附加 API key**（后端提供）。

**URL 解析**：`useProxy = typeof opts.proxyUrl === "string" && opts.proxyUrl.length > 0`；为真时 `url = opts.proxyUrl`，否则 `url = \`${opts.baseUrl ?? DEFAULT_BASE_URL}/v1/messages\``。

**返回的 `complete(req)` 行为**：
1. 构造 body：
   - `model: req.model`
   - `system: req.system`
   - `max_tokens: req.maxTokens ?? opts.maxTokens ?? DEFAULT_MAX_TOKENS`
   - `messages: req.messages`（已是 Anthropic 形状，原样透传）
   - `tools: req.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema }))`（把 `inputSchema` 映射为 `input_schema`）
2. 头：`content-type: application/json`、`anthropic-version: <version>`；非代理且有 `apiKey` 时加 `x-api-key`。
3. `fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal: req.signal })`。
4. 若 `!res.ok`：读取响应文本（失败回退 `"<unreadable response body>"`），抛 `Error(\`Anthropic API error ${res.status} ${res.statusText}: ${detail}\`)`。
5. 解析 JSON（内部类型 `AnthropicResponseBody`），返回 `ModelResponse`：
   - `content: data.content ?? []`
   - `stopReason: data.stop_reason ?? null`
   - `usage: { inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 }`

> 流式：TODO（计划用 SSE 收集 `message_start` / `content_block_*` / `message_delta` 事件后再 resolve；React Native 目前用非流式）。

---

## @mca/prompts

`packages/prompts/src/index.ts`。面向编码代理的高质量默认系统提示词。零依赖。

### 导出清单
- 常量：`DEFAULT_SYSTEM_PROMPT`
- 函数：`buildSystemPrompt`

### `DEFAULT_SYSTEM_PROMPT`
```ts
const DEFAULT_SYSTEM_PROMPT: string
```
交互式编码代理的默认系统提示词（多段英文，Claude Code 风格）。内容涵盖五大部分：
- **Approach** — 先理解再动手；Edit/Write 前必先 Read；匹配既有代码风格；做最小改动；只做被要求的事。
- **Tools** — `Read` / `Glob` / `Grep` / `Edit` / `Write` / `Bash` 各自用途；优先用专用工具而非 shell 等价物。
- **Planning and delegation** — 多步任务用 `TodoWrite`（同时只标一个 `in_progress`）；自包含子任务用 `Task` 派发子代理（给出独立完整 prompt，子代理看不到当前对话，返回单一报告）。
- **Verifying your work** — 改完要验证（测试 / 类型 / lint / build）；失败要读错误并修复重跑；修根因不掩盖。
- **Communicating** — 简洁直接；解释非显而易见的改动；用路径引用文件；未验证不宣称可用。

消费者把它（或 `buildSystemPrompt` 的输出）传给 `createAgent({ systemPrompt })`。

### `buildSystemPrompt`
```ts
function buildSystemPrompt(opts?: { base?: string; appendContext?: string }): string
```
从基础提示词与可选上下文块组装系统提示词。
- **参数**：
  - `opts.base` — 基础提示词，缺省 `DEFAULT_SYSTEM_PROMPT`。
  - `opts.appendContext` — 额外运行时上下文（cwd、git 状态、项目约定、CLAUDE.md 等），追加在一个标题下。
- **返回**：组装后的字符串。`appendContext` 经 `.trim()` 后为空则直接返回 `base`；否则返回 `\`${base}\n\n# Environment & context\n${context}\``。

---

## @mca/tools-node

`packages/tools-node/src/`。Node/Bun 后端的 `@mca/core` 工具实现（Read / Write / Edit / Bash / Glob / Grep）。面向服务器、桌面、树莓派。零 npm 运行时依赖。

设计规则：每个 `call` 自行捕获错误并返回**清晰、可纠正**的字符串，绝不向外抛裸异常（让模型能读懂消息并修正下次调用）。

`index.ts` 仅 re-export：`createNodeTools`、`nodeTools`（来自 `tools.ts`）及类型 `NodeToolsOptions`。

### 导出清单
- 函数：`createNodeTools`
- 常量：`nodeTools`
- 接口：`NodeToolsOptions`

### `NodeToolsOptions`
```ts
interface NodeToolsOptions {
  cwd?: string;
}
```
- `cwd` — 工具的 `ctx.cwd` 未设置时使用的默认工作目录。

> 优先级：每次调用由 agent 传入的 `ctx.cwd` 仍高于 `opts.cwd`。路径解析顺序为 `ctx.cwd ?? fallbackCwd(opts.cwd) ?? process.cwd()`（`process.cwd()` 取失败回退 `"."`）。

> 输出上限：所有工具输出经 `truncate` 限制在 `MAX_OUTPUT_CHARS = 60_000` 字符内，超出会附带截断提示，建议用更窄的 offset/limit、更具体的 pattern 或更紧的路径。

### `createNodeTools`
```ts
function createNodeTools(opts: NodeToolsOptions = {}): Tool[]
```
构建 Node/Bun 工具集，可选绑定默认工作目录。返回顺序：`[Read, Write, Edit, Bash, Glob, Grep]`。

### `nodeTools`
```ts
const nodeTools: Tool[]
```
默认 Node/Bun 工具集（不绑定 cwd，即 `createNodeTools()`）。

### 工具明细

#### Read — `Tool<{ file_path: string; offset?: number; limit?: number }>`
读本地文本文件，输出带 1-based 行号（`行号<TAB>内容`，行号右对齐补空格）。
- `file_path`（必填）— 绝对或相对工作目录的路径。
- `offset`（可选）— 1-based 起始行，必须是 `>= 1` 的整数。
- `limit`（可选）— 最大读取行数，必须是 `>= 1` 的整数。
- 错误/边界：缺 `file_path` 报错；读不到时区分「目录/二进制不可读」与「文件不存在」；`offset` 越界报「past end of file」；空文件返回 `"(file is empty)"`；末尾换行不产生幻影空行。

#### Write — `Tool<{ file_path: string; content: string }>`
写文本文件，覆盖已有内容，自动递归创建父目录。
- `file_path`（必填）、`content`（必填，必须字符串）。
- 成功返回 `Wrote <bytes> byte(s) to "<full>".`（bytes = `content.length`）。

#### Edit — `Tool<{ file_path: string; old_string: string; new_string: string; replace_all?: boolean }>`
替换文件中精确子串。默认 `old_string` 须恰好出现一次；`replace_all: true` 替换全部。
- 校验：`file_path` 非空、`old_string` 非空、`new_string` 为字符串、`old_string !== new_string`。
- 出现 0 次报「not found」；出现多次且未设 `replace_all` 报「appears N times」。
- 替换：`replace_all` 用 `split().join()`；否则 `String.replace`（只换第一处）。
- 成功返回 `Replaced <n> occurrence(s) in "<full>".`（`replace_all` 时 n = 出现次数，否则 1）。

#### Bash — `Tool<{ command: string; timeout?: number }>`
运行 shell 命令，返回合并的 stdout + stderr。
- `command`（必填）、`timeout`（可选，毫秒，缺省 `DEFAULT_BASH_TIMEOUT_MS = 120_000`，必须为正数）。
- 通过 `node:child_process.spawn(command, [], { cwd, shell: true })` 执行，cwd 为有效工作目录。
- 支持 `ctx.signal` 取消（鸭子类型探测 `addEventListener`，abort 时 `SIGKILL`）。
- 超时：到时 `SIGKILL`，返回 `Error: command timed out after <ms>ms and was killed.`（带 Partial output）。
- 正常结束：退出码非 0/非 null 时前缀 `(exit code <code>)\n`；无输出时 body 为 `"(no output)"`。

#### Glob — `Tool<{ pattern: string; path?: string }>`
按 glob 模式找文件，返回相对路径（排序后）。
- `pattern`（必填，如 `**/*.ts`）、`path`（可选搜索目录，缺省工作目录）。
- 有 `Bun.Glob` 时用 Bun 原生（`scan({ cwd: root, onlyFiles: true, dot: false })`），否则用内置纯 JS 递归扫描 `jsGlob`（跳过 `node_modules` 和 `.git`）。
- 搜索路径不存在报错；无匹配返回 `No files matched "<pattern>" under "<root>".`。

#### Grep — `Tool<{ pattern: string; path?: string; glob?: string; ignore_case?: boolean }>`
按正则搜索文件内容，返回 `path:line:text`。
- `pattern`（必填，正则）、`path`（可选文件/目录，缺省工作目录）、`glob`（可选，仅搜匹配此 glob 的文件）、`ignore_case`（可选，缺省 false）。
- 优先用系统 `ripgrep`（通过 `Bun.which("rg")` 查找）；不可用或失败时回退纯 JS 扫描 `grepWithJs`。
- ripgrep 路径：把绝对路径转为相对搜索根的路径；退出码 2 视为错误回退 JS；无输出返回 `No matches for "<pattern>".`。
- JS 回退：正则非法报错；目录扫描跳过 `node_modules` / `.git`；结果上限 2000 条。

---

## @mca/tools-rn

`packages/tools-rn/src/index.ts`。iOS / React Native「保留接口」工具适配器。**本包零依赖**——不 import 任何 React Native 库，而是定义一个 `FileSystemPort` 接口，由宿主应用注入具体实现。这个注入缝隙即「保留接口」：代理核心保持平台无关，移动 App 在边缘提供真实文件访问。

iOS 无 shell（沙箱、无 `/bin/sh`、无 `child_process`），因此 Bash 工具是一个总是返回错误的存根，引导模型改用具体能力工具。

> 文件头注释给出了用 `expo-file-system`（或 `react-native-fs`）在宿主侧实现 `FileSystemPort` 并传给 `createRnTools` 的完整示例。

### 导出清单
- 函数：`createRnTools`
- 接口：`FileSystemPort`

### `FileSystemPort`
```ts
interface FileSystemPort {
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  readDir(path: string): Promise<string[]>;
}
```
RN 工具所依赖的最小文件系统契约（宿主应用注入实现）。全部方法异步；路径为端口自行解释的不透明字符串，工具除 Glob 辅助用 `/` 作分隔符外不假设 POSIX 语义。
- `readFile(path)` — 读全文，文件不存在时 reject。
- `writeFile(path, content)` — 写（创建或覆盖）全文。
- `exists(path)` — 路径是否存在。
- `readDir(path)` — 列目录内直接子项名。

### `createRnTools`
```ts
function createRnTools(fs: FileSystemPort): Tool[]
```
基于注入的 `FileSystemPort` 构建 iOS / React Native 工具集。返回 `[Read, Write, Edit, Glob, Bash]`（均为标准 `@mca/core` `Tool`，可直接传给 `createAgent({ tools })`）。

各工具行为（注意输入字段名是 `path`，不同于 tools-node 的 `file_path`）：

#### Read — `Tool<{ path: string }>`
读沙箱内文件全文。缺 `path` 返回 `"Error: 'path' is required."`；读失败返回 `Error reading <path>: <message>`。

#### Write — `Tool<{ path: string; content: string }>`
写（创建/覆盖）沙箱文件。`content` 缺省空串。成功返回 `Wrote <path> (<n> chars).`；失败返回 `Error writing <path>: <message>`。

#### Edit — `Tool<{ path: string; old_string: string; new_string: string; replace_all?: boolean }>`
替换文件中字符串。要求文件存在；除非 `replace_all`，`old_string` 须恰好出现一次。
- `old_string === new_string` 报 identical。
- 出现 0 次报 not found；多次且无 `replace_all` 报 not unique。
- 替换同 node 版逻辑。成功返回 `Edited <path> (<n> replacement(s)).`。

#### Glob — `Tool<{ pattern: string; path?: string }>`
从给定目录递归找路径匹配 glob 的文件。
- `path` 缺省 `"."`（沙箱根）。
- 通过 `walk(fs, root, "", 24, acc)` 递归（深度上限 24，目录靠 `readDir` 是否成功启发式判定）。
- 匹配规则：`globToRegExp(pattern)` 对完整相对路径或其 basename 任一匹配即收录。
- glob 支持：`**`（含 `/`）、`*`（不含 `/`）、`?`（单个非 `/` 字符），其余字面匹配。
- 无匹配返回 `"No files matched."`，否则排序后换行连接。

#### Bash — `Tool<{ command: string }>`
存根，**总是返回错误**：`"Error: Bash 在 iOS 不可用,请用具体能力工具(Read/Write/Edit/Glob)。"`。

---

## 典型组装方式

```ts
import { createAgent } from "@mca/core";
import { createAnthropicModel } from "@mca/model-anthropic";
import { DEFAULT_SYSTEM_PROMPT } from "@mca/prompts";
import { nodeTools } from "@mca/tools-node";

const client = createAnthropicModel({ apiKey: process.env.ANTHROPIC_API_KEY });
const agent = createAgent({
  client,
  model: "claude-...",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  tools: nodeTools,
});
const { text } = await agent.run("帮我修复测试");
```

React Native 端把 `nodeTools` 换成 `createRnTools(myFileSystemPort)`，并可用 `proxyUrl` 模式避免在客户端暴露 API key。

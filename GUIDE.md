# mini-claude-agent 使用指南（GUIDE）

> 面向「想用本库搭建自己 agent 的开发者 / 其他 AI agent」。读完本文你应该能：理解它的心智模型，跑通一个无需 API key 的最小 demo，接上真实 Claude，写自己的工具，移植到不同平台（服务器 / 树莓派 / iOS / 浏览器），并按自己的业务（客服、数据分析……）拼出一个能干活的 agent。
>
> 本文所有 API 名称、签名、字段都来自 `packages/*/src/` 真实源码，没有编造。

---

## 1. 这是什么

`mini-claude-agent`（简称 **mca**）是一个**又小又强、可跨平台移植**的 AI agent 框架——一个「mini Claude Code」。

它把一个 agent 拆成两半：

- **大脑**：抄 Claude Code 的核心思路——一个**循环**（while loop）+ 一份**系统提示词** + 一个**模型**。
- **手**：所有工具都是**接口**（schema + 类型契约），**实现由开发者按平台注入**。

整个 `@mca/core` 包**零平台依赖**：只用标准 JS + `fetch`，不碰 node 内置模块、不碰 DOM、没有任何 npm 运行时依赖。所以同一套核心可以跑在 服务器 / 桌面 / 树莓派 / iOS(React Native) / 浏览器 上，差别只在你给它注入哪一套「手」。

---

## 2. 心智模型（一定要先看懂这一节）

### 2.1 大脑 = 循环 + 提示词 + 模型

`createAgent` 返回的 `agent.run(input)` 内部是一个简单到可以背下来的循环（见 `packages/core/src/createAgent.ts`）：

```
messages = [ user(input) ]
loop (最多 maxSteps 次):
    response = client.complete({ model, system, messages, tools })   ← 调模型
    messages.push(assistant(response.content))
    toolUses = response.content 里所有 type==="tool_use" 的块
    if toolUses 为空:
        return response 的文字          ← 模型不再调工具 → 任务结束
    for each toolUse:
        result = 找到对应 tool 并执行它   ← 调工具
        收集成 tool_result
    messages.push(user(tool_results))    ← 把工具结果喂回模型
    messages = compactMessages(messages) ← 每轮做一次上下文压缩
```

就这么多。**「模型决定调哪个工具，框架负责执行工具并把结果喂回去，直到模型给出纯文字答复」**——这就是 agent 的全部。

- **循环**：`createAgent.ts` 里的 `while (maxSteps < 0 || steps < maxSteps)`（`maxSteps < 0` 即无限循环，只能靠 `signal` 中断）。
- **提示词**：`system` 字符串，由你传入（或用 `@mca/prompts` 的默认值）。
- **模型**：一个实现了 `ModelClient` 接口的对象（`@mca/model-anthropic` 提供 Claude 实现，你也可以自己 mock）。

### 2.2 手 = 工具；工具是「接口」，实现「注入」

一个工具分成**两层**：

1. **接口层（spec）**：模型能看到的部分——`name` / `description` / `inputSchema`（标准 JSON Schema，等同 Anthropic 的 `input_schema`）。
2. **实现层（call）**：真正干活的函数 `(input, ctx) => Promise<string> | string`。

用 `defineTool(spec).implement(handler)` 把两层拼起来：

```ts
const tool = defineTool({ name, description, inputSchema })   // 声明接口
  .implement<InputType>((input, ctx) => { /* 干活，返回字符串 */ });  // 注入实现
```

**为什么要拆开**？因为「读文件」这件事在服务器上是 `node:fs`，在 iOS 上是 `expo-file-system`，在浏览器里可能是 IndexedDB。接口（"Read 一个文件"）不变，**实现按平台注入**。这就是跨平台的关键。

### 2.3 一张图

```
              ┌─────────────────────── createAgent ───────────────────────┐
              │                                                            │
  user input ─┤  while:  ModelClient.complete(system, messages, tools)    │
              │            │                                               │
              │            ├─ 纯文字 → done，返回 text                     │
              │            └─ tool_use → dispatchToolUse → tool.call()     │
              │                              │                             │
              │                     (你注入的实现：node / rn / 自定义)     │
              └────────────────────────────────────────────────────────────┘
                    ▲                                   ▲
              @mca/prompts                        @mca/tools-node / @mca/tools-rn / 你自己的工具
              (system 提示词)                      @mca/model-anthropic (ModelClient 实现)
```

---

## 3. 项目结构 & 各包职责

Monorepo（Bun workspaces），`packages/*` 下 5 个包，全部以 `@mca/` 命名，互相用 `workspace:*` 引用：

| 包 | 作用 | 依赖 | 平台 |
|---|---|---|---|
| **`@mca/core`** | 大脑。循环、类型契约、`defineTool`、内置 `Task`/`TodoWrite` 工具工厂、上下文压缩、工具分发。**零平台依赖**。 | 无 | 全平台 |
| **`@mca/model-anthropic`** | `ModelClient` 的 Claude 实现（`createAnthropicModel`）。直连或代理两种模式。只用 `fetch`（可注入）。 | `@mca/core` | 全平台 |
| **`@mca/prompts`** | 高质量默认系统提示词 `DEFAULT_SYSTEM_PROMPT` + `buildSystemPrompt()` 组合器。零依赖。 | 无（仅类型引用 core 的概念） | 全平台 |
| **`@mca/tools-node`** | Node/Bun 的开箱即用工具：Read / Write / Edit / Bash / Glob / Grep。用 node 内置 + Bun 全局。 | `@mca/core` | 服务器 / 桌面 / 树莓派 |
| **`@mca/tools-rn`** | iOS / React Native 的「保留接口」工具：Read / Write / Edit / Glob（注入 `FileSystemPort`）+ Bash（iOS 不可用的桩）。**本身零 RN 依赖**。 | `@mca/core` | iOS / RN |

其它文件：

- `examples/mock-demo.ts` —— 无需 key 的最小循环演示（**可直接运行**）。
- `examples/node-real.ts` —— 真实 Claude + node 工具示例（**可直接运行**，需 `ANTHROPIC_API_KEY`，会产生 token 费用）。用 `createAnthropicModel()` + `nodeTools` + `DEFAULT_SYSTEM_PROMPT`，端到端「读文件 → 改占位符 → 读回确认」。
- `DESIGN.md` / `ROADMAP.md` —— 设计大纲与开发计划。

**运行环境**：项目用 **Bun**（`type: module`，TS 直接跑，`.ts` 后缀 import）。命令：`bun install`、`bun test`、`bun run examples/xxx.ts`。

---

## 4. 五分钟快速开始（mock 模型，无需 key、无需联网）

不需要任何 API key，就能看懂整个循环。核心思路：**自己写一个假的 `ModelClient`，按脚本顺序吐出响应**；再写一个假工具。完整可运行版见 `examples/mock-demo.ts`，下面是精简自包含版：

```ts
// 保存为 quickstart.ts，然后 `bun run quickstart.ts`
import {
  createAgent,
  defineTool,
  type ModelClient,
  type ModelRequest,
  type ModelResponse,
} from "@mca/core";

// 1) 一个假工具：返回写死的内容，不碰真实磁盘。
const fakeRead = defineTool({
  name: "Read",
  description: "读取一个文件（demo 假实现）。",
  inputSchema: {
    type: "object",
    properties: { file_path: { type: "string" } },
    required: ["file_path"],
  },
}).implement<{ file_path: string }>((input) => {
  return `内容来自 ${input.file_path}:\nHello!\nLine 2`;
});

// 2) 一个脚本化的假模型：第 1 轮请求调 Read，第 2 轮给纯文字结论（→ 结束循环）。
class ScriptedClient implements ModelClient {
  private q: ModelResponse[] = [
    {
      content: [
        { type: "text", text: "我先读一下文件。" },
        { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/tmp/a.txt" } },
      ],
      stopReason: "tool_use",
    },
    {
      content: [{ type: "text", text: "这个文件有 2 行内容。完成。" }],
      stopReason: "end_turn",
    },
  ];
  async complete(_req: ModelRequest): Promise<ModelResponse> {
    return this.q.shift() ?? { content: [{ type: "text", text: "" }], stopReason: "end_turn" };
  }
}

// 3) 组装并运行，用 onEvent 把循环里发生的事打印出来。
const agent = createAgent({
  client: new ScriptedClient(),
  model: "mock-model",
  tools: [fakeRead],
  onEvent: (e) => {
    if (e.type === "tool_use") console.log("调用工具:", e.name, e.input);
    if (e.type === "tool_result") console.log("工具返回:", e.output);
    if (e.type === "done") console.log("完成:", e.text);
  },
});

const result = await agent.run("读 /tmp/a.txt 有几行");
console.log("final:", result.text, "| steps:", result.steps);
```

运行：

```bash
bun install                 # 安装 workspace 依赖（首次）
bun run quickstart.ts       # 或直接 bun run examples/mock-demo.ts
```

你会看到「调模型 → 调工具 → 再调模型 → 结束」的完整一轮。**这就是 agent 的全部骨架**，剩下的只是把假模型换成真 Claude、把假工具换成真实现。

---

## 5. 接真实 Claude

模型那一半由 `@mca/model-anthropic` 的 `createAnthropicModel(opts)` 提供，它返回一个 `@mca/core` 的 `ModelClient`。它**只用 `fetch`**，实现了非流式（non-streaming）路径（流式是 TODO）。

### 5.1 直连（适合服务器 / 本地脚本，key 在可信环境里）

```ts
import { createAgent } from "@mca/core";
import { createAnthropicModel } from "@mca/model-anthropic";
import { DEFAULT_SYSTEM_PROMPT } from "@mca/prompts";
import { nodeTools } from "@mca/tools-node";

const client = createAnthropicModel({
  apiKey: process.env.ANTHROPIC_API_KEY,   // 直连：作为 x-api-key 头发送
  // baseUrl 默认 https://api.anthropic.com，会拼成 /v1/messages
  // version 默认 "2023-06-01"，maxTokens 默认 4096
});

const agent = createAgent({
  client,
  model: "claude-opus-4-8",        // 任意当前可用的 Claude 模型 id
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  tools: nodeTools,                // Read/Write/Edit/Bash/Glob/Grep
  onEvent: (e) => {
    if (e.type === "tool_use") console.log("->", e.name, e.input);
    if (e.type === "done") console.log("done:", e.text);
  },
});

const result = await agent.run("把当前目录下 README 里的 TODO 列出来");
console.log(result.text);
```

`createAnthropicModel` 选项（来自 `model-anthropic/src/index.ts`）：

| 选项 | 含义 | 默认 |
|---|---|---|
| `apiKey` | 直连时作为 `x-api-key` 头发送；**代理模式下不发送** | — |
| `baseUrl` | API 基址，会拼 `/v1/messages` | `https://api.anthropic.com` |
| `proxyUrl` | 设了就走代理：POST 到这个 URL，且**不带 key** | — |
| `version` | `anthropic-version` 头 | `2023-06-01` |
| `maxTokens` | 默认 `max_tokens`（被每次请求的 `req.maxTokens` 覆盖） | `4096` |
| `fetchImpl` | 自定义 fetch（测试 / RN 注入用） | `globalThis.fetch` |

### 5.2 代理模式（适合浏览器 / 移动端，key 不下发到客户端）

**绝不要把 API key 打进前端 bundle 或移动 app**——任何人都能扒出来盗刷。正确做法：客户端连**你自己的后端**，后端再带 key 转发给 Anthropic。

客户端只需把 `proxyUrl` 指向你的后端，**不传 apiKey**：

```ts
const client = createAnthropicModel({
  proxyUrl: "https://your-backend.example.com/api/anthropic",
  // 注意：代理模式下不要传 apiKey；它不会被发送
});
```

代理模式下，`createAnthropicModel` 会把**和直连完全一样的请求体**（含 `model`/`system`/`messages`/`max_tokens`/`tools`，并已把 `inputSchema` 映射成 `input_schema`）POST 到 `proxyUrl`，只是**不附带 `x-api-key`**。你的后端负责加 key 转发。

#### 后端代理最简示例（Bun / Node，约 20 行）

```ts
// proxy-server.ts —— 客户端打到这里，这里再加 key 转发给 Anthropic
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY!;   // 只活在服务器，永不下发

Bun.serve({
  port: 8787,
  async fetch(req) {
    if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

    // 👉 在这里做你的鉴权 / 限流 / 用量计费（校验你自己的用户 token）
    // const user = await authYourUser(req); if (!user) return new Response("Unauthorized", { status: 401 });

    const body = await req.text();   // 客户端发来的、已经是 Anthropic 形状的请求体
    const upstream = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        "x-api-key": ANTHROPIC_KEY,   // ← key 只在这一步出现
      },
      body,
    });
    // 原样回传（客户端的 model-anthropic 会解析 content/stop_reason/usage）
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "content-type": "application/json" },
    });
  },
});
```

> Express 等价物：`app.post("/api/anthropic", async (req, res) => { fetch(...x-api-key...).then(pipe) })`，思路完全一样。

#### Key 安全清单

- ✅ key 只放服务器环境变量（`ANTHROPIC_API_KEY`），**绝不**进客户端 bundle / 仓库 / 日志。
- ✅ 客户端永远走 `proxyUrl`，代理层做**你自己的用户鉴权 + 限流 + 用量统计**，否则代理会变成「公开免费的 Claude」。
- ✅ 服务器端脚本可以直连（用环境变量里的 key），但前端 / 移动端 / 任何用户能拿到代码的地方一律用代理。
- ✅ 限制 `max_tokens` 和单用户调用频率，防止被刷爆。

---

## 6. 自定义工具（defineTool + implement 完整例）

工具 = 接口（spec）+ 实现（call）。下面写一个真实有用的「HTTP GET」工具，演示**输入校验、错误处理、利用 `ctx`**。

```ts
import { defineTool } from "@mca/core";
import type { Tool } from "@mca/core";

interface HttpGetInput {
  url: string;
  maxChars?: number;
}

export function makeHttpGetTool(): Tool<HttpGetInput> {
  return defineTool({
    // ① 接口层：模型只看得到这三样
    name: "HttpGet",
    description:
      "对一个 http(s) URL 发起 GET 请求，返回响应正文文本。用于读取网页 / API。",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "要请求的完整 URL（http 或 https）。" },
        maxChars: { type: "number", description: "最多返回多少字符（可选）。" },
      },
      required: ["url"],
      additionalProperties: false,
    },
  }).implement<HttpGetInput>(async (input, ctx) => {
    // ② 实现层：干活。约定——出错时返回「可读、可纠正」的字符串，而不是抛异常。
    if (!input?.url || !/^https?:\/\//.test(input.url)) {
      return "Error: `url` 必须是以 http:// 或 https:// 开头的完整地址。";
    }
    try {
      const res = await fetch(input.url, { signal: ctx.signal });  // 用 ctx.signal 支持取消
      if (!res.ok) return `Error: HTTP ${res.status} ${res.statusText}`;
      let text = await res.text();
      const cap = input.maxChars ?? 20_000;
      if (text.length > cap) text = text.slice(0, cap) + `\n[truncated at ${cap} chars]`;
      ctx.log?.(`HttpGet 读取了 ${input.url}`);   // 可选：通过 ctx.log 报告进度
      return text;
    } catch (err) {
      return `Error: 请求失败：${err instanceof Error ? err.message : String(err)}`;
    }
  });
}
```

把它丢进 `tools` 数组即可：

```ts
const agent = createAgent({
  client,
  model: "claude-opus-4-8",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  tools: [...nodeTools, makeHttpGetTool()],
});
```

**写工具的几条铁律**（`@mca/tools-node` 全程遵循这套，建议照抄）：

1. **永远返回字符串**——`call` 的返回值会成为 `tool_result.content` 喂回模型。返回 `Promise<string>` 或 `string` 都行。
2. **自己 catch 错误，返回可读的纠错信息**，不要把裸异常抛出循环。框架的 `dispatchToolUse` 虽然兜底（抛错会变成 `is_error: true` 的 tool_result），但你自己写清楚错误信息，模型才更容易自我修正。
3. **校验输入**——模型给的 `input` 是 `unknown`，先判类型再用。
4. **截断大输出**——别让一条命令 / 一个大文件撑爆上下文（`tools-node` 用 60000 字符上限）。
5. **用 `ctx`**：`ctx.signal`（取消）、`ctx.cwd`（工作目录）、`ctx.log`（进度）、`ctx.spawn`（派生子 agent，见第 8 节）。

`ToolContext` 字段（全部可选，工具应优雅降级）：

```ts
interface ToolContext {
  signal?: AbortSignal;                                   // 取消信号
  cwd?: string;                                           // 工作目录
  spawn?: (subagentType: string, prompt: string) => Promise<string>;  // 派生子 agent
  log?: (msg: string) => void;                            // 进度日志（会变成一条 assistant text 事件）
}
```

---

## 7. 跨平台

核心永远是 `@mca/core`，差别只在**注入哪套工具实现**和**模型怎么连**。

### 7.1 服务器 / 桌面 / 树莓派 —— 用 `@mca/tools-node`

直接用现成的 6 个工具，零配置：

```ts
import { nodeTools, createNodeTools } from "@mca/tools-node";

const tools = nodeTools;                                   // 默认集，用 ctx.cwd 或 process.cwd()
const scoped = createNodeTools({ cwd: "/srv/app" });        // 绑定一个默认工作目录
```

`createNodeTools(opts)` 返回 `[Read, Write, Edit, Bash, Glob, Grep]`：

- **Read**：行号输出，支持 `offset`/`limit`。
- **Write**：写文件，自动建父目录。
- **Edit**：精确替换子串，默认要求唯一，可 `replace_all`。
- **Bash**：跑 shell，合并 stdout+stderr，支持 `timeout`（默认 120000ms）。
- **Glob**：优先用 `Bun.Glob`，否则纯 JS 递归（跳过 `node_modules`/`.git`）。
- **Grep**：优先调系统 `ripgrep`，否则纯 JS 扫描，输出 `path:line:text`。

树莓派和普通服务器一样（都是有 shell + node:fs 的环境），无需特殊处理。`opts.cwd` 是默认工作目录，但每次调用时 agent 传的 `ctx.cwd` 优先级更高。

### 7.2 iOS / React Native —— 用 `@mca/tools-rn` 并注入 `FileSystemPort`

iOS app 被沙箱隔离、**没有通用 shell**（没有 `/bin/sh`、没有 `child_process`）。所以 `@mca/tools-rn`：

- 提供 Read / Write / Edit / Glob，**全部走你注入的 `FileSystemPort`**；
- Bash 是个**桩**，调用时返回错误，引导模型改用具体能力工具。

`@mca/tools-rn` 本身**零 RN 依赖**——它只定义接口 `FileSystemPort`，由你的 app 注入真实实现。这就是「保留接口」：

```ts
export interface FileSystemPort {
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  readDir(path: string): Promise<string[]>;   // 返回目录下条目名
}
```

#### 用 expo-file-system 实现 FileSystemPort（host app 侧）

```ts
// 这段写在你的 Expo / RN app 里（不要写进 @mca/tools-rn 包，包要保持零依赖）
import * as FileSystem from "expo-file-system";
import { createRnTools, type FileSystemPort } from "@mca/tools-rn";

// 把相对路径解析到 app 的 document 目录，模型就能用 "notes/todo.md" 这种简单路径
const base = FileSystem.documentDirectory ?? "";
const toUri = (p: string) => base + p.replace(/^\/+/, "");

const expoFs: FileSystemPort = {
  async readFile(path) {
    return FileSystem.readAsStringAsync(toUri(path));
  },
  async writeFile(path, content) {
    const uri = toUri(path);
    const dir = uri.slice(0, uri.lastIndexOf("/"));
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
    await FileSystem.writeAsStringAsync(uri, content);
  },
  async exists(path) {
    const info = await FileSystem.getInfoAsync(toUri(path));
    return info.exists;
  },
  async readDir(path) {
    return FileSystem.readDirectoryAsync(toUri(path));
  },
};

const tools = createRnTools(expoFs);   // 得到 [Read, Write, Edit, Glob, Bash(桩)]
```

模型那一半：RN 里 `fetch` 是全局可用的，所以 `createAnthropicModel` 直接能用。**移动端务必走代理模式**（第 5.2 节），不要把 key 放进 app。

> 同样的 `FileSystemPort` 形状也适配 `react-native-fs`（`RNFS.readFile/writeFile/exists/readdir`），只换方法体。

#### 组装 iOS agent

```ts
const agent = createAgent({
  client: createAnthropicModel({ proxyUrl: "https://your-backend/api/anthropic" }),
  model: "claude-opus-4-8",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  tools: createRnTools(expoFs),
});
const out = await agent.run("把 notes/todo.md 里已完成的项删掉");
```

### 7.3 浏览器（H5）—— 思路

目前仓库没有专门的浏览器工具包，但移植是同一套路：

1. **模型**：用 `createAnthropicModel({ proxyUrl })` 走你的后端代理（浏览器里 `fetch` 现成）。**绝不**在前端放 key。
2. **工具**：照着 `@mca/tools-rn` 的「保留接口」模式，自己写一组基于浏览器能力的工具实现：
   - 「文件」用 `localStorage` / `IndexedDB` / `OPFS`（Origin Private File System）做后端；
   - 没有 shell，不要提供 Bash；
   - 可以提供你独有的工具，比如「读取当前页面 DOM」「调用你站内 API」「操作 canvas」。
   用 `defineTool(...).implement(...)` 包出来，丢进 `tools` 数组即可。
3. **核心**：`@mca/core` 零平台依赖，浏览器里原样能跑。

一句话：**浏览器 = 代理模型 + 你自己写一组基于 Web API 的工具**，跟 RN 的注入思路完全一致。

---

## 8. 子 agent（subagents + Task 完整例）

复杂任务可以让主 agent 把一块**自包含的子任务**派给**专门的子 agent**。机制：

- 在 `createAgent({ subagents })` 里登记一组**子 agent 配置**（每个有自己的提示词 / 工具 / 模型 / 步数上限）。
- 框架据此生成一个 `ctx.spawn(type, prompt)` 函数，注入到工具上下文。
- 内置的 **`Task` 工具**（`createTaskTool()`）就是调用 `ctx.spawn` 的标准入口：模型用 `Task` 工具，指定 `subagent_type` 和 `prompt`，框架就用对应配置 `createAgent` 一个子 agent、`run(prompt)`、把子 agent 的**最终文字**作为 tool_result 返回给主 agent。

子 agent **共享父 agent 的 `ModelClient`**，但**看不到父对话**——你给它的 `prompt` 必须是完整、独立的指令。子 agent 默认**不递归暴露 subagents 注册表**（即子 agent 内部默认没有 Task）。

```ts
import { createAgent, createTaskTool } from "@mca/core";
import { createAnthropicModel } from "@mca/model-anthropic";
import { nodeTools } from "@mca/tools-node";

const client = createAnthropicModel({ apiKey: process.env.ANTHROPIC_API_KEY });

const agent = createAgent({
  client,
  model: "claude-opus-4-8",
  systemPrompt:
    "你是主控 agent。遇到需要大量探索的独立子任务时，用 Task 工具派给 researcher 子 agent。",
  tools: [createTaskTool(), ...nodeTools],   // ① 把 Task 工具给主 agent
  subagents: {                                // ② 登记可派发的子 agent 类型
    researcher: {
      systemPrompt: "你是只读研究员。只用 Read/Glob/Grep 探索代码库，最后给一段结论。",
      tools: nodeTools,
      // model / maxSteps 可选，缺省继承父 agent
    },
  },
});

const result = await agent.run(
  "搞清楚本仓库的 createAgent 主循环是怎么处理工具调用的，给我一段说明。",
);
console.log(result.text);
```

`Task` 工具的输入 schema（来自 `core/src/subagent.ts`）：

```jsonc
{ "description": "3-5 词的任务简述", "subagent_type": "已登记的子 agent 类型名", "prompt": "给子 agent 的完整指令" }
```

`SubagentConfig` 字段（`core/src/types.ts`）：

```ts
interface SubagentConfig {
  systemPrompt?: string;
  tools: Tool[];        // 必填
  model?: string;       // 缺省继承父
  maxSteps?: number;
}
```

> 没登记 `subagents` 时用 `Task`？框架不会崩——`ctx.spawn` 为 `undefined`，`Task` 工具会返回一句「no subagents are configured」的错误字符串，模型可据此换个做法。

---

## 9. 上下文管理

长对话会撑爆上下文窗口。`@mca/core` 的策略很简单实用（`core/src/context.ts`）：

- **每轮循环结束**自动调一次 `compactMessages(messages, maxContextChars)`。
- 当**估算字符数**超过 `maxContextChars`（默认 600000，可在 `createAgent({ maxContextChars })` 调）时：把**较老的 `tool_result` 块**（通常是最占地方的部分）的内容折叠成一句占位提示 `[older tool result elided to save context]`。
- **永远保留**第一条 user 消息（原始任务）+ **最近 6 条**消息完整不动。
- 纯函数，不改原数组，返回新数组。

也就是说，**工具的大输出会被优先丢弃，任务目标和近期上下文被保护**。两个辅助函数也对外导出，方便测试 / 自己估算：

```ts
import { estimateChars, compactMessages } from "@mca/core";
estimateChars(messages);                       // 估算整段对话字符数
compactMessages(messages, 200_000, /*keepRecent*/ 8);  // 手动压缩
```

需要更复杂的策略（比如「总结后塞回」「向量召回」）？目前框架不内置，你可以在自己的封装层里对 `result.messages` 做处理，或在 `onEvent` 里观测 token 用量（`ModelResponse.usage` 由 `model-anthropic` 填充，但不直接进 `AgentEvent`；如需精细控制可在自定义 `ModelClient` 里拦截）。

---

## 10. 「结合你的业务构建 agent」配方

构建一个业务 agent 的通用步骤永远是这三步：

1. **选模型那一半**：`createAnthropicModel`（服务器直连 / 客户端走代理）。
2. **配工具集**：基础工具（`nodeTools` / `createRnTools(fs)`）+ **你业务独有的工具**（用 `defineTool` 写）。工具是 agent 能「动手」的边界——agent 能做什么，完全取决于你给了哪些工具。
3. **写系统提示词**：用 `buildSystemPrompt({ base, appendContext })` 在默认提示词后追加你的业务规则 / 数据字典 / 边界约束；或干脆自己写一份 `systemPrompt`。

`buildSystemPrompt`（`prompts/src/index.ts`）：

```ts
import { buildSystemPrompt, DEFAULT_SYSTEM_PROMPT } from "@mca/prompts";

const system = buildSystemPrompt({
  base: DEFAULT_SYSTEM_PROMPT,     // 默认是「编码 agent」语气，非编码业务可只取结构、换 base
  appendContext: "本环境的额外信息：当前日期、用户身份、可用数据表……",
});
// 结果 = base + "\n\n# Environment & context\n" + appendContext
```

> 注意：`DEFAULT_SYSTEM_PROMPT` 是为**编码 agent**写的（讲 Read/Edit/Bash、讲跑测试验证）。做非编码业务时，建议把 `base` 换成你自己的业务提示词，只复用 `appendContext` 的拼装结构。

### 配方 A：客服 agent

- **工具集**：
  - `LookupOrder(order_id)` → 查订单（连你的订单 DB / API）；
  - `SearchKB(query)` → 检索知识库 / FAQ；
  - `CreateTicket(summary, priority)` → 建工单；
  - （可选）`HttpGet` 查物流。
  - **不要**给 Bash / Write 这类危险工具——客服 agent 只读 + 受控写。
- **提示词要点**：身份（"你是 XX 品牌客服"）；只能依据 `SearchKB` / `LookupOrder` 的**真实返回**回答，查不到就说查不到、别编；涉及退款 / 改单等敏感操作只能 `CreateTicket` 转人工，不得自行承诺；语气友好简洁。
- **骨架**：

```ts
const agent = createAgent({
  client,
  model: "claude-opus-4-8",
  systemPrompt: buildSystemPrompt({
    base: "你是 ACME 公司的客服助手。只依据工具返回的真实信息回答，不确定就转人工。",
    appendContext: "可用工具：LookupOrder 查订单、SearchKB 查知识库、CreateTicket 转人工。",
  }),
  tools: [lookupOrderTool, searchKbTool, createTicketTool],
  maxSteps: 12,
});
const reply = await agent.run(userMessage);
```

### 配方 B：数据分析 agent

- **工具集**：
  - `RunSQL(query)` → 在**只读副本**上跑 SQL，返回结果（务必限制为只读账号 + 行数上限 + 超时）；
  - `ListTables()` / `DescribeTable(name)` → 让模型先探 schema 再写 SQL；
  - `Chart(spec)` → 生成图表（返回图片 URL 或 vega-lite spec）；
  - 服务器场景可叠加 `nodeTools` 让它读本地 CSV / 写报告文件。
- **提示词要点**：先 `ListTables` + `DescribeTable` 摸清结构再写 SQL，别猜列名；SQL 只读、避免全表扫描、限制 `LIMIT`；给结论时引用具体数字、说明口径；不确定的字段含义要先问。可用内置 `createTodoTool()` 让它把「探 schema → 写 SQL → 取数 → 出结论」拆成可见步骤。
- **骨架**：

```ts
import { createTodoTool } from "@mca/core";

const agent = createAgent({
  client,
  model: "claude-opus-4-8",
  systemPrompt: buildSystemPrompt({
    base: "你是数据分析助手。先用 ListTables/DescribeTable 摸清 schema，再写只读 SQL 取数，最后给带数字的结论。",
    appendContext: "数据库：只读副本。SQL 必须带 LIMIT，禁止写操作。",
  }),
  tools: [listTablesTool, describeTableTool, runSqlTool, chartTool, createTodoTool()],
  maxSteps: 20,
});
const report = await agent.run("过去 30 天哪个渠道的转化率最高？给我 top 5。");
```

**两条通用经验**：
1. **工具即权限边界**——只给 agent 完成任务所需的最小工具集，危险能力（写库、删文件、转账）要么不给，要么在工具实现里做强校验 / 二次确认。
2. **提示词约束「怎么用工具」**——光给工具不够，要在系统提示词里讲清调用顺序、禁区、和「查不到就承认」的诚实原则。

---

## 11. 完整 API 速查

### `@mca/core`

**工厂 / 函数**

| 导出 | 签名 | 说明 |
|---|---|---|
| `createAgent` | `(config: AgentConfig) => Agent` | 造一个 agent（大脑+循环）。|
| `defineTool` | `(spec: ToolSpec) => ToolDef` | 声明工具接口；再 `.implement(handler)` 注入实现得到 `Tool`。|
| `createTodoTool` | `() => Tool` | 内置 `TodoWrite` 工具（闭包持有当前清单，每个实例独立有状态）。|
| `createTaskTool` | `() => Tool` | 内置 `Task` 工具（通过 `ctx.spawn` 派发子 agent）。|
| `compactMessages` | `(messages, maxChars, keepRecent=6) => Message[]` | 上下文压缩（折叠老 tool_result）。|
| `estimateChars` | `(messages: Message[]) => number` | 估算对话字符数。|
| `dispatchToolUse` | `(block: ToolUseBlock, tools: Tool[], ctx: ToolContext) => Promise<ToolResultBlock>` | 执行单个 tool_use，必返回 tool_result（错误转 `is_error:true`）。|
| `MINIMAL_SYSTEM_PROMPT` | `string` | core 自带的极简提示词（不传 systemPrompt 时的兜底）。|

**`AgentConfig`**

```ts
interface AgentConfig {
  client: ModelClient;                          // 必填，模型那一半
  model: string;                                // 必填，模型 id
  systemPrompt?: string;                        // 缺省用 MINIMAL_SYSTEM_PROMPT
  tools: Tool[];                                // 必填（可为空数组）
  maxSteps?: number;                            // 缺省 500（防失控上限，触顶→stopReason "max_steps"）；-1=无上限，靠 signal 中断
  subagents?: Record<string, SubagentConfig>;   // 登记子 agent
  onEvent?: (e: AgentEvent) => void;            // 观测循环事件
  maxContextChars?: number;                     // 缺省 600000
}
```

**`Agent` / `RunResult`**

```ts
interface Agent { run(input: string, opts?: { signal?: AbortSignal; history?: Message[] }): Promise<RunResult>; }
interface RunResult {
  text: string;
  messages: Message[];
  steps: number;
  usage: { inputTokens: number; outputTokens: number };
  stopReason: "done" | "max_steps";   // "done"=模型自然收尾；"max_steps"=触顶被截断，可用 messages 当 history 续跑
}
```

**`AgentEvent`**（`onEvent` 收到的事件）

```ts
type AgentEvent =
  | { type: "assistant"; content: ContentBlock[] }
  | { type: "tool_use"; name: string; input: unknown }
  | { type: "tool_result"; name: string; output: string; isError: boolean }
  | { type: "done"; text: string };
```

**消息 / 内容块类型**

```ts
type Role = "user" | "assistant";
interface TextBlock { type: "text"; text: string; }
interface ToolUseBlock { type: "tool_use"; id: string; name: string; input: unknown; }
interface ToolResultBlock { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean; }
type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;
interface Message { role: Role; content: ContentBlock[]; }
```

**工具类型**

```ts
interface ToolSpec { name: string; description: string; inputSchema: Record<string, unknown>; }
type ToolHandler<I> = (input: I, ctx: ToolContext) => Promise<string> | string;
interface Tool<I = any> { spec: ToolSpec; call: ToolHandler<I>; }
interface ToolDef { spec: ToolSpec; implement<I>(handler: ToolHandler<I>): Tool<I>; }
interface ToolContext { signal?: AbortSignal; cwd?: string; spawn?: (type, prompt) => Promise<string>; log?: (msg) => void; }
```

**模型类型**

```ts
interface ModelRequest { model: string; system: string; messages: Message[]; tools: ToolSpec[]; maxTokens?: number; signal?: AbortSignal; }
interface ModelResponse { content: ContentBlock[]; stopReason: string | null; usage?: { inputTokens: number; outputTokens: number }; }
interface ModelClient { complete(req: ModelRequest): Promise<ModelResponse>; }
```

**TodoWrite 相关**

```ts
type TodoStatus = "pending" | "in_progress" | "completed";
interface TodoItem { content: string; status: TodoStatus; activeForm: string; }
```

### `@mca/model-anthropic`

| 导出 | 签名 |
|---|---|
| `createAnthropicModel` | `(opts?: AnthropicModelOptions) => ModelClient` |
| `AnthropicModelOptions` | `{ apiKey?; baseUrl?; proxyUrl?; version?; maxTokens?; fetchImpl? }`（见第 5.1 节表格） |

行为：把 `ModelRequest` 转成 Anthropic Messages API 请求体（`inputSchema → input_schema`），POST 到 `/v1/messages`（或 `proxyUrl`），解析回 `ModelResponse`。非 2xx 会**抛错**（错误含状态码 + 响应体）。仅非流式；流式是 TODO。

### `@mca/prompts`

| 导出 | 签名 |
|---|---|
| `DEFAULT_SYSTEM_PROMPT` | `string`（编码 agent 默认提示词） |
| `buildSystemPrompt` | `(opts?: { base?: string; appendContext?: string }) => string` |

### `@mca/tools-node`（服务器 / 桌面 / 树莓派）

| 导出 | 签名 | 说明 |
|---|---|---|
| `nodeTools` | `Tool[]` | 默认 6 件套（无绑定 cwd）。|
| `createNodeTools` | `(opts?: { cwd?: string }) => Tool[]` | 可绑定默认工作目录。|
| `NodeToolsOptions` | `{ cwd?: string }` | — |

工具：`Read` `Write` `Edit` `Bash` `Glob` `Grep`（每件的输入字段见第 7.1 节）。

### `@mca/tools-rn`（iOS / React Native）

| 导出 | 签名 | 说明 |
|---|---|---|
| `createRnTools` | `(fs: FileSystemPort) => Tool[]` | 返回 `[Read, Write, Edit, Glob, Bash(桩)]`，全部走注入的 `fs`。|
| `FileSystemPort` | `{ readFile; writeFile; exists; readDir }` | 你必须注入的「保留接口」。|

---

## 12. 快速对照：常见误区

- 真实模型客户端工厂叫 `createAnthropicModel`，**不是** `createAnthropicClient`。
- node 工具从 `nodeTools` / `createNodeTools()` 拿，**不是** `import { Read, Edit } from "@mca/tools-node"`（没有这种具名导出）。
- 工具 `call` **返回字符串**，不要返回对象；要结构化就自己 `JSON.stringify`。
- 工具出错**返回错误字符串**，不要靠抛异常（虽然框架会兜底）。
- iOS 没有 shell——`@mca/tools-rn` 的 Bash 是会报错的桩，靠 Read/Write/Edit/Glob 干活。
- 客户端（前端 / 移动端）一律用 `proxyUrl` 走后端代理，**key 永不下发**。
```

# mini-claude-agent

一个又小又强、可跨平台移植的 AI agent 框架 —— "mini Claude Code"。

- **大脑**:抄 Claude Code 的核心(循环 + 系统提示词),跑在 Claude 模型上。
- **手**:工具全部做成「接口」,实现由开发者按平台注入。
- **跨平台**:一套 JS/TS 核心覆盖 服务器 / 桌面 / 树莓派 / iOS(RN) / H5 浏览器;ESP32 后续单独移植。

> ⚠️ 本项目**完全独立**于 open-claude-code 仓库(有自己的 git)。
> 文档里出现的 `src/...` 路径,指的是我们**参考 / 抄写的来源**仓库 open-claude-code,不是本项目的文件。

## 快速开始

环境:[Bun](https://bun.sh)(monorepo 用 Bun workspaces)。

```bash
bun install
```

最小可运行示例 —— **mock 模型,无需 API key、无需联网**,用一个脚本化的假
`ModelClient` + 假 `Read` 工具跑通 `createAgent` 主循环(调模型 → 调工具 → 再调模型 → 结束):

```bash
bun run examples/mock-demo.ts
```

核心代码长这样(完整版见 [`examples/mock-demo.ts`](./examples/mock-demo.ts)):

```ts
import { createAgent, defineTool } from "@mca/core";

// 1) 注入一个工具(这里是假 Read,真实平台用 @mca/tools-node 等)
const read = defineTool({
  name: "Read",
  description: "读取一个文件",
  inputSchema: {
    type: "object",
    properties: { file_path: { type: "string" } },
    required: ["file_path"],
  },
}).implement<{ file_path: string }>((input) => `内容 of ${input.file_path}`);

// 2) 组装 agent(client 是任意 ModelClient 实现)
const agent = createAgent({
  client,            // ModelClient:mock 或 @mca/model-anthropic
  model: "claude-opus-4-8",
  tools: [read],
  onEvent: (e) => console.log(e.type),
});

// 3) 跑一轮
const result = await agent.run("读一下那个文件");
console.log(result.text);
```

接**真实 Claude 模型** + 真实 Node 文件工具(需要 API key,会产生 token 费用):

```bash
export ANTHROPIC_API_KEY=sk-ant-...
bun run examples/node-real.ts
```

它用 `createAnthropicModel()`(`@mca/model-anthropic`)+ `@mca/tools-node` 的
`Read/Edit/Write/Bash/Glob/Grep` + `@mca/prompts` 的 `DEFAULT_SYSTEM_PROMPT`,
端到端完成「读文件 → 改占位符 → 读回确认」。

更详细的上手、自定义工具、子 agent、跨平台、API 速查见下方文档。

## 文档

- [GUIDE.md](./GUIDE.md) —— **使用指南**(心智模型、五分钟快速开始、接真实 Claude、自定义工具、子 agent、跨平台、配方)
- [API.md](./API.md) —— **API 参考**(`@mca/core` / `@mca/model-anthropic` / `@mca/prompts` / `@mca/tools-node` / `@mca/tools-rn` 全量签名)
- [DESIGN.md](./DESIGN.md) —— 抄什么(大纲 + 工具接口清单 + CC 完整地图)
- [ROADMAP.md](./ROADMAP.md) —— 开发计划(分阶段)

## 当前状态

**P0–P2 已实现,Node / React Native 适配器已落地,`bun test` 全绿(52 tests)。**

| 包 | 作用 | 状态 |
|----|------|------|
| `@mca/core` | 主循环 + `createAgent` + `defineTool` + 消息类型 + 工具分发 + 子 agent + 上下文压缩 + TodoWrite | ✅ |
| `@mca/model-anthropic` | 调 Claude(直连 / 后端代理两档),`createAnthropicModel()` | ✅ |
| `@mca/prompts` | `DEFAULT_SYSTEM_PROMPT` + `buildSystemPrompt()`(抄自 Claude Code,可覆盖) | ✅ |
| `@mca/tools-node` | Node 适配器:`Read / Edit / Write / Bash / Glob / Grep` | ✅ |
| `@mca/tools-rn` | React Native(iOS)适配器:`Read / Edit / Write / Bash / Glob` | ✅ |
| `@mca/tools-web` | H5 浏览器适配器(内存 / OPFS / IndexedDB) | ⏳ 计划中(P3) |

已覆盖的能力:
- **P0** 核心循环:`createAgent().run()` 调模型、调工具、循环到无 `tool_use` 结束。
- **P1** 核心工具 + 提示词:`@mca/tools-node`(6 工具)+ `@mca/prompts`,Node 上端到端干真活。
- **P2** 子 agent + 上下文:`createTaskTool`(递归派活)+ `createTodoTool` + `compactMessages` 上下文截断/压缩。

测试:

```bash
bun test
```

## License

[Apache-2.0](./LICENSE)

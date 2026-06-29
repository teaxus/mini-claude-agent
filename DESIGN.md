# mini-claude-agent · 从 Claude Code 抄什么 + 工具接口清单

> 目标:做一个又小又强的 agent 框架。
> **模型用 Claude(抄不了,直接用),其余全抄。工具只抄「接口」,实现留给开发者。**
>
> ⚠️ 本项目独立于 open-claude-code。下文 `src/...` 路径均指**来源仓库 open-claude-code**(我们抄写的对象),不是本项目文件。

---

## 一、要抄的大纲(除了模型)

用开车打比方,CC 由这几块组成。模型抄不了(直接用 Claude),其余都抄。

| # | 部件 | 比方 | CC 源码位置(open-claude-code) | 怎么处理 | 优先级 |
|---|------|------|------|------|------|
| 1 | **Agent 主循环** | 开车动作 | `src/query.ts`(`queryLoop`) | 重写精简版 ~150 行 | **P0** |
| 2 | **系统提示词** | 路书 | `src/constants/prompts.ts`、`system.ts`、`systemPromptSections.ts` | 直接抄,做成「可被开发者覆盖的默认值」 | **P0** |
| 3 | **模型调用** | 点火 | `src/services/api/claude.ts` | 包一层 Anthropic SDK 流式 | **P0** |
| 4 | **工具接口** | 装备的「插槽」 | `src/Tool.ts` + `src/tools.ts` | 抽象成接口(`defineTool`),实现由开发者注入 | **P0** |
| 5 | **上下文拼装** | 出发前看路况 | `src/context.ts` | 抄(git 状态 / 日期 / 项目说明 / 记忆) | P1 |
| 6 | **子 agent / 派活** | 叫帮手 | `AgentTool.tsx` + `runAgent.ts`(`import { query }`) | 一个「递归调自己」的 Task 工具 + 工种注册表 | P1 |
| 7 | **上下文压缩(记性)** | 别忘事 | `query.ts` / `QueryEngine.ts` | 对话超长时自动压缩历史 | P2 |
| 8 | **权限** | 安全带 | `src/Tool.ts` 的 `checkPermissions` | 先留钩子,默认放行 | P2 |
| — | **模型** | **会开车** | (Anthropic 训练) | **抄不了 → 直接用 Claude** | — |

**先做 P0 四块**就能得到一个会自己用工具干活的最小 agent。

---

## 二、工具接口怎么抽象

每个工具 = `{ name, description, inputSchema }` + 一个待实现的 `call()`。
**框架只提供前三样(模型看得见的部分,决定智能);`call()` 的实现由开发者按场景注入。**

> 真实 API:`defineTool(spec)` 的 `inputSchema` 是**普通 JSON Schema 对象**(即 Anthropic API 的 `input_schema` 形状),**不是 zod**;本仓库零 npm 运行时依赖。返回的 `ToolDef` 用 `.implement<I>(handler)` 注入实现,`handler` 签名为 `(input, ctx) => string | Promise<string>`。

```ts
import { createAgent, defineTool } from "@mca/core"

// ① 框架提供「契约」(从 CC 抄 name/description/schema;schema 是 JSON Schema)
const Read = defineTool({
  name: "Read",
  description: "读取工作区里的一个文件",
  inputSchema: {
    type: "object",
    properties: {
      file_path: { type: "string" },
      offset: { type: "number" },
      limit: { type: "number" },
    },
    required: ["file_path"],
    additionalProperties: false,
  },
})

// ② 开发者按自己场景实现(本地 / S3 / 远程沙箱…… 框架不管)
const readLocal = Read.implement<{ file_path: string }>(
  ({ file_path }) => Bun.file(file_path).text(),
)

// ③ 注入给 agent
const agent = createAgent({ model: "claude-opus-4-8", tools: [readLocal, /* … */] })
```

---

## 三、工具接口清单

> 🟢 核心(必抄,最小可用) ｜ 🟡 常用 ｜ ⚪ 按需(特定场景才抄)
> 入参标 `?` 的是可选;标「(源码提取)」的表示精确字段建议直接从 CC 源码拷。

### 🟢 核心 —— 文件 / Shell / 搜索

| 接口 | 作用 | 主要入参 |
|------|------|------|
| `Read` | 读文件(带行号) | `file_path`, `offset?`, `limit?` |
| `Edit` | 改文件(精确字符串替换) | `file_path`, `old_string`, `new_string`, `replace_all?` |
| `Write` | 写 / 覆盖文件 | `file_path`, `content` |
| `Bash` | 跑 shell 命令 | `command`, `timeout?`, `description?`, `run_in_background?` |
| `Glob` | 按文件名 / 通配符找文件 | `pattern`, `path?` |
| `Grep` | 按内容搜索(ripgrep) | `pattern`, `path?`, `glob?`, `type?`, `output_mode?`, `-n?`, `-i?`, `-A/-B/-C?`, `multiline?`, `head_limit?` |

### 🟡 规划 / 任务 / 子 agent

| 接口 | 作用 | 主要入参 |
|------|------|------|
| `TodoWrite` | 维护任务清单(自己拆任务) | `todos[]` = `{ content, status, activeForm }` |
| `EnterPlanMode` | 进入「只读规划」模式 | (无) |
| `ExitPlanMode` | 提交计划等用户批准 | `plan` |
| `Task`(即 `AgentTool`) | **派活给子 agent**(递归) | `description`, `prompt`, `subagent_type` |
| `TaskStop` | 停止某个子 agent | (源码提取) |
| `TaskOutput` | 取子 agent 的输出 | (源码提取) |

> todo v2 把 `TodoWrite` 拆成 `TaskCreate` / `TaskGet` / `TaskUpdate` / `TaskList`,同一概念的细化,二选一即可。

### 🟡 Web

| 接口 | 作用 | 主要入参 |
|------|------|------|
| `WebFetch` | 抓网页并就内容提问 | `url`, `prompt` |
| `WebSearch` | 联网搜索 | `query`, `allowed_domains?`, `blocked_domains?` |

### 🟡 交互

| 接口 | 作用 | 主要入参 |
|------|------|------|
| `AskUserQuestion` | 向用户提问 / 让用户选 | `questions[]` |

### 🟡 技能 / MCP / 工具发现

| 接口 | 作用 | 主要入参 |
|------|------|------|
| `Skill` | 调用一个 skill | `skill`, `args?` |
| `SearchExtraTools` | 语义搜索「延迟加载」的工具 | `query` |
| `Execute` | 调用搜出来的延迟工具 | (源码提取) |
| `ListMcpResources` | 列出 MCP 资源 | `server?` |
| `ReadMcpResource` | 读取 MCP 资源 | `server`, `uri` |

### 🟡 记忆

| 接口 | 作用 | 主要入参 |
|------|------|------|
| `LocalMemoryRecall` | 回忆本地记忆 | `query`(源码提取) |

### ⚪ 其他内置(特定场景才抄)

`NotebookEdit`(改 Jupyter)、`Artifact`(产物)、`CronCreate/Delete/List`(定时任务)、`EnterWorktree/ExitWorktree`(git worktree)、`LSP`(语言服务)、`Brief`、`Monitor`、`Workflow`、`RemoteTrigger`、`PushNotification`、`PowerShell`(Windows)……

> 这些是 CC 在特定 feature flag 下才开启的。做框架时**先全部跳过**,需要时再按上面同样的格式补接口、从源码提取 schema。

---

## 四、第二层:产品外壳(完整清单)

> 这层把「内核」包装成一个能用的产品。**跟"聪不聪明"无关**,占了 CC 代码的大头。
> 标记:🟢 其实算内核 ｜ 🟡 想要某功能才加 ｜ ⚪ 最小框架可完全跳过

### 界面 / 入口
| 模块 | 作用 | 框架 |
|------|------|------|
| 终端 UI(REPL + 149 组件) | 交互界面 | ⚪ 可换自己的 UI 或纯 headless |
| CLI 入口 + 子命令 | `mcp/auth/plugin/doctor…` | ⚪ |
| 初始化(信任对话等) | 首次启动 | ⚪ |

### 模型 / 供应商
| 模块 | 作用 | 框架 |
|------|------|------|
| API 客户端 | 调模型 | 🟢(P0 已含) |
| 7 供应商 + 兼容层 | Bedrock/Vertex/OpenAI/Gemini/Grok… | ⚪ 只用 Claude 不需要 |

### 鉴权 / 配置 / 会话
| 模块 | 作用 | 框架 |
|------|------|------|
| 登录 / OAuth / API key | 鉴权 | ⚪ 最简一个 API key |
| 配置 / 设置 | settings.json | ⚪ |
| 会话保存 / 恢复 / transcript | 续聊、历史 | ⚪ |

### 扩展能力
| 模块 | 作用 | 框架 |
|------|------|------|
| MCP 客户端 | 接外部工具服务器 | 🟡 想接外部工具才要 |
| Hooks | 工具调用前/后钩子 | 🟡 |
| 斜杠命令 | `/xxx` 命令 | ⚪ |
| Skills 系统 | 可安装技能 | ⚪ |
| Plugins / Marketplace | 插件 | ⚪ |

### Agent 系统(内核之上)
| 模块 | 作用 | 框架 |
|------|------|------|
| Agent 定义加载 + 内置工种 | Explore / Plan / general-purpose、`.claude/agents` | 🟡 配合子 agent |
| Coordinator / 后台会话 / daemon | 多 worker、长驻 | ⚪ |

### 上下文 / 记忆 / 权限
| 模块 | 作用 | 框架 |
|------|------|------|
| 项目说明加载(CLAUDE.md) | 项目说明喂给模型 | 🟡 |
| 记忆抽取 | 自动记事 | ⚪ |
| 权限引擎 | 规则 / 模式 | 🟡 |

### 运维 / 优化 / 远程(全 ⚪)
Prompt 缓存、token 计数 / 预算、文件历史快照 / checkpoint、遥测分析、Bridge / Remote Control、ACP、Voice / Computer Use / Claude-in-Chrome / Cloud artifacts。

> **结论:第二层对"最小框架"几乎全是可选(⚪)。** 只有想要某个具体功能(接 MCP、加 hooks、读项目说明、控权限)时,才挑对应的 🟡 加进来。

---

## 五、下一步

详细的分阶段开发计划见 [ROADMAP.md](./ROADMAP.md)。

> 数据来源:工具全集见 open-claude-code 的 `src/tools.ts` 的 `getAllBaseTools()`;工具接口定义见 `src/Tool.ts` 的 `Tool` 类型。

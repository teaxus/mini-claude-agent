# 下游集成踩坑与改进（来自「玄学小助手」Agent GUI）

> 一个真实下游项目（用 `scripts/scaffold-gui.ts` vendor 模式起壳的 Electron + B/S 双形态 Agent）在集成 mini-claude-agent 时踩到的坑，以及为「**防止其他项目重复同样的错误**」对框架本身做的改进。
>
> 本轮已落地的改动都带单测（`bun test` 全绿），下面分「已修复」「集成指南」「仍待办」三部分。

---

## 一、已修复（本轮改动）

### 1. 原生图片/视觉是一等公民，宿主不该再自己造 OCR 旁路 ⭐

**症状（下游）**：下游主模型用 qwen-vl-max（原生视觉），上传图文后图片被**直接忽略**。根因有二：
- `@mca/core` 的 `ContentBlock` 只有 `text | tool_use | tool_result`，**没有 image 块** —— 类型系统根本表达不了「消息里带图」。
- `@mca/model-openai` 的 `toOpenAIMessages` 只翻译 text/tool 块，**静默丢弃**其它块（用户 turn 直接 `texts.join("\n")`）。

结果下游被迫另写了一整套 `vision.js`（独立 fetch、`image_url`、纯色探测图…）把图先识别成文字再注入——绕过框架、各项目各写一遍、还容易把「原生视觉」这条路写成死分支。

**改动**：
- `core/types.ts`：新增 `ImageBlock`（**刻意采用 Anthropic 的 `{type:'image', source:{...}}` 形状**），并入 `ContentBlock`；`Agent.run` 增加 `opts.images?: ImageBlock[]`。
- `core/createAgent.ts`：`run()` 把 `images` 拼进首轮 user turn 的 content 数组（多模态同轮发出，视觉模型直接看到图，无需旁路）。
- `model-openai`：用户 turn 含 image 块时输出 OpenAI 多模态数组（`{type:'image_url', image_url:{url}}`；base64 → data URL，url 直传）；**纯文本 turn 仍输出 string**（不少非视觉的 OpenAI 兼容端点会拒绝数组形态）。
- `model-anthropic`：messages 本就原样直通，`ImageBlock` 形状即 Anthropic 形状，**零翻译**即可。

**正确用法**：
```ts
import type { ImageBlock } from "@mca/core";
const img: ImageBlock = { type: "image", source: { type: "base64", media_type: "image/png", data: b64 } };
await agent.run("这张图是什么？", { images: [img] });
// 或直接在 history / 自建 user turn 的 content 里塞 ImageBlock
```
> 经验：**别再为「读图」单独写 fetch / 探测 / 旁路**。把图放进 content 块，适配器会按各家协议翻译。

### 2. 宿主可观测性：per-turn usage 事件 + 子 Agent 事件冒泡 ⭐

**症状（下游）**：GUI 需要「实时 token 计量」和「子 Agent 中间过程可见」，但上游 `onEvent` 只在**最后**给总用量、子 Agent 活动**完全不冒泡**（`Task` 在 UI 里塌缩成一个不透明结果）。下游为此**打了 3 处 vendored core 补丁**——这类需求几乎每个做 GUI 的项目都会遇到。

**改动**（把下游补丁回填上游）：
- `AgentEvent` 增加 `{ type:"usage", inputTokens, outputTokens }`，每个模型回合产出后**逐回合增量**上报。
- `makeSpawn` 现在接收父 `onEvent`，给子 Agent 注入一个 `childOnEvent`：把子 Agent 的 `tool_use`/`tool_result`（名字加 `subagentType▸` 前缀）、`assistant`、`text_delta`、`usage` 都冒泡给父；`done` 不冒泡（生命周期归父）。

> 经验：做 GUI/CLI 宿主时，`onEvent` 已能驱动实时 token 表与「子 Agent 逐步可见」，**不用再 patch core**。

### 3. 脚手架 vendor 模式漏拷 `tsconfig.base.json` → build 直接报错

**症状（下游）**：`scaffold-gui.ts` vendor 模式把 `@mca/*` 内联到 `mca-packages/`，但每个内联包的 `tsconfig.json` 都 `extends "../../tsconfig.base.json"`（解析到**目标根**），而 GUI 模版本身不含该 base 文件 → 内联后 `bun run build` 因找不到 base 报错。下游只能手动补一份 `app/tsconfig.base.json`。

**改动**：`scaffold-gui.ts` vendor 分支在内联各包后，**自动把仓库根的 `tsconfig.base.json` 拷到目标根**（找不到则告警）。已用临时目录端到端验证：目标根出现 `tsconfig.base.json`，内联包 `extends` 可解析。

---

## 二、集成指南（给下一个用 mcc 的项目）

- **图片**：走 `run({ images })` 或在 content 里放 `ImageBlock`，**不要**自建视觉旁路。OpenAI 兼容端点会自动转 `image_url`，Anthropic 直通。
- **唯一集成缝**：把框架接到自家事件契约的代码尽量收敛到一处（下游是 `src/main/agent.js` 的 `sendMessage()`）；`onEvent` 一处映射到 UI 事件即可拿到文本流、工具、子 Agent、usage。
- **可观测**：要实时用量/子 Agent 过程，传 `onEvent` 即可，按 `e.type` 分发（含 `usage` 与 `subagentType▸*`）。
- **vendor 起壳**：base tsconfig 现在自动随包拷贝；改了内联的 core 记得 `bun run build`，且 build 会与运行中的 `electron-vite dev` 抢 `out/`，**先停 dev 再 build**。
- **语言/提示词**：部分国产模型（如 qwen）默认用英文做中间推理、对提示词约束需**强措辞+举例**才稳——这属于宿主提示词工程，框架不兜底。

---

## 三、仍待办 / 建议（本轮未改，标记给后续）

- **`ImageBlock` 构造助手**：core/tools 可加 `imageBlockFromDataUrl(url)` / `...fromBytes(buf, mime)`，省去各项目手拼 base64 与 media_type。
- **适配器丢块告警**：`model-openai` 遇到未知 block 类型时经 `onDebug` 提示一句（现在是静默跳过），便于排查。
- **Anthropic 原生视觉的「自委托」**：下游为兼容老逻辑，仍对 anthropic 主模型提示「绑定 OpenAI 兼容 VL 委托」；其实现在 `run({images})` 对 anthropic 已直通可用，下游可后续切到原生直传。
- **浏览器(B/S)宿主的文件上传契约**：`@mca/tools-web` / `dialog.*` 在浏览器端是安全占位空实现，导致「从浏览器录入本地文档」不可用。框架可给一个文档化的上传约定（`<input type=file>` → 临时路径 → `documents:[{name,path}]`）。
- **示例 server 网关无鉴权**：下游 B/S 网关已做读机密脱敏/写 no-op，但仍无 token 鉴权——属宿主职责，建议在 GUIDE 里点名「公网暴露前必加访问口令」。

---

_本文档由下游「玄学小助手」集成过程沉淀，对应改动见同次提交的 `packages/core`、`packages/model-openai`、`packages/model-anthropic`、`scripts/scaffold-gui.ts` 及各自 `__tests__`。_

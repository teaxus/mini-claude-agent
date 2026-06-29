# mini-claude-agent · 开发计划(JS/TS 平台)

> 范围:**服务器 / 桌面 / 树莓派**、**iOS(React Native)**、**H5 浏览器**。
> ESP32 暂缓(后续单独 C / MicroPython 移植,共用同一套规范)。
> 架构原则见 [`DESIGN.md`](./DESIGN.md):**纯核心 + 注入式工具 + 模型适配器**。
> 本项目独立于 open-claude-code,有自己的 git 与构建。

---

## 0. 一句话目标

一套 JS/TS 核心,跑遍上面 3 类平台;**平台差异全部隔离在 adapter 里,核心一行不改。**

---

## 1. 包结构(`mini-claude-agent/packages/` 下的 monorepo)

> `@mca` = mini-claude-agent 的 npm scope。

| 包 | 作用 | 依赖限制 |
|----|------|---------|
| `@mca/core` | 循环 + `defineTool` + `createAgent` + 消息类型(工具 schema 用 JSON Schema 对象,非 zod) | **纯净:只用标准 JS + `fetch`,零 npm 运行时依赖,禁止 `node:*` / DOM** |
| `@mca/model-anthropic` | 调 Claude(非流式已实现;流式 SSE 解析为 TODO;直连/走后端代理) | 只用 `fetch` |
| `@mca/prompts` | 抄来的系统提示词(可覆盖) | 无 |
| `@mca/tools-node` | Read/Edit/Write/Bash/Glob/Grep(fs / 子进程 / ripgrep) | Node |
| `@mca/tools-web` | 浏览器文件工具(内存 / OPFS / IndexedDB) | DOM |
| `@mca/tools-rn` | iOS 文件工具(expo-file-system) | React Native |

> **铁律:`@mca/core` 从第一天起零平台依赖。** 用 lint 禁止 `import 'node:*'` 和 DOM API。
> 这是后面浏览器 / RN "白嫖同一套核心"的前提。

---

## 2. 阶段计划

| 阶段 | 目标 | 交付物 | 怎么验证 |
|------|------|--------|---------|
| **P0 · 骨架 + 核心循环**(Node) | agent 能调模型、调一个工具、循环 | `@mca/core` + `@mca/model-anthropic` + 一个假工具 demo | Node 上 `createAgent().run()` 跑通一轮工具调用 |
| **P1 · 核心工具 + 提示词**(Node) | 变成真能干活的 mini-CC | `@mca/tools-node`(6 工具)+ `@mca/prompts` | Node 上完成「读文件 → 改 → 跑命令」真任务 |
| **P2 · 子 agent + 上下文** | 会自己派活、能干长任务 | `Task`(递归)+ `TodoWrite` + 上下文截断/压缩 | 主 agent 派子 agent 干活并汇总 |
| **P3 · H5 浏览器** | 同一核心进浏览器 | `@mca/tools-web` + 后端代理样例 + 网页 demo | 浏览器里 agent 改一个内存项目 |
| **P4 · iOS(RN)** | 同一核心进 iOS | `@mca/tools-rn` + Expo demo;流式用 `expo/fetch`(或先非流式) | iOS 模拟器跑通 |
| **P5 · 打磨** | 可发布 | 跨平台测试、bundle 体积检查、文档、示例 | 自带 typecheck + test 全绿 |

---

## 3. 顺序逻辑

**先在 Node 上把"脑子 + 手"跑通**(开发最快、调试最方便),再**向外推**到浏览器和 RN ——
因为 `@mca/core` 是纯的,推出去主要是补 adapter,**不动核心**。

```
P0/P1/P2  ──→  Node 上完整能用
                  │ core 纯净,无需改动
        ┌─────────┼─────────┐
       P3        P4        (ESP32)
      浏览器      iOS        暂缓
   tools-web   tools-rn
```

---

## 4. 关键风险 & 对策

| 风险 | 对策 |
|------|------|
| 🔑 浏览器 / iOS 会泄露 API key | 模型走**后端代理**(P3 给样例);`@mca/model-anthropic` 支持「直连 / 代理」两档 |
| RN 的 fetch 流式有坑 | model adapter **同时支持流式 + 非流式**;RN 先用非流式,再上 `expo/fetch` |
| 浏览器 / RN bundle 太大 | `@mca/core` 零 npm 运行时依赖(只用标准 JS + `fetch`);工具按需引入 |
| `@mca/core` 不小心混入 Node API | lint 规则禁止 `node:*` / DOM import,**CI 卡死**,从源头杜绝 |

---

## 5. 里程碑

- **M1(P0 + P1)**:Node 上一个能干活的 mini-claude-agent ← **先冲到这,最有成就感**
- **M2(P2)**:会自己派子 agent
- **M3(P3 + P4)**:三端全部跑通
- **M4(P5)**:可发布

---

## 6. 现在从哪开始

**P0**:在 `mini-claude-agent/` 下建 monorepo(根 `package.json` 配 workspaces + `packages/core`、`packages/model-anthropic`)→
写 `@mca/core`(`defineTool` + `createAgent` + 循环)+ `@mca/model-anthropic`(调 Claude)→ 用一个假工具跑通一轮。

/**
 * node-real.ts — 用真实 Claude 模型 + 真实 Node 文件工具跑一个小任务。
 *
 * 任务:在一个临时目录里读一个文件,把里面的占位符改掉,然后再读回确认。
 * 这会真实调用 Anthropic API,因此需要 API key,并会产生 token 费用。
 *
 * 运行方式:
 *   export ANTHROPIC_API_KEY=sk-ant-...
 *   bun examples/node-real.ts
 * (在 mini-claude-agent/ 仓库根目录下执行)
 *
 * 依赖的 @mca 包(均为真实实现):
 *   @mca/model-anthropic  —— createAnthropicModel(): 返回一个 @mca/core 的 ModelClient
 *   @mca/tools-node       —— nodeTools: Read / Edit / Write / Bash / Glob / Grep 工具实现
 *   @mca/prompts          —— DEFAULT_SYSTEM_PROMPT: 抄自 Claude Code 的默认系统提示词
 *
 * 注意:这些包现在都是真实实现,本示例可端到端跑通(需要 ANTHROPIC_API_KEY,会产生 token 费用)。
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAgent } from "@mca/core";
import { createAnthropicModel } from "@mca/model-anthropic";
import { DEFAULT_SYSTEM_PROMPT } from "@mca/prompts";
import { nodeTools } from "@mca/tools-node";

async function main() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error(
      "缺少 ANTHROPIC_API_KEY。请先:export ANTHROPIC_API_KEY=sk-ant-...,再运行本示例。",
    );
    process.exit(1);
  }

  // 准备一个隔离的临时工作区,放一个待修改的文件。
  const workdir = mkdtempSync(join(tmpdir(), "mca-real-"));
  const target = join(workdir, "greeting.txt");
  writeFileSync(target, "Hello, NAME! Welcome aboard.\n", "utf8");
  console.log(`工作区:${workdir}`);
  console.log(`目标文件:${target}`);

  // 真实 Claude 模型客户端(@mca/core 的 ModelClient 实现)。
  const client = createAnthropicModel({ apiKey });

  const agent = createAgent({
    client,
    model: "claude-opus-4-8",
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    tools: nodeTools,
    onEvent: (e) => {
      if (e.type === "tool_use") {
        console.log(`-> 调用工具 ${e.name}: ${JSON.stringify(e.input)}`);
      } else if (e.type === "done") {
        console.log(`-> 完成: ${e.text}`);
      }
    },
  });

  const result = await agent.run(
    [
      `请处理文件 ${target}:`,
      `1. 先用 Read 读取它的内容;`,
      `2. 用 Edit 把占位符 NAME 替换成 "Ada";`,
      `3. 再用 Read 读一遍确认修改成功。`,
      `完成后用一句话告诉我最终文件内容。`,
    ].join("\n"),
  );

  console.log("\n=== 最终结果 ===");
  console.log(result.text);
  console.log(`(共 ${result.steps} 步)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

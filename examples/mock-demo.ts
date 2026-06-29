/**
 * mock-demo.ts — createAgent 主循环最小演示(无需 API key、无需联网)。
 *
 * 用一个内置的「假 ModelClient」脚本化两轮模型响应:
 *   第 1 轮:返回一段文字 + 一个 Read 工具调用(tool_use)
 *   第 2 轮:返回纯文字总结(无 tool_use)→ 主循环结束
 * 再配一个「假 Read 工具」(返回写死的文件内容,不碰真实文件系统),
 * 用来展示 @mca/core 的 createAgent 主循环能跑通一轮工具调用。
 *
 * 运行方式:
 *   bun run examples/mock-demo.ts
 * (在 mini-claude-agent/ 仓库根目录下执行;不需要 ANTHROPIC_API_KEY)
 */

import {
  createAgent,
  defineTool,
  type ModelClient,
  type ModelRequest,
  type ModelResponse,
} from "@mca/core";

// ---------------------------------------------------------------------------
// 1) 假工具:一个不读真实磁盘的 Read。
// ---------------------------------------------------------------------------

const FAKE_FILES: Record<string, string> = {
  "/workspace/hello.txt": "Hello from a fake file!\nLine 2.\nLine 3.",
};

const fakeRead = defineTool({
  name: "Read",
  description: "读取工作区里的一个文件(本 demo 为假实现,返回内存里的内容)。",
  inputSchema: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "要读取的文件绝对路径" },
    },
    required: ["file_path"],
  },
}).implement<{ file_path: string }>((input) => {
  const content = FAKE_FILES[input.file_path];
  if (content === undefined) {
    throw new Error(`fake Read: no such file "${input.file_path}"`);
  }
  // 带行号返回,模仿真实 Read 工具的输出形状。
  return content
    .split("\n")
    .map((line, i) => `${String(i + 1).padStart(4, " ")}\t${line}`)
    .join("\n");
});

// ---------------------------------------------------------------------------
// 2) 假 ModelClient:按队列顺序吐出脚本化的 ModelResponse。
// ---------------------------------------------------------------------------

class ScriptedModelClient implements ModelClient {
  private queue: ModelResponse[];

  constructor(responses: ModelResponse[]) {
    this.queue = [...responses];
  }

  async complete(_req: ModelRequest): Promise<ModelResponse> {
    const next = this.queue.shift();
    if (!next) {
      // 队列耗尽的兜底:返回无工具调用的空文字,终止主循环。
      return { content: [{ type: "text", text: "" }], stopReason: "end_turn" };
    }
    return next;
  }
}

const client = new ScriptedModelClient([
  // 第 1 轮:先说一句,再请求调用 Read 工具。
  {
    content: [
      { type: "text", text: "我先读一下那个文件。" },
      {
        type: "tool_use",
        id: "tu_read_1",
        name: "Read",
        input: { file_path: "/workspace/hello.txt" },
      },
    ],
    stopReason: "tool_use",
  },
  // 第 2 轮:拿到工具结果后给出总结(无 tool_use → 循环结束)。
  {
    content: [
      {
        type: "text",
        text: "这个文件共 3 行,第一行是 \"Hello from a fake file!\"。任务完成。",
      },
    ],
    stopReason: "end_turn",
  },
]);

// ---------------------------------------------------------------------------
// 3) 组装 agent 并跑一轮。
// ---------------------------------------------------------------------------

async function main() {
  const agent = createAgent({
    client,
    model: "mock-model",
    tools: [fakeRead],
    // 把主循环里发生的事件打印出来,直观看到「调模型 → 调工具 → 再调模型」。
    onEvent: (e) => {
      switch (e.type) {
        case "assistant":
          for (const block of e.content) {
            if (block.type === "text" && block.text) {
              console.log(`[assistant] ${block.text}`);
            }
          }
          break;
        case "tool_use":
          console.log(`[tool_use ] ${e.name}(${JSON.stringify(e.input)})`);
          break;
        case "tool_result":
          console.log(
            `[tool_res ] ${e.name} -> ${e.isError ? "ERROR " : ""}${e.output.replace(/\n/g, "\\n")}`,
          );
          break;
        case "done":
          console.log(`[done     ] ${e.text}`);
          break;
      }
    },
  });

  const result = await agent.run("读 /workspace/hello.txt 并告诉我它有几行。");

  console.log("\n=== RunResult ===");
  console.log("final text :", result.text);
  console.log("steps      :", result.steps);
  console.log("messages   :", result.messages.length, "条");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

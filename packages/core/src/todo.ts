import { defineTool } from "./defineTool.ts";
import type { Tool } from "./types.ts";

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
  content: string;
  status: TodoStatus;
  activeForm: string;
}

interface TodoWriteInput {
  todos: TodoItem[];
}

const STATUS_MARK: Record<TodoStatus, string> = {
  pending: "[ ]",
  in_progress: "[~]",
  completed: "[x]",
};

function formatTodos(todos: TodoItem[]): string {
  if (todos.length === 0) return "Todo list is empty.";
  const lines = todos.map((t) => {
    const mark = STATUS_MARK[t.status] ?? "[ ]";
    const label = t.status === "in_progress" ? t.activeForm : t.content;
    return `${mark} ${label}`;
  });
  return ["Todos:", ...lines].join("\n");
}

const todoSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    todos: {
      type: "array",
      description: "The full, up-to-date todo list. Replaces the previous list.",
      items: {
        type: "object",
        properties: {
          content: {
            type: "string",
            description: "Imperative description of the task.",
          },
          status: {
            type: "string",
            enum: ["pending", "in_progress", "completed"],
          },
          activeForm: {
            type: "string",
            description: "Present-continuous label shown while in_progress.",
          },
        },
        required: ["content", "status", "activeForm"],
        additionalProperties: false,
      },
    },
  },
  required: ["todos"],
  additionalProperties: false,
};

/**
 * Build a `TodoWrite` tool. The current list is held in a closure so each
 * factory call yields an independent, stateful tool instance.
 */
export function createTodoTool(): Tool<TodoWriteInput> {
  let current: TodoItem[] = [];

  return defineTool({
    name: "TodoWrite",
    description:
      "Create and manage a structured task list for the current work. " +
      "Pass the entire updated list each time.",
    inputSchema: todoSchema,
  }).implement<TodoWriteInput>((input) => {
    current = Array.isArray(input?.todos) ? input.todos : [];
    return formatTodos(current);
  });
}

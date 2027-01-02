import { ToolError } from "./fsutil.js"
import type { Tool, ToolResult } from "./types.js"

const MARKS: Record<string, string> = { completed: "[x]", in_progress: "[>]", pending: "[ ]" }

/**
 * The model's own task list. It holds nothing: the whole list is sent each
 * time, and the result in the conversation is the list.
 */
export const todoTool: Tool = {
  name: "todo",
  description:
    "Keep a task list for work with three or more steps. Send the whole list every time, " +
    "with one item in_progress, and mark items completed as soon as they are done.",
  permissionAction: "read",
  parameters: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            content: { type: "string", description: "The task, in a few words." },
            status: { type: "string", enum: Object.keys(MARKS) },
          },
          required: ["content", "status"],
        },
      },
    },
    required: ["items"],
  },
  async run(args: any): Promise<ToolResult> {
    const items: any[] = Array.isArray(args.items) ? args.items : []
    if (items.length === 0) throw new ToolError("items must be a list with at least one task.")
    const rows = items.map((item) => {
      if (typeof item?.status !== "string" || !Object.hasOwn(MARKS, item.status) || !String(item?.content ?? "").trim()) {
        throw new ToolError("each item needs content and a status of pending, in_progress or completed.")
      }
      return `${MARKS[item.status]} ${String(item.content).replace(/\s+/g, " ").trim()}`
    })
    const done = items.filter((item) => item.status === "completed").length
    return { output: [`${done} of ${items.length} done`, ...rows].join("\n") }
  },
}

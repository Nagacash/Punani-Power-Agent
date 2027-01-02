import type { Tool } from "../tool/types.js"

/**
 * Plan mode: look, think, and say what would be done.
 *
 * It works by leaving the model only the tools that read, so nothing can be
 * changed whatever the model decides. Anything not listed here is out,
 * including shell commands and the tools of MCP servers.
 */
const PLAN_TOOLS = new Set([
  "read",
  "glob",
  "grep",
  "ast_grep",
  "fetch_url",
  "todo",
  "skill_list",
  "skill_search",
  "skill_load",
])

export function planTools(tools: Tool[]): Tool[] {
  return tools.filter((tool) => PLAN_TOOLS.has(tool.name))
}

export const PLAN_PROMPT =
  "Plan mode is on. You can read and search, and you cannot change files or run commands. " +
  "Look at what you need, then give a short numbered plan: what you would change, in which " +
  "files, and how you would check it. Do not claim to have changed anything."

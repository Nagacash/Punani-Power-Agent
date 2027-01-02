import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import type { LlmClient } from "../src/llm/client.ts"
import type { ModelInfo } from "../src/provider/types.ts"
import type { Tool, ToolContext } from "../src/tool/types.ts"

// Where saved output goes is decided when the paths load.
process.env.XDG_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "punani-data-"))
const { runAgentTurn } = await import("../src/agent/agent.ts")
const { planTools } = await import("../src/agent/plan.ts")
const { readTool } = await import("../src/tool/fs-tools.ts")
const { buildTools } = await import("../src/tool/registry.ts")
const { paths } = await import("../src/core/paths.ts")
const { registerSecret } = await import("../src/core/redact.ts")

const context: ToolContext = {
  projectRoot: fs.mkdtempSync(path.join(os.tmpdir(), "punani-out-")),
  requestPermission: async () => ({ granted: true }),
  notify: () => {},
  previewDiff: () => {},
  mutate: async () => ({ applied: true }),
}

const model: ModelInfo = {
  id: "mock",
  providerID: "mock",
  name: "Mock",
  contextWindow: 32_000,
  toolSupport: true,
  reasoning: false,
  vision: false,
  cost: { input: 0, output: 0, currency: "USD" },
  status: "active",
  origin: "catalog",
}

/** Runs one turn that makes the calls in order, and returns what the model got back for each. */
async function turn(tools: Tool[], calls: Array<(seen: string[]) => { name: string; args: object }>) {
  // A later request can fold older results away, so each is kept as first sent.
  const results = new Map<string, string>()
  let step = 0
  const client = {
    providerID: "mock",
    complete: async (request: any) => {
      for (const m of request.messages) if (m.role === "tool" && !results.has(m.toolCallId)) results.set(m.toolCallId, m.content)
      const seen = [...results.values()]
      const next = calls[step++]?.(seen)
      return {
        content: next ? "" : "done",
        toolCalls: next ? [{ id: `${step}`, name: next.name, arguments: JSON.stringify(next.args) }] : [],
        usage: { inputTokens: 1, outputTokens: 1, reasoningTokens: 0 },
        modelID: "mock",
      }
    },
  } as unknown as LlmClient
  await runAgentTurn({ client, model, tools, projectRoot: context.projectRoot, context }, [
    { role: "user", content: "go" },
  ])
  return [...results.values()]
}

const lines = Array.from({ length: 5_000 }, (_, i) => `line ${i + 1}`)
lines[2_500] = "MIDDLE token-abcdef123456"
const noisy: Tool = {
  name: "noisy",
  description: "",
  permissionAction: "read",
  parameters: { type: "object", properties: {} },
  run: async () => ({ output: lines.join("\n") }),
}
const savedFile = (text: string) => /whole output is in (.+?): read/.exec(text)![1]!

test("what is cut from a large output can be read back from a file", async () => {
  registerSecret("token-abcdef123456")
  const [cut, back] = await turn(
    [noisy, readTool],
    [
      () => ({ name: "noisy", args: {} }),
      (seen) => ({ name: "read", args: { path: savedFile(seen[0]!), offset: 2501, limit: 1 } }),
    ],
  )
  assert.ok(!cut!.includes("MIDDLE"))
  assert.match(back!, /MIDDLE/)
  assert.ok(!back!.includes("token-abcdef123456"), "secrets are not saved")
  // Windows does not keep POSIX permission bits.
  if (process.platform !== "win32") assert.equal(fs.statSync(savedFile(cut!)).mode & 0o777, 0o600)
  else assert.ok(fs.existsSync(savedFile(cut!)))
})

test("the middle of one very long line, over the read limit in size, can be read back", async () => {
  const size = 3 * 1024 * 1024
  const long: Tool = { ...noisy, run: async () => ({ output: "a".repeat(size / 2) + "NEEDLE" + "b".repeat(size / 2) }) }
  const [, back] = await turn(
    [long, readTool],
    [
      () => ({ name: "noisy", args: {} }),
      // The needle is at character 1,572,864, in the 1,573rd fold of 1,000.
      (seen) => ({ name: "read", args: { path: savedFile(seen[0]!), offset: 1573, limit: 1 } }),
    ],
  )
  assert.match(back!, /NEEDLE/)
})

test("a file that vanishes during cleanup does not stop the save", { skip: process.platform === "win32" }, async () => {
  const dir = path.join(paths.dataDir, "tool-output")
  fs.mkdirSync(dir, { recursive: true })
  // A link to nothing is listed but cannot be examined, like a file another run just removed.
  const gone = path.join(dir, "gone.txt")
  fs.symlinkSync(path.join(dir, "nothing"), gone)
  try {
    const [cut] = await turn([noisy], [() => ({ name: "noisy", args: {} })])
    assert.ok(fs.existsSync(savedFile(cut!)))
  } finally {
    fs.rmSync(gone, { force: true })
  }
})

test("reading saved output does not load the whole file", async (t) => {
  const dir = path.join(paths.dataDir, "tool-output")
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, "paged.txt")
  fs.writeFileSync(file, "one\ntwo\nthree\nfour\n")
  t.mock.method(fs, "readFileSync", () => assert.fail("the whole file was read"))
  const read = await readTool.run({ path: file, offset: 2, limit: 2 }, { ...context, allowedReadDirs: [dir] })
  assert.match(read.output, /\(4 lines\) \[truncated\]\n2\ttwo\n3\tthree$/)
})

test("saved output older than a week is removed", async () => {
  const dir = path.join(paths.dataDir, "tool-output")
  fs.mkdirSync(dir, { recursive: true })
  const old = path.join(dir, "old.txt")
  fs.writeFileSync(old, "x")
  const eightDays = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
  fs.utimesSync(old, eightDays, eightDays)
  await turn([noisy], [() => ({ name: "noisy", args: {} })])
  assert.equal(fs.existsSync(old), false)
})

test("the todo tool gives the list back with each item's state", async () => {
  const todo = buildTools().find((tool) => tool.name === "todo")!
  const [list] = await turn(
    [todo],
    [
      () => ({
        name: "todo",
        args: {
          items: [
            { content: "Read the code", status: "completed" },
            { content: "Fix it", status: "in_progress" },
            { content: "Test it", status: "pending" },
          ],
        },
      }),
    ],
  )
  assert.equal(list, "1 of 3 done\n[x] Read the code\n[>] Fix it\n[ ] Test it")
})

test("the todo tool says what is wrong with a bad list", async () => {
  const todo = buildTools().find((tool) => tool.name === "todo")!
  const [bad] = await turn([todo], [() => ({ name: "todo", args: { items: [{ content: "x", status: "soon" }] } })])
  assert.match(bad!, /pending, in_progress or completed/)
  const [listed] = await turn([todo], [() => ({ name: "todo", args: { items: [{ content: "x", status: ["completed"] }] } })])
  assert.match(listed!, /pending, in_progress or completed/)
})

test("planning can keep a todo list", () => {
  assert.ok(planTools(buildTools()).some((tool) => tool.name === "todo"))
})

import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { runAgentTurn } from "../src/agent/agent.ts"
import { editTool } from "../src/tool/edit-tools.ts"
import { diskMutate } from "../src/tool/fsutil.ts"
import type { LlmClient } from "../src/llm/client.ts"
import type { ModelInfo } from "../src/provider/types.ts"
import type { Tool, ToolContext } from "../src/tool/types.ts"

function project(content: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "punani-match-"))
  fs.writeFileSync(path.join(root, "a.ts"), content)
  const context: ToolContext = {
    projectRoot: root,
    requestPermission: async () => ({ granted: true }),
    notify: () => {},
    previewDiff: () => {},
    mutate: diskMutate,
  }
  const edit = (oldString: string, newString: string, extra: object = {}) =>
    editTool.run({ path: "a.ts", oldString, newString, ...extra }, context)
  return { context, edit, read: () => fs.readFileSync(path.join(root, "a.ts"), "utf8") }
}

test("an edit with trailing spaces or CRLF line ends still lands", async () => {
  const { edit, read } = project("one  \r\ntwo\r\nthree\r\n")
  await edit("one\ntwo", "1\n2")
  assert.equal(read(), "1\r\n2\r\nthree\r\n")
})

test("an edit with the wrong indentation lands with the file's indentation", async () => {
  const { edit, read } = project("function f() {\n\tif (x) {\n\t\ty()\n\t}\n}\n")
  const result = await edit("if (x) {\n  y()\n}", "if (x) {\n  z()\n}")
  assert.equal(read(), "function f() {\n\tif (x) {\n\t\tz()\n\t}\n}\n")
  assert.match(result.output, /whitespace/)
})

test("curly quotes and long dashes match their plain forms", async () => {
  const { edit, read } = project("say(“hi” — now)\n")
  await edit('say("hi" - now)', "say(1)")
  assert.equal(read(), "say(1)\n")
})

test("a loose match that fits two places is refused", async () => {
  const { edit, read } = project("  a()\nb\n    a()\n")
  await assert.rejects(edit("a() ", "c()"), /2 times/)
  assert.equal(read(), "  a()\nb\n    a()\n")
  await edit("a() ", "c()", { replaceAll: true })
  assert.equal(read(), "  c()\nb\n    c()\n")
})

test("text that is not there is still refused", async () => {
  const { edit } = project("one\n")
  await assert.rejects(edit("two", "three"), /not found/)
})

async function toolMessage(output: string, contextWindow: number): Promise<string> {
  const tool: Tool = {
    name: "noisy",
    description: "",
    permissionAction: "read",
    parameters: { type: "object", properties: {} },
    run: async () => ({ output }),
  }
  let asked = false
  let seen = ""
  const client = {
    providerID: "mock",
    complete: async (request: any) => {
      const first = !asked
      asked = true
      if (!first) seen = request.messages.find((m: any) => m.role === "tool").content
      return {
        content: first ? "" : "done",
        toolCalls: first ? [{ id: "1", name: "noisy", arguments: "{}" }] : [],
        usage: { inputTokens: 1, outputTokens: 1, reasoningTokens: 0 },
        modelID: "mock",
      }
    },
  } as unknown as LlmClient
  const model: ModelInfo = {
    id: "mock",
    providerID: "mock",
    name: "Mock",
    contextWindow,
    toolSupport: true,
    reasoning: false,
    vision: false,
    cost: { input: 0, output: 0, currency: "USD" },
    status: "active",
    origin: "catalog",
  }
  const { context } = project("")
  const options = { client, model, tools: [tool], projectRoot: context.projectRoot, context }
  await runAgentTurn(options, [{ role: "user", content: "go" }])
  return seen
}

test("a large tool result is cut to fit the model, keeping its start and end", async () => {
  const output = "START\n" + "x".repeat(300_000) + "\n[exit code 1]"
  const small = await toolMessage(output, 32_000)
  assert.ok(small.length < 33_000, `${small.length}`)
  assert.ok(small.startsWith("START"))
  assert.ok(small.endsWith("[exit code 1]"))
  assert.match(small, /characters left out/)
  assert.ok((await toolMessage(output, 200_000)).length > small.length)
})

test("a short tool result is left alone", async () => {
  assert.equal(await toolMessage("fine", 32_000), "fine")
})

test("a loose match that deletes a block leaves no empty line behind", async () => {
  const { edit, read } = project("a\n  b\nc\n")
  await edit("b \n", "")
  assert.equal(read(), "a\nc\n")
})

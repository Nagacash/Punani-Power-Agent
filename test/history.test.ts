import assert from "node:assert/strict"
import { test } from "node:test"
import { runAgentTurn, type AgentOptions } from "../src/agent/agent.ts"
import { compactConversation, shouldCompact } from "../src/agent/compact.ts"
import type { ChatClient, ChatMessage, ToolCall } from "../src/llm/client.ts"
import type { ModelInfo } from "../src/provider/types.ts"
import type { Tool, ToolResult } from "../src/tool/types.ts"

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

/** The rule every provider enforces: each tool call has one result, right after it. */
function assertPaired(messages: ChatMessage[]): void {
  const open = new Set<string>()
  for (const message of messages) {
    if (message.role === "tool") {
      assert.ok(open.delete(message.toolCallId!), `orphan tool result ${message.toolCallId}`)
      continue
    }
    assert.deepEqual([...open], [], "tool calls without a result")
    for (const call of message.toolCalls ?? []) open.add(call.id)
  }
  assert.deepEqual([...open], [], "tool calls without a result")
}

function reply(content: string, toolCalls: ToolCall[] = []) {
  return { content, toolCalls, usage: { inputTokens: 1, outputTokens: 1, reasoningTokens: 0 }, modelID: "mock" }
}

/** A client that answers from a list, and records what it was sent. */
function scripted(replies: ReturnType<typeof reply>[]) {
  const sent: ChatMessage[][] = []
  const client: ChatClient = {
    providerID: "mock",
    complete: async (request) => {
      sent.push([...request.messages])
      if (String(request.messages[0]?.content).startsWith("You write handover notes")) return reply("notes")
      return replies.shift() ?? reply("done")
    },
  }
  return { client, sent }
}

function tool(name: string, result: ToolResult): Tool {
  return { name, description: name, permissionAction: "read", parameters: { type: "object", properties: {} }, run: async () => result }
}

function options(client: ChatClient, tools: Tool[]): AgentOptions {
  return { client, model, tools, projectRoot: ".", context: {} as AgentOptions["context"] }
}

const call = (id: string, name: string): ToolCall => ({ id, name, arguments: "{}" })
const ask: ChatMessage[] = [{ role: "user", content: "go" }]

test("a repeated declined call leaves a history that can be sent again", async () => {
  const { client } = scripted([reply("", [call("1", "a")]), reply("", [call("2", "a"), call("3", "b")])])
  const tools = [
    tool("a", { output: "The user declined to run it.", isError: true }),
    tool("b", { output: "ok" }),
  ]
  const result = await runAgentTurn(options(client, tools), ask)
  assert.equal(result.stoppedReason, "declined")
  assertPaired(result.messages)
  assertPaired(result.added)
})

test("a stopped turn answers the calls that never ran", async () => {
  const { client } = scripted([reply("", [call("1", "a"), call("2", "b")])])
  const tools = [tool("a", { output: "stopped", stop: true }), tool("b", { output: "ok" })]
  const result = await runAgentTurn(options(client, tools), ask)
  assert.equal(result.stoppedReason, "aborted")
  assertPaired(result.messages)
  assertPaired(result.added)
})

test("a history saved broken is repaired before it is sent", async () => {
  const broken: ChatMessage[] = [
    { role: "user", content: "go" },
    { role: "assistant", content: "", toolCalls: [call("1", "a")] },
    { role: "user", content: "next" },
    { role: "tool", content: "stray", toolCallId: "9", name: "a" },
    { role: "user", content: "again" },
  ]
  const { client, sent } = scripted([])
  const result = await runAgentTurn(options(client, []), broken)
  assertPaired(sent[0]!)
  assertPaired(result.messages)
  // The repair is not part of what this turn added.
  assert.equal(result.added.length, 1)
})

const summariser: ChatClient = { providerID: "mock", complete: async () => reply("notes") }

test("compaction keeps the system prompt first", async () => {
  const messages: ChatMessage[] = [
    { role: "system", content: "SYSTEM" },
    ...Array.from({ length: 12 }, (_, i): ChatMessage => ({ role: "user", content: `m${i}` })),
  ]
  const result = await compactConversation(summariser, model, messages)
  assert.deepEqual(result.messages[0], messages[0])
  assert.match(result.messages[1]!.content as string, /Handover/)
  assert.equal(result.folded, 4)
})

test("compaction never separates a tool result from its call", async () => {
  const messages: ChatMessage[] = [
    { role: "user", content: "u" },
    { role: "assistant", content: "", toolCalls: [call("1", "a"), call("2", "a")] },
    { role: "tool", content: "r", toolCallId: "1" },
    { role: "tool", content: "r", toolCallId: "2" },
    ...Array.from({ length: 7 }, (): ChatMessage => ({ role: "user", content: "x" })),
  ]
  const result = await compactConversation(summariser, model, messages)
  assert.ok(result.folded > 0)
  assertPaired(result.messages)
})

test("big recent messages are folded far enough that the next step does not fold again", async () => {
  const messages: ChatMessage[] = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: "x".repeat(8_000),
  }))
  assert.equal(shouldCompact(messages, model), true)
  const result = await compactConversation(summariser, model, messages, { keepTokens: 4_000 })
  assert.equal(shouldCompact(result.messages, model), false)
})

test("a summary alone is not summarised again", async () => {
  const first = await compactConversation(
    summariser,
    model,
    Array.from({ length: 4 }, (): ChatMessage => ({ role: "user", content: "x".repeat(40_000) })),
    { keepTokens: 4_000 },
  )
  const second = await compactConversation(summariser, model, first.messages, { keepTokens: 4_000 })
  assert.equal(second.folded, 0)
})

test("a turn that compacts still sends the system prompt", async () => {
  const history: ChatMessage[] = [
    { role: "system", content: "SYSTEM" },
    ...Array.from({ length: 12 }, (): ChatMessage => ({ role: "user", content: "x".repeat(8_000) })),
  ]
  const { client, sent } = scripted([reply("", [call("1", "a")])])
  const result = await runAgentTurn(options(client, [tool("a", { output: "ok" })]), history)
  const turns = sent.filter((request) => !String(request[0]!.content).startsWith("You write"))
  for (const request of turns) {
    assert.equal(request[0]!.content, "SYSTEM")
    assertPaired(request)
  }
  assert.equal(sent.length - turns.length, 1, "one summary call, not one per step")
  assert.equal(result.stoppedReason, "finished")
})

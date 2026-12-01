import assert from "node:assert/strict"
import http from "node:http"
import { after, before, test } from "node:test"
import { runAgentTurn } from "../src/agent/agent.ts"
import { compactConversation } from "../src/agent/compact.ts"
import { AnthropicClient, thinkingStyle, toAnthropicMessages } from "../src/llm/anthropic.ts"
import { LlmClient, type ChatClient, type ChatMessage } from "../src/llm/client.ts"
import { parsePricing } from "../src/provider/catalog.ts"
import { keepFree } from "../src/provider/registry.ts"
import { formatCost, isFree, type ModelInfo } from "../src/provider/types.ts"

/** A provider that answers from a queue and keeps what it was sent. */
type Reply = { status: number; body: string; headers?: Record<string, string> }
const queue: Reply[] = []
const bodies: any[] = []
let url = ""
const server = http.createServer((request, response) => {
  let text = ""
  request.on("data", (chunk) => (text += chunk))
  request.on("end", () => {
    bodies.push(JSON.parse(text))
    const reply = queue.shift() ?? { status: 500, body: "nothing queued" }
    response.writeHead(reply.status, { "content-type": reply.status === 200 ? "text/event-stream" : "application/json", ...reply.headers })
    response.end(reply.body)
  })
})
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
after(() => void server.close())

const sse = (...events: object[]): Reply => ({ status: 200, body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") })
const ok = sse({ choices: [{ delta: { content: "fine" } }] })
const fail = (status: number, message: string, headers: Record<string, string> = { "retry-after": "0" }): Reply => ({
  status,
  body: JSON.stringify({ error: { message } }),
  headers,
})
const openai = () => new LlmClient({ baseURL: url, apiKey: "k", providerID: "x" })
const claude = () => new AnthropicClient({ baseURL: url, apiKey: "k", providerID: "anthropic" })
const ask = (client: ChatClient, model = "m", extra: object = {}) =>
  client.complete({ model, messages: [{ role: "user", content: "hi" }], onToken: () => {}, ...extra })

test("a refused streaming request shows what the provider said", async () => {
  for (const client of [openai(), claude()]) {
    bodies.length = 0
    queue.push(fail(400, "messages.1: thinking block is missing"))
    await assert.rejects(ask(client), (error: any) => /thinking block is missing/.test(`${error.message} ${error.detail}`))
    assert.equal(bodies.length, 1, "a bad request is not retried")
  }
})

test("rate limits and server errors are retried on the same model", async () => {
  for (const status of [429, 500, 503, 529]) {
    bodies.length = 0
    queue.push(fail(status, "busy"), ok)
    assert.equal((await ask(openai())).content, "fine", String(status))
    assert.equal(bodies.length, 2)
  }
  bodies.length = 0
  queue.push(fail(429, "busy"), fail(429, "busy"), fail(429, "still busy"))
  await assert.rejects(ask(openai()), /./)
  assert.equal(bodies.length, 3, "two retries, then give up")
})

test("a long wait is not sat through", async () => {
  bodies.length = 0
  queue.push(fail(429, "come back tomorrow", { "retry-after": "3600" }))
  await assert.rejects(ask(openai()), /./)
  assert.equal(bodies.length, 1)
})

test("each Claude model is asked to think the way it accepts", () => {
  for (const id of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-sonnet-4-6", "claude-opus-4-7", "claude-fable-5-2", "claude-haiku-5-5", "anthropic/claude-opus-4-6"]) {
    assert.equal(thinkingStyle(id), "adaptive", id)
  }
  for (const id of ["claude-haiku-4-5", "claude-sonnet-4-5-20250929", "claude-3-7-sonnet-latest", "claude-opus-4-1", "claude-sonnet-4-20250514", "claude-test"]) {
    assert.equal(thinkingStyle(id), "budget", id)
  }
})

test("the request carries adaptive thinking and effort, or a budget", async () => {
  bodies.length = 0
  queue.push(sse(), sse(), sse())
  await ask(claude(), "claude-opus-5-5", { reasoningEffort: "low" })
  await ask(claude(), "claude-haiku-4-5", { reasoningEffort: "low" })
  await ask(claude(), "claude-opus-5-5")
  assert.deepEqual(bodies[0].thinking, { type: "adaptive", display: "summarized" })
  assert.deepEqual(bodies[0].output_config, { effort: "low" })
  assert.deepEqual(bodies[1].thinking, { type: "enabled", budget_tokens: 1024 })
  assert.equal(bodies[1].output_config, undefined)
  assert.equal(bodies[2].thinking, undefined)
})

const thinkingStream = sse(
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "SIG" } },
  { type: "content_block_start", index: 1, content_block: { type: "redacted_thinking", data: "HIDDEN" } },
  { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "reading" } },
  { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "t1", name: "read", input: {} } },
  { type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: '{"path":"a"}' } },
)
const expected = [
  // Empty thinking with a signature still has to go back.
  { type: "thinking", thinking: "", signature: "SIG" },
  { type: "redacted_thinking", data: "HIDDEN" },
  { type: "text", text: "reading" },
  { type: "tool_use", id: "t1", name: "read", input: { path: "a" } },
]

test("thinking blocks go back unchanged, in order, with the tool result", async () => {
  bodies.length = 0
  queue.push(thinkingStream, sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "done" } }))
  const model = { id: "claude-opus-5-5", providerID: "anthropic", contextWindow: 1_000_000, cost: { input: 0, output: 0, currency: "USD" } } as ModelInfo
  const result = await runAgentTurn(
    {
      client: claude(),
      model,
      tools: [{ name: "read", description: "r", permissionAction: "read", parameters: { type: "object" }, run: async () => ({ output: "contents" }) }],
      projectRoot: ".",
      context: {} as any,
      onEvent: () => {},
    },
    [{ role: "user", content: "go" }],
  )
  assert.equal(result.stoppedReason, "finished")
  assert.deepEqual(bodies[1].messages[1], { role: "assistant", content: expected })
  assert.equal(bodies[1].messages[2].content[0].tool_use_id, "t1")

  // A later turn does not carry blocks from an earlier one.
  queue.push(sse())
  await runAgentTurn({ client: claude(), model, tools: [], projectRoot: ".", context: {} as any, onEvent: () => {} }, [...result.messages, { role: "user", content: "more" }])
  assert.ok(!JSON.stringify(bodies.at(-1)).includes("SIG"))
})

test("a folded conversation drops thinking that no longer matches it", async () => {
  const messages: ChatMessage[] = [
    ...Array.from({ length: 10 }, (): ChatMessage => ({ role: "user", content: "u" })),
    { role: "assistant", content: "a", providerBlocks: [{ type: "thinking", thinking: "", signature: "SIG" }] },
  ]
  const client: ChatClient = { providerID: "x", complete: async () => ({ content: "notes", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1, reasoningTokens: 0 }, modelID: "m" }) }
  const folded = await compactConversation(client, { id: "m" } as ModelInfo, messages)
  assert.ok(folded.folded > 0)
  assert.ok(!JSON.stringify(folded.messages).includes("SIG"))
  assert.equal(toAnthropicMessages(folded.messages).messages.at(-1)!.content[0]!.type, "text")
})

test("a price nobody stated is unknown, not free", () => {
  assert.equal(isFree({ cost: parsePricing({}) }), false)
  assert.equal(isFree({ cost: parsePricing({ pricing: {} }) }), false)
  assert.equal(isFree({ cost: parsePricing({ pricing: { prompt: "0", completion: "0" } }) }), true)
  assert.equal(formatCost(parsePricing({})), "price unknown")
})

test("a free model never hands its turn to one that may cost money", () => {
  const model = (id: string, cost: ModelInfo["cost"]) => ({ id, cost }) as ModelInfo
  const free = model("a:free", { input: 0, output: 0, currency: "USD" })
  const paid = model("paid", { input: 1, output: 2, currency: "USD" })
  const unknown = model("who", { input: 0, output: 0, currency: "USD", unknown: true })
  assert.deepEqual(keepFree(free, [paid, unknown, free]).map((m) => m.id), ["a:free"])
  assert.equal(keepFree(paid, [paid, unknown, free]).length, 3)
  assert.equal(keepFree(unknown, [paid, unknown, free]).length, 1, "unknown is treated as possibly free")
})

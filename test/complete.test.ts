import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
import { runComplete } from "../src/cli/complete.js"

const run = async (input: string, vision = true) => {
  let err = ""
  const model = { id: "m", providerID: "p", vision }
  const registry = {
    defaultModel: async () => model,
    findModel: async () => undefined,
    providers: () => [],
  }
  const code = await runComplete({
    input,
    config: {} as never,
    registry: registry as never,
    err: (text) => void (err += text),
  })
  return { code, err }
}

test("complete refuses bad input", async () => {
  for (const [input, message] of [
    ["not json", /JSON object/],
    ["{}", /prompt/],
    ['{"prompt":"x","images":["https://example.com/a.png"]}', /data URLs/],
  ] as const) {
    const { code, err } = await run(input)
    assert.equal(code, 1)
    assert.match(err, message)
  }
})

test("complete never drops a picture a model cannot read", async () => {
  const { code, err } = await run('{"prompt":"x","images":["data:image/jpeg;base64,AA=="]}', false)
  assert.equal(code, 1)
  assert.match(err, /cannot read images/)
})

test("complete sends the picture with no tools and streams the reply", async () => {
  let sent: any
  const server = createServer((request, response) => {
    let body = ""
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      sent = JSON.parse(body)
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.end('data: {"choices":[{"delta":{"content":"done"}}]}\n\ndata: [DONE]\n\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  let out = ""
  try {
    const code = await runComplete({
      input: '{"system":"s","prompt":"x","images":["data:image/jpeg;base64,AA=="]}',
      config: { headers: () => ({}) } as never,
      registry: {
        defaultModel: async () => ({ id: "m", providerID: "p", vision: true }),
        providers: () => [{ id: "p", kind: "openai-compatible", baseURL, anonymous: true }],
        keyFor: () => ({}),
      } as never,
      out: (text) => void (out += text),
    })
    assert.equal(code, 0)
    assert.equal(out, "done")
    assert.equal(sent.tools, undefined)
    assert.equal(sent.messages[1].content[1].image_url.url, "data:image/jpeg;base64,AA==")
  } finally {
    server.close()
  }
})

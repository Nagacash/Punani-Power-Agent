import assert from "node:assert/strict"
import http from "node:http"
import { test } from "node:test"
import zlib from "node:zlib"
import { fetchUrlTool } from "../src/tool/fetch-url.ts"
import { fetchPublic, isLocalAddress } from "../src/tool/public-fetch.ts"
import type { ToolContext } from "../src/tool/types.ts"

const context = {
  projectRoot: ".",
  requestPermission: async () => ({ granted: true }),
} as unknown as ToolContext

/** A server on loopback. It counts what reaches it. */
async function serve(handler: http.RequestListener) {
  let hits = 0
  const server = http.createServer((request, response) => {
    hits++
    handler(request, response)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as { port: number }
  return { port, hits: () => hits, close: () => server.close() }
}

test("addresses on this machine and its networks are local", () => {
  for (const address of [
    "127.0.0.1", "127.8.8.8", "0.0.0.0", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fd00::1", "fc00::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:192.168.0.1", "::127.0.0.1", "2002:7f00:1::",
  ]) {
    assert.equal(isLocalAddress(address), true, address)
  }
  for (const address of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
    assert.equal(isLocalAddress(address), false, address)
  }
})

test("fetch_url refuses a local server, however it is written", async () => {
  const server = await serve((_request, response) => response.end("LOCAL-SECRET"))
  try {
    for (const host of ["127.0.0.1", "127.1", "2130706433", "0x7f000001", "0.0.0.0", "localhost", "[::1]", "[::ffff:127.0.0.1]"]) {
      await assert.rejects(
        Promise.resolve(fetchUrlTool.run({ url: `http://${host}:${server.port}/secret` }, context)),
        /local or private network/,
        host,
      )
    }
    assert.equal(server.hits(), 0, "nothing may reach the server")
  } finally {
    server.close()
  }
})

// The next tests need a server they may reach, so loopback IPv4 stands in for
// a public address and IPv6 loopback stays local.
const onlyV6IsLocal = (address: string): boolean => address === "::1"
const never = new AbortController().signal

test("a redirect to a local address is refused", async () => {
  const server = await serve((_request, response) => {
    response.writeHead(302, { location: "http://[::1]:1/secret" }).end()
  })
  try {
    await assert.rejects(
      fetchPublic(new URL(`http://127.0.0.1:${server.port}/`), never, 100, onlyV6IsLocal),
      /local or private network/,
    )
    assert.equal(server.hits(), 1)
  } finally {
    server.close()
  }
})

test("redirects are followed, compressed bodies read, and long bodies cut", async () => {
  const server = await serve((request, response) => {
    if (request.url === "/") return void response.writeHead(301, { location: "/page" }).end()
    response.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" })
    response.end(zlib.gzipSync("x".repeat(500)))
  })
  try {
    const result = await fetchPublic(new URL(`http://127.0.0.1:${server.port}/`), never, 100, onlyV6IsLocal)
    assert.equal(result.status, 200)
    assert.equal(result.type, "text/plain")
    assert.equal(result.body.toString(), "x".repeat(100))
    assert.equal(result.truncated, true)
  } finally {
    server.close()
  }
})

test("a redirect loop ends, and so does a redirect to another protocol", async () => {
  const server = await serve((request, response) => {
    response.writeHead(302, { location: request.url === "/file" ? "file:///etc/passwd" : "/" }).end()
  })
  try {
    const base = `http://127.0.0.1:${server.port}`
    await assert.rejects(fetchPublic(new URL(base), never, 100, onlyV6IsLocal), /too many redirects/)
    await assert.rejects(fetchPublic(new URL(`${base}/file`), never, 100, onlyV6IsLocal), /only http and https/)
  } finally {
    server.close()
  }
})

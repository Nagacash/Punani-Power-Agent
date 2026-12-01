import dns from "node:dns"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import { pipeline, type Readable } from "node:stream"
import zlib from "node:zlib"

/**
 * An HTTP GET that only reaches public addresses.
 *
 * The model chooses the URL, and a page it read can choose it for the model.
 * A request from here can reach what the internet cannot: servers on this
 * machine, the router, a cloud metadata service. So the address is checked on
 * every hop, at the moment of connecting. A check made before that could be
 * answered with one address while the connection is given another.
 */

const MAX_REDIRECTS = 5

const local = new net.BlockList()
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  // A rule for IPv4 also matches the same address written as ::ffff:a.b.c.d.
  local.addSubnet(address, prefix, "ipv4")
}
for (const [address, prefix] of [
  // Loopback, unspecified, and the old IPv4-compatible form.
  ["::", 96],
  ["64:ff9b:1::", 48],
  // 6to4 carries an IPv4 address that may be a private one.
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  local.addSubnet(address, prefix, "ipv6")
}

/** True for this machine, its networks, and other addresses that are not public. */
export function isLocalAddress(address: string): boolean {
  const bare = address.split("%")[0]!
  if (local.check(bare, net.isIPv6(bare) ? "ipv6" : "ipv4")) return true
  // A public address of this machine still leads back to this machine.
  return Object.values(os.networkInterfaces()).some((entries) =>
    entries?.some((entry) => entry.address === bare),
  )
}

export interface PublicResponse {
  status: number
  statusText: string
  type: string
  body: Buffer
  truncated: boolean
}

type Blocked = (address: string) => boolean

export async function fetchPublic(
  url: URL,
  signal: AbortSignal,
  maxBytes: number,
  blocked: Blocked = isLocalAddress,
): Promise<PublicResponse> {
  let target = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await get(target, signal, blocked)
    const status = response.statusCode ?? 0
    const location = response.headers.location
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      response.destroy()
      target = new URL(location, target)
      continue
    }
    const { body, truncated } = await read(response, maxBytes)
    return {
      status,
      statusText: response.statusMessage ?? "",
      type: response.headers["content-type"] ?? "unknown",
      body,
      truncated,
    }
  }
  throw new Error("too many redirects")
}

function refusal(host: string): Error {
  return new Error(`${host} is on a local or private network, which fetch_url does not reach`)
}

function get(url: URL, signal: AbortSignal, blocked: Blocked): Promise<http.IncomingMessage> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("only http and https URLs are allowed")
  }
  // An address written in the URL is connected to without a lookup.
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (net.isIP(host) && blocked(host)) throw refusal(host)

  // The connection uses exactly what this returns.
  const lookup: net.LookupFunction = (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, "")
      if (addresses.some((entry) => blocked(entry.address))) return callback(refusal(hostname), "")
      if (options.all) return callback(null, addresses)
      callback(null, addresses[0]!.address, addresses[0]!.family)
    })
  }

  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).get(
      url,
      {
        signal,
        lookup,
        // A pooled connection would be reused without a lookup.
        agent: false,
        headers: {
          "user-agent": "PunaniPowerd/1.0 (+https://punani.agency)",
          accept: "*/*",
          "accept-encoding": "gzip, deflate, br",
        },
      },
      resolve,
    )
    request.on("error", reject)
  })
}

/** Read the body, decompressed, and stop once there is enough. */
async function read(response: http.IncomingMessage, maxBytes: number) {
  const encoding = response.headers["content-encoding"]
  const decoder =
    encoding === "gzip" || encoding === "deflate"
      ? zlib.createUnzip()
      : encoding === "br"
        ? zlib.createBrotliDecompress()
        : undefined
  // pipeline passes a failure of either stream on to the reader.
  const stream: Readable = decoder ? pipeline(response, decoder, () => {}) : response

  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer)
    size += (chunk as Buffer).length
    if (size > maxBytes) break
  }
  response.destroy()
  return { body: Buffer.concat(chunks).subarray(0, maxBytes), truncated: size > maxBytes }
}

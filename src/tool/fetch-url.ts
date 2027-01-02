import { ToolError } from "./fsutil.js"
import { fetchPublic } from "./public-fetch.js"
import { type Tool, type ToolContext, type ToolResult } from "./types.js"

const MAX_BYTES = 512 * 1024
const TIMEOUT_MS = 30_000

/** True when the site answered with a check for robots instead of the page. */
export function isBotCheck(status: number, body: string): boolean {
  // Google's answer to a client without JavaScript, and Cloudflare's waiting page.
  return status === 403 || status === 429 || /content=["']0;\s*url=\/httpservice\/retry\/enablejs|<title>Just a moment\.\.\.<\/title>/.test(body)
}

export const BOT_CHECK =
  "The site answered with a bot check, so this is not the page. A real browser can read it: " +
  "load the browser-use skill with skill_load and follow it. To read the open page's text, run " +
  'print(js("document.body.innerText")[:5000]) as it is: do not wrap it in a function, and do not name a variable js. Do not try to solve a CAPTCHA. ' +
  "If there is no such skill or it fails, say the page could not be read."

/** Fetch a public HTTP(S) URL and return text for the model (landing pages, docs). */
export const fetchUrlTool: Tool = {
  name: "fetch_url",
  description:
    "Fetch a public http or https URL and return the response body as text. " +
    "Use this to read a landing page, docs or API docs when the content is not in the project. " +
    "It does not reach this machine or private networks. " +
    "For a search results page, or a site that blocks this tool, load the browser-use skill instead.",
  permissionAction: "fetch",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "Full http or https URL to fetch." },
    },
    required: ["url"],
  },
  async run(args: any, context: ToolContext): Promise<ToolResult> {
    const raw = String(args.url ?? "").trim()
    if (!raw) throw new ToolError("url must not be empty")
    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch {
      throw new ToolError(`"${raw}" is not a valid URL`)
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new ToolError("only http and https URLs are allowed")
    }

    const outcome = await context.requestPermission({
      action: "fetch",
      resource: parsed.toString(),
      summary: `Fetch: ${parsed.hostname}${parsed.pathname}`,
      detail: "Reads a public page from the network. The response is shown to the model only.",
    })
    if (!outcome.granted) {
      return { output: "fetch was declined", isError: true }
    }

    if (context.signal?.aborted) {
      return { output: "the turn was stopped before the fetch ran", isError: true, stop: true }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    const onAbort = () => controller.abort()
    context.signal?.addEventListener("abort", onAbort, { once: true })

    try {
      const response = await fetchPublic(parsed, controller.signal, MAX_BYTES)
      const body = response.body.toString("utf8")
      const blocked = isBotCheck(response.status, body)
      const lines = [
        blocked ? BOT_CHECK : "",
        `HTTP ${response.status} ${response.statusText}`,
        `content-type: ${response.type}`,
        response.truncated ? `(body truncated to ${MAX_BYTES} bytes)` : "",
        "",
        body,
      ].filter(Boolean)
      return {
        output: lines.join("\n"),
        isError: blocked || response.status < 200 || response.status >= 300,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new ToolError(`could not fetch ${parsed.hostname}: ${message}`)
    } finally {
      clearTimeout(timer)
      context.signal?.removeEventListener("abort", onAbort)
    }
  },
}

/**
 * Send a request again when the provider is only busy.
 *
 * A rate limit or a server error usually clears in seconds, and the same model
 * is what the user chose. Moving to another one comes after this.
 */

const RETRYABLE = new Set([429, 500, 502, 503, 504, 529])
const RETRIES = 2
/** A wait longer than this is better spent on another model. */
const MAX_WAIT_MS = 20_000

export async function fetchWithRetry(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, init)
    if (attempt >= RETRIES || !RETRYABLE.has(response.status)) return response
    const header = response.headers.get("retry-after")
    // A number of seconds, or a date.
    const asked = header === null ? NaN : /^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
    const wait = Number.isFinite(asked) ? Math.max(0, asked) : 1_000 * 2 ** attempt
    if (wait > MAX_WAIT_MS) return response
    await response.body?.cancel()
    await pause(wait, signal)
  }
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"))
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error("aborted"))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

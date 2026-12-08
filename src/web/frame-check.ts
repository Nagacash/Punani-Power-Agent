/**
 * Does a site forbid being shown in the preview pane?
 *
 * Only the response headers are read, nothing is sent along, and the answer
 * is yes or no. A site that cannot be reached counts as no: the frame shows
 * that for itself.
 */
export async function refusesFraming(address: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(address)) return false
  try {
    const response = await fetch(address, { signal: AbortSignal.timeout(5_000) })
    await response.body?.cancel()
    return headersRefuseFraming(response.headers)
  } catch {
    return false
  }
}

export function headersRefuseFraming(headers: Headers): boolean {
  const ancestors = /(?:^|[;,])\s*frame-ancestors\s+([^;,]*)/i.exec(headers.get("content-security-policy") ?? "")
  // Where a policy names who may frame, browsers follow it over the older header.
  if (ancestors) return !ancestors[1]!.split(/\s+/).some((source) => ["*", "http:", "https:"].includes(source) || /localhost|127\.0\.0\.1/.test(source))
  // The pane is never the same origin as the site, so SAMEORIGIN refuses too.
  return /deny|sameorigin/i.test(headers.get("x-frame-options") ?? "")
}

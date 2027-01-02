import assert from "node:assert/strict"
import { test } from "node:test"
import { isBotCheck } from "../src/tool/fetch-url.ts"

test("a bot check is told apart from a page", () => {
  const google = '<noscript><meta content="0;url=/httpservice/retry/enablejs?sei=abc" http-equiv="refresh">'
  assert.ok(isBotCheck(200, google))
  assert.ok(isBotCheck(503, "<html><head><title>Just a moment...</title>"))
  assert.ok(isBotCheck(403, "Forbidden"))
  assert.ok(isBotCheck(429, "Too Many Requests"))
  assert.ok(!isBotCheck(200, "<title>Docs</title><p>Just a moment, then run it.</p>"))
  assert.ok(!isBotCheck(404, "Not found"))
})

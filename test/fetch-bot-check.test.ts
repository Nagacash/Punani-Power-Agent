import assert from "node:assert/strict"
import { test } from "node:test"
import { BOT_CHECK, isBotCheck } from "../src/tool/fetch-url.ts"

test("a bot check is told apart from a page", () => {
  const google = '<noscript><meta content="0;url=/httpservice/retry/enablejs?sei=abc" http-equiv="refresh">'
  assert.ok(isBotCheck(200, google))
  assert.ok(isBotCheck(503, "<html><head><title>Just a moment...</title>"))
  assert.ok(isBotCheck(403, "Forbidden"))
  assert.ok(isBotCheck(429, "Too Many Requests"))
  assert.ok(!isBotCheck(200, "<title>Docs</title><p>Just a moment, then run it.</p>"))
  assert.ok(!isBotCheck(200, "<p>Google sends you to <code>/httpservice/retry/enablejs</code> without JavaScript.</p>"))
  assert.ok(!isBotCheck(404, "Not found"))
})

test("the hint shows how to read the page without hiding the js helper", () => {
  assert.match(BOT_CHECK, /print\(js\("document\.body\.innerText"\)\[:5000\]\)/)
  assert.match(BOT_CHECK, /do not name a variable js/i)
})

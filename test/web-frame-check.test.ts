import { test } from "node:test"
import assert from "node:assert/strict"
import { headersRefuseFraming, refusesFraming } from "../src/web/frame-check.js"

const refused = (headers: Record<string, string>) => headersRefuseFraming(new Headers(headers))

test("headers that forbid framing are recognised", () => {
  assert.equal(refused({ "x-frame-options": "DENY" }), true)
  assert.equal(refused({ "x-frame-options": "SameOrigin" }), true)
  assert.equal(refused({ "content-security-policy": "default-src 'self'; frame-ancestors 'none'" }), true)
  assert.equal(refused({}), false)
  assert.equal(refused({ "content-security-policy": "frame-ancestors *", "x-frame-options": "DENY" }), false)
  assert.equal(refused({ "content-security-policy": "frame-src 'self'" }), false)
})

test("only web addresses are looked at", async () => {
  assert.equal(await refusesFraming("file:///etc/passwd"), false)
  assert.equal(await refusesFraming("/preview/"), false)
})

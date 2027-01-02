import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { ConfigStore } from "../src/config/store.ts"
import { WebServer } from "../src/web/server.ts"

/** A stand-in browser-use: runs the script against a 1000 x 30000 page that Chrome zooms to 90%. */
const PYTHON = execFileSync("which", ["python3"], { encoding: "utf8" }).trim()
const FAKE = `#!${PYTHON}
import base64, json, os, sys
def page_info():
    # The title reports which browser-use daemon was asked: Punani's own, with its own tab.
    return {"w": 1000, "h": 500, "ph": 30000, "url": "https://example.com/", "title": os.environ.get("BU_NAME")}
drawn = []
def js(expression):
    if "contentVisibility" in expression:
        drawn.append(True)
    return 1.8  # a 2x screen at 90% zoom
def cdp(method, **args):
    if method == "Page.getLayoutMetrics":
        return {"cssVisualViewport": {"zoom": 0.9}}
    # The "picture" is what was asked for, so the test can read it back.
    asked = {"clip": args["clip"], "beyond": args["captureBeyondViewport"], "drawn": bool(drawn)}
    return {"data": base64.b64encode(json.dumps(asked).encode()).decode()}
exec(sys.stdin.read())
`

test("the browser view returns the agent's tab, only to a signed-in caller", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "punani-view-"))
  fs.writeFileSync(path.join(home, "browser-use"), FAKE, { mode: 0o755 })
  const before = process.env.PATH
  delete process.env.BU_NAME
  const server: any = new WebServer(new ConfigStore(path.join(home, "config.json")), {
    projectRoot: home,
    port: 0,
    host: "127.0.0.1",
  })
  await server.start()
  const url = `http://127.0.0.1:${server.port}/api/browser-view`
  const get = async () => (await fetch(url, { headers: { "x-punani-token": server.token } })).json()
  try {
    process.env.PATH = home
    const { image, ...page } = (await get()) as any
    assert.deepEqual(page, { url: "https://example.com/", title: "punani" })
    const asked = JSON.parse(Buffer.from(image.replace("data:image/jpeg;base64,", ""), "base64").toString())
    assert.equal(asked.beyond, true)
    // Sites can leave off-screen sections undrawn; they are drawn before the picture.
    assert.equal(asked.drawn, true)
    // Chrome takes the clip in screen units: at 90% zoom the page covers 900 units across.
    // Anything wider comes out as an empty strip beside the page.
    assert.equal(asked.clip.width, 900)
    // A long page is shown to as far down as Chrome can put in one picture (16384 pixels).
    const scale = 2 * asked.clip.scale
    assert.equal(asked.clip.height, 11700)
    assert.ok(asked.clip.height * scale <= 16384)
    // The picture is 1200 pixels wide: 900 units at 2 screen pixels each, scaled.
    assert.equal(Math.round(asked.clip.width * 2 * asked.clip.scale), 1200)
    assert.equal((await fetch(url)).status, 401)

    fs.rmSync(path.join(home, "browser-use"))
    assert.match((await get() as any).error, /not installed/)
  } finally {
    process.env.PATH = before
    await server.stop()
  }
})

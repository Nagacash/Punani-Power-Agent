import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { ConfigStore } from "../src/config/store.ts"
import { WebServer } from "../src/web/server.ts"

/** A stand-in browser-use: writes the picture it was asked for and names a page. */
const FAKE = `#!${process.execPath}
const script = require("fs").readFileSync(0, "utf8")
// Only a script that asks for the page beyond the window gets a picture.
if (!script.includes("captureBeyondViewport=")) process.exit(1)
const file = JSON.parse(script.match(/open\\((".*?")/)[1])
require("fs").writeFileSync(file, "picture")
// The title reports which browser-use daemon was asked: Punani's own, with its own tab.
process.stdout.write('PUNANI {"url": "https://example.com/", "title": "' + process.env.BU_NAME + '"}\\n')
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
    assert.deepEqual(await get(), {
      image: "data:image/jpeg;base64," + Buffer.from("picture").toString("base64"),
      url: "https://example.com/",
      title: "punani",
    })
    assert.equal((await fetch(url)).status, 401)

    fs.rmSync(path.join(home, "browser-use"))
    assert.match((await get() as any).error, /not installed/)
  } finally {
    process.env.PATH = before
    await server.stop()
  }
})

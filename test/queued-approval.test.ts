import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { ConfigStore } from "../src/config/store.ts"
import { WebServer } from "../src/web/server.ts"

test("a queued message says when an approval is what it waits for", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "punani-queued-"))
  const server: any = new WebServer(new ConfigStore(path.join(home, "config.json")), {
    projectRoot: home,
    port: 0,
    host: "127.0.0.1",
  })
  const notices: string[] = []
  server.hub.send = (event: any) => event.type === "notice" && notices.push(event.text)
  server.busy = true

  await server.startTurn("while it works")
  assert.match(notices.at(-1)!, /when the current turn finishes/)

  server.permissions.create({ action: "bash-unverified", resource: "ls", summary: "Run: ls" })
  await server.startTurn("while it asks")
  assert.match(notices.at(-1)!, /waiting for your approval/)
})

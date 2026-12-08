import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { ConfigStore } from "../src/config/store.js"
import { WebServer } from "../src/web/server.js"

test("files and changes stay inside the project and skip hidden files", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "punani-view-"))
  const root = path.join(base, "project")
  fs.mkdirSync(path.join(root, "src"), { recursive: true })
  fs.writeFileSync(path.join(base, "outside.txt"), "OUTSIDE")
  fs.writeFileSync(path.join(root, ".env"), "KEY=SECRET-ONE\n")
  fs.writeFileSync(path.join(root, "src", "a.js"), "one\n")
  fs.symlinkSync(path.join(base, "outside.txt"), path.join(root, "out-link"))
  fs.symlinkSync(path.join(root, ".env"), path.join(root, "env-link"))

  const server = new WebServer(new ConfigStore(path.join(base, "config.json")), {
    projectRoot: root,
    port: 0,
    host: "127.0.0.1",
  })
  await server.start()
  const url = `http://127.0.0.1:${server.port}/api/`
  const headers = { "x-punani-token": (server as any).token as string, "content-type": "application/json" }
  const post = async (route: string, body: object = {}) => {
    const res = await fetch(url + route, { method: "POST", headers, body: JSON.stringify(body) })
    return { status: res.status, text: await res.text() }
  }

  try {
    assert.equal((await fetch(url + "files", { method: "POST" })).status, 401)
    const list = await post("files")
    assert.match(list.text, /"src"/)
    assert.doesNotMatch(list.text, /"\.env"/)
    assert.match((await post("files", { path: "src/a.js" })).text, /one/)

    for (const wanted of ["../outside.txt", path.join(base, "outside.txt"), "out-link", ".env", "env-link"]) {
      const refused = await post("files", { path: wanted })
      assert.equal(refused.status, 400, wanted)
      assert.doesNotMatch(refused.text, /OUTSIDE|SECRET/, wanted)
    }

    assert.match((await post("changes")).text, /not a git repository/)
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root })
    git("init", "-q")
    git("add", "src/a.js", ".env")
    git("commit", "-qm", "first")
    fs.writeFileSync(path.join(root, "src", "a.js"), "two\n")
    fs.writeFileSync(path.join(root, ".env"), "KEY=SECRET-TWO\n")
    fs.writeFileSync(path.join(root, "new.js"), "x\n")

    const changes = JSON.parse((await post("changes")).text)
    assert.match(changes.diff, /-one\n\+two/)
    assert.doesNotMatch(changes.diff, /SECRET/)
    assert.ok(changes.untracked.includes("new.js"))
  } finally {
    await server.stop()
    fs.rmSync(base, { recursive: true, force: true })
  }
})

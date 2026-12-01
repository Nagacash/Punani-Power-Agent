import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { expandMentions } from "../src/agent/mentions.ts"
import { PermissionEngine } from "../src/agent/permission.ts"
import { planTools } from "../src/agent/plan.ts"
import { ConfigStore } from "../src/config/store.ts"
import { editTool, writeTool } from "../src/tool/edit-tools.ts"
import { FileTracker } from "../src/tool/file-tracker.ts"
import { readTool } from "../src/tool/fs-tools.ts"
import { diskMutate } from "../src/tool/fsutil.ts"
import { buildTools } from "../src/tool/registry.ts"
import type { ToolContext } from "../src/tool/types.ts"

function project(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "punani-features-"))
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), content)
  const tracker = new FileTracker()
  const context: ToolContext = {
    projectRoot: root,
    files: tracker,
    requestPermission: async () => ({ granted: true }),
    notify: () => {},
    previewDiff: () => {},
    mutate: diskMutate,
  }
  const read = (name: string) => fs.readFileSync(path.join(root, name), "utf8")
  return { root, tracker, context, read }
}
const run = async (tool: { run: Function }, args: object, context: ToolContext) => tool.run(args, context)

test("a file has to be read before it is edited or replaced", async () => {
  const { context, read } = project({ "a.txt": "one\n" })
  await assert.rejects(run(editTool, { path: "a.txt", oldString: "one", newString: "two" }, context), /Read a\.txt before/)
  await assert.rejects(run(writeTool, { path: "a.txt", content: "x" }, context), /Read a\.txt before/)
  assert.equal(read("a.txt"), "one\n")
  await run(readTool, { path: "a.txt" }, context)
  await run(editTool, { path: "a.txt", oldString: "one", newString: "two" }, context)
  // Its own change does not count as someone else's.
  await run(editTool, { path: "a.txt", oldString: "two", newString: "three" }, context)
  assert.equal(read("a.txt"), "three\n")
  await run(writeTool, { path: "new.txt", content: "fresh" }, context)
})

test("a change made outside is not written over, even during a prompt", async () => {
  const { root, context, read } = project({ "a.txt": "one\n" })
  await run(readTool, { path: "a.txt" }, context)
  fs.writeFileSync(path.join(root, "a.txt"), "one\nmine\n")
  await assert.rejects(run(editTool, { path: "a.txt", oldString: "one", newString: "two" }, context), /changed on disk/)
  await run(readTool, { path: "a.txt" }, context)
  context.requestPermission = async () => {
    fs.writeFileSync(path.join(root, "a.txt"), "one\nmine again\n")
    return { granted: true }
  }
  await assert.rejects(run(writeTool, { path: "a.txt", content: "agent" }, context), /changed on disk/)
  assert.equal(read("a.txt"), "one\nmine again\n")
})

test("undo takes back one turn at a time and leaves later work alone", async () => {
  const { root, tracker, context, read } = project({ "a.txt": "a0", "b.txt": "b0" })
  for (const name of ["a.txt", "b.txt"]) await run(readTool, { path: name }, context)
  tracker.beginTurn()
  await run(writeTool, { path: "a.txt", content: "a1" }, context)
  tracker.beginTurn()
  await run(writeTool, { path: "a.txt", content: "a2" }, context)
  await run(writeTool, { path: "a.txt", content: "a3" }, context)
  await run(writeTool, { path: "b.txt", content: "b1" }, context)
  await run(writeTool, { path: "made.txt", content: "m" }, context)
  tracker.beginTurn() // a turn that changed nothing
  fs.writeFileSync(path.join(root, "b.txt"), "my own work")

  const second = tracker.undo()!
  assert.equal(read("a.txt"), "a1")
  assert.equal(read("b.txt"), "my own work")
  assert.equal(fs.existsSync(path.join(root, "made.txt")), false)
  assert.deepEqual(second.skipped, [path.join(root, "b.txt")])
  assert.equal(second.restored.length, 2)
  tracker.undo()
  assert.equal(read("a.txt"), "a0")
  assert.equal(tracker.undo(), undefined)
})

test("@ attaches project files, and nothing else", async () => {
  const { root, tracker, context } = project({ "a.js": "const a = 1", ".env": "KEY=1", "big.txt": "x".repeat(200_000) })
  fs.writeFileSync(path.join(root, "bin.dat"), Buffer.from([1, 0, 2]))
  const rules = new PermissionEngine({ read: [{ pattern: "*", effect: "allow" }, { pattern: ".env", effect: "deny" }] })
  const result = expandMentions("look at @a.js. then @.env @big.txt @bin.dat @missing @../outside me@a.js", root, rules, tracker)
  assert.deepEqual(result.attached, ["a.js"])
  assert.equal(result.skipped.length, 3)
  assert.match(result.content, /<file path="a\.js">\nconst a = 1\n<\/file>/)
  assert.ok(!result.content.includes("KEY=1"))
  // An attached file counts as read.
  await run(editTool, { path: "a.js", oldString: "1", newString: "2" }, context)
  assert.equal(expandMentions("no mention here", root).content, "no mention here")
})

test("plan mode leaves only tools that read", () => {
  const names = planTools(buildTools()).map((tool) => tool.name)
  assert.ok(names.includes("read") && names.includes("grep"))
  for (const name of ["write", "edit", "bash", "dev"]) assert.ok(!names.includes(name), name)
})

test("--print answers on stdout, exits, and --continue picks the session up", async () => {
  const seen: any[] = []
  const server = http.createServer((request, response) => {
    let text = ""
    request.on("data", (chunk) => (text += chunk))
    request.on("end", () => {
      response.setHeader("content-type", "application/json")
      if (request.url!.endsWith("/models")) return response.end(JSON.stringify({ data: [{ id: "m", context_length: 64000, supported_parameters: ["tools"] }] }))
      const body = JSON.parse(text)
      seen.push(body)
      const wantsWrite = JSON.stringify(body.messages.at(-1)).includes("please-delete")
      const message = wantsWrite
        ? { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "bash", arguments: '{"command":"rm keep.txt"}' } }] }
        : { role: "assistant", content: "the printed answer" }
      response.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`
  const { root } = project({ "keep.txt": "keep", "note.txt": "NOTE-TEXT" })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "punani-print-"))
  const configFile = path.join(home, "config.json")
  const config = new ConfigStore(configFile)
  config.setProvider({ id: "mock", kind: "openai-compatible", name: "Mock", baseURL: url, anonymous: true })

  const cli = fileURLToPath(new URL("../src/main.ts", import.meta.url))
  const call = (args: string[], input = "") =>
    new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
      const child = spawn(process.execPath, ["--import", "tsx", cli, "-C", root, "-m", "mock/m", ...args], {
        env: { ...process.env, PUNANI_CONFIG: configFile, XDG_DATA_HOME: path.join(home, "data"), XDG_STATE_HOME: path.join(home, "state"), PUNANI_LOG: "off" },
      })
      let out = ""
      let err = ""
      child.stdout.on("data", (chunk) => (out += chunk))
      child.stderr.on("data", (chunk) => (err += chunk))
      child.stdin.end(input)
      const timer = setTimeout(() => child.kill("SIGKILL"), 30_000)
      child.on("close", (code) => {
        clearTimeout(timer)
        resolve({ code, out, err })
      })
    })

  try {
    const first = await call(["--print", "summarise @note.txt"])
    assert.equal(first.code, 0, first.err)
    assert.equal(first.out, "the printed answer\n")
    assert.ok(JSON.stringify(seen[0].messages).includes("NOTE-TEXT"))

    const piped = await call(["--continue", "--print", "--json"], "and now please-delete it")
    const result = JSON.parse(piped.out)
    assert.match(result.refused[0], /rm keep\.txt/)
    assert.ok(fs.existsSync(path.join(root, "keep.txt")), "nobody to ask means no")
    assert.ok(JSON.stringify(seen.at(-1).messages).includes("summarise"), "the earlier session came along")

    seen.length = 0
    await call(["--plan", "--print", "plan it"])
    assert.ok(!seen[0].tools.some((tool: any) => ["bash", "edit", "write"].includes(tool.function.name)))

    assert.equal((await call(["--print"])).code, 1, "no prompt")
  } finally {
    server.close()
  }
})

test("an XDG folder holds the app in its own subfolder, and old files are still found", async () => {
  const { xdgDir } = await import("../src/core/paths.ts")
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "punani-xdg-"))
  const old = process.env.PUNANI_TEST_XDG
  process.env.PUNANI_TEST_XDG = base
  try {
    const dir = () => xdgDir("PUNANI_TEST_XDG", ["/nowhere"], (b) => fs.existsSync(path.join(b, "marker")))
    assert.equal(dir(), path.join(base, "punani-powerd"))
    fs.writeFileSync(path.join(base, "marker"), "")
    assert.equal(dir(), base, "files from an earlier version stay in use")
    fs.mkdirSync(path.join(base, "punani-powerd"))
    assert.equal(dir(), path.join(base, "punani-powerd"))
  } finally {
    if (old === undefined) delete process.env.PUNANI_TEST_XDG
    else process.env.PUNANI_TEST_XDG = old
  }
})

test("a preview page that uses storage does not crash", async () => {
  const { PreviewServer } = await import("../src/web/preview.ts")
  const vm = await import("node:vm")
  const { root } = project({ "index.html": "<!doctype html><html><head><script>localStorage.setItem('a',1)</script></head></html>" })
  const html = new PreviewServer(root).read(path.join(root, "index.html"), "text/html", false, "/preview/~k/").toString()
  const standin = /<head><script>(.*?)<\/script>/.exec(html)![1]!
  assert.ok(html.indexOf(standin) < html.indexOf("localStorage.setItem('a'"), "it comes before the page's own script")
  const window: any = {}
  for (const name of ["localStorage", "sessionStorage"]) {
    Object.defineProperty(window, name, { configurable: true, get: () => { throw new Error("SecurityError") } })
  }
  vm.runInNewContext(standin, { window, Object, Map, String })
  window.localStorage.setItem("a", 1)
  assert.equal(window.localStorage.getItem("a"), "1")
  assert.equal(window.localStorage.getItem("b"), null)
  assert.equal(window.localStorage.length, 1)
})

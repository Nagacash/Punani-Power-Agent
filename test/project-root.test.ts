import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { spawn } from "node:child_process"
import { test } from "node:test"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { ConfigStore } from "../src/config/store.ts"
import { PermissionEngine, resolvePermission } from "../src/agent/permission.ts"
import { diskMutate } from "../src/tool/fsutil.ts"
import { grepTool, readTool } from "../src/tool/fs-tools.ts"
import { editTool, writeTool } from "../src/tool/edit-tools.ts"
import { astGrepTool } from "../src/tool/ast-grep.ts"

/** Which folder the tools of the real CLI work in, and what it asks first. */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLI = path.join(HERE, "..", "src", "main.ts")
// Resolved here, because the CLI runs from a folder that has no node_modules.
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href

const CALLS = [
  ["write", { path: "out.txt", content: "written\n" }],
  ["bash", { command: "pwd" }],
  ["glob", { pattern: "*.txt" }],
] as const

async function mockProvider() {
  const results: string[] = []
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk) => chunks.push(chunk as Buffer))
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" })
      if (request.url === "/v1/models") {
        response.end(JSON.stringify({ data: [{ id: "mock", context_window: 32_000, supported_parameters: ["tools"] }] }))
        return
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
      const done = body.messages.filter((message: any) => message.role === "tool")
      results.splice(0, results.length, ...done.map((message: any) => String(message.content)))
      const next = CALLS[done.length]
      const message = next
        ? {
            role: "assistant",
            content: "",
            tool_calls: [
              { id: `call_${done.length}`, type: "function", function: { name: next[0], arguments: JSON.stringify(next[1]) } },
            ],
          }
        : { role: "assistant", content: "all-done" }
      response.end(JSON.stringify({ model: "mock", choices: [{ message, finish_reason: next ? "tool_calls" : "stop" }] }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}/v1`, results, close: () => server.close() }
}

const temp = (name: string): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `punani-${name}-`)))

/** Run one prompt through the CLI. `reply` answers every permission question. */
async function run(cwd: string, args: string[], home = temp("home"), reply = "n") {
  const provider = await mockProvider()
  const state = temp("state")
  const configFile = path.join(state, "config.json")
  const config = new ConfigStore(configFile)
  config.setProvider({ id: "mock", name: "Mock", kind: "openai-compatible", baseURL: provider.url, anonymous: true } as any)
  config.setDefaultModel("mock/mock")

  const child = spawn(process.execPath, ["--import", TSX, CLI, ...args], {
    cwd,
    env: {
      ...process.env,
      HOME: home,
      PUNANI_CONFIG: configFile,
      XDG_DATA_HOME: state,
      XDG_STATE_HOME: state,
      NO_COLOR: "1",
    },
  })
  let output = ""
  let answered = 0
  let finished = false
  const collect = (chunk: Buffer): void => {
    output += chunk.toString("utf8")
    const asked = output.split("y once").length - 1
    while (answered < asked) {
      answered++
      // A "no" ends the turn, so there is nothing more to wait for.
      child.stdin.write(`${reply}\n`)
      if (reply === "n") child.stdin.end("/exit\n")
    }
    if (!finished && output.includes("all-done")) {
      finished = true
      child.stdin.end("/exit\n")
    }
  }
  child.stdout.on("data", collect)
  child.stderr.on("data", collect)
  child.stdin.write("do it\n")
  const timer = setTimeout(() => child.kill("SIGKILL"), 20_000)
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve))
  clearTimeout(timer)
  provider.close()
  return { output, results: provider.results, asked: answered, code }
}

function project(parent = temp("work")): string {
  const dir = path.join(parent, "app")
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, "one.txt"), "one\n")
  return dir
}

for (const [name, launch] of [
  ["-C with an absolute path", (dir: string) => ({ cwd: temp("else"), args: ["-C", dir] })],
  ["-C with a relative path", (dir: string) => ({ cwd: path.dirname(dir), args: ["-C", "app"] })],
  ["no -C, inside the folder", (dir: string) => ({ cwd: dir, args: [] as string[] })],
] as const) {
  test(`the tools work in the project: ${name}`, async () => {
    const dir = project()
    const { cwd, args } = launch(dir)
    const { output, results } = await run(cwd, args)
    assert.ok(output.includes(`project ${dir}`), `banner should name ${dir}\n${output}`)
    assert.equal(fs.readFileSync(path.join(dir, "out.txt"), "utf8"), "written\n")
    assert.ok(results[1]?.startsWith(`${dir}\n`), `the shell ran in ${results[1]}`)
    assert.match(results[2]!, /one\.txt/)
  })
}

test("started in the home folder, a no leaves it untouched", async () => {
  const home = temp("home")
  const { output, asked } = await run(home, [], home, "n")
  assert.match(output, /home folder/)
  assert.ok(asked >= 1, output)
  assert.equal(fs.existsSync(path.join(home, "out.txt")), false)
})

test("started in the home folder, write, shell and search each ask", async () => {
  const home = temp("home")
  const { output, asked } = await run(home, [], home, "y")
  assert.equal(asked, 3, output)
})

test("-C without a directory stops instead of using the current one", async () => {
  const { output, code } = await run(temp("else"), ["-C"])
  assert.equal(code, 1)
  assert.match(output, /-C needs a directory/)
})

test("a path outside the project is refused by every file tool", async () => {
  const dir = project()
  const outside = temp("outside")
  fs.writeFileSync(path.join(outside, "secret.js"), "const secret = 1\n")
  fs.symlinkSync(outside, path.join(dir, "link"))
  const context = {
    projectRoot: dir,
    requestPermission: async () => ({ granted: true }),
    notify: () => {},
    previewDiff: () => {},
    mutate: diskMutate,
  }
  for (const target of [outside, "link"]) {
    const file = path.join(target, "secret.js")
    for (const [tool, args] of [
      [readTool, { path: file }],
      [writeTool, { path: file, content: "x" }],
      [editTool, { path: file, oldString: "1", newString: "2" }],
      [grepTool, { pattern: "secret", path: target }],
      [astGrepTool, { pattern: "secret", path: target }],
    ] as const) {
      await assert.rejects(() => tool.run(args, context), /outside the project/, `${tool.name} ${target}`)
    }
  }
  assert.equal(fs.readFileSync(path.join(outside, "secret.js"), "utf8"), "const secret = 1\n")
})

test("a forced question beats a configured allow, until the user says always", async () => {
  const engine = new PermissionEngine({ read: [{ pattern: "*", effect: "allow" }] })
  let asked = 0
  const request = { action: "read", resource: "a", summary: "Read a", confirm: true }
  const ask = async () => (asked++, { granted: true, remember: true, patterns: ["a"] })
  await resolvePermission(engine, request, ask)
  await resolvePermission(engine, request, ask)
  assert.equal(asked, 1)
})

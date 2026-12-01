import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import vm from "node:vm"
import { ConfigStore } from "../src/config/store.ts"
import { PreviewServer } from "../src/web/preview.ts"
import { WebServer } from "../src/web/server.ts"

test("the page's scripts parse", () => {
  const html = fs.readFileSync(new URL("../src/web/ui.html", import.meta.url), "utf8")
  const scripts = [...html.matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)]
  assert.ok(scripts.length > 0)
  for (const [, source] of scripts) {
    // One broken line stops the whole module, and with it every button.
    new vm.Script(`(async () => {${source!.replace(/^\s*import .*$/gm, "")}})`)
  }
})

async function start() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "punani-webpv-"))
  const root = path.join(base, "project")
  const files: Record<string, string> = {
    "index.html": '<html><head><link rel="stylesheet" href="/style.css"></head><body><a href="//cdn.test/x">c</a><script src="app.js"></script></body></html>',
    "style.css": "body{color:red}",
    "app.js": "1",
    "data.txt": "plain data",
    ".env": "SECRET=1",
    ".git/config": "[core]",
    "out/final.mp4": "0123456789",
  }
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), content)
  }
  fs.writeFileSync(path.join(base, "outside.txt"), "outside")
  fs.symlinkSync(path.join(base, "outside.txt"), path.join(root, "out-link.txt"))
  fs.symlinkSync(path.join(root, ".env"), path.join(root, "env-link.txt"))

  const server = new WebServer(new ConfigStore(path.join(base, "config.json")), {
    projectRoot: root,
    port: 0,
    host: "127.0.0.1",
  })
  await server.start()
  const url = `http://127.0.0.1:${server.port}`
  const token = (server as any).token as string
  const session = { "x-punani-token": token }
  const preview = async (body: object) => {
    const response = await fetch(`${url}/api/preview`, {
      method: "POST",
      headers: { "content-type": "application/json", ...session },
      body: JSON.stringify(body),
    })
    return { status: response.status, data: (await response.json()) as any }
  }
  return { server, root, url, session, preview }
}

/** Open the preview the way the app does, and return the address it lands on. */
async function open(url: string, session: Record<string, string>): Promise<string> {
  const redirect = await fetch(`${url}/preview/`, { headers: session, redirect: "manual" })
  assert.equal(redirect.status, 302)
  const location = redirect.headers.get("location")!
  assert.match(location, /^\/preview\/~[a-f0-9]{32}\/$/)
  return `${url}${location}`
}

// A sandboxed page sends no cookie, and calls its origin "null".
const sandboxed = { origin: "null", "sec-fetch-site": "cross-site" }

test("a sandboxed preview page loads its own files", async () => {
  const { server, url, session, preview } = await start()
  try {
    await preview({ mode: "static" })
    const base = await open(url, session)
    const page = await fetch(base, { headers: sandboxed })
    assert.equal(page.status, 200)
    assert.match(page.headers.get("content-security-policy")!, /^sandbox /)
    const html = await page.text()
    // A path from the root of the site points into the preview.
    assert.ok(html.includes(`href="${new URL(base).pathname}style.css"`), html)
    assert.ok(html.includes('href="//cdn.test/x"'))
    assert.match(html, /\/preview\/live\?k=/)
    for (const file of ["style.css", "app.js"]) {
      assert.equal((await fetch(base + file, { headers: sandboxed })).status, 200, file)
    }
    // A module script needs this header. Data must stay unreadable to the page.
    assert.equal((await fetch(`${base}app.js`)).headers.get("access-control-allow-origin"), "*")
    assert.equal((await fetch(`${base}data.txt`)).headers.get("access-control-allow-origin"), null)
  } finally {
    await server.stop()
  }
})

test("the preview key opens project files and nothing else", async () => {
  const { server, url, session, preview, root } = await start()
  try {
    await preview({ mode: "static" })
    const base = await open(url, session)
    for (const file of [".env", ".git/config", "%2eenv", "env-link.txt", "out-link.txt", "..%2foutside.txt"]) {
      assert.equal((await fetch(base + file)).status, 404, file)
    }
    const key = base.match(/~([a-f0-9]+)/)![1]!
    assert.equal((await fetch(`${url}/api/state?k=${key}`)).status, 401)
    assert.equal((await fetch(`${url}/file?path=data.txt&t=${key}`)).status, 401)
    assert.equal((await fetch(`${url}/preview/style.css`)).status, 401)
    assert.equal((await fetch(base, { method: "POST" })).status, 401)
    assert.equal((await fetch(`${url}/preview/~${"0".repeat(32)}/style.css`)).status, 401)

    await preview({ mode: "off" })
    assert.equal((await fetch(`${base}style.css`)).status, 401, "closed with the preview")

    await preview({ mode: "static" })
    ;(server as any).preview.setProject(path.dirname(root))
    assert.equal((await fetch(`${base}style.css`)).status, 401, "a new project has a new key")
  } finally {
    await server.stop()
  }
})

test("the page may show the media it downloads", async () => {
  const { server, url, session } = await start()
  try {
    const policy = (await fetch(url, { headers: session })).headers.get("content-security-policy")!
    assert.match(policy, /img-src 'self' data: blob:/)
    assert.match(policy, /media-src 'self' blob:/)
  } finally {
    await server.stop()
  }
})

test("a clip is served whole or in ranges, with its type", async () => {
  const { server, url, session, root } = await start()
  try {
    const get = async (range?: string) => {
      const response = await fetch(`${url}/file?path=out/final.mp4`, {
        headers: range ? { ...session, range } : session,
      })
      return [response.status, await response.text(), response.headers.get("content-range")]
    }
    assert.deepEqual(await get(), [200, "0123456789", null])
    assert.deepEqual(await get("bytes=2-4"), [206, "234", "bytes 2-4/10"])
    assert.deepEqual(await get("bytes=7-"), [206, "789", "bytes 7-9/10"])
    assert.deepEqual(await get("bytes=-3"), [206, "789", "bytes 7-9/10"])
    assert.equal((await get("bytes=20-"))[0], 416)
    for (const [name, type] of [["a.mov", "video/quicktime"], ["a.m4a", "audio/mp4"], ["a.ogg", "audio/ogg"]]) {
      fs.writeFileSync(path.join(root, name!), "x")
      const response = await fetch(`${url}/file?path=${name}`, { headers: session })
      assert.equal(response.headers.get("content-type"), type)
      await response.text()
    }
    assert.equal((await fetch(`${url}/file?path=out`, { headers: session })).status, 404)
  } finally {
    await server.stop()
  }
})

test("a clip can be opened by its path", async () => {
  const { server, preview } = await start()
  try {
    const shown = await preview({ mode: "file", url: "out/final.mp4" })
    assert.equal(shown.data.mode, "file")
    assert.equal(shown.data.file, "out/final.mp4")
    for (const bad of ["missing.mp4", "../outside.mp4", "data.txt"]) {
      assert.equal((await preview({ mode: "file", url: bad })).status, 400, bad)
    }
  } finally {
    await server.stop()
  }
})

test("a clip rendered into out/ is found, and a new render of it is shown again", async () => {
  const { server, root } = await start()
  try {
    const preview = (server as any).preview as PreviewServer
    fs.mkdirSync(path.join(root, "dist"))
    fs.writeFileSync(path.join(root, "dist", "copied.png"), "x")
    // A build copies pictures, so a picture in a build folder is not news.
    assert.deepEqual(preview.newestMedia(0), { path: "out/final.mp4", kind: "video" })

    const shown: string[] = []
    preview.on("state", (state) => shown.push(state.file))
    const render = (seconds: number) => {
      const at = new Date(Date.now() + seconds * 1000)
      fs.utimesSync(path.join(root, "out/final.mp4"), at, at)
      ;(server as any).showNewMedia(Date.now())
    }
    render(5)
    render(10)
    assert.deepEqual(shown, ["out/final.mp4", "out/final.mp4"])
  } finally {
    await server.stop()
  }
})

test("a dev server that is not running is reported, a running one is not", async () => {
  const { server, preview, url } = await start()
  try {
    const notices: string[] = []
    ;(server as any).hub.subscribe((event: any) => {
      if (event.type === "notice") notices.push(event.text)
    })
    const settle = () => new Promise((resolve) => setTimeout(resolve, 1_500))
    await preview({ mode: "url", url })
    await settle()
    assert.deepEqual(notices, [])
    await preview({ mode: "url", url: "http://localhost:1" })
    await settle()
    assert.equal(notices.length, 1)
    assert.match(notices[0]!, /Nothing is answering at http:\/\/localhost:1/)
  } finally {
    await server.stop()
  }
})

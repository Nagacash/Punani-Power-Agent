import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type BrowserView = { image: string; url: string; title: string } | { error: string }

const NOT_INSTALLED = "browser-use is not installed, so there is no browser to show."
const NOT_CONNECTED = "Chrome is not connected. Run `browser-use --doctor` in a terminal to see why."

let pending: Promise<BrowserView> | null = null

/** One picture of the whole page in the tab browser-use is on. Callers during a capture share it. */
export function captureBrowser(): Promise<BrowserView> {
  pending ??= capture().finally(() => (pending = null))
  return pending
}

async function capture(): Promise<BrowserView> {
  // The picture can show private pages: a folder only this user can read, gone at once.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "punani-browser-"))
  const file = path.join(dir, "view.jpg")
  const script = [
    "import base64, json",
    "info = page_info()",
    // The whole page, not only what Chrome shows, 1200px wide. Chrome cannot make a picture
    // much past 16000px tall, so a page longer than 13 times its width is cut off there.
    // Some sites leave sections undrawn until they are on screen, which leaves them black here.
    `js("for (const e of document.querySelectorAll('*')) if (getComputedStyle(e).contentVisibility === 'auto') e.style.setProperty('content-visibility', 'visible', 'important')")`,
    'width = info["w"]',
    'height = min(max(info["ph"], info["h"]), width * 13)',
    // Chrome takes the clip in screen units, which differ from page pixels on a zoomed page.
    'zoom = cdp("Page.getLayoutMetrics")["cssVisualViewport"].get("zoom", 1)',
    'clip = {"x": 0, "y": 0, "width": width * zoom, "height": height * zoom, "scale": min(1, 1200 / (width * js("devicePixelRatio")))}',
    'shot = cdp("Page.captureScreenshot", format="jpeg", quality=70, captureBeyondViewport=height > info["h"], clip=clip)',
    `open(${JSON.stringify(file)}, "wb").write(base64.b64decode(shot["data"]))`,
    'print("PUNANI " + json.dumps({"url": info.get("url", ""), "title": info.get("title", "")}))',
  ].join("\n")
  try {
    const output = await run(script)
    const line = output.split("\n").find((l) => l.startsWith("PUNANI "))
    const page = JSON.parse(line!.slice(7)) as { url: string; title: string }
    return { image: "data:image/jpeg;base64," + fs.readFileSync(file).toString("base64"), ...page }
  } catch (error) {
    const { code, syscall } = error as NodeJS.ErrnoException
    return { error: code === "ENOENT" && syscall?.startsWith("spawn") ? NOT_INSTALLED : NOT_CONNECTED }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function run(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("browser-use", [], { stdio: ["pipe", "pipe", "ignore"], timeout: 15_000 })
    let output = ""
    child.stdout.on("data", (chunk) => (output += chunk))
    child.stdin.on("error", () => {})
    child.on("error", reject)
    child.on("close", (code) => (code === 0 ? resolve(output) : reject(new Error("browser-use failed"))))
    child.stdin.end(script)
  })
}

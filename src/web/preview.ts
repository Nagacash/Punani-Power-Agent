import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { EventEmitter } from "node:events"

/**
 * The preview server.
 *
 * Two ways to see what you are building:
 *
 *   static  the project's own files are served from the project root, with
 *           live reload injected into every HTML page. Works for any static
 *           site, and for anything that only needs the browser.
 *   url     an existing dev server is shown instead, and the pane reloads
 *           when the source changes. This is the one for Vite, Next, Nuxt and
 *           anything else with its own dev server.
 *
 * A watcher on the project root drives both. It ignores the usual noise.
 */

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".ts": "text/javascript; charset=utf-8",
  ".tsx": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".wasm": "application/wasm",
}

/** How many entries the media scan will look at before it gives up. */
const MAX_MEDIA_ENTRIES = 20_000

/** The files the pane can show: pictures, clips and sound. */
const MEDIA: Record<string, "image" | "video" | "audio"> = {
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".webp": "image",
  ".gif": "image",
  ".svg": "image",
  ".mp4": "video",
  ".webm": "video",
  ".mov": "video",
  ".mp3": "audio",
  ".wav": "audio",
  ".m4a": "audio",
  ".ogg": "audio",
}

/** The kind of a file, when the pane can show it. */
export function mediaKindForFilename(name: string): "image" | "video" | "audio" | undefined {
  return MEDIA[path.extname(name).toLowerCase()]
}

function mediaKind(name: string): "image" | "video" | "audio" | undefined {
  return mediaKindForFilename(name)
}

export function mimeForFilename(name: string): string {
  return MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream"
}

const IGNORED = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  ".gradle",
  ".idea",
  ".vscode",
  "coverage",
  ".turbo",
  ".parcel-cache",
  "tmp",
])

/**
 * Renderers write here (Remotion uses "out"), so the media scan looks inside.
 * Only for video and sound: a build copies pictures in with a new date.
 */
const OUTPUT_DIRS = new Set(["dist", "build", "out", "tmp"])

/** The types a page can only load across origins with permission: scripts and fonts. */
const CODE_TYPES = /^(text\/javascript|font\/)/

export function previewMayRead(type: string): boolean {
  return CODE_TYPES.test(type)
}

/**
 * Stand-ins for the browser's storage.
 *
 * The preview is sandboxed without an origin, where touching localStorage
 * throws and takes the whole page script with it. Giving the page an origin
 * would undo the sandbox, so it gets storage that lasts until the page
 * reloads and no longer.
 */
const STORAGE_STANDIN = `<script>for(const n of["localStorage","sessionStorage"]){try{window[n].length}catch{const m=new Map();Object.defineProperty(window,n,{configurable:true,value:{getItem:k=>m.has(String(k))?m.get(String(k)):null,setItem:(k,v)=>{m.set(String(k),String(v))},removeItem:k=>{m.delete(String(k))},clear:()=>m.clear(),key:i=>[...m.keys()][i]??null,get length(){return m.size}}})}}</script>`

export type PreviewMode = "static" | "url" | "file" | "off"

/**
 * The script that reloads the page when the source changes.
 *
 * A script tag, not an event stream. The preview page is served sandboxed, so
 * it has an opaque origin and the browser will not let it read a
 * cross-origin response: an EventSource there is refused, and it retries
 * every second and a half for ever. A script tag is not read, it is executed,
 * so it works from a sandboxed page and the sandbox stays.
 *
 * The tag is added after the page has loaded. Any script still waiting for its
 * response holds back the load event, even an async one, and this one stays
 * open until something changes.
 */
function liveReloadScript(key: string): string {
  const source = `/preview/live?k=${encodeURIComponent(key)}`
  return (
    `<script>addEventListener("load",()=>setTimeout(()=>{` +
    `const s=document.createElement("script");s.src="${source}";document.body.appendChild(s)}))</script>`
  )
}

export class PreviewServer extends EventEmitter {
  private watcher?: fs.FSWatcher
  private timer?: NodeJS.Timeout
  private readonly ignore = new Set(IGNORED)

  mode: PreviewMode = "off"
  /** The external dev server to show, when mode is "url". */
  url = ""
  /** The file to show, when mode is "file". */
  file = ""
  /** The port the built-in static server listens on. */
  port = 0
  /**
   * The key the reload channel is addressed with.
   *
   * The preview page is sandboxed, so it cannot hold the session cookie: its
   * requests count as cross-site, and a SameSite=Strict cookie is not sent.
   * The reload channel therefore carries its own key, which is put in the
   * page and lets the page open the channel. It opens nothing else.
   */
  reloadKey = ""
  /**
   * The key in the address of the project's files.
   *
   * The sandboxed page sends no cookie, so its stylesheets, scripts and
   * pictures could not load. This key sits in their path, where relative
   * links keep it. It reads project files that are not hidden, only while the
   * preview is on, and it changes with the project.
   */
  assetKey = crypto.randomBytes(16).toString("hex")

  constructor(private projectRoot: string) {
    super()
  }

  /**
   * Point the preview at a different project.
   *
   * The new project has its own page, and a file from the old one is not
   * there to show, so the pane goes back to the project.
   */
  setProject(root: string): void {
    this.projectRoot = root
    this.assetKey = crypto.randomBytes(16).toString("hex")
    this.file = ""
    this.url = ""
    // The file and the dev server belonged to the project that was left.
    if (this.mode === "file" || this.mode === "url") this.mode = "static"
    this.restartWatcher()
    this.emit("state", this.state())
  }

  /** Turn the preview on, in static, url or file mode. */
  enable(mode: Exclude<PreviewMode, "off">, url?: string): void {
    this.mode = mode
    if (url) this.url = url
    this.startWatcher()
    this.emit("state", this.state())
  }

  /**
   * Show a file the agent just made.
   *
   * A picture or a clip that was just generated is the thing the user wants
   * to see, so the pane shows it rather than the page behind it.
   */
  showFile(relative: string): void {
    this.file = relative
    this.mode = "file"
    this.startWatcher()
    this.emit("state", this.state())
  }

  disable(): void {
    this.mode = "off"
    this.stopWatcher()
    this.emit("state", this.state())
  }

  state(): { mode: PreviewMode; url: string; file: string; port: number } {
    return { mode: this.mode, url: this.url, file: this.file, port: this.port }
  }

  /**
   * The newest picture, clip or sound the project grew, since a moment.
   *
   * The agent writes a picture or renders a clip into the project, and the
   * pane should show it. The files are found by looking at what changed, so
   * it does not matter which tool made them.
   */
  newestMedia(since: number): { path: string; kind: "image" | "video" | "audio" } | undefined {
    let newest: { path: string; kind: "image" | "video" | "audio"; at: number } | undefined
    // The scan runs on the server's thread, so it is bounded: a project with a
    // huge media folder must not hold the app up.
    let visited = 0
    const walk = (dir: string, depth: number, isOutput: boolean): void => {
      if (depth > 6 || visited > MAX_MEDIA_ENTRIES) return
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (visited > MAX_MEDIA_ENTRIES) return
        visited++
        const output = OUTPUT_DIRS.has(entry.name)
        if (entry.name.startsWith(".") || (this.ignore.has(entry.name) && !output)) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full, depth + 1, isOutput || output)
          continue
        }
        if (!entry.isFile()) continue
        const kind = mediaKind(entry.name)
        if (!kind || (isOutput && kind === "image")) continue
        let at = 0
        try {
          at = fs.statSync(full).mtimeMs
        } catch {
          continue
        }
        if (at < since) continue
        if (!newest || at > newest.at) {
          newest = { path: path.relative(this.projectRoot, full).split(path.sep).join("/"), kind, at }
        }
      }
    }
    walk(this.projectRoot, 0, false)
    if (!newest) return undefined
    return { path: newest.path, kind: newest.kind }
  }

  /* ---------------------------------------------------------------- */
  /* Watching                                                          */
  /* ---------------------------------------------------------------- */

  private startWatcher(): void {
    this.stopWatcher()
    try {
      this.watcher = fs.watch(this.projectRoot, { recursive: true }, (_event, filename) => {
        if (!filename) return
        const relative = String(filename)
        const first = relative.split(path.sep)[0] ?? ""
        if (this.ignore.has(first) || first.startsWith(".")) return
        if (relative.includes("/.") || relative.startsWith(".")) return
        this.scheduleReload()
      })
    } catch (error) {
      // Recursive watching is not supported everywhere; the preview still works,
      // it just will not reload by itself.
      this.emit("problem", `could not watch for changes: ${(error as Error).message}`)
    }
  }

  private stopWatcher(): void {
    this.watcher?.close()
    this.watcher = undefined
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  private restartWatcher(): void {
    if (this.mode === "off") return
    this.startWatcher()
  }

  /** Coalesce a burst of file events into one reload. */
  private scheduleReload(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.emit("reload")
    }, 120)
  }

  /* ---------------------------------------------------------------- */
  /* Serving                                                           */
  /* ---------------------------------------------------------------- */

  /** Resolve a request path to a file inside the project. */
  resolve(requestPath: string): { file: string; type: string } | undefined {
    const cleaned = decodeURIComponent(requestPath.split("?")[0] ?? "/")
    const relative = cleaned === "/" || cleaned === "" ? "index.html" : cleaned.replace(/^\/+/, "") || "index.html"
    const target = path.resolve(this.projectRoot, relative)
    const inside = path.relative(this.projectRoot, target)
    if (inside.startsWith("..") || path.isAbsolute(inside)) return undefined
    // A link inside the project that points out of it is not served.
    if (!this.staysInside(target)) return undefined

    let file = target
    let type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream"

    try {
      let stat = fs.statSync(file)
      if (stat.isDirectory()) {
        file = path.join(file, "index.html")
        type = MIME[".html"] ?? "text/html; charset=utf-8"
        stat = fs.statSync(file)
      }
      if (!stat.isFile()) return undefined
    } catch {
      return undefined
    }
    return { file, type }
  }

  /** True when a file, with its links followed, is hidden or inside a hidden folder. */
  isHidden(file: string): boolean {
    const relative = path.relative(this.realPath(this.projectRoot), this.realPath(file))
    return relative.split(path.sep).some((part) => part.startsWith("."))
  }

  /**
   * True when the real path of a file is still inside the project.
   *
   * The path is checked twice on purpose: the name has to be inside, and
   * the file it points at has to be inside as well.
   */
  private staysInside(target: string): boolean {
    const realRoot = this.realPath(this.projectRoot)
    const realTarget = this.realPath(target)
    return realTarget === realRoot || realTarget.startsWith(realRoot + path.sep)
  }

  /** The real path on disk, or the path of the directory that holds it. */
  private realPath(target: string): string {
    let current = target
    const tail: string[] = []
    for (;;) {
      try {
        const real = fs.realpathSync(current)
        return tail.length ? path.join(real, ...tail) : real
      } catch {
        const parent = path.dirname(current)
        if (parent === current) return target
        tail.unshift(path.basename(current))
        current = parent
      }
    }
  }

  /**
   * Read a file, adding the reload script to HTML.
   *
   * The script is added to the index only. It reloads the page by navigating
   * to its own path with the key, and the key opens the index and the
   * channel. A page at another path would navigate to a path the key does
   * not open, and land on a refusal.
   *
   * A page at another path is not left without live reload: the app reloads
   * its own preview from the outside, where the frame is same-origin and the
   * session works.
   */
  read(file: string, type: string, isIndex = false, base?: string): Buffer {
    let bytes = fs.readFileSync(file)
    if (!type.startsWith("text/html")) return bytes
    let html = bytes.toString("utf8")
    if (base) {
      // "/style.css" means the root of the site, which here is the preview.
      html = html.replace(/(\s(?:src|href|poster)\s*=\s*["'])\/(?!\/|preview\/)/gi, (_all, start) => start + base)
      // First, so it is there before any script of the page.
      const opening = /<head(\s[^>]*)?>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html)
      const at = opening ? opening.index + opening[0].length : 0
      html = html.slice(0, at) + STORAGE_STANDIN + html.slice(at)
      bytes = Buffer.from(html, "utf8")
    }
    if (!isIndex || html.includes("/preview/live")) return bytes
    const marker = liveReloadScript(this.reloadKey)
    // Inject before </body> when there is one, else before </html>, else append.
    if (/<\/body>/i.test(html)) {
      return Buffer.from(html.replace(/<\/body>/i, `${marker}\n</body>`), "utf8")
    }
    if (/<\/html>/i.test(html)) {
      return Buffer.from(html.replace(/<\/html>/i, `${marker}\n</html>`), "utf8")
    }
    return Buffer.from(`${html}\n${marker}\n`, "utf8")
  }
}

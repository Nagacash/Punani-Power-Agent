import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { paths } from "../core/paths.js"

export interface WebInstanceRecord {
  host: string
  port: number
  projectRoot: string
  pid: number
  label: string
  started: number
}

/** What storedInstance returns. Kept out of the shared list, which the browser gets. */
type SignInRecord = WebInstanceRecord & { token: string }

function registryFile(): string {
  return path.join(paths.dataDir, "web-instances.json")
}

function readAll(): WebInstanceRecord[] {
  try {
    const raw = JSON.parse(fs.readFileSync(registryFile(), "utf8"))
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

function writeAll(records: WebInstanceRecord[]): void {
  fs.mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(registryFile(), JSON.stringify(records, null, 2), { mode: 0o600 })
}

/** Drop entries whose process is gone or port no longer answers. */
export function pruneWebInstances(): WebInstanceRecord[] {
  const kept: WebInstanceRecord[] = []
  for (const entry of readAll()) {
    try {
      process.kill(entry.pid, 0)
      kept.push(entry)
    } catch {
      /* process exited */
    }
  }
  if (kept.length !== readAll().length) writeAll(kept)
  return kept
}

/**
 * One file per address and port. Only the instance listening there writes it,
 * so instances cannot overwrite each other's token the way they can in the
 * shared list.
 */
function signInFile(host: string, port: number): string {
  return path.join(paths.dataDir, "web-signin", `${encodeURIComponent(host)}-${port}.json`)
}

function writeSignIn(record: SignInRecord): void {
  const file = signInFile(record.host, record.port)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  // A new file renamed into place: the token is never inside a file that
  // might already be readable by others.
  const temporary = `${file}.${process.pid}.tmp`
  fs.rmSync(temporary, { force: true })
  fs.writeFileSync(temporary, JSON.stringify(record), { mode: 0o600, flag: "wx" })
  fs.renameSync(temporary, file)
}

export function registerWebInstance({ token, ...entry }: WebInstanceRecord & { token?: string }): void {
  if (token) writeSignIn({ ...entry, token })
  const all = pruneWebInstances().filter((e) => !(e.host === entry.host && e.port === entry.port))
  all.push(entry)
  writeAll(all)
}

export function unregisterWebInstance(host: string, port: number): void {
  fs.rmSync(signInFile(host, port), { force: true })
  writeAll(pruneWebInstances().filter((e) => !(e.host === host && e.port === port)))
}

export function listWebInstances(projectRoot?: string): WebInstanceRecord[] {
  const all = pruneWebInstances()
  if (!projectRoot) return all
  const norm = path.resolve(projectRoot)
  return all.filter((e) => path.resolve(e.projectRoot) === norm)
}

/** Spellings and wildcard binds that answer at the same loopback address. */
const LOOPBACK_BINDS = ["127.0.0.1", "localhost", "::1", "0.0.0.0", "::"]

/**
 * The running instance at an address, token included, for this user's own CLI.
 * Reading it takes access to an owner-only file, not just to the port.
 */
export function storedInstance(port: number, host: string): SignInRecord | undefined {
  const hosts = LOOPBACK_BINDS.includes(host) ? [host, ...LOOPBACK_BINDS.filter((h) => h !== host)] : [host]
  for (const candidate of hosts) {
    try {
      const record = JSON.parse(fs.readFileSync(signInFile(candidate, port), "utf8")) as SignInRecord
      process.kill(record.pid, 0)
      return record
    } catch {
      /* no file for this spelling, or its process has exited */
    }
  }
  return undefined
}

export function nextTaskLabel(projectRoot: string): string {
  const n = listWebInstances(projectRoot).length + 1
  return `Task ${n}`
}

export async function findFreePort(host: string, start: number, end: number): Promise<number | undefined> {
  const used = new Set(pruneWebInstances().map((e) => e.port))
  for (let port = start; port <= end; port++) {
    if (used.has(port)) continue
    const free = await portAvailable(host, port)
    if (free) return port
  }
  return undefined
}

function portAvailable(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once("error", () => resolve(false))
    server.once("listening", () => {
      server.close(() => resolve(true))
    })
    server.listen(port, host)
  })
}

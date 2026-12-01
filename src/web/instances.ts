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

/** What is on disk. The token and id stay out of the list the browser gets. */
type StoredRecord = WebInstanceRecord & { token?: string; instanceId?: string }

/**
 * One file per running instance, named for its address and process. Each is
 * written only by its owner, so there is no shared list for two instances to
 * overwrite each other in. (Older versions kept one in web-instances.json,
 * which is no longer read.)
 */
function instanceDir(): string {
  return path.join(paths.dataDir, "web-instances")
}

function instanceFile(host: string, port: number, pid: number): string {
  return path.join(instanceDir(), `${encodeURIComponent(host)}-${port}-${pid}.json`)
}

/** The instances still running. Removes the files of those that are not. */
function readRunning(): StoredRecord[] {
  let names: string[]
  try {
    names = fs.readdirSync(instanceDir()).filter((name) => name.endsWith(".json") && !name.startsWith("._"))
  } catch {
    return []
  }
  const running: StoredRecord[] = []
  for (const name of names) {
    const file = path.join(instanceDir(), name)
    let record: StoredRecord
    try {
      record = JSON.parse(fs.readFileSync(file, "utf8"))
    } catch {
      continue
    }
    try {
      process.kill(record.pid, 0)
      running.push(record)
    } catch {
      fs.rmSync(file, { force: true })
    }
  }
  return running.sort((a, b) => a.started - b.started)
}

function withoutSecrets({ token, instanceId, ...record }: StoredRecord): WebInstanceRecord {
  return record
}

export function pruneWebInstances(): WebInstanceRecord[] {
  return readRunning().map(withoutSecrets)
}

export function registerWebInstance(entry: StoredRecord): void {
  const file = instanceFile(entry.host, entry.port, entry.pid)
  fs.mkdirSync(instanceDir(), { recursive: true, mode: 0o700 })
  // A new file renamed into place: the token is never inside a file that
  // might already be readable by others.
  const temporary = `${file}.tmp`
  fs.rmSync(temporary, { force: true })
  fs.writeFileSync(temporary, JSON.stringify(entry), { mode: 0o600, flag: "wx" })
  fs.renameSync(temporary, file)
}

/** Remove this process's entry for an address. */
export function unregisterWebInstance(host: string, port: number): void {
  fs.rmSync(instanceFile(host, port, process.pid), { force: true })
}

export function listWebInstances(projectRoot?: string): WebInstanceRecord[] {
  const all = pruneWebInstances()
  if (!projectRoot) return all
  const norm = path.resolve(projectRoot)
  return all.filter((e) => path.resolve(e.projectRoot) === norm)
}

/**
 * The instance that answered /identify, token included, for this user's own
 * CLI. The id says which listener answered; reading the token takes access to
 * an owner-only file, not just to the port.
 */
export function storedInstance(port: number, instanceId: string): StoredRecord | undefined {
  return readRunning().find((e) => e.port === port && e.instanceId === instanceId)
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

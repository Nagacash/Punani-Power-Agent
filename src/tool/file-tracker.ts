import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

/**
 * What the agent has seen, and what it has changed.
 *
 * An agent that edits a file it has not read is guessing, and one that writes
 * over a change made since it looked destroys that change. So a file has to
 * be read, and still be as it was read, before it is edited or replaced.
 *
 * The same record lets a turn's changes be taken back. It covers the edit and
 * write tools only: what a shell command does is not recorded. It lives as
 * long as the session does and is not saved.
 */

interface Change {
  file: string
  /** What was there before; undefined when the file did not exist. */
  before: string | undefined
  after: string
}

const fingerprint = (content: string): string => crypto.createHash("sha256").update(content).digest("hex")

export class FileTracker {
  private readonly seen = new Map<string, string>()
  private turns: Change[][] = []
  private open = false

  noteRead(file: string, content: string): void {
    this.seen.set(path.resolve(file), fingerprint(content))
  }

  /** Why an existing file may not be changed yet, or nothing when it may. */
  problem(file: string, content: string, name: string): string | undefined {
    const known = this.seen.get(path.resolve(file))
    if (known === undefined) return `Read ${name} before changing it.`
    if (known !== fingerprint(content)) return `${name} changed on disk since it was read. Read it again, then make the change.`
    return undefined
  }

  /** The changes recorded from now on are undone together. */
  beginTurn(): void {
    this.open = false
  }

  record(file: string, before: string | undefined, after: string): void {
    if (!this.open) {
      this.turns.push([])
      this.open = true
    }
    this.turns.at(-1)!.push({ file: path.resolve(file), before, after })
    this.noteRead(file, after)
  }

  /**
   * Take back the file changes of the last turn that made any.
   *
   * A file that no longer holds what the agent wrote has been changed by
   * someone since, so it is left alone and reported.
   */
  undo(): { restored: string[]; skipped: string[] } | undefined {
    const changes = this.turns.pop()
    this.open = false
    if (!changes) return undefined
    const restored = new Set<string>()
    const skipped = new Set<string>()
    for (const change of [...changes].reverse()) {
      if (skipped.has(change.file)) continue
      let current: string | undefined
      try {
        current = fs.readFileSync(change.file, "utf8")
      } catch {
        current = undefined
      }
      if (current !== change.after) {
        skipped.add(change.file)
        continue
      }
      if (change.before === undefined) {
        fs.unlinkSync(change.file)
        this.seen.delete(change.file)
      } else {
        fs.writeFileSync(change.file, change.before)
        this.noteRead(change.file, change.before)
      }
      restored.add(change.file)
    }
    return { restored: [...restored].filter((file) => !skipped.has(file)), skipped: [...skipped] }
  }

  /** Forget everything: a new conversation has read nothing. */
  reset(): void {
    this.seen.clear()
    this.turns = []
    this.open = false
  }
}

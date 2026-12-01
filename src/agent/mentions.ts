import fs from "node:fs"
import { ensureInsideProject } from "../tool/fsutil.js"
import type { FileTracker } from "../tool/file-tracker.js"
import type { PermissionEngine } from "./permission.js"

const MAX_FILE_BYTES = 100_000
const MAX_FILES = 10

/**
 * Attach the files a message names with "@".
 *
 * "look at @src/app.ts" sends the file along, so the model does not have to
 * spend a step reading it. Only a text file in the project is attached, and
 * never one the read rules deny. Anything else stays as it was typed.
 */
export function expandMentions(
  text: string,
  projectRoot: string,
  permissions?: PermissionEngine,
  files?: FileTracker,
): { content: string; attached: string[]; skipped: string[] } {
  const attached: string[] = []
  const skipped: string[] = []
  const blocks: string[] = []

  for (const [, raw] of text.matchAll(/(?:^|\s)@([^\s@]+)/g)) {
    // "see @notes.txt." ends a sentence; the dot is not part of the name.
    const names = [raw!, raw!.replace(/[.,:;!?)\]'"]+$/, "")]
    for (const name of names) {
      let target: { absolute: string; relative: string }
      let stat: fs.Stats
      try {
        target = ensureInsideProject(projectRoot, name)
        stat = fs.statSync(target.absolute)
      } catch {
        continue
      }
      if (!stat.isFile() || attached.includes(target.relative)) break
      const denied = permissions?.decide("read", target.relative).effect === "deny"
      const bytes = denied || stat.size > MAX_FILE_BYTES ? undefined : fs.readFileSync(target.absolute)
      if (!bytes || bytes.includes(0) || attached.length >= MAX_FILES) {
        skipped.push(`${target.relative} (${denied ? "a read rule denies it" : "too large, not text, or too many files"})`)
        break
      }
      const content = bytes.toString("utf8")
      files?.noteRead(target.absolute, content)
      attached.push(target.relative)
      blocks.push(`<file path="${target.relative}">\n${content}\n</file>`)
      break
    }
  }

  return { content: blocks.length ? `${text}\n\n${blocks.join("\n\n")}` : text, attached, skipped }
}

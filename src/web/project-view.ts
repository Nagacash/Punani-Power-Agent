import fs from "node:fs"
import path from "node:path"
import { execFile } from "node:child_process"
import { ensureInsideProject } from "../tool/fsutil.js"

/**
 * What the web page's Files and Changes views are allowed to see.
 *
 * Read-only, inside the project, and nothing hidden: dot files hold keys and
 * tokens, and neither view is needed to look at them.
 */

const MAX_FILE_BYTES = 300_000
const MAX_DIFF_CHARS = 400_000
const MAX_ENTRIES = 1000

const hidden = (relative: string): boolean => relative.split(/[\\/]/).some((part) => part.startsWith("."))

/** The file on disk for a project path, or an error when it may not be shown. */
function visible(root: string, requested: string): string {
  const { absolute } = ensureInsideProject(root, requested || ".")
  // Checked on the name and on where a link leads.
  const named = path.relative(path.resolve(root), absolute)
  const real = path.relative(fs.realpathSync(root), fs.realpathSync(absolute))
  if (hidden(named) || hidden(real)) throw new Error("hidden files are not shown")
  return absolute
}

export type Listing = { path: string; entries: { name: string; dir: boolean }[] }
export type FileText = { path: string; text: string }

export function viewPath(root: string, requested: string): Listing | FileText {
  const absolute = visible(root, requested)
  const relative = path.relative(path.resolve(root), absolute).split(path.sep).join("/")
  const stat = fs.statSync(absolute)
  if (stat.isDirectory()) {
    const entries = fs
      .readdirSync(absolute, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith("."))
      .map((entry) => ({ name: entry.name, dir: entry.isDirectory() }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
      .slice(0, MAX_ENTRIES)
    return { path: relative, entries }
  }
  // A pipe or a device would never finish being read.
  if (!stat.isFile()) throw new Error("not a regular file")
  if (stat.size > MAX_FILE_BYTES) throw new Error("this file is too large to show here")
  const bytes = fs.readFileSync(absolute)
  if (bytes.includes(0)) throw new Error("this is a binary file")
  return { path: relative, text: bytes.toString("utf8") }
}

function git(root: string, args: string[]): Promise<string> {
  // A repository's own config can name programs for git to run. Not for a look.
  const safe = ["-c", "core.fsmonitor=false", "-c", "core.quotePath=false"]
  return new Promise((resolve, reject) => {
    execFile("git", [...safe, ...args], { cwd: root, timeout: 15_000, maxBuffer: 20_000_000 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    )
  })
}

export async function uncommittedChanges(root: string): Promise<{ diff: string; untracked: string[] }> {
  const only = ["--", ".", ":(exclude,glob)**/.*", ":(exclude,glob)**/.*/**"]
  const diff = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--relative"]
  try {
    await git(root, ["rev-parse", "--is-inside-work-tree"])
  } catch {
    throw new Error("this folder is not a git repository, so there are no changes to compare")
  }
  // A repository with no commit yet has no HEAD to compare with.
  const text = await git(root, [...diff, "HEAD", ...only]).catch(() => git(root, [...diff, ...only]))
  const untracked = (await git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."]))
    .split("\0")
    .filter((name) => name && !hidden(name))
    .slice(0, MAX_ENTRIES)
  return {
    diff: text.length > MAX_DIFF_CHARS ? `${text.slice(0, MAX_DIFF_CHARS)}\n… the rest is not shown` : text,
    untracked,
  }
}

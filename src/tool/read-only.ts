import path from "node:path"
import { ensureInsideProject } from "./fsutil.js"

/**
 * Which shell commands can run without asking.
 *
 * A list of dangerous commands can never be complete: any interpreter can
 * delete a file. So this works the other way round. A command goes through
 * only when every part of it is on a short list of programs that read, and
 * every path it names stays in the project. Anything this cannot follow with
 * certainty asks. A false "no" costs one prompt. A false "yes" can cost work.
 */

/** Redirects that write nothing: to /dev/null, or stderr into stdout. */
const HARMLESS_REDIRECT = /(^|\s)(?:2>&1|[12]?>\s*\/dev\/null)(?=\s|;|\||&|$)/g

export function withoutHarmlessRedirects(command: string): string {
  return command.replace(HARMLESS_REDIRECT, "$1")
}

/** Substitution, redirection, grouping, escapes and new lines. */
const SHELL_SYNTAX = /[`$(){}<>\\\n\r]/

/** A program, and the arguments that would let it write, run or leave the project. */
const READERS: Record<string, RegExp | null> = {
  basename: null,
  cat: null,
  cut: null,
  diff: /^(-[a-zA-Z]*r|--recursive)/,
  dirname: null,
  du: null,
  echo: null,
  find: /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls|follow|L|H|files0-from)$/,
  grep: /^(-[a-zA-Z]*[RS]|--dereference-recursive)/,
  head: null,
  ls: null,
  pwd: null,
  stat: null,
  tail: null,
  true: null,
  wc: null,
  which: null,
}

const GIT_READERS = new Set(["blame", "diff", "log", "ls-files", "rev-parse", "show", "status"])
const GIT_UNSAFE = /^--(ou|ext|textc|no-index)/

export function isReadOnlyCommand(command: string, projectRoot: string, workdir: string): boolean {
  const plain = withoutHarmlessRedirects(command).trim()
  if (!plain || SHELL_SYNTAX.test(plain)) return false
  if (!staysInside(projectRoot, workdir)) return false
  // Splitting inside a quoted string leaves a quote unbalanced, which is refused.
  return plain.split(/&&|\|\||;|\|/).every((part) => isReader(part, projectRoot, workdir))
}

function isReader(part: string, projectRoot: string, workdir: string): boolean {
  const word = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g
  if (part.replace(word, "").trim() !== "") return false
  const words = part.match(word) ?? []
  // A single "&" starts a second command in the background. An unquoted glob
  // can match a link, or "..", that was never checked.
  if (words.some((entry) => /[&*?[]/.test(entry.replace(/"[^"]*"|'[^']*'/g, "")))) return false

  // The shell removes the quotes, so the checks see what the program will.
  const [program, ...args] = words.map((entry) => entry.replace(/["']/g, ""))
  if (program === undefined) return false

  let unsafe: RegExp | null
  if (program === "git") {
    if (!GIT_READERS.has(args[0] ?? "")) return false
    unsafe = GIT_UNSAFE
  } else {
    if (!Object.hasOwn(READERS, program)) return false
    unsafe = READERS[program]!
  }

  return args.every((arg) => {
    if (unsafe?.test(arg) || arg.startsWith("--files0-from")) return false
    // A flag may carry a path after "=", or glued to it, as in -f/etc/passwd.
    if (arg.startsWith("-") && arg.includes("/")) return false
    const value = arg.startsWith("-") ? arg.slice(arg.indexOf("=") + 1) : arg
    // zsh expands "~" and "=name" into paths elsewhere.
    if (/^[~=/]/.test(value) || value.split("/").includes("..")) return false
    return staysInside(projectRoot, path.resolve(workdir, value))
  })
}

/** True when the path, with its links followed, is still in the project. */
function staysInside(projectRoot: string, target: string): boolean {
  try {
    ensureInsideProject(projectRoot, target)
    return true
  } catch {
    return false
  }
}

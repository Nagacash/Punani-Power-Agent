import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { paths } from "../core/paths.js"
import { redact } from "../core/redact.js"

/** Where the whole of a cut tool result is kept, so the model can read the rest. */
export const outputDir = (): string => path.join(paths.dataDir, "tool-output")

const KEPT_FOR_MS = 7 * 24 * 60 * 60 * 1000

/** `read` pages by lines, so a saved line longer than this is folded into several. */
const FOLD_AT = 1_000
const LONG_LINE = new RegExp(`[^\\n]{${FOLD_AT}}`, "gu")

/**
 * Cut a tool result down to what the model can take, about a quarter of its
 * context. The start and the end stay: they hold the command's first output
 * and how it finished.
 */
export function fitOutput(output: string, tool: string, contextWindow = 32_000): string {
  // A token is about four characters, so a quarter of the window in tokens
  // is the window's size in characters.
  const limit = Math.min(100_000, Math.max(8_000, contextWindow))
  if (output.length <= limit) return output
  const half = Math.floor(limit / 2) - 200
  // What `read` cut is already in a file.
  const file = tool === "read" ? undefined : save(output)
  const rest = file
    ? `The whole output is in ${file}: read it with offset and limit. Lines over ${FOLD_AT} characters are folded there.`
    : "Search, or read a smaller part to see them."
  return `${output.slice(0, half)}\n\n[${output.length - half * 2} characters left out. ${rest}]\n\n${output.slice(-half)}`
}

/** Write the output to a file of its own. Nothing is lost if that fails, beyond the saved copy. */
function save(output: string): string | undefined {
  try {
    const dir = outputDir()
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    for (const name of fs.readdirSync(dir)) {
      const old = path.join(dir, name)
      // Another run can remove a file between the listing and here.
      const stat = fs.statSync(old, { throwIfNoEntry: false })
      if (stat && Date.now() - stat.mtimeMs > KEPT_FOR_MS) fs.rmSync(old, { force: true })
    }
    const file = path.join(dir, `${crypto.randomUUID()}.txt`)
    fs.writeFileSync(file, redact(output).replace(LONG_LINE, "$&\n"), { mode: 0o600 })
    return file
  } catch {
    return undefined
  }
}

import fs from "node:fs"
import { diffStats, diffLines } from "./diff.js"
import { ToolError, ensureInsideProject, readTextFile } from "./fsutil.js"
import { declinedResult, type Tool, type ToolContext, type ToolResult } from "./types.js"

function mustBeKnown(context: ToolContext, target: { absolute: string; relative: string }, content: string): void {
  const problem = context.files?.problem(target.absolute, content, target.relative)
  if (problem) throw new ToolError(problem)
}

/** Create a file or replace its whole content. */
export const writeTool: Tool = {
  name: "write",
  description:
    "Create a new file or replace the entire content of an existing file. " +
    "For small changes to an existing file prefer `edit`.",
  permissionAction: "write",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path, relative to the project root." },
      content: { type: "string", description: "The full new content of the file." },
    },
    required: ["path", "content"],
  },
  async run(args: any, context: ToolContext): Promise<ToolResult> {
    const target = ensureInsideProject(context.projectRoot, String(args.path))
    const content = String(args.content ?? "")
    const existed = fs.existsSync(target.absolute)
    const previous = existed ? readTextFile(target.absolute) : ""
    if (existed) mustBeKnown(context, target, previous)

    // Show the user the exact change before anything is written.
    context.previewDiff(target.relative, previous, content)

    // A new file goes through. Replacing a file that is already there can
    // lose what was in it, so that asks.
    const outcome = await context.requestPermission({
      action: existed ? "write-destructive" : "write",
      resource: target.relative,
      summary: existed ? `Replace ${target.relative}` : `Create ${target.relative}`,
      detail: existed
        ? `Overwrites ${previous.split("\n").length} lines with ${content.split("\n").length} lines.`
        : `Creates a new file with ${content.split("\n").length} lines.`,
      destructive: existed,
      alwaysPatterns: [target.relative],
    })
    if (!outcome.granted) {
      return declinedResult(`to write ${target.relative}`, outcome)
    }

    // The file can change while a permission prompt waits.
    if (existed) mustBeKnown(context, target, readTextFile(target.absolute))
    const applied = await context.mutate({
      path: target.absolute,
      content,
      previous: existed ? previous : undefined,
      reason: existed ? "update" : "create",
    })
    if (!applied.applied) {
      return {
        output: `The change to ${target.relative} was not applied${applied.reason ? `: ${applied.reason}` : "."}`,
        isError: true,
      }
    }
    context.files?.record(target.absolute, existed ? previous : undefined, content)
    const stats = diffStats(previous, content)
    return {
      output: `${existed ? "Updated" : "Created"} ${target.relative} (+${stats.additions} -${stats.deletions})`,
      meta: { path: target.relative, additions: stats.additions, deletions: stats.deletions },
    }
  },
}

/** Replace an exact string inside an existing file. */
export const editTool: Tool = {
  name: "edit",
  description:
    "Replace a string in a file. Copy oldString from the file, including whitespace. " +
    "The user reviews a diff before the change is written.",
  permissionAction: "edit",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path, relative to the project root." },
      oldString: { type: "string", description: "Exact text to replace." },
      newString: { type: "string", description: "Replacement text." },
      replaceAll: { type: "boolean", description: "Replace every occurrence instead of the first." },
    },
    required: ["path", "oldString", "newString"],
  },
  async run(args: any, context: ToolContext): Promise<ToolResult> {
    const target = ensureInsideProject(context.projectRoot, String(args.path))
    if (!fs.existsSync(target.absolute)) {
      throw new ToolError(`file not found: ${target.relative}. Use write to create it.`)
    }
    const oldString = String(args.oldString ?? "")
    const newString = String(args.newString ?? "")
    if (oldString === newString) {
      throw new ToolError("oldString and newString are identical, so there is nothing to change.")
    }
    if (oldString === "") {
      throw new ToolError("oldString must not be empty. Use write to create or replace a file.")
    }

    const content = readTextFile(target.absolute)
    mustBeKnown(context, target, content)
    const exact = countOccurrences(content, oldString)
    const loose = exact === 0 ? matchLines(content, oldString, newString) : undefined
    const occurrences = loose?.spans.length ?? exact
    if (occurrences === 0) {
      throw new ToolError(
        `oldString was not found in ${target.relative}. It must match exactly, including whitespace and indentation.`,
      )
    }
    if (occurrences > 1 && args.replaceAll !== true) {
      throw new ToolError(
        `oldString appears ${occurrences} times in ${target.relative}. Add more surrounding context, or set replaceAll to true.`,
      )
    }

    const updated = loose
      ? replaceSpans(content, loose.spans.slice(0, args.replaceAll === true ? undefined : 1))
      : args.replaceAll === true
        ? content.split(oldString).join(newString)
        : content.slice(0, content.indexOf(oldString)) + newString + content.slice(content.indexOf(oldString) + oldString.length)

    // Show the user the exact change before anything is written.
    context.previewDiff(target.relative, content, updated)

    // A surgical change goes through. A change that takes a third of the
    // file with it is a rewrite, not an edit, and that asks.
    const destructive = isRewrite(content, updated)
    const outcome = await context.requestPermission({
      action: destructive ? "edit-destructive" : "edit",
      resource: target.relative,
      summary: `Edit ${target.relative}`,
      detail: describeEdit(target.relative, content, updated, occurrences),
      destructive,
      alwaysPatterns: [target.relative],
    })
    if (!outcome.granted) {
      return declinedResult(`to edit ${target.relative}`, outcome)
    }

    mustBeKnown(context, target, readTextFile(target.absolute))
    const applied = await context.mutate({
      path: target.absolute,
      content: updated,
      previous: content,
      reason: "edit",
    })
    if (!applied.applied) {
      return {
        output: `The change to ${target.relative} was not applied${applied.reason ? `: ${applied.reason}` : "."}`,
        isError: true,
      }
    }
    context.files?.record(target.absolute, content, updated)
    const stats = diffStats(content, updated)
    return {
      output: `Edited ${target.relative} (+${stats.additions} -${stats.deletions}, ${occurrences} replacement${occurrences === 1 ? "" : "s"})${loose ? ". oldString differed from the file in whitespace or punctuation" : ""}`,
      meta: { path: target.relative, additions: stats.additions, deletions: stats.deletions },
    }
  },
}

/** Ways of reading a line, from closest to most forgiving. */
const READINGS: Array<(line: string) => string> = [
  (line) => line.trimEnd(),
  (line) => line.trim(),
  (line) =>
    line
      .trim()
      .replace(/[\u2010-\u2015\u2212]/g, "-")
      .replace(/[\u2018-\u201b]/g, "'")
      .replace(/[\u201c-\u201f]/g, '"')
      .replace(/[\u00a0\u2000-\u200a\u3000]/g, " "),
]

interface Span {
  start: number
  end: number
  text: string
}

/**
 * Find oldString as whole lines when it is not in the file as written, and
 * give newString the file's indentation and line ends.
 */
function matchLines(content: string, oldString: string, newString: string): { spans: Span[] } | undefined {
  const file = content.split("\n")
  const wanted = oldString.replace(/\r?\n$/, "").split("\n")
  if (wanted.every((line) => line.trim() === "")) return undefined
  const indent = (line: string) => line.slice(0, line.length - line.trimStart().length)
  const offsets = [0]
  for (const line of file) offsets.push(offsets.at(-1)! + line.length + 1)

  for (const read of READINGS) {
    const target = wanted.map(read)
    const spans: Span[] = []
    for (let i = 0; i + wanted.length <= file.length; i++) {
      if (!target.every((line, j) => read(file[i + j]!) === line)) continue
      const indents = new Map<string, string>()
      wanted.forEach((line, j) => {
        if (line.trim() && !indents.has(indent(line))) indents.set(indent(line), indent(file[i + j]!))
      })
      const [first] = indents
      const cr = file[i]!.endsWith("\r") ? "\r" : ""
      const lines = newString.replace(/\r?\n$/, "").split(/\r?\n/)
      const text = lines
        .map((line) => {
          if (!line.trim()) return line
          const own = indent(line)
          const theirs =
            indents.get(own) ??
            (first && own.startsWith(first[0]) ? first[1] + own.slice(first[0].length) : own)
          return theirs + line.slice(own.length)
        })
        .join(cr + "\n")
      // The match ends before the last line's line end, which stays as it is.
      // A deleted block takes its line end with it.
      const end =
        newString === "" && oldString.endsWith("\n")
          ? offsets[i + wanted.length]!
          : offsets[i + wanted.length]! - 1 - (file[i + wanted.length - 1]!.endsWith("\r") ? 1 : 0)
      spans.push({ start: offsets[i]!, end, text: newString === "" ? "" : text })
      i += wanted.length - 1
    }
    if (spans.length) return { spans }
  }
  return undefined
}

function replaceSpans(content: string, spans: Span[]): string {
  let updated = content
  for (const span of [...spans].reverse()) {
    updated = updated.slice(0, span.start) + span.text + updated.slice(span.end)
  }
  return updated
}

/**
 * True when a change takes so much of the file with it that it is a
 * rewrite rather than an edit.
 *
 * A rewrite can lose work the user cared about, so it asks. A line here and
 * a line there does not.
 */
export function isRewrite(before: string, after: string): boolean {
  const { deletions } = diffStats(before, after)
  if (deletions === 0) return false
  const lines = before.split("\n").length
  if (lines < 10) {
    return deletions >= Math.max(2, Math.ceil(lines * 0.6))
  }
  return deletions > 30 || deletions > lines / 3
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === "") return 0
  let count = 0
  let index = haystack.indexOf(needle)
  while (index !== -1) {
    count++
    index = haystack.indexOf(needle, index + needle.length)
  }
  return count
}

/**
 * A one-line summary of an edit.
 *
 * The full diff is already shown on the tool card, so the permission prompt
 * only needs the shape of the change, not a second copy of it.
 */
export function describeEdit(_relative: string, before: string, after: string, occurrences: number): string {
  const { additions, deletions } = diffLines(before, after)
  const scope = occurrences > 1 ? ` in ${occurrences} places` : ""
  return `${additions} line${additions === 1 ? "" : "s"} added, ${deletions} removed${scope}. The diff is shown above.`
}

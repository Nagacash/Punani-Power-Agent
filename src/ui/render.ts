import { style, symbol, truncate, visibleWidth } from "./theme.js"
import { logoLines } from "./logo.js"
import { LOGO } from "./logo.js"
import type { ModelInfo } from "../provider/types.js"
import { formatCost, isFree } from "../provider/types.js"

/**
 * Rendering helpers.
 *
 * Everything here writes plain text with ANSI colour, so the output stays
 * readable when piped to a file.
 */

const columns = (): number => process.stdout.columns || 80

/** Columns the mark takes, with its margins. */
const MARK_WIDTH = LOGO[0]!.length + 4

/** Text goes beside the mark when there is room for it, otherwise under it. */
const beside = (): boolean => columns() >= MARK_WIDTH + 40

/**
 * The opening header: name, session, place and model. The mark is drawn beside
 * them the first time; after that the header stays three lines.
 */
export function banner(title: string, session: string, place: string, model: string, mark = true): void {
  if (!mark) {
    const head = `${style.gold(">_")} ${style.bold(style.white(title))} ${style.gray(`session ${session}`)}`
    process.stdout.write(`\n ${head}\n   ${place}\n   ${model}\n\n`)
    return
  }
  // The path is never shortened: it is how the user checks where the app works.
  const text = [style.bold(style.white(title)), style.gray(`session ${session}`), "", place, model]
  const top = Math.floor((LOGO.length - text.length) / 2)
  const rows = beside()
    ? LOGO.map((row, index) => ` ${style.gold(row)}   ${text[index - top] ?? ""}`)
    : [...LOGO.map((row) => ` ${style.gold(row)}`), "", ...text.map((line) => `   ${line}`)]
  process.stdout.write(`\n${rows.join("\n")}\n\n`)
}

/** The model, for the header. Details are left out when the window is narrow. */
export function modelSummary(model: ModelInfo, providerName: string): string {
  const ctx = model.contextWindow >= 1_000_000
    ? `${(model.contextWindow / 1_000_000).toFixed(1)}M`
    : `${Math.round(model.contextWindow / 1000)}k`
  const parts = [model.name, providerName, ctx, formatCost(model.cost)]
  if (!model.toolSupport) parts.splice(2, 0, "no tool support")
  while (parts.length > 1 && parts.join(" · ").length > columns() - (beside() ? MARK_WIDTH : 4)) parts.pop()
  return parts.map((part, index) => (index === 0 ? style.bold(part) : style.gray(part))).join(style.gray(" · "))
}

/** What the user typed, marked with a gold bar. */
export function userLine(text: string): void {
  const bar = style.gold("┃")
  // Wrapped here at word breaks, so every row gets the bar.
  const rows = new RegExp(`.{1,${Math.max(20, columns() - 4)}}(\\s|$)|\\S+?(\\s|$)`, "g")
  const lines = text.split("\n").flatMap((line) => line.match(rows)?.filter(Boolean) ?? [""])
  process.stdout.write(`\n${lines.map((line) => ` ${bar} ${line.trimEnd()}`).join("\n")}\n\n`)
}

/**
 * Swap the terminal's own echo of the prompt for the marked block. Left alone
 * when the rows cannot be counted for certain, so no other output is erased.
 */
export function restyleEcho(typed: string): void {
  if (!process.stdout.isTTY || !/^[\x20-\x7e\n]*$/.test(typed)) return
  const rows = typed
    .split("\n")
    .reduce((sum, line, i) => sum + Math.max(1, Math.ceil((line.length + (i ? 0 : 2)) / columns())), 0)
  if (rows >= (process.stdout.rows || 24)) return
  process.stdout.write(`\x1b[${rows}A\r\x1b[J`)
  userLine(typed)
}

export function assistantLine(text: string): void {
  for (const line of text.split("\n")) {
    process.stdout.write(`${style.blue(symbol.arrow)} ${line}\n`)
  }
}

export function infoLine(text: string): void {
  process.stdout.write(`${style.gray("·")} ${style.gray(text)}\n`)
}

export function warnLine(text: string): void {
  process.stdout.write(`${style.yellow(symbol.warn)} ${text}\n`)
}

export function errorLine(text: string): void {
  process.stdout.write(`${style.red(symbol.cross)} ${text}\n`)
}

export function successLine(text: string): void {
  process.stdout.write(`${style.green(symbol.check)} ${text}\n`)
}

/** How long a turn took, in a few characters. */
export function formatElapsed(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (ms < 1000) return "<1s"
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/** What a finished call did, in a few characters. */
function outcome(tool: string, output: string, isError: boolean): string {
  if (isError) return "✖ failed"
  const lines = output.split("\n").length
  if (tool === "write" || tool === "edit") return /\+\d+ -\d+/.exec(output)?.[0] ?? "✔"
  if (tool === "todo") return /^(\d+ of \d+)/.exec(output)?.[1] ?? "✔"
  if (tool === "read") return /\((\d+ lines)\)/.exec(output)?.[1] ?? "✔"
  if (tool === "glob") return output.startsWith("No files") ? "none" : `${lines} file(s)`
  if (tool === "grep") return output.startsWith("No matches") ? "none" : `${lines} match(es)`
  return "✔"
}

/** One finished tool call: name, target, and the result on the right. */
export function toolLine(
  tool: string,
  args: Record<string, unknown> | undefined,
  output: string,
  isError: boolean,
): void {
  const result = outcome(tool, output, isError)
  const name = tool.padEnd(6)
  const room = Math.max(10, columns() - name.length - result.length - 8)
  const target = String(args?.path ?? args?.command ?? args?.pattern ?? "").split("\n")[0]!
  const detail = truncate(target, room)
  const gap = " ".repeat(Math.max(2, room - detail.length + 2))
  const shown = isError ? style.red(result) : style.green(result)
  process.stdout.write(`  ${style.gold("◆")} ${style.bold(name)} ${style.gray(detail)}${gap}${shown}\n`)
  // The line says enough for the file tools. Everything else shows its output.
  if (isError || !["read", "write", "edit", "glob", "grep"].includes(tool)) {
    // A task list is only useful whole, and its count is already on the line.
    if (tool === "todo" && !isError) toolResultLine(output.split("\n").slice(1).join("\n"), false, Infinity)
    else toolResultLine(output, isError)
  }
}

/** The first lines of what a tool returned. */
function toolResultLine(output: string, isError: boolean, most = 6): void {
  const lines = output.split("\n")
  const preview = lines.slice(0, most).join("\n")
  const rest = lines.length > most ? `\n${style.gray(`… ${lines.length - most} more lines`)}` : ""
  const body = `${style.gray("  │")} ${preview.replace(/\n/g, `\n${style.gray("  │")} `)}${rest}`
  process.stdout.write(`${isError ? style.red(body) : body}\n`)
}

/** Shown above the prompt: where the app works and what it may do. */
export function statusLine(place: string, asks: string, contextPercent: number, cost: number): void {
  const rest = ` · ${asks} · ctx ${contextPercent}% · $${cost.toFixed(2)}`
  process.stdout.write(`\n ${style.gold(place)}${style.gray(rest)}\n`)
}

/** The model line shown after a switch. */
export function modelBanner(model: ModelInfo, providerName: string): void {
  process.stdout.write(`${style.gray("model")} ${modelSummary(model, providerName)}\n`)
}

/** A table of models, used by /models. */
export function modelTable(models: ModelInfo[], providerName: (id: string) => string): void {
  if (models.length === 0) {
    infoLine("No models found.")
    return
  }
  const rows = models.map((model) => [
    model.id,
    providerName(model.providerID),
    model.contextWindow >= 1000 ? `${Math.round(model.contextWindow / 1000)}k` : String(model.contextWindow),
    model.toolSupport ? "yes" : "no",
    model.status,
    model.cost.unknown || isFree(model)
      ? formatCost(model.cost)
      : `$${model.cost.input.toFixed(2)}/$${model.cost.output.toFixed(2)}`,
  ])
  const headers = ["MODEL", "PROVIDER", "CTX", "TOOLS", "STATUS", "COST/1M"]
  const widths = headers.map((header, index) =>
    Math.max(visibleWidth(header), ...rows.map((row) => visibleWidth(row[index] ?? ""))),
  )
  process.stdout.write(`  ${style.gray(headers.map((h, i) => h.padEnd(widths[i]!)).join("  "))}\n`)
  for (const row of rows) {
    const status = row[4] === "active" ? style.green(row[4]!) : style.yellow(row[4]!)
    const tools = row[3] === "yes" ? style.green(row[3]!) : style.red(row[3]!)
    const cells = [
      style.white(row[0]!),
      style.gold(row[1]!),
      style.gray(row[2]!),
      tools,
      status,
      style.gray(row[5]!),
    ]
    process.stdout.write(`  ${cells.map((cell, i) => cell.padEnd(widths[i]!)).join("  ")}\n`)
  }
}

import assert from "node:assert/strict"
import { test } from "node:test"

// Colour is decided when the theme loads, so the terminal is faked first.
Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true })
Object.defineProperty(process.stdout, "columns", { value: 80, configurable: true })
delete process.env.NO_COLOR
const { banner, formatElapsed } = await import("../src/ui/render.ts")
const { renderDiff } = await import("../src/ui/prompt.ts")
const { LOGO } = await import("../src/ui/logo.ts")

function printed(draw: () => void): string {
  let output = ""
  const write = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: any) => {
    output += String(chunk)
    return true
  }) as typeof process.stdout.write
  try {
    draw()
  } finally {
    process.stdout.write = write
  }
  return output
}

test("the short header leaves the mark out and keeps the rest", () => {
  const output = printed(() => banner("Punani powerd", "abc", "/work/app", "Mock · free", false))
  for (const text of ["Punani powerd", "session abc", "/work/app", "Mock · free"]) assert.ok(output.includes(text), text)
  assert.ok(!output.includes(LOGO[6]!))
  assert.ok(output.trim().split("\n").length <= 3)
})

test("changed lines in a diff have a background across the window", () => {
  const output = printed(() => renderDiff("a.ts", "same\n\told\n", "same\n\tnew\n"))
  const rows = output.split("\n")
  const added = rows.find((row) => row.includes("new"))!
  const removed = rows.find((row) => row.includes("old"))!
  assert.match(added, /\x1b\[48;5;22m/)
  assert.match(removed, /\x1b\[48;5;52m/)
  assert.equal(added.replace(/\x1b\[[0-9;]*m/g, "").length, 79)
})

test("elapsed time reads at a glance", () => {
  assert.equal(formatElapsed(400), "<1s")
  assert.equal(formatElapsed(12_300), "12s")
  assert.equal(formatElapsed(125_000), "2m 5s")
})

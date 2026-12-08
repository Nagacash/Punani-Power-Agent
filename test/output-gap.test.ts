import assert from "node:assert/strict"
import { test } from "node:test"
import { onEvent } from "../src/cli/repl.ts"
import { formatTaskSummary } from "../src/agent/task-summary.ts"

function capture(run: () => void): string {
  let output = ""
  const write = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: unknown) => ((output += String(chunk)), true)) as typeof process.stdout.write
  try {
    run()
  } finally {
    process.stdout.write = write
  }
  return output
}

test("blank lines from the model do not leave a gap", () => {
  const output = capture(() => {
    for (let i = 0; i < 6; i++) onEvent({ type: "reasoning", text: `step ${i}\n\n\n` })
    for (let i = 0; i < 20; i++) onEvent({ type: "reasoning", text: "\n" })
    onEvent({ type: "assistant_text", partial: true, text: "\n\n\n" })
    onEvent({ type: "assistant_text", partial: true, text: "\n\nDone.\n" })
  })
  assert.doesNotMatch(output, /\n[ \t]*\n[ \t]*\n/)
  assert.match(output, /Done\./)
})

test("a file changed twice is counted once", () => {
  assert.match(formatTaskSummary({ changed: ["a.js", "a.js"], commands: [] }), /touched 1 file\(s\): a\.js$/)
})

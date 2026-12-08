import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

type Part = { code: boolean; lang: string; text: string }
const page = fs.readFileSync(new URL("../src/web/ui.html", import.meta.url), "utf8")
const start = page.indexOf("function segments(text) {")
const end = page.indexOf("/** Show a reply:", start)
const segments = new Function(`${page.slice(start, end)}; return segments`)() as (text: string) => Part[]

test("fenced code is split from the prose around it", () => {
  assert.deepEqual(segments("Done:\n\n```js\nconst a = '**x**'\n```\nBye"), [
    { code: false, lang: "", text: "Done:\n" },
    { code: true, lang: "js", text: "const a = '**x**'" },
    { code: false, lang: "", text: "Bye" },
  ])
})

test("a fence still streaming in is already code", () => {
  assert.deepEqual(segments("```bash\nnpm test"), [{ code: true, lang: "bash", text: "npm test" }])
})

test("a longer fence keeps the shorter ones inside it", () => {
  assert.equal(segments("````md\n```js\nx\n```\n````")[0]!.text, "```js\nx\n```")
})

test("an indented fence loses its indent, the code keeps its own", () => {
  assert.equal(segments("  ```py\n  if x:\n      y\n  ```")[0]!.text, "if x:\n    y")
})

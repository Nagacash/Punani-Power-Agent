import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

test("a narrow window hides the chat column, never the preview pane", () => {
  const page = fs.readFileSync(new URL("../src/web/ui.html", import.meta.url), "utf8")
  // The pane is also a .col, so the rule has to leave it out.
  assert.match(page, /<div class="col pane"/)
  assert.match(page, /\.preview-mobile \.col:not\(\.pane\) \{ display: none; \}/)
  assert.doesNotMatch(page, /\.preview-mobile \.col \{ display: none/)
})

test("the preview frame is white, so a page with no background stays readable", () => {
  const page = fs.readFileSync(new URL("../src/web/ui.html", import.meta.url), "utf8")
  assert.match(page, /\.pane iframe \{[^}]*background: #fff;/)
})

test("removed lines in a diff are styled by the class they are given", () => {
  const page = fs.readFileSync(new URL("../src/web/ui.html", import.meta.url), "utf8")
  assert.match(page, /\.diff \.row\.remove \{ background/)
})

test("the address bar tells a website from a project file", () => {
  const page = fs.readFileSync(new URL("../src/web/ui.html", import.meta.url), "utf8")
  const start = page.indexOf("function webAddress(value) {")
  const source = page.slice(start, page.indexOf('$("preview-url").addEventListener', start))
  const webAddress = new Function(`${source}; return webAddress`)() as (value: string) => string
  assert.equal(webAddress("example.com"), "https://example.com")
  assert.equal(webAddress("punani.agency/docs"), "https://punani.agency/docs")
  assert.equal(webAddress("localhost:3000"), "http://localhost:3000")
  for (const file of ["index.html", "img/emblem.png", "/preview/"]) assert.equal(webAddress(file), file)
})

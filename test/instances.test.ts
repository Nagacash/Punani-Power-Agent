import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { paths } from "../src/core/paths.js"
import {
  listWebInstances,
  nextTaskLabel,
  registerWebInstance,
  storedInstance,
  unregisterWebInstance,
} from "../src/web/instances.js"

const record = (host: string, port: number, token: string, instanceId = `id-${token}`) => ({
  host,
  port,
  projectRoot: path.join(os.tmpdir(), `punani-task-test-${port}`),
  pid: process.pid,
  label: "Task 1",
  started: Date.now(),
  token,
  instanceId,
})

test("web instance registry tracks task windows", () => {
  const entry = record("127.0.0.1", 59000, "secret")
  try {
    registerWebInstance(entry)
    assert.equal(listWebInstances(entry.projectRoot).length, 1)
    assert.equal(nextTaskLabel(entry.projectRoot), "Task 2")
    assert.ok(!/secret/.test(JSON.stringify(listWebInstances())), "the list is sent to the browser")
  } finally {
    unregisterWebInstance("127.0.0.1", 59000)
  }
  assert.equal(listWebInstances(entry.projectRoot).length, 0)
  assert.equal(storedInstance(59000, "id-secret"), undefined)
})

test("one registration cannot overwrite another", () => {
  const dir = path.join(paths.dataDir, "web-instances")
  try {
    registerWebInstance(record("127.0.0.1", 59001, "first"))
    const file = fs.readdirSync(dir).find((name) => name.includes("-59001-"))
    assert.ok(file, "the first instance wrote its file")
    const before = fs.statSync(path.join(dir, file)).ino
    registerWebInstance(record("127.0.0.1", 59002, "second"))
    // No shared file is rewritten, so there is no stale copy to write back.
    assert.equal(fs.statSync(path.join(dir, file)).ino, before)
    assert.equal(storedInstance(59001, "id-first")?.token, "first")
  } finally {
    unregisterWebInstance("127.0.0.1", 59001)
    unregisterWebInstance("127.0.0.1", 59002)
  }
})

test("the token belongs to the instance that answered, not just the port", () => {
  try {
    registerWebInstance(record("::1", 59003, "six"))
    registerWebInstance(record("0.0.0.0", 59003, "four"))
    assert.equal(storedInstance(59003, "id-four")?.token, "four")
    assert.equal(storedInstance(59003, "id-six")?.token, "six")
    assert.equal(storedInstance(59003, "id-unknown"), undefined)
    assert.equal(storedInstance(59004, "id-four"), undefined)
  } finally {
    unregisterWebInstance("::1", 59003)
    unregisterWebInstance("0.0.0.0", 59003)
  }
})

test("an entry left in the old shared file is never passed on", () => {
  const legacy = path.join(paths.dataDir, "web-instances.json")
  const existed = fs.existsSync(legacy)
  const backup = existed ? fs.readFileSync(legacy, "utf8") : null
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true })
    fs.writeFileSync(legacy, JSON.stringify([record("127.0.0.1", 59005, "legacy-token")]))
    assert.ok(!JSON.stringify(listWebInstances()).includes("legacy-token"))
  } finally {
    if (backup === null) fs.rmSync(legacy, { force: true })
    else fs.writeFileSync(legacy, backup)
  }
})

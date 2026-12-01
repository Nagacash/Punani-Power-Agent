import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { paths } from "../src/core/paths.js"
import {
  listWebInstances,
  nextTaskLabel,
  pruneWebInstances,
  registerWebInstance,
  storedInstance,
  unregisterWebInstance,
} from "../src/web/instances.js"

test("web instance registry tracks task windows", () => {
  const registry = path.join(paths.dataDir, "web-instances.json")
  const backup = fs.existsSync(registry) ? fs.readFileSync(registry, "utf8") : null
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true })
    fs.writeFileSync(registry, "[]")
    const project = path.join(os.tmpdir(), "punani-task-test")
    registerWebInstance({
      host: "127.0.0.1",
      port: 4096,
      projectRoot: project,
      pid: process.pid,
      label: "Task 1",
      started: Date.now(),
    })
    assert.equal(listWebInstances(project).length, 1)
    assert.equal(nextTaskLabel(project), "Task 2")
    unregisterWebInstance("127.0.0.1", 4096)
    assert.equal(listWebInstances(project).length, 0)
    pruneWebInstances()
  } finally {
    if (backup === null) fs.rmSync(registry, { force: true })
    else fs.writeFileSync(registry, backup)
  }
})

const record = (host: string, port: number, token: string) => ({
  host,
  port,
  projectRoot: os.tmpdir(),
  pid: process.pid,
  label: "Task 1",
  started: Date.now(),
  token,
})

test("sign-in details survive a lost update of the shared list", () => {
  const registry = path.join(paths.dataDir, "web-instances.json")
  const backup = fs.existsSync(registry) ? fs.readFileSync(registry, "utf8") : null
  try {
    registerWebInstance(record("127.0.0.1", 59001, "mine"))
    // What a second process writing from a stale read leaves behind.
    fs.writeFileSync(registry, "[]")
    assert.equal(storedInstance(59001, "127.0.0.1")?.token, "mine")
    assert.ok(!fs.readFileSync(registry, "utf8").includes("mine"), "no token in the shared list")
  } finally {
    unregisterWebInstance("127.0.0.1", 59001)
    if (backup !== null) fs.writeFileSync(registry, backup)
  }
  assert.equal(storedInstance(59001, "127.0.0.1"), undefined, "stopping removes the sign-in file")
})

test("sign-in details are matched to the address, not only the port", () => {
  try {
    registerWebInstance(record("192.168.1.20", 59002, "lan"))
    assert.equal(storedInstance(59002, "127.0.0.1"), undefined)
    registerWebInstance(record("localhost", 59002, "local"))
    assert.equal(storedInstance(59002, "127.0.0.1")?.token, "local")
  } finally {
    unregisterWebInstance("192.168.1.20", 59002)
    unregisterWebInstance("localhost", 59002)
  }
})

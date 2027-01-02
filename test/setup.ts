// Loaded before every test file, so a test run leaves your own folders alone.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const base = fs.mkdtempSync(path.join(os.tmpdir(), "punani-test-"))
process.env.XDG_CONFIG_HOME = path.join(base, "config")
process.env.XDG_DATA_HOME = path.join(base, "data")
process.env.XDG_STATE_HOME = path.join(base, "state")
delete process.env.PUNANI_CONFIG
process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }))

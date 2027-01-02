import assert from "node:assert/strict"
import os from "node:os"
import { test } from "node:test"
import { paths } from "../src/core/paths.ts"

test("the tests do not use your own config, data or state folders", () => {
  for (const dir of [paths.configDir, paths.dataDir, paths.stateDir]) {
    assert.ok(dir.startsWith(os.tmpdir()), `${dir} is not a temporary folder`)
  }
})

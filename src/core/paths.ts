import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const APP_NAME = "punani-powerd"
export const APP_TITLE = "Punani powerd by Naga Codex"

/**
 * The app's folder under an XDG base directory.
 *
 * Earlier versions used the variable's value as the folder itself, so files
 * went loose into it. Someone who has them there keeps using them: the old
 * place wins only while the new one does not exist and the old one is
 * clearly this app's.
 */
export function xdgDir(env: string, fallback: string[], isOurs: (base: string) => boolean): string {
  const value = process.env[env]
  if (!value || value.trim() === "") return path.join(...fallback)
  const nested = path.join(value, APP_NAME)
  return !fs.existsSync(nested) && isOurs(value) ? value : nested
}

function holdsOurConfig(base: string): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(base, "config.json"), "utf8"))
    return Boolean(parsed?.apiKeys && parsed?.permissions)
  } catch {
    return false
  }
}

export const paths = {
  /** XDG config dir. Holds the single secure config file that also stores API keys. */
  configDir: xdgDir("XDG_CONFIG_HOME", [os.homedir(), ".config", APP_NAME], holdsOurConfig),
  /** XDG data dir. Holds session history. */
  dataDir: xdgDir("XDG_DATA_HOME", [os.homedir(), ".local", "share", APP_NAME], (base) =>
    fs.existsSync(path.join(base, "sessions", "index.json")),
  ),
  /** XDG state dir. Holds caches and the recent-model list. */
  stateDir: xdgDir("XDG_STATE_HOME", [os.homedir(), ".local", "state", APP_NAME], (base) =>
    fs.existsSync(path.join(base, "punani.log")),
  ),
  get configFile(): string {
    return process.env.PUNANI_CONFIG ?? path.join(this.configDir, "config.json")
  },
  get sessionsDir(): string {
    return path.join(this.dataDir, "sessions")
  },
  get stateFile(): string {
    return path.join(this.stateDir, "state.json")
  },
  get logFile(): string {
    return path.join(this.stateDir, "punani.log")
  },
}

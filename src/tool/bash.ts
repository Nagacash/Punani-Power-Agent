import { spawn } from "node:child_process"
import { ToolError, resolveInProject } from "./fsutil.js"
import { isReadOnlyCommand, withoutHarmlessRedirects } from "./read-only.js"
import { declinedResult, type Tool, type ToolContext, type ToolResult } from "./types.js"

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 600_000
const MAX_OUTPUT_BYTES = 256 * 1024

/** Commands that destroy data or change the machine in a way that is hard to undo. */
const DESTRUCTIVE_PATTERNS: RegExp[] = [
  // Remove paths (any invocation with a target, not only -rf).
  /\brm\s+(-[a-zA-Z]+\s+)*\S/,
  /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+clean\s+-[a-zA-Z]*f/,
  /\bgit\s+checkout\s+--/,
  /\bgit\s+push\b[^\n|;]*(\s(-f|--force)\b|\s\+[\w./-]+|--force-with-lease)/,
  /\bgit\s+branch\s+-D\b/,
  /\bmkfs\b/,
  /\bdd\s+if=.*of=/,
  /\bshutdown\b|\breboot\b|\bhalt\b/,
  /\bchmod\b[^\n|;]*\b777\b/,
  /\bchown\s+-R\b/,
  /\bkillall\b/,
  /\b(npm|pnpm|yarn)\s+publish\b/,
  /\bdocker\s+push\b/,
  /\bdocker\s+(\w+\s+)*prune\b/,
  /\bsudo\b|\bsu\s+-/,
  /\btruncate\b|\bshred\b|\bunlink\s+\S/,
  /\bfind\b[^|;]*-delete\b/,
  /\b-exec\s+rm\b/,
  /\bxargs\s+rm\b/,
  /\bcurl\b[^|]*\|\s*(ba)?sh/,
  /\bwget\b[^|]*\|\s*(ba)?sh/,
  />\s*\/dev\/(sd|disk|nvme)/,
  // Overwrite a file in the project via the shell (not mere stdout redirect).
  /\s>\s*[^\s|&;]+/,
]

export function isDestructiveCommand(command: string): boolean {
  const plain = withoutHarmlessRedirects(command)
  return DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(plain))
}

/** The permission a command needs: only a verified read-only one goes through by default. */
export function bashAction(command: string, projectRoot: string, workdir: string): string {
  if (isDestructiveCommand(command)) return "bash-destructive"
  return isReadOnlyCommand(command, projectRoot, workdir) ? "bash" : "bash-unverified"
}

/** Run one shell command in the project directory, with explicit user approval. */
export const bashTool: Tool = {
  name: "bash",
  description:
    "Run one shell command in the project directory. The user approves any command " +
    "that does more than read. Use the configured shell, otherwise /bin/sh. Output is captured.",
  permissionAction: "bash",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "The shell command to run." },
      workdir: { type: "string", description: "Optional working directory, relative to the project root." },
      timeout: { type: "number", description: `Timeout in milliseconds (max ${MAX_TIMEOUT_MS}).` },
    },
    required: ["command"],
  },
  async run(args: any, context: ToolContext): Promise<ToolResult> {
    const command = String(args.command ?? "").trim()
    if (!command) throw new ToolError("command must not be empty")

    const workdirArg = args.workdir ? String(args.workdir) : "."
    const workdir = resolveInProject(context.projectRoot, workdirArg)
    if (workdir.outside) {
      throw new ToolError(
        `workdir "${workdirArg}" is outside the project directory. ` +
          "Omit workdir or use a relative path such as \".\" (not an absolute path).",
      )
    }

    const destructive = isDestructiveCommand(command)
    const outcome = await context.requestPermission({
      // A command that only reads goes through. Anything else asks.
      action: bashAction(command, context.projectRoot, workdir.absolute),
      resource: command,
      summary: `Run: ${command}`,
      detail: destructive
        ? "This command can delete or overwrite data. Check it carefully before approving."
        : `Working directory: ${workdir.absolute}`,
      destructive,
      // Approving a command always whitelists this exact command for the session.
      alwaysPatterns: [command],
    })
    if (!outcome.granted) {
      return declinedResult("to run the command", outcome)
    }

    const timeout = Math.min(Number(args.timeout ?? DEFAULT_TIMEOUT_MS), MAX_TIMEOUT_MS)
    const shell = process.env.PUNANI_SHELL || process.env.SHELL || "/bin/sh"

    // The turn was cancelled before the command even started. A signal that
    // already fired will not fire again, so this has to be checked here.
    if (context.signal?.aborted) {
      return { output: "the turn was stopped before the command ran", isError: true, stop: true }
    }

    return await new Promise<ToolResult>((resolve) => {
      let child
      try {
        child = spawn(shell, ["-c", command], {
          cwd: workdir.absolute,
          env: { ...process.env, PUNANI_PROJECT_ROOT: context.projectRoot },
          stdio: ["ignore", "pipe", "pipe"],
          // Its own process group, so the whole tree can be stopped at once.
          // Without this, killing the shell leaves whatever the command
          // started still running.
          detached: true,
        })
      } catch (error) {
        resolve({ output: `could not start the shell: ${(error as Error).message}`, isError: true })
        return
      }

      // The process group the shell leads. A command like "npm run dev" starts
      // children of its own, and they outlive the shell unless the group goes
      // with it.
      const group = child.pid

      /** Stop the command and everything it started. */
      const kill = (): void => {
        if (group === undefined) {
          try {
            child.kill("SIGKILL")
          } catch {
            /* already exited */
          }
          return
        }
        try {
          process.kill(-group, "SIGKILL")
        } catch {
          // The group is already gone, or the platform refused it. The
          // shell itself still has to die.
          try {
            child.kill("SIGKILL")
          } catch {
            /* already exited */
          }
        }
      }

      const chunks: Buffer[] = []
      let bytes = 0
      let truncated = false
      let timedOut = false

      const collect = (chunk: Buffer): void => {
        if (bytes >= MAX_OUTPUT_BYTES) {
          truncated = true
          return
        }
        const room = MAX_OUTPUT_BYTES - bytes
        if (chunk.length > room) {
          chunks.push(chunk.subarray(0, room))
          bytes = MAX_OUTPUT_BYTES
          truncated = true
        } else {
          chunks.push(chunk)
          bytes += chunk.length
        }
      }

      child.stdout?.on("data", collect)
      child.stderr?.on("data", collect)

      const timer = setTimeout(() => {
        timedOut = true
        kill()
      }, timeout)

      let aborted = false
      const onAbort = (): void => {
        aborted = true
        kill()
      }
      context.signal?.addEventListener("abort", onAbort, { once: true })

      child.on("error", (error) => {
        clearTimeout(timer)
        context.signal?.removeEventListener("abort", onAbort)
        resolve({ output: `could not run the command: ${error.message}`, isError: true })
      })

      child.on("close", (code, signal) => {
        clearTimeout(timer)
        context.signal?.removeEventListener("abort", onAbort)
        const output = Buffer.concat(chunks).toString("utf8")
        const parts: string[] = []
        if (output.trim()) parts.push(output.trimEnd())
        if (truncated) parts.push(`[output truncated at ${MAX_OUTPUT_BYTES} bytes]`)
        if (aborted) parts.push("[the turn was stopped, so the command was ended]")
        else if (timedOut) parts.push(`[command timed out after ${timeout}ms]`)
        else if (signal) parts.push(`[command killed with ${signal}]`)
        else parts.push(`[exit code ${code ?? 0}]`)
        resolve({
          // A command that was stopped did not fail: SIGKILL leaves no exit
          // code, and reporting that as success would tell the model the
          // work was done.
          output: parts.join("\n"),
          isError: aborted || (code ?? 0) !== 0 || timedOut,
          stop: aborted,
          meta: { exitCode: code, timedOut, truncated, aborted },
        })
      })
    })
  },
}

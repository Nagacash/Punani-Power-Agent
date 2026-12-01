import { buildSystemPrompt, runAgentTurn } from "../agent/agent.js"
import { loadProjectInstructions } from "../agent/instructions.js"
import { expandMentions } from "../agent/mentions.js"
import { PermissionEngine, resolvePermission } from "../agent/permission.js"
import { PLAN_PROMPT, planTools } from "../agent/plan.js"
import type { ConfigStore } from "../config/store.js"
import { createClient } from "../llm/factory.js"
import type { ChatMessage } from "../llm/client.js"
import { createFailover } from "../provider/failover.js"
import type { ProviderRegistry } from "../provider/registry.js"
import { modelKey, type ModelInfo } from "../provider/types.js"
import type { SessionMeta, SessionStore } from "../session/store.js"
import { FileTracker } from "../tool/file-tracker.js"
import { defaultRoots } from "../skills/loader.js"
import { buildTools } from "../tool/registry.js"
import { diskMutate } from "../tool/fsutil.js"
import type { ToolContext } from "../tool/types.js"

export interface PrintOptions {
  prompt: string
  json?: boolean
  plan?: boolean
  config: ConfigStore
  registry: ProviderRegistry
  sessions: SessionStore
  session: SessionMeta
  history: ChatMessage[]
  model: ModelInfo
  projectRoot: string
  out?: (text: string) => void
  err?: (text: string) => void
}

/**
 * Answer one prompt and exit.
 *
 * Only the answer goes to standard output, so it can be piped; what the agent
 * does goes to standard error. There is nobody to ask, so whatever the rules
 * would ask about is refused. The exit code is 0 only when the turn finished.
 */
export async function runPrint(options: PrintOptions): Promise<number> {
  const out = options.out ?? ((text: string) => void process.stdout.write(text))
  const err = options.err ?? ((text: string) => void process.stderr.write(text))
  const { config, registry, sessions, session, projectRoot, model } = options

  const provider = registry.providers().find((entry) => entry.id === model.providerID)
  const key = provider ? registry.keyFor(provider).key : undefined
  if (!provider || (!key && !provider.anonymous)) {
    err(`no API key for provider "${model.providerID}"\n`)
    return 1
  }

  const permissions = new PermissionEngine(config.permissions())
  const files = new FileTracker()
  const refused: string[] = []
  const controller = new AbortController()
  const onInterrupt = (): void => controller.abort()
  process.once("SIGINT", onInterrupt)

  const context: ToolContext = {
    projectRoot,
    files,
    allowedReadDirs: defaultRoots(projectRoot).map((root) => root.path),
    signal: controller.signal,
    requestPermission: (request) =>
      resolvePermission(permissions, request, async (pending) => {
        refused.push(`${pending.action}: ${pending.resource}`)
        err(`refused (nobody to ask): ${pending.summary}\n`)
        return { granted: false, message: "This run is not interactive, so nothing can be approved." }
      }),
    notify: (message) => err(`${message}\n`),
    previewDiff: () => {},
    mutate: diskMutate,
  }

  const tools = buildTools(config.imageSettings(), config.audioSettings(), [], config.videoSettings())
  const base = buildSystemPrompt(projectRoot, { vision: model.vision }, { instructions: loadProjectInstructions(projectRoot).text })
  const system = options.plan ? `${base}\n\n${PLAN_PROMPT}` : base

  const mentioned = expandMentions(options.prompt, projectRoot, permissions, files)
  for (const skipped of mentioned.skipped) err(`not attached: ${skipped}\n`)
  const user: ChatMessage = { role: "user", content: mentioned.content }
  sessions.append(session, { role: "user", content: mentioned.content, timestamp: Date.now() })

  const result = await runAgentTurn(
    {
      client: createClient(provider, key, config.headers(provider.id)),
      model,
      tools: options.plan ? planTools(tools) : tools,
      projectRoot,
      context,
      signal: controller.signal,
      reasoningEffort: config.reasoningEffort(modelKey(model)),
      fallback: createFailover({ registry, config }),
      onEvent: (event) => {
        if (event.type === "tool_start") err(`> ${event.tool}\n`)
        if (event.type === "notice" && event.text) err(`${event.text}\n`)
      },
    },
    [{ role: "system", content: system }, ...options.history, user],
  )
  process.off("SIGINT", onInterrupt)

  sessions.appendTurnMessages(session, result.added, result.steps)
  sessions.appendTurn(session, {
    stoppedReason: result.stoppedReason,
    errorKind: result.error?.kind,
    errorMessage: result.error?.message,
    usage: result.usage,
  })

  const last = [...result.added].reverse().find((message) => message.role === "assistant")
  const answer = typeof last?.content === "string" ? last.content : ""
  if (options.json) {
    out(
      `${JSON.stringify({
        result: answer,
        stoppedReason: result.stoppedReason,
        error: result.error ? { kind: result.error.kind, message: result.error.message } : undefined,
        sessionId: session.id,
        usage: result.usage,
        refused,
      })}\n`,
    )
  } else if (answer) {
    out(`${answer}\n`)
  }
  if (result.error) err(`${result.error.title}: ${result.error.message}\n`)
  return result.stoppedReason === "finished" ? 0 : 1
}

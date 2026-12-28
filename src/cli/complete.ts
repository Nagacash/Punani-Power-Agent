import type { ContentPart } from "../llm/client.js"
import { createClient } from "../llm/factory.js"
import type { ConfigStore } from "../config/store.js"
import type { ProviderRegistry } from "../provider/registry.js"
import { modelKey } from "../provider/types.js"

export interface CompleteOptions {
  /** JSON from standard input: { system?, prompt, images? } with images as data URLs. */
  input: string
  model?: string
  config: ConfigStore
  registry: ProviderRegistry
  out?: (text: string) => void
  err?: (text: string) => void
}

/**
 * One model reply for another program, with no agent around it.
 *
 * No tools are sent, no project file is read and no session is saved, so the
 * caller gets text and nothing on this machine changes. The reply streams to
 * standard output; problems go to standard error with exit code 1.
 */
export async function runComplete(options: CompleteOptions): Promise<number> {
  const out = options.out ?? ((text: string) => void process.stdout.write(text))
  const err = options.err ?? ((text: string) => void process.stderr.write(text))
  const fail = (message: string): number => {
    err(`${message}\n`)
    return 1
  }

  let body: { system?: unknown; prompt?: unknown; images?: unknown }
  try {
    body = JSON.parse(options.input) ?? {}
  } catch {
    return fail("--complete needs one JSON object on standard input")
  }
  if (typeof body.prompt !== "string" || !body.prompt.trim()) return fail('the input needs a "prompt" string')
  const images = Array.isArray(body.images) ? body.images : []
  // Refuse rather than drop: a reply made without the picture would be a guess.
  if (!images.every((url) => typeof url === "string" && /^data:image\/[\w.+-]+;base64,/.test(url))) {
    return fail('"images" must be base64 image data URLs')
  }

  const { config, registry } = options
  const model = options.model ? await registry.findModel(options.model) : await registry.defaultModel()
  if (!model) return fail(options.model ? `model "${options.model}" is not available` : "no model is configured")
  if (images.length > 0 && !model.vision) return fail(`${modelKey(model)} cannot read images`)

  const provider = registry.providers().find((entry) => entry.id === model.providerID)
  const key = provider ? registry.keyFor(provider).key : undefined
  if (!provider || (!key && !provider.anonymous)) return fail(`no API key for provider "${model.providerID}"`)

  const content: ContentPart[] = [
    { type: "text", text: body.prompt },
    ...(images as string[]).map((url) => ({ type: "image_url" as const, image_url: { url } })),
  ]
  try {
    let streamed = false
    const result = await createClient(provider, key, config.headers(provider.id)).complete({
      model: model.id,
      messages: [
        ...(typeof body.system === "string" && body.system ? [{ role: "system" as const, content: body.system }] : []),
        { role: "user", content },
      ],
      onToken: (delta) => {
        streamed = true
        out(delta)
      },
    })
    if (!streamed) out(result.content)
    return 0
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}

import type { ChatMessage, ToolCall } from "../llm/client.js"

const NOT_RUN = "This call was not run: the turn ended first."

export function withoutProviderBlocks(message: ChatMessage): ChatMessage {
  if (!message.providerBlocks) return message
  const { providerBlocks: _dropped, ...rest } = message
  return rest
}

/**
 * Make every tool call and tool result a pair.
 *
 * Providers refuse a history where a call has no result right after it, or a
 * result has no call. A missing result is filled in, and a stray one dropped.
 */
export function repairHistory(messages: ChatMessage[]): ChatMessage[] {
  const repaired: ChatMessage[] = []
  let open: ToolCall[] = []
  const close = (): void => {
    for (const call of open) {
      repaired.push({ role: "tool", content: NOT_RUN, toolCallId: call.id, name: call.name })
    }
    open = []
  }
  for (const message of messages) {
    if (message.role === "tool") {
      const index = open.findIndex((call) => call.id === message.toolCallId)
      if (index === -1) continue
      open.splice(index, 1)
    } else {
      close()
      open = [...(message.toolCalls ?? [])]
    }
    repaired.push(message)
  }
  close()
  return repaired
}

/**
 * Answer the calls a turn is ending without having run.
 *
 * Only for a history that was already paired when the last answer arrived, so
 * everything the repair adds is at the end.
 */
export function closeOpenCalls(messages: ChatMessage[], added: ChatMessage[]): void {
  const missing = repairHistory(messages).slice(messages.length)
  messages.push(...missing)
  added.push(...missing)
}

import type {
  AssistantContent,
  FileDiffInfo,
  MessageInfo,
  ModelRef,
  PermissionRequest,
  ServerEvent,
  StructuredError,
  ToolContent,
} from "./wire"
import type { ErrorKind, ViewError, ViewFileDiff, ViewMessage, ViewPart, ViewToolStatus } from "./view"
import { PROVIDER_ID } from "./constants"

/**
 * The open session's transcript as view models. `load` replaces it from the server's message list; `apply` folds a
 * live event into it, so streamed text shows before the server's projection catches up.
 */
export class Transcript {
  messages: ViewMessage[] = []
  busy = false
  /** The model the session last ran on. */
  model?: ModelRef
  /** The agent (mode) the session last ran as. */
  agent?: string
  /** Tokens in the model's context after the last reply: how full the context is. */
  contextTokens?: number
  private rev = 0
  // Edit previews from permission requests, keyed by tool part. The `write` tool's result carries no diff, so its
  // permission request is the only place the change shows up.
  private readonly previews = new Map<string, ViewFileDiff[]>()

  constructor(readonly sessionID: string) {}

  /** Replaces the transcript with the server's messages, keeping assistant messages still streaming live. */
  load(list: MessageInfo[]) {
    this.model =
      list.flatMap((item) => (item.type === "assistant" && item.model ? [item.model] : [])).at(-1) ?? this.model
    this.agent = list.flatMap((item) => (item.type === "assistant" && item.agent ? [item.agent] : [])).at(-1) ?? this.agent
    // A compaction empties the context; until the next reply, count from zero.
    const last = [...list].reverse().find((item) => (item.type === "assistant" && item.tokens) || item.type === "compaction")
    if (last?.type === "compaction" && last.status === "completed") this.contextTokens = undefined
    if (last?.type === "assistant" && last.tokens) {
      const t = last.tokens
      this.contextTokens = t.input + t.output + t.reasoning + t.cache.read + t.cache.write
    }
    const live = new Map(
      this.messages.flatMap((message) =>
        message.kind === "assistant" && message.streaming ? [[message.id, message] as const] : [],
      ),
    )
    this.messages = fromMessages(list).map((message) => {
      const current = live.get(message.id)
      const unfinished = list.some(
        (item) => item.id === message.id && item.type === "assistant" && !item.time.completed,
      )
      if (current && unfinished) return current
      return { ...message, rev: this.next() }
    })
    this.previews.forEach((diffs, key) => this.fillPreview(key, diffs))
  }

  /** Records a permission request's edit preview on the tool call that asked. Returns whether anything changed. */
  preview(request: PermissionRequest) {
    const diffs = toolDiffs({}, request.metadata)
    if (request.source?.type !== "tool" || diffs.length === 0) return false
    const key = `tool:${request.source.id}`
    this.previews.set(key, diffs)
    return this.fillPreview(key, diffs)
  }

  private fillPreview(key: string, diffs: ViewFileDiff[]) {
    const message = this.messages.find(
      (item) => item.kind === "assistant" && item.parts.some((part) => part.key === key),
    )
    if (message?.kind !== "assistant") return false
    const tool = message.parts.find((part) => part.key === key)
    if (tool?.type !== "tool" || tool.diffs.length > 0) return false
    tool.diffs = diffs
    message.rev = this.next()
    return true
  }

  /** Folds one server event into the transcript. Returns whether anything visible changed. */
  apply(event: ServerEvent): boolean {
    const data = event.data
    if (data.sessionID !== this.sessionID) return false
    switch (event.type) {
      case "session.execution.started":
        this.busy = true
        return true
      case "session.execution.succeeded":
      case "session.execution.interrupted":
        this.busy = false
        this.settle()
        return true
      case "session.execution.failed":
        this.busy = false
        this.settle()
        this.failExecution(data.error as StructuredError)
        return true
      case "session.inbox.enqueued":
        return this.enqueue(String(data.inboxID), data.item as { type: string; payload?: { text?: string } })
      case "session.step.started":
        this.model = data.model as ModelRef
        return this.update(String(data.assistantMessageID), (message) => {
          message.streaming = true
          message.error = undefined
          message.retry = undefined
        })
      case "session.step.ended":
        return this.update(String(data.assistantMessageID), (message) => {
          message.streaming = false
        })
      case "session.step.failed":
        return this.update(String(data.assistantMessageID), (message) => {
          message.streaming = false
          message.retry = undefined
          message.error = classifyError(data.error as StructuredError)
        })
      case "session.retry.scheduled":
        return this.update(String(data.assistantMessageID), (message) => {
          message.retry = {
            ...classifyError(data.error as StructuredError),
            attempt: Number(data.attempt),
            retryAt: Number(data.at),
          }
        })
      case "session.text.started":
      case "session.reasoning.started":
        return this.part(event, (parts, key, type) => {
          if (!parts.some((part) => part.key === key)) parts.push({ type, key, text: "" })
        })
      case "session.text.delta":
      case "session.reasoning.delta":
        return this.part(event, (parts, key, type) => {
          const part = parts.find((item) => item.key === key)
          if (part && part.type !== "tool") return void (part.text += String(data.delta))
          parts.push({ type, key, text: String(data.delta) })
        })
      case "session.text.ended":
      case "session.reasoning.ended":
        return this.part(event, (parts, key, type) => {
          const part = parts.find((item) => item.key === key)
          if (part && part.type !== "tool") return void (part.text = String(data.text))
          parts.push({ type, key, text: String(data.text) })
        })
      case "session.tool.input.started":
        return this.tool(event, (tool) => {
          tool.name = String(data.name)
          tool.title = tool.name
        })
      case "session.tool.called":
        return this.tool(event, (tool) => {
          const input = (data.input ?? {}) as Record<string, unknown>
          tool.status = "running"
          tool.title = toolTitle(tool.name, input)
          tool.diffs = toolDiffs(input, undefined)
        })
      case "session.tool.success":
        return this.tool(event, (tool) => {
          tool.status = "completed"
          tool.output = contentText(data.content as ToolContent[])
          const diffs = toolDiffs({}, data.metadata as Record<string, unknown> | undefined)
          if (diffs.length > 0) tool.diffs = diffs
        })
      case "session.tool.failed":
        return this.tool(event, (tool) => {
          tool.status = "error"
          tool.error = (data.error as StructuredError).message
          tool.output = contentText(data.content as ToolContent[] | undefined)
        })
    }
    return false
  }

  private next() {
    this.rev += 1
    return this.rev
  }

  private settle() {
    this.messages.forEach((message) => {
      if (message.kind !== "assistant" || !message.streaming) return
      message.streaming = false
      message.retry = undefined
      message.rev = this.next()
    })
  }

  private failExecution(error: StructuredError | undefined) {
    if (!error) return
    const last = this.messages.at(-1)
    if (last?.kind === "assistant" && last.error) return
    this.messages.push({
      kind: "notice",
      id: `failed:${this.rev}`,
      rev: this.next(),
      text: "",
      error: classifyError(error),
    })
  }

  private enqueue(id: string, item: { type: string; payload?: { text?: string } }) {
    if (item.type !== "user" || this.messages.some((message) => message.id === id)) return false
    this.messages.push({ kind: "user", id, rev: this.next(), text: item.payload?.text ?? "", files: [] })
    return true
  }

  private update(id: string, change: (message: Extract<ViewMessage, { kind: "assistant" }>) => void) {
    const found = this.messages.find((message) => message.id === id)
    const message =
      found?.kind === "assistant"
        ? found
        : (() => {
            const created = { kind: "assistant" as const, id, rev: 0, parts: [], streaming: true }
            this.messages.push(created)
            return created
          })()
    change(message)
    message.rev = this.next()
    return true
  }

  private part(event: ServerEvent, change: (parts: ViewPart[], key: string, type: "text" | "reasoning") => void) {
    const type = event.type.startsWith("session.text.") ? "text" : "reasoning"
    return this.update(String(event.data.assistantMessageID), (message) =>
      change(message.parts, `${type}:${event.data.ordinal}`, type),
    )
  }

  private tool(event: ServerEvent, change: (tool: Extract<ViewPart, { type: "tool" }>) => void) {
    const key = `tool:${event.data.id}`
    return this.update(String(event.data.assistantMessageID), (message) => {
      const found = message.parts.find((part) => part.key === key)
      const tool =
        found?.type === "tool"
          ? found
          : (() => {
              const created = {
                type: "tool" as const,
                key,
                name: "tool",
                title: "tool",
                status: "pending" as const,
                diffs: [],
              }
              message.parts.push(created)
              return created
            })()
      change(tool)
      if (tool.diffs.length === 0) tool.diffs = this.previews.get(key) ?? []
    })
  }
}

/** Maps the server's message list to view models. */
export function fromMessages(list: MessageInfo[]): ViewMessage[] {
  return list.flatMap((message, index): ViewMessage[] => {
    switch (message.type) {
      case "user":
        return [
          { kind: "user", id: message.id, rev: 0, text: message.text, files: (message.files ?? []).map(fileLabel) },
        ]
      case "assistant":
        return [
          {
            kind: "assistant",
            id: message.id,
            rev: 0,
            parts: message.content.map(contentPart),
            streaming: !message.time.completed,
            error: message.error ? classifyError(message.error) : undefined,
            retry:
              message.retry && !message.time.completed
                ? { ...classifyError(message.retry.error), attempt: message.retry.attempt, retryAt: message.retry.at }
                : undefined,
          },
        ]
      case "synthetic":
      case "system":
        return message.description ? [{ kind: "notice", id: message.id, rev: 0, text: message.description }] : []
      case "shell":
        return [{ kind: "notice", id: message.id, rev: 0, text: `$ ${message.command}` }]
      case "compaction":
        return [
          {
            kind: "notice",
            id: message.id,
            rev: 0,
            text: message.status === "failed" ? "Compacting the conversation failed" : "Conversation compacted",
            error: message.error ? classifyError(message.error) : undefined,
          },
        ]
      case "idle": {
        if (!message.error) return []
        const previous = list[index - 1]
        if (previous?.type === "assistant" && previous.error) return []
        return [{ kind: "notice", id: message.id, rev: 0, text: "", error: classifyError(message.error) }]
      }
    }
    return []
  })
}

/** Turns a provider or server error into what the panel shows, following the ShobAI Code HTTP contract. */
export function classifyError(error: StructuredError): ViewError {
  const code = errorCode(error.response?.body)
  const kind = errorKind(error.status, code)
  const link = error.message.match(/https?:\/\/[^\s)'"`]+/)?.[0]?.replace(/[.,;:]+$/, "")
  return {
    kind,
    message:
      kind === "signin"
        ? "You're signed out of ShobAI. Sign in to keep using ShobAI Code."
        : // ShobAI's models come with the sign-in, so after a sign-out the server reports them missing
          error.message.startsWith(`Model unavailable: ${PROVIDER_ID}/`)
          ? "ShobAI couldn't use this model. If you signed out, sign in again; otherwise pick another model."
          : error.message,
    link,
  }
}

function errorKind(status: number | undefined, code: string | undefined): ErrorKind {
  if (status === 401 || code === "unauthenticated") return "signin"
  if (status === 402 || code === "insufficient_credits") return "credits"
  if (status === 403 || code === "plan_required") return "plan"
  if (status === 429 || code === "rate_limited") return "rate"
  if (status === 503 || code === "disabled") return "disabled"
  return "other"
}

function errorCode(body: string | undefined) {
  if (!body) return undefined
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown } }
    return typeof parsed.error?.code === "string" ? parsed.error.code : undefined
  } catch {
    return undefined
  }
}

function contentPart(content: AssistantContent, index: number): ViewPart {
  if (content.type === "text") return { type: "text", key: `text:${index}`, text: content.text }
  if (content.type === "reasoning") return { type: "reasoning", key: `reasoning:${index}`, text: content.text }
  const state = content.state
  const input = state.status === "streaming" ? {} : state.input
  const metadata = state.status === "completed" || state.status === "error" ? state.metadata : undefined
  const diffs = toolDiffs(input, metadata)
  return {
    type: "tool",
    key: `tool:${content.id}`,
    name: content.name,
    title: toolTitle(content.name, input),
    status: toolStatus(state.status),
    output: state.status === "completed" || state.status === "error" ? contentText(state.content) : undefined,
    error: state.status === "error" ? state.error.message : undefined,
    diffs,
  }
}

function toolStatus(status: string): ViewToolStatus {
  if (status === "streaming") return "pending"
  if (status === "completed" || status === "error" || status === "running") return status
  return "running"
}

const TITLE_FIELDS = ["path", "filePath", "file", "command", "pattern", "url", "query", "description"]

export function toolTitle(name: string, input: Record<string, unknown>) {
  const target = TITLE_FIELDS.map((field) => input[field]).find((value) => typeof value === "string")
  if (typeof target !== "string") return name
  const line = target.split("\n")[0]
  return `${name} ${line.length > 80 ? line.slice(0, 79) + "…" : line}`
}

/** File changes a tool made: the server's `metadata.files` patches, or an `edit` call's replaced text. */
export function toolDiffs(
  input: Record<string, unknown>,
  metadata: Record<string, unknown> | undefined,
): ViewFileDiff[] {
  const files = metadata?.files
  if (Array.isArray(files) && files.every(isFileDiff)) {
    return files.map((file) => ({
      file: file.file,
      additions: file.additions,
      deletions: file.deletions,
      status: file.status,
      patch: file.patch,
    }))
  }
  const path = input.path ?? input.filePath
  if (typeof path === "string" && typeof input.oldString === "string" && typeof input.newString === "string") {
    return [
      {
        file: path,
        additions: input.newString.split("\n").length,
        deletions: input.oldString.split("\n").length,
        status: "modified",
        snippet: { before: input.oldString, after: input.newString },
      },
    ]
  }
  return []
}

function isFileDiff(value: unknown): value is FileDiffInfo {
  if (typeof value !== "object" || value === null) return false
  const file = value as Record<string, unknown>
  return typeof file.file === "string" && typeof file.patch === "string" && typeof file.additions === "number"
}

const OUTPUT_LIMIT = 4000

function contentText(content: ToolContent[] | undefined) {
  if (!content) return undefined
  const text = content.map((item) => (item.type === "text" ? item.text : `[${item.name ?? item.mime}]`)).join("\n")
  return text.length > OUTPUT_LIMIT ? text.slice(0, OUTPUT_LIMIT) + "\n…" : text
}

function fileLabel(file: { name?: string; uri?: string; source?: { type: string; uri?: string } }) {
  if (file.name) return file.name
  const uri = file.uri ?? file.source?.uri ?? ""
  return decodeURIComponent(uri.split("?")[0].split("/").at(-1) ?? uri)
}

// Encoded shapes of the server's HTTP API (`packages/protocol/openapi.json`), limited to the fields the panel reads.
// Times are epoch milliseconds on the wire.

export type ModelRef = { id: string; providerID: string; variant?: string }

export type SessionInfo = {
  id: string
  parentID?: string
  title?: string
  model?: ModelRef
  agent?: string
  location: { directory: string }
  time: { created: number; updated: number; busy?: number; idle?: number; archived?: number }
}

export type ModelInfo = {
  id: string
  modelID: string
  providerID: string
  name: string
  enabled: boolean
  status?: string
  limit?: { context?: number }
  /** Effort levels and other variants, such as `{ id: "high" }`. */
  variants?: { id: string }[]
}

export type TokenUsage = { input: number; output: number; reasoning: number; cache: { read: number; write: number } }

/** GET /api/agent: primary agents are the chat's modes (Build, Plan); subagents and hidden ones aren't. */
export type AgentInfo = { id: string; name: string; description?: string; mode: string; hidden: boolean }

/** GET /api/command: slash commands such as /init and /review. */
export type CommandInfo = { name: string; description?: string }

/** GET /api/fs/find */
export type FileMatch = { path: string; type: "file" | "directory" }

export type StructuredError = {
  type: string
  message: string
  status?: number
  response?: { body: string }
  retryAfterMs?: number
}

export type ToolContent = { type: "text"; text: string } | { type: "file"; uri: string; mime: string; name?: string }

export type ToolState =
  | { status: "streaming"; input: string }
  | { status: "running"; input: Record<string, unknown>; metadata: Record<string, unknown> }
  | {
      status: "completed"
      input: Record<string, unknown>
      content: ToolContent[]
      metadata?: Record<string, unknown>
    }
  | {
      status: "error"
      input: Record<string, unknown>
      error: StructuredError
      content?: ToolContent[]
      metadata?: Record<string, unknown>
    }

export type AssistantContent =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool"; id: string; name: string; state: ToolState }

export type PromptFile = {
  uri?: string
  name?: string
  source?: { type: "inline" } | { type: "uri"; uri: string }
}

export type MessageInfo =
  | { type: "user"; id: string; text: string; files?: PromptFile[] }
  | {
      type: "assistant"
      id: string
      model?: ModelRef
      agent?: string
      tokens?: TokenUsage
      content: AssistantContent[]
      error?: StructuredError
      retry?: { attempt: number; at: number; error: StructuredError }
      time: { created: number; completed?: number }
    }
  | { type: "synthetic" | "system"; id: string; text: string; description?: string }
  | { type: "shell"; id: string; command: string; status: string; exit?: number }
  | { type: "compaction"; id: string; status: "running" | "completed" | "failed"; error?: StructuredError }
  | { type: "idle"; id: string; outcome: "succeeded" | "failed" | "interrupted"; error?: StructuredError }
  | { type: "agent-switched" | "model-switched" | "location-switched" | "skill"; id: string }

export type PermissionRequest = {
  id: string
  sessionID: string
  action: string
  resources: string[]
  save?: string[]
  metadata?: Record<string, unknown>
  /** The tool call that asked, so its edit preview can stand in for a result that carries no diff. */
  source?: { type: "tool"; messageID: string; id: string }
  message?: string
}

export type PermissionReply = "once" | "always" | "reject"

export type FileDiffInfo = {
  file: string
  patch: string
  additions: number
  deletions: number
  status: "added" | "deleted" | "modified"
}

/** One server-sent event: `{ id, type, created, data, location?, durable? }`. */
export type ServerEvent = { id?: string; type: string; data: Record<string, unknown> }

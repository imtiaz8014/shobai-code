import type { Endpoint } from "./server"
import type {
  AgentInfo,
  CommandInfo,
  FileMatch,
  MessageInfo,
  ModelInfo,
  ModelRef,
  PermissionReply,
  PermissionRequest,
  PromptFile,
  ServerEvent,
  SessionInfo,
} from "./wire"

/** A saved sign-in as the server lists it (only the fields the extension reads). */
export type Credential = {
  id: string
  integrationID: string
  active?: boolean
  value: { type: "oauth"; access: string; metadata?: Record<string, unknown> } | { type: "key" | "external" }
}

/** An HTTP error from the local server. `tag` is the server's `_tag`, such as `UnauthorizedError`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly tag: string | undefined,
    message: string,
  ) {
    super(message)
  }
}

/** The endpoints the chat panel uses, over plain fetch with the server's Basic auth. */
export class ApiClient {
  private readonly authorization: string

  constructor(private readonly endpoint: Endpoint) {
    this.authorization = "Basic " + Buffer.from(`${endpoint.username}:${endpoint.password}`).toString("base64")
  }

  info() {
    return this.request<{ version: string }>("GET", "/api/info")
  }

  /**
   * The active saved sign-in for an integration, or undefined. It holds tokens: keep it in the extension host, never
   * in a webview, log or state.
   */
  async credential(integrationID: string) {
    const list = (await this.request<{ data: Credential[] }>("GET", "/api/credential")).data
    return list.find((credential) => credential.integrationID === integrationID && credential.active !== false)
  }

  /** Every saved sign-in for an integration (the same tokens caveat applies). */
  async credentials(integrationID: string) {
    const list = (await this.request<{ data: Credential[] }>("GET", "/api/credential")).data
    return list.filter((credential) => credential.integrationID === integrationID)
  }

  /** Deletes a saved sign-in. For ShobAI the server first signs this device out remotely. */
  removeCredential(credentialID: string) {
    return this.request("DELETE", `/api/credential/${encodeURIComponent(credentialID)}`)
  }

  /** Whether a ShobAI sign-in is saved. It doesn't check that the sign-in is still valid; a failed turn shows that. */
  async signedIn(integrationID: string) {
    return (await this.credential(integrationID)) !== undefined
  }

  async listSessions(directory: string, archived = false) {
    const query = new URLSearchParams({ directory, limit: "50", order: "desc", parentID: "null", archived: String(archived) })
    return (await this.request<{ data: SessionInfo[] }>("GET", `/api/session?${query}`)).data
  }

  /** Renames a chat, or archives (`archived: true`) or restores it. Sending a message also restores one. */
  updateSession(sessionID: string, change: { title?: string; archived?: boolean }) {
    return this.request("PATCH", `/api/session/${encodeURIComponent(sessionID)}`, change)
  }

  async getSession(sessionID: string) {
    return (await this.request<{ data: SessionInfo }>("GET", `/api/session/${encodeURIComponent(sessionID)}`)).data
  }

  async createSession(directory: string, model: ModelRef | undefined, agent?: string) {
    const body = { location: { directory }, ...(model ? { model } : {}), ...(agent ? { agent } : {}) }
    return (await this.request<{ data: SessionInfo }>("POST", "/api/session", body)).data
  }

  async messages(sessionID: string) {
    const query = new URLSearchParams({ order: "desc", limit: "200" })
    const page = await this.request<{ data: MessageInfo[] }>(
      "GET",
      `/api/session/${encodeURIComponent(sessionID)}/message?${query}`,
    )
    return [...page.data].reverse()
  }

  prompt(sessionID: string, text: string, files: PromptFile[]) {
    return this.request("POST", `/api/session/${encodeURIComponent(sessionID)}/prompt`, {
      text,
      ...(files.length > 0 ? { files } : {}),
    })
  }

  interrupt(sessionID: string) {
    return this.request<{ interrupted: boolean }>("POST", `/api/session/${encodeURIComponent(sessionID)}/interrupt`)
  }

  switchModel(sessionID: string, model: ModelRef) {
    return this.request("POST", `/api/session/${encodeURIComponent(sessionID)}/model`, { model })
  }

  switchAgent(sessionID: string, agent: string) {
    return this.request("POST", `/api/session/${encodeURIComponent(sessionID)}/agent`, { agent })
  }

  /** Runs a slash command such as /review; `text` is its arguments. */
  command(sessionID: string, name: string, text: string, files: PromptFile[]) {
    return this.request("POST", `/api/session/${encodeURIComponent(sessionID)}/command`, {
      name,
      text,
      ...(files.length > 0 ? { files } : {}),
    })
  }

  /** Summarises the chat so far, to free up the model's context. */
  compact(sessionID: string) {
    return this.request("POST", `/api/session/${encodeURIComponent(sessionID)}/compact`, {})
  }

  async agents(directory: string) {
    return (await this.request<{ data: AgentInfo[] }>("GET", `/api/agent?${locationQuery(directory)}`)).data
  }

  async commands(directory: string) {
    return (await this.request<{ data: CommandInfo[] }>("GET", `/api/command?${locationQuery(directory)}`)).data
  }

  async findFiles(directory: string, query: string) {
    const params = new URLSearchParams({ "location[directory]": directory, query })
    return (await this.request<{ data: FileMatch[] }>("GET", `/api/fs/find?${params}`)).data
  }

  async models(directory: string) {
    return (await this.request<{ data: ModelInfo[] }>("GET", `/api/model?${locationQuery(directory)}`)).data
  }

  async defaultModel(directory: string) {
    return (await this.request<{ data: ModelInfo | null }>("GET", `/api/model/default?${locationQuery(directory)}`))
      .data
  }

  async permissions(directory: string) {
    return (
      await this.request<{ data: PermissionRequest[] }>("GET", `/api/permission/request?${locationQuery(directory)}`)
    ).data
  }

  replyPermission(sessionID: string, requestID: string, decision: PermissionReply) {
    return this.request(
      "POST",
      `/api/session/${encodeURIComponent(sessionID)}/permission/${encodeURIComponent(requestID)}/reply`,
      { decision },
    )
  }

  /**
   * Streams `/api/event` until `signal` aborts or the connection drops. Resolves when the stream ends; the caller
   * reconnects and refetches, since live deltas missed in between are not replayed.
   */
  async events(signal: AbortSignal, onEvent: (event: ServerEvent) => void) {
    const response = await fetch(this.endpoint.url + "/api/event", {
      headers: { authorization: this.authorization, accept: "text/event-stream" },
      signal,
    })
    if (!response.ok || !response.body) throw await toError(response)
    const parser = new SseParser(onEvent)
    const decoder = new TextDecoder()
    for await (const chunk of response.body) parser.push(decoder.decode(chunk as Uint8Array, { stream: true }))
  }

  private async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(this.endpoint.url + path, {
      method,
      headers: {
        authorization: this.authorization,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!response.ok) throw await toError(response)
    const text = await response.text()
    return (text ? JSON.parse(text) : undefined) as T
  }
}

function locationQuery(directory: string) {
  return new URLSearchParams({ "location[directory]": directory }).toString()
}

async function toError(response: Response) {
  const text = await response.text().catch(() => "")
  const parsed = (() => {
    try {
      return JSON.parse(text) as { _tag?: string; message?: string }
    } catch {
      return {}
    }
  })()
  return new ApiError(response.status, parsed._tag, parsed.message ?? (text.slice(0, 300) || response.statusText))
}

/** Parses a `text/event-stream` body into JSON `data:` payloads, skipping comments such as heartbeats. */
export class SseParser {
  private buffer = ""

  constructor(private readonly onEvent: (event: ServerEvent) => void) {}

  push(text: string) {
    this.buffer += text.replace(/\r\n/g, "\n")
    const blocks = this.buffer.split("\n\n")
    this.buffer = blocks.pop() ?? ""
    blocks.forEach((block) => {
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(line.startsWith("data: ") ? 6 : 5))
        .join("\n")
      if (!data) return
      const event = parseEvent(data)
      if (event) this.onEvent(event)
    })
  }
}

function parseEvent(data: string) {
  try {
    const parsed = JSON.parse(data) as ServerEvent
    return typeof parsed.type === "string" && typeof parsed.data === "object" ? parsed : undefined
  } catch {
    return undefined
  }
}

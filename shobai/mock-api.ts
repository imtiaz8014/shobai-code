#!/usr/bin/env bun
/**
 * Mock of the ShobAI Code HTTP API (docs/CODE-CONTRACT.md in the ShobAI repo), for testing the `shobai` CLI and the
 * VS Code extension without the real API.
 *
 *   bun shobai/mock-api.ts                 # listens on http://127.0.0.1:4555 (PORT=… to change)
 *   SHOBAI_API_URL=http://127.0.0.1:4555 shobai login
 *
 * What it does:
 * - Device link (`POST /v1/code/link`, `/link/poll`): every link is approved automatically on the second poll.
 *   `GET /code/link` answers the browser the CLI opens with a small page.
 * - `GET /v1/code/me`, `DELETE /v1/code/devices/current`, `GET /v1/code/models` (default `shobai/auto-code`).
 * - `POST /v1/code/chat/completions`, streaming (SSE) or not. When the newest user message asks to read a file and no
 *   tool result follows it yet, it calls the request's read tool with that path; once the tool result is there it
 *   answers with the file's first line. The stream ends with a usage chunk.
 * - Errors on demand: put `#401`, `#402`, `#403`, `#429` or `#503` in the prompt, or start the server with
 *   `MOCK_FAIL=402` (every completion fails), or `POST /__mock/fail {"status":402}` (only the next completion fails).
 * - `MOCK_TOKEN` (default `mock-dev-token`) is always a valid token, handy for curl.
 * - `GET /__mock/state` shows the devices, tokens and the completion requests seen so far.
 */

import os from "node:os"

const port = Number(process.env.PORT ?? 4555)
const webOrigin = process.env.WEB_ORIGIN ?? `http://127.0.0.1:${port}`
const devToken = process.env.MOCK_TOKEN ?? "mock-dev-token"
const failAll = process.env.MOCK_FAIL ? Number(process.env.MOCK_FAIL) : undefined

type Device = {
  id: string
  name: string
  os: string
  client: string
  version: string
  createdAt: string
  lastSeenAt: string
}
type Link = {
  code: string
  pollSecret: string
  device: Device
  polls: number
  expiresAt: string
  claimed: boolean
}

const links = new Map<string, Link>()
// Tokens survive a restart of the mock, so a signed-in CLI stays signed in. MOCK_STATE_FILE= (empty) turns that off.
const stateFile = process.env.MOCK_STATE_FILE ?? `${os.tmpdir()}/shobai-mock-tokens.json`
const tokens = new Map<string, Device>(
  stateFile ? Object.entries(await Bun.file(stateFile).json().catch(() => ({})) as Record<string, Device>) : [],
)
const saveTokens = () => (stateFile ? Bun.write(stateFile, JSON.stringify(Object.fromEntries(tokens))) : undefined)
const now = () => new Date().toISOString()
tokens.set(devToken, {
  id: "dev_mock",
  name: "mock dev token",
  os: "windows",
  client: "cli",
  version: "0.0.0",
  createdAt: now(),
  lastSeenAt: now(),
})
const seen: { model: string; stream: boolean; messages: number; tools: string[]; at: string }[] = []
let failNext: number | undefined
let lastRequest: unknown

const models = [
  {
    id: "shobai/auto-code",
    object: "model",
    owned_by: "shobai",
    name: "ShobAI Auto (code)",
    context_length: 200000,
    max_output_tokens: 32000,
    tool_call: true,
    reasoning: false,
    attachment: false,
    default: true,
  },
  {
    id: "shobai/frontier-code",
    object: "model",
    owned_by: "shobai",
    name: "ShobAI Frontier (code)",
    context_length: 400000,
    max_output_tokens: 64000,
    tool_call: true,
    reasoning: true,
    attachment: true,
  },
]

const errors: Record<number, { code: string; message: string; type: string }> = {
  401: { code: "unauthenticated", type: "authentication_error", message: "Run `shobai login`" },
  402: {
    code: "insufficient_credits",
    type: "insufficient_credits",
    message: `You're out of credits: ${webOrigin}/usage`,
  },
  403: {
    code: "plan_required",
    type: "permission_error",
    message: `ShobAI Code needs Plus or above: ${webOrigin}/pricing`,
  },
  429: { code: "rate_limited", type: "rate_limit_error", message: "Too many requests, slow down." },
  503: { code: "disabled", type: "service_unavailable", message: "ShobAI Code is turned off right now." },
}

function fail(status: number) {
  const error = errors[status] ?? { code: "bad_request", type: "invalid_request_error", message: "Bad request" }
  return Response.json({ error }, { status, headers: status === 429 ? { "Retry-After": "2" } : {} })
}

function authorize(request: Request) {
  const header = request.headers.get("authorization") ?? ""
  const token = header.startsWith("Bearer ") ? header.slice(7) : ""
  const device = tokens.get(token)
  if (device) device.lastSeenAt = now()
  return { token, device }
}

function random(length: number, alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789") {
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => alphabet[byte % alphabet.length]).join(
    "",
  )
}

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  idleTimeout: 120,
  async fetch(request) {
    const url = new URL(request.url)
    const route = `${request.method} ${url.pathname}`
    console.log(`[mock] ${route}`)

    if (route === "GET /__mock/state")
      return Response.json({ links: [...links.values()], devices: [...tokens.values()], completions: seen })
    if (route === "GET /__mock/last") return Response.json(lastRequest ?? null)
    if (route === "POST /__mock/fail") {
      const body = (await request.json().catch(() => ({}))) as { status?: number }
      failNext = body.status
      return Response.json({ ok: true, failNext })
    }

    if (route === "GET /code/link")
      return new Response(
        `<!doctype html><title>ShobAI Code (mock)</title><p>Mock ShobAI: code ${url.searchParams.get("code") ?? ""} is approved automatically. You can close this tab.</p>`,
        { headers: { "content-type": "text/html" } },
      )

    if (route === "POST /v1/code/link") {
      const body = (await request.json().catch(() => ({}))) as Partial<Device>
      if (!body.name || !body.os || !body.client) return fail(400)
      const code = `${random(4)}-${random(4)}`
      const link: Link = {
        code,
        pollSecret: random(32, "abcdefghijklmnopqrstuvwxyz0123456789"),
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        polls: 0,
        claimed: false,
        device: {
          id: `dev_${random(10, "abcdefghijklmnopqrstuvwxyz0123456789")}`,
          name: String(body.name).slice(0, 60),
          os: String(body.os),
          client: String(body.client),
          version: String(body.version ?? ""),
          createdAt: now(),
          lastSeenAt: now(),
        },
      }
      links.set(link.pollSecret, link)
      return Response.json(
        { code, pollSecret: link.pollSecret, verifyUrl: `${webOrigin}/code/link`, expiresAt: link.expiresAt },
        { status: 201 },
      )
    }

    if (route === "POST /v1/code/link/poll") {
      const body = (await request.json().catch(() => ({}))) as { pollSecret?: string }
      const link = body.pollSecret ? links.get(body.pollSecret) : undefined
      if (!link) return Response.json({ status: "expired" })
      if (link.claimed) return Response.json({ status: "expired" })
      link.polls++
      if (link.polls < 2) return Response.json({ status: "pending", expiresAt: link.expiresAt })
      link.claimed = true
      const token = `sbc_${random(40, "abcdefghijklmnopqrstuvwxyz0123456789")}`
      tokens.set(token, link.device)
      await saveTokens()
      return Response.json({ status: "approved", token, device: link.device })
    }

    if (url.pathname.startsWith("/v1/code/") && !url.pathname.startsWith("/v1/code/link")) {
      const auth = authorize(request)
      if (!auth.device) return fail(401)

      if (route === "GET /v1/code/me")
        return Response.json({
          user: { name: "Mock User" },
          plan: { id: "basic", name: "Plus" },
          allowed: true,
          device: auth.device,
        })

      if (route === "DELETE /v1/code/devices/current") {
        if (auth.token !== devToken) tokens.delete(auth.token)
        await saveTokens()
        return Response.json({ ok: true })
      }

      if (route === "GET /v1/code/models") return Response.json({ object: "list", data: models })

      if (route === "POST /v1/code/chat/completions") return completion(await request.json())
    }

    return Response.json({ error: { message: "Not found", type: "not_found", code: "not_found" } }, { status: 404 })
  },
})

console.log(`ShobAI mock API listening on http://127.0.0.1:${server.port} (web origin ${webOrigin})`)

type Message = {
  role: string
  content?: string | { type: string; text?: string }[] | null
  tool_calls?: unknown[]
}
type Tool = { type: string; function: { name: string; parameters?: { properties?: Record<string, unknown> } } }
type ChatRequest = {
  model: string
  messages: Message[]
  tools?: Tool[]
  stream?: boolean
  stream_options?: { include_usage?: boolean }
}

function text(message: Message | undefined) {
  if (!message?.content) return ""
  if (typeof message.content === "string") return message.content
  return message.content.map((part) => part.text ?? "").join("")
}

function completion(body: ChatRequest) {
  lastRequest = body
  const lastUser = body.messages.findLastIndex((message) => message.role === "user")
  const prompt = text(body.messages[lastUser])
  seen.push({
    model: body.model,
    stream: Boolean(body.stream),
    messages: body.messages.length,
    tools: (body.tools ?? []).map((tool) => tool.function.name),
    at: now(),
  })
  if (!models.some((model) => model.id === body.model)) return fail(400)

  const demanded = failNext ?? failAll ?? Number(/#(401|402|403|429|503)\b/.exec(prompt)?.[1] ?? NaN)
  failNext = undefined
  if (!Number.isNaN(demanded) && demanded !== undefined) return fail(demanded)

  const answered = body.messages.slice(lastUser + 1).find((message) => message.role === "tool")
  const read = (body.tools ?? []).find((tool) => /^read$/i.test(tool.function.name))
  const path = /(?:read|open|show)\b[^`'"\n]*?[`'"]?([\w./\\:-]+\.[A-Za-z0-9]+)[`'"]?/i.exec(prompt)?.[1]
  const usage = { prompt_tokens: 1200, completion_tokens: 42, prompt_tokens_details: { cached_tokens: 800 } }

  // OpenCode 2 runs tools through Code Mode by default: one `execute` tool that takes JavaScript calling `tools.*`.
  const execute = (body.tools ?? []).find((tool) => tool.function.name === "execute")
  if (!answered && path && (read || execute)) {
    const args = read
      ? (() => {
          const properties = Object.keys(read.function.parameters?.properties ?? {})
          const key = properties.find((name) => /path|file/i.test(name)) ?? properties[0] ?? "filePath"
          return { [key]: path }
        })()
      : { code: `return await tools.read({ path: ${JSON.stringify(path)} })` }
    const call = {
      index: 0,
      id: `call_${random(12, "abcdefghijklmnopqrstuvwxyz0123456789")}`,
      type: "function",
      function: { name: read ? read.function.name : "execute", arguments: JSON.stringify(args) },
    }
    return respond(body, { tool_calls: [call] }, "tool_calls", usage)
  }

  const content = answered
    ? `I read the file. Its first line is: ${firstLine(text(answered))}`
    : !body.tools?.length && /title/i.test(text(body.messages[0]))
      ? "Mock session"
      : `Hello from the ShobAI mock. You said: ${prompt.slice(0, 200)}`
  return respond(body, { content }, "stop", usage)
}

function firstLine(result: string) {
  // Code Mode returns the read tool's JSON result; the plain read tool returns numbered lines ("1: …" or "1\t…").
  const parsed = (() => {
    try {
      const json = JSON.parse(result) as { content?: unknown; result?: { content?: unknown } }
      const content = json.content ?? json.result?.content
      return typeof content === "string" ? content : undefined
    } catch {
      return undefined
    }
  })()
  const value = parsed ?? /"content"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(result)?.[1]?.replaceAll("\\n", "\n") ?? result
  const line = value
    .split(/\r?\n/)
    .map((item) => item.replace(/^\s*\d+[:|\t]\s?/, "").trim())
    // Skip the read tool's own header ("Read file x, lines 1-2") and XML-style wrappers.
    .find((item) => item && !item.startsWith("<") && !/^Read (file|directory)\b/i.test(item))
  return line ?? value.slice(0, 120)
}

function respond(
  body: ChatRequest,
  delta: { content?: string; tool_calls?: unknown[] },
  finish: string,
  usage: Record<string, unknown>,
) {
  const id = `chatcmpl-${random(10, "abcdefghijklmnopqrstuvwxyz0123456789")}`
  const created = Math.floor(Date.now() / 1000)
  const base = { id, object: "chat.completion.chunk", created, model: body.model }
  if (!body.stream)
    return Response.json({
      id,
      object: "chat.completion",
      created,
      model: body.model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: delta.content ?? null, tool_calls: delta.tool_calls },
          finish_reason: finish,
        },
      ],
      usage,
    })

  const chunks: unknown[] = [{ ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] }]
  if (delta.content)
    for (const piece of delta.content.match(/.{1,12}/gs) ?? [])
      chunks.push({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })
  if (delta.tool_calls)
    chunks.push({ ...base, choices: [{ index: 0, delta: { tool_calls: delta.tool_calls }, finish_reason: null }] })
  chunks.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] })
  if (body.stream_options?.include_usage !== false) chunks.push({ ...base, choices: [], usage })

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
        await Bun.sleep(5)
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    },
  })
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } })
}

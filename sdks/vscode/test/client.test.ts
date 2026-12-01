import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { readFileSync } from "node:fs"
import path from "node:path"
import { ApiClient, ApiError } from "../src/client"
import type { ServerEvent } from "../src/wire"

// A local HTTP server standing in for the ShobAI Code server, recording each request the client makes.
const requests: { method: string; url: string; authorization?: string; body: string }[] = []
let server: Server
let base = ""

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      requests.push({ method: req.method ?? "", url: req.url ?? "", authorization: req.headers.authorization, body })
      const url = new URL(req.url ?? "/", "http://x")
      if (req.headers.authorization !== "Basic " + Buffer.from("opencode:secret").toString("base64")) {
        res.writeHead(401, { "content-type": "application/json" })
        return res.end(JSON.stringify({ _tag: "UnauthorizedError", message: "Authentication required" }))
      }
      if (url.pathname === "/api/event") {
        res.writeHead(200, { "content-type": "text/event-stream" })
        res.write('data: {"id":"evt_1","type":"server.connected","data":{}}\n\n: heartbeat\n')
        res.write('data: {"id":"evt_2","type":"session.text.delta",')
        return res.end('"data":{"sessionID":"ses_1","delta":"hi"}}\n\n')
      }
      if (url.pathname === "/api/session/ses_missing") {
        res.writeHead(404, { "content-type": "application/json" })
        return res.end(JSON.stringify({ _tag: "SessionNotFoundError", message: "Session not found" }))
      }
      const replies: Record<string, unknown> = {
        "GET /api/info": { version: "local" },
        "GET /api/session": { data: [{ id: "ses_1" }], cursor: {} },
        "GET /api/session/ses_1": { data: { id: "ses_1" } },
        "POST /api/session": { data: { id: "ses_2" } },
        "GET /api/session/ses_1/message": { data: [{ id: "msg_2" }, { id: "msg_1" }], cursor: {} },
        "POST /api/session/ses_1/prompt": { data: { id: "msg_3" } },
        "POST /api/session/ses_1/interrupt": { interrupted: true },
        "GET /api/model": { location: {}, data: [{ id: "auto-code" }] },
        "GET /api/model/default": { location: {}, data: null },
        "GET /api/permission/request": { location: {}, data: [] },
      }
      const reply = replies[`${req.method} ${url.pathname}`]
      if (reply === undefined) {
        res.writeHead(204)
        return res.end()
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(reply))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`
})

afterAll(() => server.close())

const client = () => new ApiClient({ url: base, username: "opencode", password: "secret" })

describe("ApiClient", () => {
  test("calls each endpoint with Basic auth and the right query and body", async () => {
    const api = client()
    expect(await api.info()).toEqual({ version: "local" })
    expect(await api.listSessions("C:\\work")).toEqual([{ id: "ses_1" }] as never)
    await api.getSession("ses_1")
    await api.createSession("C:\\work", { id: "auto-code", providerID: "shobai" })
    expect((await api.messages("ses_1")).map((message) => message.id)).toEqual(["msg_1", "msg_2"])
    await api.prompt("ses_1", "hello", [{ uri: "file:///C:/work/a.ts?start=1&end=2", name: "a.ts" }])
    await api.interrupt("ses_1")
    await api.switchModel("ses_1", { id: "auto-code", providerID: "shobai" })
    await api.models("C:\\work")
    await api.defaultModel("C:\\work")
    await api.permissions("C:\\work")
    await api.replyPermission("ses_1", "per_1", "always")

    const sessionList = new URL(requests.find((request) => request.url.startsWith("/api/session?"))!.url, base)
    expect(Object.fromEntries(sessionList.searchParams)).toEqual({
      directory: "C:\\work",
      limit: "50",
      order: "desc",
      parentID: "null",
      archived: "false",
    })
    const models = new URL(requests.find((request) => request.url.startsWith("/api/model?"))!.url, base)
    expect(models.searchParams.get("location[directory]")).toBe("C:\\work")
    expect(JSON.parse(requests.find((request) => request.url === "/api/session/ses_1/prompt")!.body)).toEqual({
      text: "hello",
      files: [{ uri: "file:///C:/work/a.ts?start=1&end=2", name: "a.ts" }],
    })
    expect(JSON.parse(requests.find((request) => request.url === "/api/session")!.body)).toEqual({
      location: { directory: "C:\\work" },
      model: { id: "auto-code", providerID: "shobai" },
    })
    expect(JSON.parse(requests.find((request) => request.url.endsWith("/reply"))!.body)).toEqual({ decision: "always" })
    expect(requests.every((request) => request.authorization?.startsWith("Basic "))).toBe(true)
  })

  test("every request matches a path and method in the server's OpenAPI spec", () => {
    const spec = JSON.parse(
      readFileSync(path.join(import.meta.dir, "..", "..", "..", "packages", "protocol", "openapi.json"), "utf8"),
    ) as { paths: Record<string, Record<string, unknown>> }
    const routes = Object.entries(spec.paths).flatMap(([template, methods]) =>
      Object.keys(methods).map((method) => ({
        method: method.toUpperCase(),
        pattern: new RegExp("^" + template.replace(/\{[^}]+\}/g, "[^/]+") + "$"),
      })),
    )
    const unmatched = requests.filter(
      (request) =>
        !routes.some((route) => route.method === request.method && route.pattern.test(request.url.split("?")[0])),
    )
    expect(requests.length).toBeGreaterThan(10)
    expect(unmatched).toEqual([])
  })

  test("turns server errors into ApiError with the server's tag", async () => {
    const error = await client()
      .getSession("ses_missing")
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 404, tag: "SessionNotFoundError", message: "Session not found" })
    const unauthorized = await new ApiClient({ url: base, username: "opencode", password: "wrong" })
      .info()
      .catch((caught: unknown) => caught)
    expect(unauthorized).toMatchObject({ status: 401, tag: "UnauthorizedError" })
  })

  test("streams events, skipping heartbeats and joining split chunks", async () => {
    const events: ServerEvent[] = []
    await client().events(new AbortController().signal, (event) => events.push(event))
    expect(events.map((event) => event.type)).toEqual(["server.connected", "session.text.delta"])
    expect(events[1].data).toEqual({ sessionID: "ses_1", delta: "hi" })
  })
})

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import type { Server } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { ApiClient } from "../src/client"
import { startPrivateServer, type PrivateServer } from "../src/server"
import { Transcript } from "../src/transcript"
import type { ServerEvent } from "../src/wire"
import { stubConfig, stubProvider } from "./stub-provider"

// End-to-end against the real server from this repository (`packages/cli`), started exactly as the panel starts
// `shobai`, with a stub OpenAI-compatible provider that returns the ShobAI Code contract's errors.
// Needs the root `bun install`. Run with: SHOBAI_CODE_LIVE=1 bun test test/live.test.ts
const live = process.env.SHOBAI_CODE_LIVE === "1"
const repo = path.join(import.meta.dir, "..", "..", "..")

const errors = ["e401", "e402", "e403"]

describe.skipIf(!live)("live server", () => {
  let home = ""
  let work = ""
  let provider: Server
  let server: PrivateServer
  let client: ApiClient
  const events: ServerEvent[] = []
  const stream = new AbortController()

  beforeAll(async () => {
    home = mkdtempSync(path.join(tmpdir(), "shobai-live-"))
    work = path.join(home, "work")
    provider = stubProvider()
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve))
    const address = provider.address()
    const port = typeof address === "object" && address ? address.port : 0
    mkdirSync(work)
    server = await startPrivateServer({
      command: process.execPath,
      args: ["run", "--cwd", path.join(repo, "packages", "cli"), "src/index.ts"],
      cwd: work,
      timeoutMs: 120_000,
      env: {
        OPENCODE_TEST_HOME: home,
        XDG_DATA_HOME: path.join(home, "data"),
        XDG_CACHE_HOME: path.join(home, "cache"),
        XDG_CONFIG_HOME: path.join(home, "config"),
        XDG_STATE_HOME: path.join(home, "state"),
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        OPENCODE_CONFIG_CONTENT: JSON.stringify(stubConfig(port)),
      },
    })
    client = new ApiClient(server.endpoint)
    void client.events(stream.signal, (event) => events.push(event)).catch(() => undefined)
  }, 150_000)

  afterAll(async () => {
    stream.abort()
    server?.stop()
    await server?.exited
    provider?.close()
    if (home) rmSync(home, { recursive: true, force: true })
  })

  async function until<T>(find: () => T | undefined, ms = 30_000) {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      const found = find()
      if (found) return found
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error("timed out")
  }

  async function turn(sessionID: string, text: string, files = [] as { uri: string; name: string }[]) {
    const start = events.length
    await client.prompt(sessionID, text, files)
    return until(() =>
      events
        .slice(start)
        .find(
          (event) =>
            event.data.sessionID === sessionID &&
            /^session\.execution\.(succeeded|failed|interrupted)$/.test(event.type),
        ),
    )
  }

  test("runs a session end to end", async () => {
    expect((await client.info()).version).toBeString()
    const session = await client.createSession(work, undefined)
    expect((await client.listSessions(session.location.directory)).map((item) => item.id)).toContain(session.id)
    const transcript = new Transcript(session.id)
    const mark = events.length

    const file = path.join(work, "a.ts")
    writeFileSync(file, "one\ntwo\nthree\n")
    expect(
      (await turn(session.id, "say hi", [{ uri: pathToFileURL(file).href + "?start=1&end=2", name: "a.ts" }])).type,
    ).toBe("session.execution.succeeded")
    for (const key of errors) expect((await turn(session.id, key)).type).toBe("session.execution.failed")

    const before = events.length
    const editing = client.prompt(session.id, "doedit please", [])
    const asked = await until(() => events.slice(before).find((event) => event.type === "permission.asked"))
    await editing
    const pending = await client.permissions(work)
    expect(pending.map((request) => request.id)).toContain(String(asked.data.id))
    await client.replyPermission(session.id, String(asked.data.id), "once")
    await until(() =>
      events
        .slice(before)
        .find((event) => event.type === "session.execution.succeeded" && event.data.sessionID === session.id),
    )

    events.slice(mark).forEach((event) => transcript.apply(event))
    const live = transcript.messages
    transcript.load(await client.messages(session.id))
    for (const view of [live, transcript.messages]) {
      const kinds = view.flatMap((message) => (message.kind === "assistant" ? [message.error?.kind ?? "ok"] : []))
      expect(kinds).toEqual(["ok", "signin", "credits", "plan", "ok", "ok"])
      const tool = view
        .flatMap((message) => (message.kind === "assistant" ? message.parts : []))
        .find((part) => part.type === "tool")
      expect(tool).toMatchObject({ name: "write", status: "completed" })
      expect(view.find((message) => message.kind === "user")).toMatchObject({ text: "say hi" })
    }
    expect(transcript.messages.find((message) => message.kind === "user")).toMatchObject({ files: ["a.ts"] })
    expect(await client.interrupt(session.id)).toEqual({ interrupted: false })
  }, 180_000)
})

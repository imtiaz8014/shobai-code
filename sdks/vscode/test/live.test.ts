import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import type { Server } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { ApiClient } from "../src/client"
import { startPrivateServer, type PrivateServer } from "../src/server"
import { Transcript } from "../src/transcript"
import type { ViewMessage, ViewPart } from "../src/view"
import type { PermissionRequest, ServerEvent } from "../src/wire"
import { stubConfig, stubProvider } from "./stub-provider"

// End-to-end against the real server from this repository (`packages/cli`), started exactly as the panel starts
// `shobai`, with a stub OpenAI-compatible provider that returns the ShobAI Code contract's errors. On Windows the
// server is launched through a `.cmd` wrapper, like npm's `shobai.cmd`.
// Needs the root `bun install`. Run with: SHOBAI_CODE_LIVE=1 bun test test/live.test.ts
// Add SHOBAI_CODE_LIVE_FLAGS=release to turn off the work-in-progress Code Mode flag, as release builds do.
const live = process.env.SHOBAI_CODE_LIVE === "1"
const release = process.env.SHOBAI_CODE_LIVE_FLAGS === "release"
const repo = path.join(import.meta.dir, "..", "..", "..")
const windows = process.platform === "win32"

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
    mkdirSync(work)
    provider = stubProvider()
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve))
    const address = provider.address()
    const port = typeof address === "object" && address ? address.port : 0
    const cli = path.join(repo, "packages", "cli")
    const wrapper = path.join(home, "shobai-dev.cmd")
    if (windows) writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" run --cwd "${cli}" src\\index.ts %*\r\n`)
    server = await startPrivateServer({
      command: windows ? wrapper : process.execPath,
      args: windows ? [] : ["run", "--cwd", cli, "src/index.ts"],
      cwd: work,
      timeoutMs: 120_000,
      env: {
        OPENCODE_TEST_HOME: home,
        XDG_DATA_HOME: path.join(home, "data"),
        XDG_CACHE_HOME: path.join(home, "cache"),
        XDG_CONFIG_HOME: path.join(home, "config"),
        XDG_STATE_HOME: path.join(home, "state"),
        OPENCODE_DISABLE_MODELS_FETCH: "1",
        OPENCODE_CONFIG_CONTENT: JSON.stringify(stubConfig(port, release ? { full_codemode: false } : undefined)),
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

  const finished = (sessionID: string, from: number) =>
    until(() =>
      events
        .slice(from)
        .find(
          (event) =>
            event.data.sessionID === sessionID &&
            /^session\.execution\.(succeeded|failed|interrupted)$/.test(event.type),
        ),
    )

  async function turn(sessionID: string, text: string, files = [] as { uri: string; name: string }[]) {
    const start = events.length
    await client.prompt(sessionID, text, files)
    return finished(sessionID, start)
  }

  // A tool call that asks to edit: approve it once through the permission API, as the panel's button does.
  async function approvedTurn(sessionID: string, text: string) {
    const start = events.length
    await client.prompt(sessionID, text, [])
    const asked = await until(() => events.slice(start).find((event) => event.type === "permission.asked"))
    const pending = await client.permissions(work)
    expect(pending.map((request) => request.id)).toContain(String(asked.data.id))
    await client.replyPermission(sessionID, String(asked.data.id), "once")
    return finished(sessionID, start)
  }

  const tools = (view: ViewMessage[]) =>
    view
      .flatMap((message) => (message.kind === "assistant" ? message.parts : []))
      .filter((part): part is Extract<ViewPart, { type: "tool" }> => part.type === "tool")

  test("runs a session end to end", async () => {
    expect((await client.info()).version).toBeString()
    const session = await client.createSession(work, undefined)
    expect((await client.listSessions(session.location.directory)).map((item) => item.id)).toContain(session.id)
    const transcript = new Transcript(session.id)
    const mark = events.length

    const file = path.join(work, "a.ts")
    writeFileSync(file, "one\ntwo\nthree\n")
    const attachment = { uri: pathToFileURL(file).href + "?start=1&end=2", name: "a.ts" }
    expect((await turn(session.id, "say hi", [attachment])).type).toBe("session.execution.succeeded")
    for (const key of errors) expect((await turn(session.id, key)).type).toBe("session.execution.failed")
    expect((await approvedTurn(session.id, "doedit please")).type).toBe("session.execution.succeeded")
    expect(readFileSync(path.join(work, "hello.txt"), "utf8")).toBe("hello\n")
    expect((await approvedTurn(session.id, "dochange please")).type).toBe("session.execution.succeeded")
    expect(readFileSync(path.join(work, "hello.txt"), "utf8")).toBe("hello world\n")

    // Fold the events the way the panel does, including permission previews.
    events.slice(mark).forEach((event) => {
      transcript.apply(event)
      if (event.type === "permission.asked") transcript.preview(event.data as unknown as PermissionRequest)
    })
    const live = transcript.messages
    transcript.load(await client.messages(session.id))
    for (const view of [live, transcript.messages]) {
      const kinds = view.flatMap((message) => (message.kind === "assistant" ? [message.error?.kind ?? "ok"] : []))
      expect(kinds).toEqual(["ok", "signin", "credits", "plan", "ok", "ok", "ok", "ok"])
      const [write, edit] = tools(view)
      // `write` results carry no diff; the permission request's preview stands in for it.
      expect(write).toMatchObject({
        name: "write",
        status: "completed",
        diffs: [{ file: "hello.txt", status: "added" }],
      })
      expect(edit).toMatchObject({
        name: "edit",
        status: "completed",
        diffs: [{ file: "hello.txt", status: "modified" }],
      })
      expect(edit.diffs[0].patch ?? edit.diffs[0].snippet?.after).toContain("hello world")
      expect(view.find((message) => message.kind === "user")).toMatchObject({ text: "say hi" })
    }
    // After a reload, the `edit` diff comes from the server's own result metadata, not a fallback.
    expect(tools(transcript.messages)[1].diffs[0].patch).toContain("+hello world")
    expect(transcript.messages.find((message) => message.kind === "user")).toMatchObject({ files: ["a.ts"] })
    // A session created without a model runs on the configured default, which the panel shows.
    expect(transcript.model).toEqual({ id: "auto-code", providerID: "shobai" })
    console.log(
      "models listed after a turn:",
      (await client.models(work)).map((model) => `${model.providerID}/${model.id}`),
    )
    expect(await client.interrupt(session.id)).toEqual({ interrupted: false })
  }, 180_000)

  test("stopping ends the server process tree", async () => {
    server.stop()
    await server.exited
    if (!windows) return
    // With a `.cmd` launcher the child is cmd.exe; the bun server under it must exit too when the lease closes.
    const cli = path.join(repo, "packages", "cli")
    const survivors = () =>
      spawnSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.CommandLine -like '*${cli}*serve --stdio*' -or $_.CommandLine -like '*${path.basename(home)}*') }).Count`,
        ],
        { encoding: "utf8" },
      ).stdout.trim()
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && survivors() !== "0") await new Promise((resolve) => setTimeout(resolve, 250))
    expect(survivors()).toBe("0")
  }, 30_000)
})

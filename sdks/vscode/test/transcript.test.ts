import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { SseParser } from "../src/client"
import { Transcript, classifyError, fromMessages, toolDiffs } from "../src/transcript"
import type { ViewMessage } from "../src/view"
import type { MessageInfo, PermissionRequest, ServerEvent } from "../src/wire"

// Fixtures are `/api/event` streams recorded from the real v2.4.3 server driven by a stub provider that returns the
// ShobAI Code contract's errors (paths sanitized).
function replay(name: string) {
  const events: ServerEvent[] = []
  const parser = new SseParser((event) => events.push(event))
  const text = readFileSync(path.join(import.meta.dir, "fixtures", name), "utf8")
  // Feed in uneven chunks to exercise buffering across reads.
  for (let index = 0; index < text.length; index += 97) parser.push(text.slice(index, index + 97))
  const created = events.find((event) => event.type === "session.created")
  const transcript = new Transcript(String(created?.data.sessionID))
  // As the panel does: fold every event, and record edit previews from permission requests.
  events.forEach((event) => {
    transcript.apply(event)
    if (event.type === "permission.asked") transcript.preview(event.data as unknown as PermissionRequest)
  })
  return { events, transcript }
}

type Assistant = Extract<ViewMessage, { kind: "assistant" }>
const assistants = (messages: ViewMessage[]) =>
  messages.filter((message): message is Assistant => message.kind === "assistant")

describe("live event replay", () => {
  test("streams text, a tool call with its file diff, and a plan error", () => {
    const { transcript } = replay("run2.sse")
    const users = transcript.messages
      .filter((message) => message.kind === "user")
      .map((message) => message.kind === "user" && message.text)
    expect(users).toEqual(["say hi", "e403", "doedit please"])
    const [hello, plan, edit] = assistants(transcript.messages)
    expect(hello.parts).toEqual([{ type: "text", key: "text:0", text: "Hello from **stub** provider." }])
    expect(hello.streaming).toBe(false)
    expect(plan.error).toEqual({
      kind: "plan",
      message: "ShobAI Code needs Plus or above: http://localhost:3000/pricing",
      link: "http://localhost:3000/pricing",
    })
    const tool = edit.parts.find((part) => part.type === "tool")
    expect(tool).toMatchObject({ type: "tool", name: "write", title: "write hello.txt", status: "completed" })
    // The write result has no diff; the permission request's preview fills it in.
    expect(tool?.type === "tool" && tool.diffs).toEqual([
      {
        file: "hello.txt",
        additions: 1,
        deletions: 0,
        status: "added",
        patch: expect.stringContaining("+hello from stub"),
      },
    ])
    expect(transcript.busy).toBe(false)
    expect(transcript.model).toEqual({ id: "auto-code", providerID: "shobai" })
  })

  test("keeps a permission preview across a reload", () => {
    const { transcript } = replay("run2.sse")
    const edit = assistants(transcript.messages)[2]
    transcript.load([
      {
        type: "assistant",
        id: edit.id,
        time: { created: 1, completed: 2 },
        content: [
          {
            type: "tool",
            id: "call_1",
            name: "write",
            state: {
              status: "completed",
              input: { path: "hello.txt", content: "x" },
              content: [{ type: "text", text: "ok" }],
              metadata: { truncated: false },
            },
          },
        ],
      },
    ])
    const tool = assistants(transcript.messages)[0].parts[0]
    expect(tool.type === "tool" && tool.diffs.map((diff) => diff.file)).toEqual(["hello.txt"])
  })

  test("maps sign-in, credits and rate-limit retries", () => {
    const { transcript } = replay("run1.sse")
    const [, signin, credits, rate] = assistants(transcript.messages)
    expect(signin.error?.kind).toBe("signin")
    expect(credits.error).toMatchObject({ kind: "credits", link: "http://localhost:3000/usage" })
    expect(rate.retry).toMatchObject({ kind: "rate", message: "Too many requests" })
    expect(rate.retry?.attempt).toBeGreaterThan(1)
    expect(rate.retry?.retryAt).toBeNumber()
    // The recording stops while the 429 is still being retried.
    expect(transcript.busy).toBe(true)
  })

  test("view models never carry cost or token numbers", () => {
    const { transcript } = replay("run2.sse")
    const json = JSON.stringify(transcript.messages)
    expect(json).not.toContain("cost")
    expect(json).not.toContain("tokens")
  })

  test("ignores events of other sessions", () => {
    const transcript = new Transcript("ses_other")
    const { events } = replay("run2.sse")
    expect(events.some((event) => transcript.apply(event))).toBe(false)
    expect(transcript.messages).toEqual([])
  })
})

describe("load", () => {
  const list: MessageInfo[] = [
    {
      type: "user",
      id: "msg_1",
      text: "fix it",
      files: [{ name: "a.ts", source: { type: "uri", uri: "file:///C:/work/a.ts?start=1&end=2" } }],
    },
    {
      type: "assistant",
      id: "msg_2",
      time: { created: 1, completed: 2 },
      content: [
        { type: "reasoning", text: "think" },
        { type: "text", text: "Done." },
        {
          type: "tool",
          id: "call_1",
          name: "edit",
          state: {
            status: "completed",
            input: { path: "a.ts", oldString: "a", newString: "b" },
            content: [{ type: "text", text: "Edited a.ts" }],
            metadata: {
              files: [{ file: "a.ts", patch: "@@ -1 +1 @@\n-a\n+b\n", additions: 1, deletions: 1, status: "modified" }],
            },
          },
        },
      ],
    },
    { type: "idle", id: "msg_3", outcome: "succeeded" },
    { type: "user", id: "msg_4", text: "again" },
    {
      type: "assistant",
      id: "msg_5",
      time: { created: 3, completed: 4 },
      content: [],
      error: { type: "provider.auth", message: "Run `shobai login`", status: 401 },
    },
    {
      type: "idle",
      id: "msg_6",
      outcome: "failed",
      error: { type: "provider.auth", message: "Run `shobai login`", status: 401 },
    },
    { type: "model-switched", id: "msg_7" },
  ]

  test("maps the server's message list", () => {
    const messages = fromMessages(list)
    expect(messages.map((message) => message.kind)).toEqual(["user", "assistant", "user", "assistant"])
    expect(messages[0]).toMatchObject({ files: ["a.ts"] })
    const tool = (messages[1] as Assistant).parts[2]
    expect(tool).toMatchObject({
      type: "tool",
      title: "edit a.ts",
      status: "completed",
      output: "Edited a.ts",
      diffs: [{ file: "a.ts", additions: 1, deletions: 1, status: "modified", patch: "@@ -1 +1 @@\n-a\n+b\n" }],
    })
    expect((messages[3] as Assistant).error?.kind).toBe("signin")
  })

  test("keeps a message that is still streaming live", () => {
    const transcript = new Transcript("ses_1")
    transcript.apply({ type: "session.step.started", data: { sessionID: "ses_1", assistantMessageID: "msg_9" } })
    transcript.apply({
      type: "session.text.delta",
      data: { sessionID: "ses_1", assistantMessageID: "msg_9", ordinal: 0, delta: "Hel" },
    })
    transcript.load([{ type: "assistant", id: "msg_9", time: { created: 1 }, content: [] }])
    expect((transcript.messages[0] as Assistant).parts).toEqual([{ type: "text", key: "text:0", text: "Hel" }])
    transcript.load([
      {
        type: "assistant",
        id: "msg_9",
        time: { created: 1, completed: 2 },
        content: [{ type: "text", text: "Hello" }],
      },
    ])
    expect((transcript.messages[0] as Assistant).parts).toEqual([{ type: "text", key: "text:0", text: "Hello" }])
  })
})

describe("classifyError", () => {
  test("uses the contract's error code when the status is missing", () => {
    const body = JSON.stringify({ error: { message: "no", type: "billing", code: "insufficient_credits" } })
    expect(
      classifyError({ type: "x", message: "You're out of credits: https://shobai.app/usage.", response: { body } }),
    ).toEqual({
      kind: "credits",
      message: "You're out of credits: https://shobai.app/usage.",
      link: "https://shobai.app/usage",
    })
  })

  test("a 403 is a plan error even though the server types it provider.auth", () => {
    expect(classifyError({ type: "provider.auth", message: "needs Plus", status: 403 }).kind).toBe("plan")
  })

  test("unknown errors pass through", () => {
    expect(classifyError({ type: "x", message: "boom", status: 500 })).toEqual({
      kind: "other",
      message: "boom",
      link: undefined,
    })
  })

  test("a missing ShobAI model after a sign-out says how to fix it", () => {
    const error = classifyError({ type: "x", message: "Model unavailable: shobai/default" })
    expect(error.kind).toBe("other")
    expect(error.message).toContain("sign in again")
    expect(classifyError({ type: "x", message: "Model unavailable: other/x" }).message).toBe("Model unavailable: other/x")
  })
})

describe("toolDiffs", () => {
  test("falls back to an edit call's replaced text", () => {
    expect(toolDiffs({ filePath: "b.ts", oldString: "x\ny", newString: "z" }, undefined)).toEqual([
      { file: "b.ts", additions: 1, deletions: 2, status: "modified", snippet: { before: "x\ny", after: "z" } },
    ])
  })

  test("ignores malformed metadata", () => {
    expect(toolDiffs({}, { files: [{ file: 1 }] })).toEqual([])
  })
})

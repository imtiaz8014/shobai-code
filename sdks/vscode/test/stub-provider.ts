import { createServer } from "node:http"

// A stub OpenAI-compatible provider that answers like the ShobAI Code endpoint (docs/CODE-CONTRACT.md), for testing
// the panel without a ShobAI account. A message containing a trigger word gets that response:
//   e401, e402, e403, e429  the contract's error for that status
//   doedit                  a `write` tool call creating hello.txt, which asks for edit permission
//   dochange                an `edit` tool call changing hello.txt to "hello world"
//   anything else           a short streamed markdown reply
//
// Run it on its own for manual testing: bun test/stub-provider.ts 4999

const errors: Record<string, [number, string, string]> = {
  e401: [401, "unauthenticated", "Run `shobai login`"],
  e402: [402, "insufficient_credits", "You're out of credits: http://localhost:3000/usage"],
  e403: [403, "plan_required", "ShobAI Code needs Plus or above: http://localhost:3000/pricing"],
  e429: [429, "rate_limited", "Too many requests. Try again in a minute."],
}

export function stubProvider() {
  const chunk = (delta: object, finish?: string) =>
    `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish ?? null }] })}\n\n`
  return createServer((req, res) => {
    let body = ""
    req.on("data", (part) => (body += part))
    req.on("end", () => {
      const messages = (JSON.parse(body || "{}").messages ?? []) as { role: string; content: unknown }[]
      const last = JSON.stringify([...messages].reverse().find((message) => message.role === "user")?.content ?? "")
      const error = Object.entries(errors).find(([key]) => last.includes(key))?.[1]
      if (error) {
        res.writeHead(error[0], {
          "content-type": "application/json",
          ...(error[0] === 429 ? { "retry-after": "60" } : {}),
        })
        return res.end(JSON.stringify({ error: { message: error[2], type: "x", code: error[1] } }))
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      // Only a tool result after the latest user message means this turn's call already ran.
      const lastUser = messages.map((message) => message.role).lastIndexOf("user")
      const toolDone = messages.slice(lastUser).some((message) => message.role === "tool")
      const call = last.includes("doedit")
        ? { name: "write", input: { path: "hello.txt", content: "hello\n" } }
        : last.includes("dochange")
          ? { name: "edit", input: { path: "hello.txt", oldString: "hello", newString: "hello world" } }
          : undefined
      if (call && !toolDone) {
        const tool = { index: 0, id: "call_" + call.name, type: "function" }
        res.write(
          chunk({ tool_calls: [{ ...tool, function: { name: call.name, arguments: JSON.stringify(call.input) } }] }),
        )
        res.write(chunk({}, "tool_calls"))
        return res.end("data: [DONE]\n\n")
      }
      ;["Hello ", "from the **stub** provider.\n\n", "```ts\nconst ok = true\n```"].forEach((text) =>
        res.write(chunk({ content: text })),
      )
      res.write(chunk({}, "stop"))
      res.end("data: [DONE]\n\n")
    })
  })
}

/** Server config (for `OPENCODE_CONFIG_CONTENT`) that makes the stub the default model and asks before edits. */
export function stubConfig(port: number, flags?: Record<string, boolean>) {
  return {
    ...(flags ? { experimental: flags } : {}),
    provider: {
      shobai: {
        npm: "@ai-sdk/openai-compatible",
        name: "ShobAI",
        options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "test" },
        models: { "auto-code": { name: "ShobAI Auto", tool_call: true } },
      },
    },
    model: "shobai/auto-code",
    permission: { edit: "ask" },
  }
}

if (import.meta.main) {
  const port = Number(process.argv[2] ?? 4999)
  stubProvider().listen(port, "127.0.0.1", () => {
    console.log(`Stub provider on http://127.0.0.1:${port}/v1`)
    console.log(`OPENCODE_CONFIG_CONTENT=${JSON.stringify(stubConfig(port))}`)
  })
}

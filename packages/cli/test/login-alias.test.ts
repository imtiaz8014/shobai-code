import { NodeServices } from "@effect/platform-node"
import { expect, test } from "bun:test"
import { Console, Effect, Option, Stdio } from "effect"
import { Commands, Server } from "../src/commands/commands"
import { Runtime } from "../src/framework/runtime"

// ShobAI Code: `login` is ShobAI sign-in (not an alias of `auth login`), listed in root help with logout and whoami.
test("login, logout and whoami are listed in root help next to auth", async () => {
  const root = await run(["--help"])

  expect(root.help).toMatch(/^\s+auth\s/m)
  expect(root.help).toMatch(/^\s+login\s+Sign in to ShobAI/m)
  expect(root.help).toMatch(/^\s+logout\s/m)
  expect(root.help).toMatch(/^\s+whoami\s/m)
})

test("login takes only the server flags, while auth login keeps its own arguments", async () => {
  const url = "http://127.0.0.1:4096"
  const [login, auth] = await Promise.all([
    run(["login", "--server", url]),
    run(["auth", "login", "openai", "--method", "api", "--answer", "key=value", "--server", url]),
  ])

  expect(login.calls).toEqual([{ command: "login", input: {}, server: Option.some(url) }])
  expect(auth.calls).toEqual([
    {
      command: "auth login",
      input: { target: Option.some("openai"), method: Option.some("api"), answer: ["key=value"] },
      server: Option.some(url),
    },
  ])
})

async function run(args: ReadonlyArray<string>) {
  const pages: string[] = []
  const calls: Array<{ command: string; input: unknown; server: unknown }> = []
  const capture = (command: string) => async () => ({
    default: (input: unknown) =>
      Effect.gen(function* () {
        calls.push({ command, input, server: yield* Effect.serviceOption(Server).pipe(Effect.map(Option.flatten)) })
      }),
  })
  await Effect.runPromise(
    Runtime.run(
      Commands,
      [
        { spec: Commands.commands.login.spec, load: capture("login") },
        { spec: Commands.commands.auth.commands.login.spec, load: capture("auth login") },
      ],
      { version: "test" },
    ).pipe(
      Effect.provideService(
        Console.Console,
        Object.assign(Object.create(console), { log: (page: string) => pages.push(page) }),
      ),
      Effect.provide(Stdio.layerTest({ args: Effect.succeed(args) })),
      Effect.provide(NodeServices.layer),
    ),
  )
  return { help: pages.join("\n"), calls }
}

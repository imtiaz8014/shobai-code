// ShobAI Code: helpers shared by `shobai login`, `logout`, `whoami` and the signed-out check. See SHOBAI.md.
import { log } from "@clack/prompts"
import { Effect } from "effect"
import type { OpenCodeClient } from "@opencode/client"
import { OPENCODE_VERSION } from "../../../version"
import { oauthLogin } from "../auth/login"
import { connectMethods, loadIntegrations, request } from "../auth/shared"

export const integrationID = "shobai"

/** Mirrors `apiOrigin` in packages/core/src/plugin/provider/shobai.ts, which the CLI does not depend on. */
export function apiOrigin(metadata?: Readonly<Record<string, unknown>>) {
  const value =
    process.env.SHOBAI_API_URL || (typeof metadata?.api === "string" && metadata.api) || "https://api.shobai.app"
  return value.replace(/\/+$/, "")
}

export const credentials = Effect.fn("cli.shobai.credentials")(function* (client: OpenCodeClient) {
  const list = yield* request((signal) => client.credential.list({ signal }))
  return list.filter((credential) => credential.integrationID === integrationID)
})

/** Runs the device link and keeps only the new sign-in, signing older ones of this computer out. */
export const signIn = Effect.fn("cli.shobai.sign-in")(function* (client: OpenCodeClient) {
  const integration = (yield* loadIntegrations(client)).find((item) => item.id === integrationID)
  const method = integration && connectMethods(integration).find((item) => item.type === "oauth")
  if (!integration || !method || method.type !== "oauth")
    return yield* Effect.fail(new Error("This build has no ShobAI sign-in. Reinstall ShobAI Code."))
  const previous = yield* credentials(client)
  // The background server may run without the SHOBAI_API_URL this shell has, so pass it along.
  yield* oauthLogin(client, integration, method, process.env.SHOBAI_API_URL ? { api: apiOrigin() } : undefined)
  yield* Effect.forEach(
    previous,
    (credential) =>
      request((signal) => client.credential.remove({ credentialID: credential.id }, { signal })).pipe(Effect.ignore),
    { discard: true },
  )
})

export type Me = {
  readonly user: { readonly name?: string }
  readonly plan: { readonly id: string; readonly name: string }
  readonly allowed: boolean
  readonly device?: { readonly name?: string }
}

/** `GET /v1/code/me` with the active ShobAI credential; undefined when signed out. */
export const me = Effect.fn("cli.shobai.me")(function* (client: OpenCodeClient) {
  const active = (yield* credentials(client)).find((credential) => credential.active)
  if (!active || active.value.type !== "oauth") return undefined
  const value = active.value
  const api = apiOrigin(value.metadata)
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      fetch(`${api}/v1/code/me`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        headers: {
          Authorization: `Bearer ${value.access}`,
          Accept: "application/json",
          "X-ShobAI-Code-Version": `cli/${OPENCODE_VERSION}`,
        },
      }),
    catch: (cause) => new Error(`Could not reach ShobAI at ${api}: ${String(cause)}`),
  })
  if (response.status === 401)
    return yield* Effect.fail(new Error("Your ShobAI sign-in is no longer valid. Run `shobai login`."))
  if (!response.ok) return yield* Effect.fail(new Error(`ShobAI answered HTTP ${response.status}.`))
  return (yield* Effect.promise(() => response.json())) as Me
})

export function describe(account: Me) {
  log.info(`Signed in as ${account.user.name ?? "a ShobAI user"} (${account.plan.name} plan)`)
  if (account.device?.name) log.info(`This computer: ${account.device.name}`)
  if (!account.allowed) log.warn("ShobAI Code needs the Plus plan or above: https://shobai.app/pricing")
}

// ShobAI Code: the built-in ShobAI provider. It is the only provider enabled by default in this fork.
//
// - Integration `shobai` with one OAuth-style method, `device`, that runs the ShobAI device link
//   (`POST /v1/code/link`, poll `POST /v1/code/link/poll`) and stores the code token as an OAuth credential.
//   Removing the credential (`shobai logout`) signs the device out remotely (`DELETE /v1/code/devices/current`).
// - Provider `shobai`: the OpenAI-compatible endpoint `${SHOBAI_API_URL}/v1/code`, with the models from
//   `GET /v1/code/models`; the model marked `default: true` becomes the default model.
// - ShobAI API errors (401, 402, 403, 429, 503) are rewritten into clear messages, and the ones a retry can't fix are
//   marked `x-should-retry: false`.
//
// See SHOBAI.md at the repository root.
import os from "node:os"
import { define } from "@opencode/plugin/effect/plugin"
import type { IntegrationOAuthMethodRegistration } from "@opencode/plugin/effect/integration"
import type { SessionHooks, SessionHttpResponse } from "@opencode/plugin/effect/session"
import { SystemPart } from "@opencode/ai/effect"
import { Duration, Effect, Schedule, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Credential } from "../../credential.js"
import { Integration } from "../../integration.js"
import { Model } from "../../model.js"
import type { PluginInternal } from "../internal.js"
import { activeCredential } from "./credential-settings.js"
import { ProviderRefresh } from "./refresh.js"

export const integrationID = "shobai"
export const providerID = "shobai"
export const defaultApi = "https://api.shobai.app"
const methodID = Integration.MethodID.make("device")
// Shown before sign-in, and while the model list can't be loaded, so a prompt reaches the API and its answer
// (for example "Run `shobai login`") is what the user sees instead of "no model".
const placeholder = { id: "shobai/auto-code", name: "ShobAI Auto", context_length: 200_000, max_output_tokens: 32_000 }

const efforts = ["low", "medium", "high"] as const

const identity = [
  "# Product",
  "You are running in ShobAI Code, the terminal coding agent from ShobAI (https://shobai.app), built on OpenCode.",
  "When the user asks what tool or app this is, call it ShobAI Code. Its command is `shobai`; `shobai login` signs in,",
  "and usage is paid with ShobAI credits (see https://shobai.app/usage).",
].join("\n")

const RemoteModel = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  context_length: Schema.optional(Schema.Number),
  max_output_tokens: Schema.optional(Schema.Number),
  tool_call: Schema.optional(Schema.Boolean),
  reasoning: Schema.optional(Schema.Boolean),
  attachment: Schema.optional(Schema.Boolean),
  default: Schema.optional(Schema.Boolean),
})
type RemoteModel = typeof RemoteModel.Type
const Models = Schema.Struct({ data: Schema.Array(RemoteModel) })
const Link = Schema.Struct({
  code: Schema.String,
  pollSecret: Schema.String,
  verifyUrl: Schema.String,
  expiresAt: Schema.optional(Schema.String),
})
const Poll = Schema.Struct({
  status: Schema.Literals(["pending", "approved", "expired", "cancelled"]),
  token: Schema.optional(Schema.String),
  device: Schema.optional(Schema.Struct({ id: Schema.String, name: Schema.optional(Schema.String) })),
})

/** The API origin: `SHOBAI_API_URL`, else the one the credential was issued by, else production. */
export function apiOrigin(metadata?: Readonly<Record<string, unknown>>) {
  const value =
    process.env.SHOBAI_API_URL || (typeof metadata?.api === "string" && metadata.api) || defaultApi
  return value.replace(/\/+$/, "")
}

/** The web origin for links in messages; `api.shobai.app` serves `shobai.app`. */
export function webOrigin(api: string) {
  if (process.env.SHOBAI_WEB_URL) return process.env.SHOBAI_WEB_URL.replace(/\/+$/, "")
  const url = new URL(api)
  if (url.hostname.startsWith("api.")) return `${url.protocol}//${url.hostname.slice(4)}`
  return "https://shobai.app"
}

export const ShobAIPlugin = define({
  id: "shobai.provider.shobai",
  effect: Effect.fn(function* (ctx) {
    const client = yield* HttpClient.HttpClient
    const version = `cli/${ctx.app.version}`
    const http = HttpClient.mapRequest(
      client,
      HttpClientRequest.setHeaders({ "User-Agent": `shobai-code/${ctx.app.version}`, "X-ShobAI-Code-Version": version }),
    )
    const loaded: { api: string; models: readonly RemoteModel[]; hash: string } = {
      api: apiOrigin(),
      models: [],
      hash: "",
    }

    yield* ctx.integration.transform((editor) => {
      editor.update(integrationID, (integration) => {
        integration.name = "ShobAI"
      })
      editor.method.update(oauth(http, ctx.app.version))
    })

    yield* ctx.provider.transform((providers) => {
      providers.update(providerID, (provider) => {
        provider.name = "ShobAI"
        provider.integrationID = Integration.ID.make(integrationID)
        // Signed out, the provider stays on with its placeholder model, so the API's 401 explains what to do.
        provider.activation = loaded.models.length === 0 ? "enabled" : "auto"
        provider.package = "@opencode/ai/providers/openai-compatible"
        provider.settings = { ...provider.settings, baseURL: `${loaded.api}/v1/code`, provider: providerID }
        provider.headers = { ...provider.headers, "X-ShobAI-Code-Version": version }
      })
      for (const item of loaded.models.length === 0 ? [placeholder] : loaded.models)
        providers.models.update(providerID, item.id, (model) => {
          model.modelID = Model.ID.make(item.id)
          model.name = item.name || item.id
          model.capabilities = {
            tools: "tool_call" in item ? item.tool_call !== false : true,
            input: ["text", ...("attachment" in item && item.attachment ? ["image"] : [])],
            output: ["text"],
          }
          if (item.context_length) model.limit.context = item.context_length
          if (item.max_output_tokens) model.limit.output = item.max_output_tokens
          // Effort levels for models that think. The API turns `reasoning_effort` into the provider's own setting.
          model.variants =
            "reasoning" in item && item.reasoning
              ? efforts.map((effort) => ({ id: Model.VariantID.make(effort), settings: { reasoningEffort: effort } }))
              : []
        })
    })

    yield* ctx.model.transform((models) => {
      const chosen = loaded.models.find((item) => item.default) ?? loaded.models[0] ?? placeholder
      models.default.set(providerID, Model.ID.make(chosen.id))
    })

    const refresh = Effect.fn("ShobAIPlugin.refresh")(function* () {
      const active = yield* activeCredential(ctx, integrationID)
      const credential = active.credential?.type === "oauth" ? active.credential : undefined
      const api = apiOrigin(credential?.metadata)
      const models = credential
        ? yield* HttpClient.filterStatusOk(http)
            .execute(
              HttpClientRequest.get(`${api}/v1/code/models`).pipe(
                HttpClientRequest.acceptJson,
                HttpClientRequest.bearerToken(credential.access),
              ),
            )
            .pipe(
              Effect.flatMap(HttpClientResponse.schemaBodyJson(Models)),
              Effect.map((body) => body.data),
              Effect.timeout("15 seconds"),
              Effect.catch((cause) =>
                Effect.logWarning("failed to load ShobAI models", { cause }).pipe(
                  // Keep the last list through a transient failure; a 401 also lands here and keeps the placeholder.
                  Effect.as(loaded.api === api ? loaded.models : []),
                ),
              ),
            )
        : []
      const hash = JSON.stringify([api, models])
      if (hash === loaded.hash) return
      loaded.api = api
      loaded.models = models
      loaded.hash = hash
      yield* ctx.provider.reload()
    })

    // Load before activation finishes, so one-shot commands (`shobai run`) see the account's models.
    yield* refresh()
    yield* ProviderRefresh.onSwitch(integrationID, refresh())
    yield* refresh().pipe(Effect.repeat(Schedule.spaced(Duration.minutes(10))), Effect.forkScoped)

    yield* ctx.session.hook("http.response", explain, { providerID })

    // The upstream prompts say "OpenCode"; tell the model which product the user is running.
    const brand = (event: SessionHooks["context"]) =>
      Effect.sync(() => {
        event.system.push(SystemPart.make(identity))
      })
    yield* ctx.session.hook("context", brand)
    yield* ctx.session.hook("compaction", brand)
  }),
} satisfies PluginInternal.InternalPlugin)

function oauth(http: HttpClient.HttpClient, version: string) {
  return {
    integrationID,
    method: {
      id: methodID,
      type: "oauth",
      label: "ShobAI account",
      // The CLI passes its own SHOBAI_API_URL, which the background server may not have.
      form: [{ key: "api", type: "string", format: "uri", hidden: true, default: apiOrigin() }],
    },
    authorize: (answer) =>
      Effect.gen(function* () {
        const api = typeof answer.api === "string" && answer.api ? answer.api.replace(/\/+$/, "") : apiOrigin()
        const link = yield* HttpClientRequest.post(`${api}/v1/code/link`).pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.bodyJsonUnsafe({
            name: os.hostname().slice(0, 60) || "computer",
            os: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "mac" : "linux",
            client: "cli",
            version,
          }),
          HttpClient.filterStatusOk(http).execute,
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Link)),
          Effect.timeout("20 seconds"),
        )
        const url = new URL(link.verifyUrl)
        const expiresAt = link.expiresAt ? Date.parse(link.expiresAt) : undefined
        return {
          mode: "auto" as const,
          url: url.href,
          instructions: `Confirm this code on the ShobAI page: ${link.code}`,
          ...(expiresAt && !Number.isNaN(expiresAt) ? { expiresAt } : {}),
          callback: poll(http, api, link.pollSecret),
        }
      }),
    revoke: (credential) =>
      HttpClientRequest.delete(`${apiOrigin(credential.metadata)}/v1/code/devices/current`).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.bearerToken(credential.access),
        (request) => HttpClient.filterStatusOk(http).execute(request),
        Effect.timeout("10 seconds"),
        Effect.asVoid,
      ),
    label: (credential) =>
      typeof credential.metadata?.deviceName === "string" ? `ShobAI (${credential.metadata.deviceName})` : "ShobAI",
  } satisfies IntegrationOAuthMethodRegistration
}

function poll(http: HttpClient.HttpClient, api: string, pollSecret: string): Effect.Effect<Credential.OAuth, Error> {
  return Effect.gen(function* () {
    yield* Effect.sleep(Duration.seconds(2))
    const result = yield* HttpClientRequest.post(`${api}/v1/code/link/poll`).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bodyJsonUnsafe({ pollSecret }),
      HttpClient.filterStatusOk(http).execute,
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Poll)),
      Effect.timeout("20 seconds"),
      Effect.mapError((cause) => new Error(`ShobAI sign-in failed: ${cause.message}`)),
    )
    if (result.status === "pending") return yield* poll(http, api, pollSecret)
    if (result.status === "expired") return yield* Effect.fail(new Error("The sign-in code expired. Run `shobai login` again."))
    if (result.status === "cancelled") return yield* Effect.fail(new Error("Sign-in was cancelled on the ShobAI page."))
    if (!result.token) return yield* Effect.fail(new Error("ShobAI approved the sign-in but sent no token."))
    return Credential.OAuth.make({
      type: "oauth",
      methodID,
      access: result.token,
      // Code tokens don't expire or refresh; they live until the device is signed out.
      refresh: "",
      expires: Date.UTC(2100, 0, 1),
      metadata: { api, deviceID: result.device?.id, deviceName: result.device?.name },
    })
  })
}

const messages: Record<number, { code: string; type: string; retry: boolean; message: (web: string) => string }> = {
  401: {
    code: "unauthenticated",
    type: "authentication_error",
    retry: false,
    message: () => "You're not signed in to ShobAI Code. Run `shobai login`.",
  },
  402: {
    code: "insufficient_credits",
    type: "insufficient_credits",
    retry: false,
    message: (web) => `You're out of ShobAI credits. Top up or check your usage: ${web}/usage`,
  },
  403: {
    code: "plan_required",
    type: "permission_error",
    retry: false,
    message: (web) => `ShobAI Code needs the Plus plan or above: ${web}/pricing`,
  },
  503: {
    code: "disabled",
    type: "service_unavailable",
    retry: false,
    message: () => "ShobAI Code is switched off for now. Please try again later.",
  },
}

// Rewrites ShobAI's error answers into one clear message each. 429 stays retryable, so the session waits the
// `Retry-After` delay and tries again on its own.
function explain(event: SessionHttpResponse) {
  return Effect.promise(async () => {
    const status = event.response.status
    if (status !== 429 && !messages[status]) return
    const body = await event.response
      .clone()
      .json()
      .catch(() => undefined)
    const error = (body as { error?: { code?: unknown; message?: unknown } } | undefined)?.error
    // A 503 that isn't the kill switch is an ordinary outage: leave it retryable.
    if (status === 503 && error?.code !== "disabled") return
    void event.response.body?.cancel()
    const web = webOrigin(new URL(event.request.url).origin)
    if (status === 429) {
      const after = Number(event.response.headers.get("retry-after"))
      const wait = Number.isFinite(after) && after > 0 ? `${after} seconds` : "a moment"
      event.response = Response.json(
        {
          error: {
            type: "rate_limit_error",
            code: "rate_limited",
            message: `Too many ShobAI Code requests right now. Try again in ${wait}.`,
          },
        },
        { status, headers: event.response.headers },
      )
      return
    }
    const known = messages[status]
    // The API's own 402 and 403 messages carry the right web origin for its link, so they win when they have one.
    const message =
      (status === 402 || status === 403) && typeof error?.message === "string" && /https?:\/\//.test(error.message)
        ? error.message
        : known.message(web)
    event.response = Response.json(
      { error: { type: known.type, code: known.code, message } },
      { status, headers: { "x-should-retry": String(known.retry) } },
    )
  })
}

import type { Credential } from "./client"
import type { ViewAccount, ViewUsage } from "./view"

export class SignedOutError extends Error {
  constructor() {
    super("Your ShobAI sign-in is no longer valid. Sign in again.")
  }
}

/** Mirrors `apiOrigin` in the CLI (packages/cli/src/commands/handlers/shobai/shared.ts). */
export function apiOrigin(metadata?: Record<string, unknown>, env = process.env) {
  const value = env.SHOBAI_API_URL || (typeof metadata?.api === "string" && metadata.api) || "https://api.shobai.app"
  return value.replace(/\/+$/, "")
}

/**
 * `GET /v1/code/me` with the saved sign-in, as `shobai whoami` does. Undefined when there is no ShobAI sign-in;
 * throws SignedOutError when ShobAI rejects it. Only the plan and usage shares reach the view, never the token.
 */
export async function fetchAccount(input: {
  credential: Credential | undefined
  version: string
  fetch?: typeof fetch
}): Promise<ViewAccount | undefined> {
  const value = input.credential?.value
  if (!value || value.type !== "oauth") return undefined
  const response = await (input.fetch ?? fetch)(`${apiOrigin(value.metadata)}/v1/code/me`, {
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${value.access}`,
      Accept: "application/json",
      "X-ShobAI-Code-Version": `vscode/${input.version}`,
    },
  })
  if (response.status === 401) throw new SignedOutError()
  if (!response.ok) throw new Error(`ShobAI answered HTTP ${response.status}.`)
  return toAccount((await response.json()) as Me)
}

type Me = {
  user?: { name?: string | null }
  plan?: { name?: string }
  allowed?: boolean
  usage?: { usedPct?: unknown; period?: unknown; endsAt?: unknown; renews?: unknown }
}

export function toAccount(me: Me): ViewAccount {
  return {
    name: me.user?.name ?? undefined,
    plan: me.plan?.name ?? "ShobAI",
    allowed: me.allowed !== false,
    usage: toUsage(me.usage),
  }
}

/** Older API versions send no usage; the sidebar then links to the Usage page instead. */
function toUsage(usage: Me["usage"]): ViewUsage | undefined {
  if (!usage || typeof usage.usedPct !== "number") return undefined
  return {
    usedPct: Math.min(100, Math.max(0, Math.round(usage.usedPct))),
    period: usage.period === "day" ? "day" : "month",
    endsAt: typeof usage.endsAt === "string" ? usage.endsAt : undefined,
    renews: typeof usage.renews === "boolean" ? usage.renews : undefined,
  }
}

import { describe, expect, test } from "bun:test"
import { SignedOutError, apiOrigin, fetchAccount, toAccount } from "../src/account"
import type { Credential } from "../src/client"

const credential: Credential = {
  id: "cred_1",
  integrationID: "shobai",
  active: true,
  value: { type: "oauth", access: "secret-token", metadata: { api: "https://api.example.test/" } },
}

describe("apiOrigin", () => {
  test("env, then the sign-in's metadata, then production", () => {
    expect(apiOrigin({ api: "https://a.test/" }, { SHOBAI_API_URL: "https://env.test" })).toBe("https://env.test")
    expect(apiOrigin({ api: "https://a.test/" }, {})).toBe("https://a.test")
    expect(apiOrigin(undefined, {})).toBe("https://api.shobai.app")
  })
})

describe("fetchAccount", () => {
  test("no sign-in means no account and no request", async () => {
    let called = false
    const fake = (async () => {
      called = true
      return new Response("{}")
    }) as unknown as typeof fetch
    expect(await fetchAccount({ credential: undefined, version: "1", fetch: fake })).toBeUndefined()
    expect(called).toBe(false)
  })

  test("calls /v1/code/me with the token and keeps the token out of the view", async () => {
    let seen: { url: string; auth: string | null } | undefined
    const fake = (async (url: string | URL, init?: RequestInit) => {
      seen = { url: String(url), auth: new Headers(init?.headers).get("authorization") }
      return Response.json({
        user: { name: "Rahim" },
        plan: { id: "pro_mid", name: "Plus" },
        allowed: true,
        device: { name: "PC" },
        usage: { usedPct: 37.4, period: "month", endsAt: "2026-12-31T18:00:00.000Z", renews: false },
      })
    }) as unknown as typeof fetch
    const account = await fetchAccount({ credential, version: "1", fetch: fake })
    expect(seen?.url).toBe("https://api.example.test/v1/code/me")
    expect(seen?.auth).toBe("Bearer secret-token")
    expect(account).toEqual({
      name: "Rahim",
      plan: "Plus",
      allowed: true,
      usage: { usedPct: 37, period: "month", endsAt: "2026-12-31T18:00:00.000Z", renews: false },
    })
    expect(JSON.stringify(account)).not.toContain("secret-token")
  })

  test("a rejected sign-in throws SignedOutError", async () => {
    const fake = (async () => new Response("", { status: 401 })) as unknown as typeof fetch
    await expect(fetchAccount({ credential, version: "1", fetch: fake })).rejects.toBeInstanceOf(SignedOutError)
  })
})

describe("toAccount", () => {
  test("an older API without usage still gives the plan", () => {
    expect(toAccount({ user: { name: null }, plan: { name: "Pro" }, allowed: false })).toEqual({
      name: undefined,
      plan: "Pro",
      allowed: false,
      usage: undefined,
    })
  })
})

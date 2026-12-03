import { describe, expect, test } from "bun:test"
import { SessionActivity } from "../src/activity"
import type { SessionInfo } from "../src/wire"

const ev = (type: string, data: Record<string, unknown>) => ({ type, data })

describe("SessionActivity", () => {
  test("a chat working in the background shows busy, then a dot when it finishes", () => {
    const saved: string[][] = []
    const activity = new SessionActivity(() => false, [], (done) => saved.push(done))
    activity.apply(ev("session.execution.started", { sessionID: "a" }))
    expect(activity.of("a")).toBe("busy")
    activity.apply(ev("session.execution.succeeded", { sessionID: "a" }))
    expect(activity.of("a")).toBe("done")
    expect(saved.at(-1)).toEqual(["a"])
    activity.seen("a")
    expect(activity.of("a")).toBeUndefined()
    expect(saved.at(-1)).toEqual([])
  })

  test("no dot for the chat you are looking at, or one you stopped", () => {
    const activity = new SessionActivity((id) => id === "a")
    activity.apply(ev("session.execution.started", { sessionID: "a" }))
    activity.apply(ev("session.execution.succeeded", { sessionID: "a" }))
    expect(activity.of("a")).toBeUndefined()
    activity.apply(ev("session.execution.started", { sessionID: "b" }))
    activity.apply(ev("session.execution.interrupted", { sessionID: "b" }))
    expect(activity.of("b")).toBeUndefined()
  })

  test("a failed turn also gets a dot", () => {
    const activity = new SessionActivity(() => false)
    activity.apply(ev("session.execution.failed", { sessionID: "a" }))
    expect(activity.of("a")).toBe("done")
  })

  test("an approval request shows waiting until it is answered", () => {
    const activity = new SessionActivity(() => false)
    activity.apply(ev("session.execution.started", { sessionID: "a" }))
    activity.apply(ev("permission.asked", { id: "r1", sessionID: "a" }))
    expect(activity.of("a")).toBe("waiting")
    activity.apply(ev("permission.replied", { requestID: "r1", sessionID: "a" }))
    expect(activity.of("a")).toBe("busy")
  })

  test("dots survive a reload; a new turn clears it; working state comes from the list", () => {
    const activity = new SessionActivity(() => false, ["a"])
    expect(activity.of("a")).toBe("done")
    activity.apply(ev("session.execution.started", { sessionID: "a" }))
    expect(activity.of("a")).toBe("busy")
    const session = (id: string, busy?: number, idle?: number): SessionInfo => ({
      id,
      location: { directory: "/p" },
      time: { created: 1, updated: 1, busy, idle },
    })
    expect(activity.fromList([session("a", 5, 9), session("b", 9, 5)])).toBe(true)
    expect(activity.of("a")).toBeUndefined()
    expect(activity.of("b")).toBe("busy")
  })
})

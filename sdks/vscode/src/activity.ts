import type { ServerEvent, SessionInfo } from "./wire"

/**
 * What a chat is doing, for the sidebar's status marks. `waiting`: it asked for an approval. `busy`: the agent is
 * working. `done`: it finished a turn you haven't looked at yet.
 */
export type Activity = "waiting" | "busy" | "done"

/**
 * Tracks every chat's activity from the server's events, so a chat working in the background shows a spinner and,
 * once it finishes while you're elsewhere, a dot until you open it.
 */
export class SessionActivity {
  private readonly busy = new Set<string>()
  private readonly done: Set<string>
  /** Open approval requests: request id to session id. */
  private readonly waiting = new Map<string, string>()

  /**
   * `watching(id)`: whether you are looking at that chat right now, so its finished turn needs no dot.
   * `save`: stores the unseen ids so the dots survive a window reload.
   */
  constructor(
    private readonly watching: (sessionID: string) => boolean,
    done: Iterable<string> = [],
    private readonly save: (done: string[]) => void = () => undefined,
  ) {
    this.done = new Set(done)
  }

  of(sessionID: string): Activity | undefined {
    if ([...this.waiting.values()].includes(sessionID)) return "waiting"
    if (this.busy.has(sessionID)) return "busy"
    if (this.done.has(sessionID)) return "done"
    return undefined
  }

  /** Takes the working state from a fresh chat list (events missed while disconnected are not replayed). */
  fromList(sessions: SessionInfo[]) {
    let changed = false
    for (const session of sessions) {
      const working = isWorking(session)
      if (working === this.busy.has(session.id)) continue
      if (working) this.busy.add(session.id)
      else this.busy.delete(session.id)
      changed = true
    }
    return changed
  }

  /** Applies one server event; true when any chat's activity changed. */
  apply(event: ServerEvent) {
    const data = event.data
    const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined
    switch (event.type) {
      case "session.execution.started":
        if (!sessionID) return false
        this.busy.add(sessionID)
        this.setDone(sessionID, false)
        return true
      case "session.execution.succeeded":
      case "session.execution.failed":
        if (!sessionID) return false
        this.busy.delete(sessionID)
        if (!this.watching(sessionID)) this.setDone(sessionID, true)
        this.clearWaiting(sessionID)
        return true
      case "session.execution.interrupted":
        // You stopped it yourself: nothing new to look at.
        if (!sessionID) return false
        this.busy.delete(sessionID)
        this.clearWaiting(sessionID)
        return true
      case "permission.asked":
        if (!sessionID || typeof data.id !== "string") return false
        this.waiting.set(data.id, sessionID)
        return true
      case "permission.replied":
        return typeof data.requestID === "string" && this.waiting.delete(data.requestID)
      case "session.deleted":
      case "session.archived":
        if (!sessionID) return false
        this.busy.delete(sessionID)
        this.clearWaiting(sessionID)
        return this.setDone(sessionID, false) || true
    }
    return false
  }

  /** You opened or are looking at the chat: its dot goes. */
  seen(sessionID: string) {
    return this.setDone(sessionID, false)
  }

  private setDone(sessionID: string, done: boolean) {
    if (done === this.done.has(sessionID)) return false
    if (done) this.done.add(sessionID)
    else this.done.delete(sessionID)
    this.save([...this.done])
    return true
  }

  private clearWaiting(sessionID: string) {
    for (const [request, owner] of this.waiting) if (owner === sessionID) this.waiting.delete(request)
  }
}

/** The server marks a working session with a busy time later than its last idle time. */
export function isWorking(session: SessionInfo) {
  const { busy, idle } = session.time
  return busy !== undefined && (idle === undefined || busy > idle)
}

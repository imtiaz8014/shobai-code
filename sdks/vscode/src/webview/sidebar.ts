import type { SidebarHostMessage, SidebarMessage, SidebarState, ViewAccount, ViewSession } from "../view"

declare function acquireVsCodeApi(): { postMessage(message: SidebarMessage): void }

const vscode = acquireVsCodeApi()
const post = (message: SidebarMessage) => vscode.postMessage(message)

const USAGE_URL = "https://shobai.app/usage"
const PLANS_URL = "https://shobai.app/pricing"

type Child = Node | string | undefined | false
function h(tag: string, attrs: Record<string, string> = {}, ...children: Child[]) {
  const element = document.createElement(tag)
  Object.entries(attrs).forEach(([key, value]) => element.setAttribute(key, value))
  children.forEach((child) => child && element.append(child))
  return element
}
function button(label: string, onClick: () => void, className = "") {
  const element = h("button", { type: "button", class: className }, label)
  element.addEventListener("click", onClick)
  return element
}

const status = h("section", { class: "side-status", hidden: "" })
const account = h("section", { class: "account" })
const actions = h(
  "section",
  { class: "side-actions" },
  button("+ New chat", () => post({ type: "newChat" }), "primary"),
  button("Open in terminal", () => post({ type: "openTerminal" }), "secondary"),
)
const history = h("section", { class: "history" })
document.getElementById("app")!.append(status, account, actions, history)

window.addEventListener("message", (event: MessageEvent<SidebarHostMessage>) => {
  if (event.data.type === "state") render(event.data.state)
})
post({ type: "ready" })

function render(state: SidebarState) {
  renderStatus(state)
  const ready = state.connection.status === "ready"
  account.hidden = !ready
  actions.hidden = !ready
  history.hidden = !ready
  if (!ready) return
  renderAccount(state)
  renderHistory(state)
}

function renderStatus(state: SidebarState) {
  const connection = state.connection
  status.hidden = connection.status === "ready"
  if (connection.status === "idle" || connection.status === "starting")
    return status.replaceChildren(h("div", { class: "status" }, "Starting ShobAI Code…"))
  if (connection.status === "installing") {
    return status.replaceChildren(
      h("div", { class: "status" }, `Setting up ShobAI Code (one-time download): ${connection.percent}%`),
      h("div", { class: "meter" }, meterFill(connection.percent)),
    )
  }
  if (connection.status === "missing-cli") {
    return status.replaceChildren(
      h("div", { class: "status" }, `Couldn't find or set up the ShobAI Code CLI (${connection.command}).`),
      h(
        "div",
        { class: "actions" },
        button("Install steps", () => post({ type: "install" }), "primary"),
        button("Retry", () => post({ type: "restart" }), "secondary"),
      ),
    )
  }
  if (connection.status === "error") {
    return status.replaceChildren(
      h("div", { class: "status error-text" }, connection.message),
      h("div", { class: "actions" }, button("Restart", () => post({ type: "restart" }), "primary")),
    )
  }
}

function renderAccount(state: SidebarState) {
  if (state.signin) {
    return account.replaceChildren(
      h("div", { class: "account-title" }, "Sign in to start"),
      h("div", { class: "muted" }, "ShobAI Code uses your ShobAI account and credits (Plus plan and above)."),
      h("div", { class: "actions" }, button("Sign in to ShobAI", () => post({ type: "signin" }), "primary")),
    )
  }
  if (state.account) return account.replaceChildren(...accountCard(state.account).filter((child): child is Node => !!child))
  if (state.accountError) {
    return account.replaceChildren(
      h("div", { class: "muted" }, state.accountError),
      h("div", { class: "actions" }, button("Retry", () => post({ type: "refreshAccount" }), "secondary")),
    )
  }
  account.replaceChildren(h("div", { class: "muted" }, "Loading your account…"))
}

function accountCard(info: ViewAccount): Child[] {
  const usage = info.usage
  return [
    h(
      "div",
      { class: "account-head" },
      h("span", { class: "account-title" }, info.name || "ShobAI account"),
      h("span", { class: "plan" }, info.plan),
    ),
    !info.allowed &&
      h(
        "div",
        { class: "error-box plan" },
        h("div", {}, "ShobAI Code needs the Plus plan or above."),
        h("div", { class: "actions" }, button("See plans", () => post({ type: "openLink", url: PLANS_URL }), "primary")),
      ),
    usage &&
      h(
        "div",
        { class: "usage" },
        h(
          "div",
          { class: "usage-line" },
          h("span", {}, usage.period === "day" ? "Today's usage" : "This month's usage"),
          h("span", {}, `${usage.usedPct}% used`),
        ),
        h("div", { class: `meter${usage.usedPct >= 90 ? " high" : ""}` }, meterFill(usage.usedPct)),
        usage.endsAt && h("div", { class: "muted" }, resetText(usage.endsAt, usage.renews)),
      ),
    h(
      "div",
      { class: "links" },
      button(usage ? "Usage details" : "See usage", () => post({ type: "openLink", url: USAGE_URL }), "link"),
      button("Sign out", () => post({ type: "signout" }), "link"),
    ),
  ]
}

function renderHistory(state: SidebarState) {
  const open = new Set(state.open)
  const items = state.sessions.map((session) => historyItem(session, open.has(session.id), session.id === state.active))
  history.replaceChildren(
    h("div", { class: "history-title" }, "Chats"),
    ...(items.length > 0 ? items : [h("div", { class: "muted" }, "No chats in this folder yet.")]),
  )
}

function historyItem(session: ViewSession, open: boolean, active: boolean) {
  const item = h(
    "button",
    { type: "button", class: `history-item${active ? " active" : ""}`, title: session.title },
    h("span", { class: "history-name" }, session.title),
    h("span", { class: "history-time" }, open ? "open" : relativeTime(session.updated)),
  )
  item.addEventListener("click", () => post({ type: "openSession", sessionID: session.id }))
  return item
}

function meterFill(percent: number) {
  const fill = h("div", { class: "meter-fill" })
  fill.style.width = `${Math.min(100, Math.max(0, percent))}%`
  return fill
}

function resetText(endsAt: string, renews: boolean | undefined) {
  const date = new Date(endsAt)
  if (Number.isNaN(date.getTime())) return undefined
  const sameDay = date.toDateString() === new Date().toDateString()
  const when = sameDay
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { day: "numeric", month: "short" })
  return renews === false ? `Plan ends ${when}` : `Refills ${sameDay ? "at" : "on"} ${when}`
}

function relativeTime(time: number) {
  const minutes = Math.round((Date.now() - time) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(time).toLocaleDateString([], { day: "numeric", month: "short" })
}

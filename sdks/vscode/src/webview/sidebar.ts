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

const ICONS: Record<string, string> = {
  rename:
    '<path d="M10.5 2.5 13.5 5.5 6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  archive:
    '<path d="M2.5 3.5h11v3h-11zM3.5 6.5v6h9v-6M6.5 9h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/>',
  restore:
    '<path d="M3 8a5 5 0 1 0 1.6-3.7M3 2.5v2.8h2.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
}

function iconButton(name: string, label: string, onClick: () => void) {
  const element = h("button", { type: "button", class: "history-action", title: label, "aria-label": label })
  element.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">${ICONS[name]}</svg>`
  element.addEventListener("click", (event) => {
    event.stopPropagation()
    onClick()
  })
  return element
}

/** The chat being renamed. While set, state updates wait so the text box keeps its focus and text. */
let editing: string | undefined
let lastState: SidebarState | undefined
let archivedShown = false

function renderHistory(state: SidebarState) {
  lastState = state
  if (editing) return
  const open = new Set(state.open)
  const items = state.sessions.map((session) => historyItem(session, open.has(session.id), session.id === state.active))
  const archived = state.archived
  archivedShown = archived !== undefined
  history.replaceChildren(
    h("div", { class: "history-title" }, "Chats"),
    ...(items.length > 0 ? items : [h("div", { class: "muted" }, "No chats in this folder yet.")]),
    button(
      archived ? "Hide archived chats" : "Show archived chats",
      () => post({ type: "showArchived", show: !archivedShown }),
      "link history-toggle",
    ),
    ...(archived
      ? archived.length > 0
        ? archived.map(archivedItem)
        : [h("div", { class: "muted" }, "No archived chats.")]
      : []),
  )
}

const ACTIVITY_LABEL = {
  busy: "Working",
  waiting: "Waiting for your approval",
  done: "Finished, not opened yet",
} as const

function historyItem(session: ViewSession, open: boolean, active: boolean) {
  const activity = session.activity
  const item = h(
    "div",
    {
      class: `history-item${active ? " active" : ""}${activity === "done" ? " unseen" : ""}`,
      role: "button",
      tabindex: "0",
      title: activity ? `${session.title} (${ACTIVITY_LABEL[activity]})` : session.title,
    },
    h("span", { class: `history-mark${activity ? ` ${activity}` : ""}`, "aria-hidden": "true" }),
    h("span", { class: "history-name" }, session.title),
    h("span", { class: "history-time" }, open ? "open" : relativeTime(session.updated)),
    h(
      "span",
      { class: "history-actions" },
      iconButton("rename", "Rename", () => startRename(item, session)),
      iconButton("archive", "Archive", () => post({ type: "archiveSession", sessionID: session.id, archived: true })),
    ),
  )
  item.addEventListener("click", () => post({ type: "openSession", sessionID: session.id }))
  item.addEventListener("dblclick", () => startRename(item, session))
  item.addEventListener("keydown", (event) => {
    if (event.target !== item) return
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      post({ type: "openSession", sessionID: session.id })
    }
    if (event.key === "F2") startRename(item, session)
  })
  return item
}

function archivedItem(session: ViewSession) {
  const item = h(
    "div",
    { class: "history-item archived", role: "button", tabindex: "0", title: `${session.title} (archived)` },
    h("span", { class: "history-mark", "aria-hidden": "true" }),
    h("span", { class: "history-name" }, session.title),
    h("span", { class: "history-time" }, relativeTime(session.updated)),
    h(
      "span",
      { class: "history-actions" },
      iconButton("restore", "Restore", () => post({ type: "archiveSession", sessionID: session.id, archived: false })),
    ),
  )
  item.addEventListener("click", () => post({ type: "openSession", sessionID: session.id }))
  return item
}

function startRename(item: HTMLElement, session: ViewSession) {
  editing = session.id
  const input = h("input", { class: "history-rename", type: "text", "aria-label": "Chat name" }) as HTMLInputElement
  input.value = session.title
  let finished = false
  const finish = (save: boolean) => {
    if (finished) return
    finished = true
    const title = input.value.trim()
    if (save && title && title !== session.title) post({ type: "renameSession", sessionID: session.id, title })
    editing = undefined
    if (lastState) renderHistory(lastState)
  }
  input.addEventListener("keydown", (event) => {
    event.stopPropagation()
    if (event.key === "Enter") finish(true)
    if (event.key === "Escape") finish(false)
  })
  input.addEventListener("click", (event) => event.stopPropagation())
  input.addEventListener("blur", () => finish(true))
  item.replaceChildren(h("span", { class: "history-mark", "aria-hidden": "true" }), input)
  input.focus()
  input.select()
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

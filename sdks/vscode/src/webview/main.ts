import DOMPurify from "dompurify"
import { marked } from "marked"
import type { HostMessage, ViewError, ViewFileDiff, ViewMessage, ViewPart, ViewState, WebviewMessage } from "../view"

declare function acquireVsCodeApi(): { postMessage(message: WebviewMessage): void }

const vscode = acquireVsCodeApi()
const post = (message: WebviewMessage) => vscode.postMessage(message)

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

const sessions = h("select", { "aria-label": "Chats", class: "sessions" }) as HTMLSelectElement
const newChat = button("+ New", () => post({ type: "newSession" }), "secondary")
newChat.title = "New chat"
const overlay = h("div", { class: "overlay", hidden: "" })
const banner = h("div", { class: "banner-area" })
const messages = h("main", { class: "messages", "aria-live": "polite" })
const empty = h(
  "div",
  { class: "empty" },
  h("div", { class: "empty-title" }, "ShobAI Code"),
  h("div", {}, "Ask for a change, a fix or an explanation. The open file and selection go along as context."),
)
const permissions = h("div", { class: "permissions" })
const notice = h("div", { class: "notice-area" })
const contextChip = h("button", { type: "button", class: "context", hidden: "" })
const input = h("textarea", {
  rows: "3",
  placeholder: "Ask ShobAI Code…  (Enter to send, Shift+Enter for a new line)",
}) as HTMLTextAreaElement
const models = h("select", { "aria-label": "Model", class: "models" }) as HTMLSelectElement
const send = button("Send", () => submit(), "primary")
const stop = button("Stop", () => post({ type: "stop" }), "danger")

document
  .getElementById("app")!
  .append(
    h("header", {}, sessions, newChat),
    banner,
    overlay,
    messages,
    permissions,
    notice,
    h("footer", {}, contextChip, input, h("div", { class: "row" }, models, h("span", { class: "grow" }), stop, send)),
  )

sessions.addEventListener("change", () => {
  if (sessions.value) return post({ type: "openSession", sessionID: sessions.value })
  post({ type: "newSession" })
})
models.addEventListener("change", () => post({ type: "selectModel", key: models.value }))
contextChip.addEventListener("click", () => post({ type: "toggleContext" }))
input.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
  event.preventDefault()
  submit()
})
// Links in rendered markdown open through the host, which allows http(s) only.
document.addEventListener("click", (event) => {
  const anchor = (event.target as HTMLElement).closest("a")
  if (!anchor) return
  event.preventDefault()
  const href = anchor.getAttribute("href")
  if (href) post({ type: "openLink", url: href })
})

function submit() {
  const text = input.value.trim()
  if (!text || current?.connection.status !== "ready" || current.signin) return
  post({ type: "send", text })
  input.value = ""
}

let current: ViewState | undefined
const rendered = new Map<string, { rev: number; element: HTMLElement }>()
const openTools = new Set<string>()

window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  if (event.data.type === "focus") return input.focus()
  if (event.data.type === "state") render(event.data.state)
})
post({ type: "ready" })

function render(state: ViewState) {
  const switched = current?.sessionID !== state.sessionID
  current = state
  renderSessions(state)
  renderOverlay(state)
  renderBanner(state)
  renderMessages(state, switched)
  renderPermissions(state)
  notice.replaceChildren(...(state.notice ? [h("div", { class: "notice" }, state.notice)] : []))
  renderComposer(state)
}

function renderSessions(state: ViewState) {
  const options = [
    h("option", { value: "" }, "New chat"),
    ...state.sessions.map((session) => h("option", { value: session.id }, session.title)),
  ]
  sessions.replaceChildren(...options)
  sessions.value = state.sessionID ?? ""
}

function renderOverlay(state: ViewState) {
  const connection = state.connection
  overlay.hidden = connection.status === "ready"
  messages.hidden = connection.status !== "ready"
  if (connection.status === "idle" || connection.status === "starting")
    return overlay.replaceChildren(h("div", { class: "status" }, "Starting ShobAI Code…"))
  if (connection.status === "installing") {
    return overlay.replaceChildren(
      h("div", { class: "status" }, `Setting up ShobAI Code (one-time download): ${connection.percent}%`),
    )
  }
  if (connection.status === "missing-cli") {
    return overlay.replaceChildren(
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
    return overlay.replaceChildren(
      h("div", { class: "status error-text" }, connection.message),
      h(
        "div",
        { class: "actions" },
        button("Restart", () => post({ type: "restart" }), "primary"),
      ),
    )
  }
}

function renderBanner(state: ViewState) {
  const items: HTMLElement[] = []
  if (state.signin) {
    items.push(
      h(
        "div",
        { class: "banner signin" },
        h("span", {}, "You're signed out of ShobAI."),
        button("Sign in to ShobAI", () => post({ type: "signin" }), "primary"),
      ),
    )
  }
  if (state.banner) items.push(errorBox(state.banner, () => post({ type: "dismissBanner" })))
  banner.replaceChildren(...items)
}

function renderMessages(state: ViewState, switched: boolean) {
  if (switched) {
    rendered.clear()
    openTools.clear()
  }
  const nearBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80
  const elements = state.messages.map((message) => {
    const cached = rendered.get(message.id)
    if (cached && cached.rev === message.rev) return cached.element
    const element = renderMessage(message)
    rendered.set(message.id, { rev: message.rev, element })
    return element
  })
  const ids = new Set(state.messages.map((message) => message.id))
  rendered.forEach((_, id) => !ids.has(id) && rendered.delete(id))
  if (state.busy && !state.messages.some((message) => message.kind === "assistant" && message.streaming))
    elements.push(h("div", { class: "thinking" }, "Working…"))
  messages.replaceChildren(...(elements.length > 0 ? elements : [empty]))
  if (nearBottom || switched) messages.scrollTop = messages.scrollHeight
}

function renderMessage(message: ViewMessage): HTMLElement {
  if (message.kind === "user") {
    return h(
      "div",
      { class: "message user" },
      h("div", { class: "user-text" }, message.text),
      message.files.length > 0 &&
        h("div", { class: "files" }, ...message.files.map((file) => h("span", { class: "file-chip" }, file))),
    )
  }
  if (message.kind === "notice")
    return h("div", { class: "message notice-line" }, message.text, message.error && errorBox(message.error))
  return h(
    "div",
    { class: "message assistant" },
    ...message.parts.map((part) => renderPart(message.id, part)),
    message.streaming && h("span", { class: "cursor" }, "▍"),
    message.retry &&
      h(
        "div",
        { class: "retry" },
        `${message.retry.message} — retrying${message.retry.retryAt ? ` at ${new Date(message.retry.retryAt).toLocaleTimeString()}` : ""} (attempt ${message.retry.attempt}).`,
      ),
    message.error && errorBox(message.error),
  )
}

function renderPart(messageID: string, part: ViewPart): HTMLElement {
  if (part.type === "text") return markdown(part.text)
  if (part.type === "reasoning") {
    return h(
      "details",
      { class: "reasoning" },
      h("summary", {}, "Thinking"),
      h("div", { class: "reasoning-text" }, part.text),
    )
  }
  const id = `${messageID}:${part.key}`
  const details = h(
    "details",
    { class: `tool ${part.status}` },
    h(
      "summary",
      {},
      h("span", { class: "tool-status", title: part.status }, statusIcon(part.status)),
      h("span", { class: "tool-title" }, part.title),
    ),
    part.error && h("div", { class: "error-text" }, part.error),
    part.output && h("pre", { class: "tool-output" }, part.output),
  ) as HTMLDetailsElement
  details.open = openTools.has(id)
  details.addEventListener("toggle", () => (details.open ? openTools.add(id) : openTools.delete(id)))
  if (part.diffs.length === 0) return details
  return h("div", { class: "tool-wrap" }, details, diffList(messageID, part.diffs))
}

function diffList(messageID: string, diffs: ViewFileDiff[]) {
  return h(
    "div",
    { class: "diffs" },
    ...diffs.map((diff) =>
      h(
        "div",
        { class: "diff" },
        h("span", { class: "diff-file", title: diff.file }, diff.file),
        h("span", { class: "added" }, `+${diff.additions}`),
        h("span", { class: "removed" }, `-${diff.deletions}`),
        button(
          "Open diff",
          () => post({ type: "openDiff", messageID, diff, pending: messageID === "permission" }),
          "link",
        ),
      ),
    ),
  )
}

function renderPermissions(state: ViewState) {
  permissions.replaceChildren(
    ...state.permissions.map((request) =>
      h(
        "div",
        { class: "permission", role: "alertdialog", "aria-label": "Permission request" },
        h("div", { class: "permission-title" }, `Allow ${request.action}?`),
        request.message && h("div", {}, request.message),
        request.resources.length > 0 && h("div", { class: "resources" }, request.resources.join(", ")),
        request.diffs.length > 0 && diffList("permission", request.diffs),
        h(
          "div",
          { class: "actions" },
          button("Allow once", () => post({ type: "permission", id: request.id, reply: "once" }), "primary"),
          request.canAlways &&
            button("Always allow", () => post({ type: "permission", id: request.id, reply: "always" }), "secondary"),
          button("Deny", () => post({ type: "permission", id: request.id, reply: "reject" }), "danger"),
        ),
      ),
    ),
  )
}

function renderComposer(state: ViewState) {
  const ready = state.connection.status === "ready" && !state.signin
  input.disabled = !ready
  input.placeholder = state.signin
    ? "Sign in to ShobAI to start chatting."
    : "Ask ShobAI Code…  (Enter to send, Shift+Enter for a new line)"
  send.hidden = state.busy
  stop.hidden = !state.busy
  send.toggleAttribute("disabled", !ready)
  const options = state.models.map((model) => h("option", { value: model.key }, model.name))
  models.replaceChildren(...(options.length > 0 ? options : [h("option", { value: "" }, "Default model")]))
  models.value = state.model ?? ""
  models.disabled = options.length < 2
  contextChip.hidden = !state.context
  if (!state.context) return
  contextChip.textContent = state.context.include ? `@ ${state.context.label}` : `@ ${state.context.label} (off)`
  contextChip.classList.toggle("off", !state.context.include)
  contextChip.title = state.context.include
    ? "Sent as context. Click to leave it out."
    : "Left out. Click to send it as context."
}

function errorBox(error: ViewError, dismiss?: () => void) {
  const actions: Child[] = [
    error.kind === "signin" && button("Sign in to ShobAI", () => post({ type: "signin" }), "primary"),
    error.link && button(linkLabel(error), () => post({ type: "openLink", url: error.link! }), "secondary"),
    dismiss && button("Dismiss", dismiss, "link"),
  ]
  return h(
    "div",
    { class: `error-box ${error.kind}` },
    h("div", {}, error.message),
    h("div", { class: "actions" }, ...actions),
  )
}

function linkLabel(error: ViewError) {
  if (error.kind === "credits") return "Add credits"
  if (error.kind === "plan") return "See plans"
  return "Open link"
}

function statusIcon(status: string) {
  if (status === "completed") return "✓"
  if (status === "error") return "✕"
  return "…"
}

function markdown(text: string) {
  const element = h("div", { class: "markdown" })
  element.innerHTML = DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: false }) as string)
  return element
}

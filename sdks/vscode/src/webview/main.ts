import DOMPurify from "dompurify"
import { marked } from "marked"
import { nextBusyWord } from "./busy-words"
import type {
  AccessMode,
  HostMessage,
  ViewCommand,
  ViewError,
  ViewFileDiff,
  ViewMessage,
  ViewPart,
  ViewState,
  WebviewMessage,
} from "../view"

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewMessage): void
  setState(state: { sessionID?: string }): void
}

const vscode = acquireVsCodeApi()
const post = (message: WebviewMessage) => vscode.postMessage(message)

type Child = Node | string | undefined | false | null
function h(tag: string, attrs: Record<string, string> = {}, ...children: Child[]) {
  const element = document.createElement(tag)
  Object.entries(attrs).forEach(([key, value]) => element.setAttribute(key, value))
  children.forEach((child) => child && element.append(child))
  return element
}
function button(label: Child, onClick: () => void, className = "", title = "") {
  const element = h("button", { type: "button", class: className, ...(title ? { title, "aria-label": title } : {}) }, label)
  element.addEventListener("click", onClick)
  return element
}

// Small inline icons (no icon font in the webview).
const ICONS: Record<string, string> = {
  send: '<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/>',
  build: '<path d="M10.5 2.5 13.5 5.5 6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  plan: '<path d="M3 4h10M3 8h10M3 12h6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  model: '<path d="M8 1.8 9.4 6.6 14.2 8 9.4 9.4 8 14.2 6.6 9.4 1.8 8 6.6 6.6z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  at: '<circle cx="8" cy="8" r="2.4" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.4 8v1a1.8 1.8 0 0 0 3.6 0V8A6 6 0 1 0 11 13.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
  slash: '<path d="M10.5 2.5 5.5 13.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  copy: '<rect x="5" y="5" width="8.5" height="8.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 10.5V3.8C3 3.3 3.3 3 3.8 3h6.7" fill="none" stroke="currentColor" stroke-width="1.3"/>',
  check: '<path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  file: '<path d="M4 1.8h5l3 3v9.4H4z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9 1.8v3h3" fill="none" stroke="currentColor" stroke-width="1.2"/>',
  folder: '<path d="M1.8 4h4.4l1.4 1.5h6.6v7.7H1.8z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
  plus: '<path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  effort: '<path d="M2.5 12.5h2v-3h-2zM7 12.5h2v-6H7zM11.5 12.5h2v-9h-2z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>',
  shield: '<path d="M8 1.8 13 3.6v4c0 3-2.1 5.3-5 6.6-2.9-1.3-5-3.6-5-6.6v-4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  bolt: '<path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  compact: '<path d="M3 5.5h10M3 10.5h10M8 1.5v3M6.3 3 8 4.6 9.7 3M8 14.5v-3M6.3 13 8 11.4 9.7 13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
  chevron: '<path d="M4.5 6.5 8 10l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
}
function icon(name: string) {
  const span = h("span", { class: "icon", "aria-hidden": "true" })
  span.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14">${ICONS[name] ?? ""}</svg>`
  return span
}

// ---------- layout ----------

const overlay = h("div", { class: "overlay", hidden: "" })
const banner = h("div", { class: "banner-area" })
const messages = h("main", { class: "messages", "aria-live": "polite" })
const permissions = h("div", { class: "permissions" })
const notice = h("div", { class: "notice-area" })

const menu = h("div", { class: "menu", role: "listbox", hidden: "" })
const chips = h("div", { class: "chips" })
const input = h("textarea", { rows: "1", "aria-label": "Message ShobAI Code" }) as HTMLTextAreaElement
const modeButton = h("button", { type: "button", class: "tool-button mode", title: "Mode (Shift+Tab)" })
const modelButton = h("button", { type: "button", class: "tool-button", title: "Model" })
const effortButton = h("button", { type: "button", class: "tool-button", title: "Effort: how hard the model thinks" })
const accessButton = h("button", { type: "button", class: "tool-button access", title: "Permissions" })
const addButton = h("button", { type: "button", class: "tool-button icon-only", title: "Add files, folders or context", "aria-label": "Add" }, icon("plus"))
const slashButton = button(icon("slash"), () => insertTrigger("/"), "tool-button icon-only", "Commands (/)")
const contextMeter = h("button", { type: "button", class: "context-meter", hidden: "" })
const sendButton = button(icon("send"), () => submit(), "send", "Send (Enter)")
const stopButton = button(icon("stop"), () => post({ type: "stop" }), "send stop", "Stop")
const composer = h(
  "div",
  { class: "composer" },
  chips,
  input,
  h(
    "div",
    { class: "toolbar" },
    addButton,
    slashButton,
    modeButton,
    modelButton,
    effortButton,
    accessButton,
    h("span", { class: "grow" }),
    contextMeter,
    stopButton,
    sendButton,
  ),
)
const hint = h(
  "div",
  { class: "hint" },
  h("span", {}, h("kbd", {}, "Shift+Tab"), " mode"),
  h("span", {}, h("kbd", {}, "/"), " commands"),
  h("span", {}, h("kbd", {}, "@"), " files"),
  h("span", {}, h("kbd", {}, "+"), " add"),
  h("span", {}, h("kbd", {}, "Shift+Enter"), " new line"),
)

document
  .getElementById("app")!
  .append(banner, overlay, messages, permissions, notice, h("footer", {}, menu, composer, hint))

modeButton.addEventListener("click", () => (menuKind === "mode" ? closeMenu() : openModeMenu()))
modelButton.addEventListener("click", () => (menuKind === "model" ? closeMenu() : openModelMenu()))
effortButton.addEventListener("click", () => (menuKind === "effort" ? closeMenu() : openEffortMenu()))
accessButton.addEventListener("click", () => (menuKind === "access" ? closeMenu() : openAccessMenu()))
addButton.addEventListener("click", () => (menuKind === "add" ? closeMenu() : openAddMenu()))
contextMeter.addEventListener("click", () => {
  if (ready()) post({ type: "command", name: "compact", text: "", files: [] })
})
input.addEventListener("input", () => {
  autosize()
  updateTriggerMenu()
})
input.addEventListener("click", () => updateTriggerMenu())
input.addEventListener("keydown", onKeyDown)
input.addEventListener("blur", () => setTimeout(() => !menu.contains(document.activeElement) && closeMenu(), 150))
// Links in rendered markdown open through the host, which allows http(s) only.
document.addEventListener("click", (event) => {
  const target = event.target as HTMLElement
  if (!menu.hidden && !menu.contains(target) && !target.closest(".toolbar .tool-button")) closeMenu()
  const anchor = target.closest("a")
  if (!anchor) return
  event.preventDefault()
  const href = anchor.getAttribute("href")
  if (href) post({ type: "openLink", url: href })
})

// ---------- state ----------

let current: ViewState | undefined
const rendered = new Map<string, { rev: number; element: HTMLElement }>()
const openTools = new Set<string>()
/** Files added with @ (workspace-relative); sent while their `@path` is still in the text. */
const mentions = new Set<string>()

window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  const data = event.data
  if (data.type === "focus") return input.focus()
  if (data.type === "files") return showFiles(data.id, data.items)
  if (data.type === "addFiles") return data.items.forEach((path) => appendMention(path))
  if (data.type === "state") render(data.state)
})
post({ type: "ready" })

function render(state: ViewState) {
  const switched = current?.sessionID !== state.sessionID
  current = state
  // VS Code keeps this across a window reload, so the tab reopens the same chat.
  vscode.setState({ sessionID: state.sessionID })
  renderOverlay(state)
  renderBanner(state)
  renderMessages(state, switched)
  renderPermissions(state)
  notice.replaceChildren(...(state.notice ? [h("div", { class: "notice" }, state.notice)] : []))
  renderComposer(state)
}

// ---------- sending ----------

function ready() {
  return current?.connection.status === "ready" && !current.signin
}

function submit() {
  const text = input.value.trim()
  if (!text || !ready()) return
  const files = [...mentions].filter((file) => text.includes("@" + file))
  const slash = /^\/([\w.-]+)(?:\s+([\s\S]*))?$/.exec(text)
  const command = slash && current?.commands.find((item) => item.name === slash[1])
  if (command) {
    clearInput()
    return runCommand(command, slash?.[2] ?? "", files)
  }
  post({ type: "send", text, files })
  clearInput()
}

function runCommand(command: ViewCommand, args: string, files: string[]) {
  if (!command.builtin) return post({ type: "command", name: command.name, text: args, files })
  if (command.name === "new") return post({ type: "newChat" })
  if (command.name === "model") return openModelMenu()
  if (command.name === "compact") return post({ type: "command", name: "compact", text: "", files: [] })
  if (current?.agents.some((agent) => agent.id === command.name)) return post({ type: "selectAgent", id: command.name })
}

function clearInput() {
  input.value = ""
  mentions.clear()
  closeMenu()
  autosize()
  renderChips()
}

function autosize() {
  input.style.height = "auto"
  input.style.height = Math.min(input.scrollHeight, 260) + "px"
}

// ---------- menus (/ commands, @ files, mode, model) ----------

type MenuItem = { label: string; detail?: string; icon?: string; checked?: boolean; group?: string; pick: () => void }
type MenuKind = "slash" | "files" | "mode" | "model" | "effort" | "access" | "add"
let menuKind: MenuKind | undefined
let menuItems: MenuItem[] = []
let menuIndex = 0
let fileRequest = 0
let fileTimer: ReturnType<typeof setTimeout> | undefined

function openMenu(kind: MenuKind, title: string, items: MenuItem[], empty = "Nothing found") {
  menuKind = kind
  menuItems = items
  menuIndex = Math.max(
    0,
    items.findIndex((item) => item.checked),
  )
  menu.hidden = false
  const rows = items.map((item, index) => {
    const row = h(
      "div",
      { class: "menu-item", role: "option", "data-index": String(index) },
      item.icon ? icon(item.icon) : h("span", { class: "icon" }),
      h("span", { class: "menu-label" }, item.label),
      item.detail ? h("span", { class: "menu-detail" }, item.detail) : null,
      item.checked ? icon("check") : null,
    )
    row.addEventListener("mousedown", (event) => {
      event.preventDefault()
      item.pick()
    })
    row.addEventListener("mousemove", () => highlight(index))
    return row
  })
  // Rows of a group follow one heading; items with no group (such as "Default model") sit above them unheaded.
  const listed = rows.flatMap((row, index) => {
    const group = items[index].group
    const heading = group && group !== items[index - 1]?.group ? [h("div", { class: "menu-group" }, group)] : []
    return [...heading, row]
  })
  menu.replaceChildren(
    h("div", { class: "menu-title" }, title),
    ...(listed.length > 0 ? listed : [h("div", { class: "menu-empty" }, empty)]),
  )
  highlight(menuIndex)
}

function highlight(index: number) {
  menuIndex = index
  menu.querySelectorAll(".menu-item").forEach((row, i) => {
    row.classList.toggle("active", i === index)
    if (i === index) (row as HTMLElement).scrollIntoView({ block: "nearest" })
  })
}

function closeMenu() {
  menuKind = undefined
  menuItems = []
  menu.hidden = true
}

function openModeMenu() {
  const state = current
  if (!state || state.agents.length === 0) return
  openMenu(
    "mode",
    "Mode",
    state.agents.map((agent) => ({
      label: agent.name,
      detail: modeDetail(agent.id, agent.description),
      icon: agent.id === "plan" ? "plan" : "build",
      checked: agent.id === state.agent,
      pick: () => {
        post({ type: "selectAgent", id: agent.id })
        closeMenu()
        input.focus()
      },
    })),
  )
}

function modeDetail(id: string, description?: string) {
  if (id === "build") return "Reads, edits files and runs commands"
  if (id === "plan") return "Reads and plans, makes no changes"
  return description
}

function openModelMenu() {
  const state = current
  if (!state) return
  openMenu(
    "model",
    "Model",
    state.models.map((model) => ({
      label: model.name,
      icon: "model",
      group: model.group,
      checked: model.key === state.model,
      pick: () => {
        post({ type: "selectModel", key: model.key })
        closeMenu()
        input.focus()
      },
    })),
    "No models yet. Sign in, or wait a moment.",
  )
}

function effortLabel(id: string | undefined) {
  if (!id) return "Default"
  return id === "xhigh" ? "Extra high" : id[0].toUpperCase() + id.slice(1)
}

function effortDetail(id: string | undefined) {
  if (!id) return "The model's usual effort"
  if (id === "minimal" || id === "low") return "Faster answers, less thinking"
  if (id === "medium") return "Balanced"
  return "Thinks longer on hard problems; uses more credits"
}

function currentModel() {
  const state = current
  if (!state) return undefined
  return state.models.find((item) => item.key === state.model)
}

function openEffortMenu() {
  const state = current
  const model = currentModel()
  if (!state || !model || model.efforts.length === 0) return
  const pick = (id?: string) => () => {
    post({ type: "selectEffort", id })
    closeMenu()
    input.focus()
  }
  openMenu("effort", `Effort · ${model.name}`, [
    { label: "Default", detail: effortDetail(undefined), icon: "effort", checked: !state.effort, pick: pick() },
    ...model.efforts.map((id) => ({
      label: effortLabel(id),
      detail: effortDetail(id),
      icon: "effort",
      checked: state.effort === id,
      pick: pick(id),
    })),
  ])
}

const ACCESS: { mode: AccessMode; label: string; short: string; detail: string; icon: string }[] = [
  { mode: "ask", label: "Ask before changes", short: "Ask", detail: "Approve each edit and command", icon: "shield" },
  { mode: "edits", label: "Auto-accept edits", short: "Auto-edit", detail: "Edits run at once; commands still ask", icon: "build" },
  { mode: "bypass", label: "Bypass permissions", short: "Bypass", detail: "Edits and commands run without asking", icon: "bolt" },
]

function openAccessMenu() {
  const state = current
  if (!state) return
  openMenu(
    "access",
    "Permissions",
    ACCESS.map((item) => ({
      label: item.label,
      detail: item.detail,
      icon: item.icon,
      checked: state.access === item.mode,
      pick: () => {
        post({ type: "setAccess", mode: item.mode })
        closeMenu()
        input.focus()
      },
    })),
  )
}

function openAddMenu() {
  const state = current
  if (!state) return
  const done = (run: () => void) => () => {
    closeMenu()
    run()
  }
  const items: MenuItem[] = [
    { label: "Files…", detail: "Pick files to add", icon: "file", pick: done(() => post({ type: "pickFiles", folders: false })) },
    { label: "Folder…", detail: "Pick a folder to add", icon: "folder", pick: done(() => post({ type: "pickFiles", folders: true })) },
    { label: "Search project files", detail: "@", icon: "at", pick: done(() => insertTrigger("@")) },
  ]
  if (state.context)
    {items.push({
      label: "Current file",
      detail: state.context.label,
      icon: "file",
      checked: state.context.include,
      pick: done(() => post({ type: "toggleContext" })),
    })}
  if (state.sessionID)
    {items.push({
      label: "Compact this chat",
      detail: "Summarise it to free up context",
      icon: "compact",
      pick: done(() => post({ type: "command", name: "compact", text: "", files: [] })),
    })}
  openMenu("add", "Add to this message", items)
}

/** Adds a picked file or folder at the end of the message, as an @ mention. */
function appendMention(path: string) {
  const pad = input.value && !/\s$/.test(input.value) ? " " : ""
  input.value = `${input.value}${pad}@${path} `
  mentions.add(path)
  renderChips()
  autosize()
  input.focus()
  input.setSelectionRange(input.value.length, input.value.length)
}

/** Opens the / or @ menu from what's typed before the caret. */
function updateTriggerMenu() {
  const before = input.value.slice(0, input.selectionStart ?? input.value.length)
  const slash = /^\/([\w.-]*)$/.exec(before)
  if (slash) return openSlashMenu(slash[1])
  const at = /(?:^|\s)@([^\s@]*)$/.exec(before)
  if (at) return requestFiles(at[1])
  if (menuKind === "slash" || menuKind === "files") closeMenu()
}

function openSlashMenu(query: string) {
  const list = (current?.commands ?? []).filter((command) => command.name.startsWith(query.toLowerCase()))
  openMenu(
    "slash",
    "Commands",
    list.map((command) => ({
      label: "/" + command.name,
      detail: command.description,
      pick: () => {
        // Commands that take arguments stay in the box; the rest run at once.
        if (!command.builtin) {
          input.value = `/${command.name} `
          closeMenu()
          input.focus()
          return
        }
        clearInput()
        runCommand(command, "", [])
      },
    })),
    "No matching commands",
  )
}

function requestFiles(query: string) {
  clearTimeout(fileTimer)
  const id = ++fileRequest
  if (menuKind !== "files") openMenu("files", "Files", [], "Searching…")
  fileTimer = setTimeout(() => post({ type: "findFiles", id, query }), 120)
}

function showFiles(id: number, items: string[]) {
  if (id !== fileRequest || menuKind !== "files") return
  openMenu(
    "files",
    "Files",
    items.map((path) => ({
      label: path.split("/").filter(Boolean).at(-1) ?? path,
      detail: path,
      icon: path.endsWith("/") ? "folder" : "file",
      pick: () => addMention(path.replace(/\/$/, "")),
    })),
    "No matching files",
  )
}

function addMention(path: string) {
  const caret = input.selectionStart ?? input.value.length
  const before = input.value.slice(0, caret).replace(/@([^\s@]*)$/, `@${path} `)
  input.value = before + input.value.slice(caret)
  input.setSelectionRange(before.length, before.length)
  mentions.add(path)
  closeMenu()
  renderChips()
  autosize()
  input.focus()
}

function insertTrigger(char: "@" | "/") {
  if (char === "/") {input.value = "/" + input.value.replace(/^\//, "")}
  else {
    const caret = input.selectionStart ?? input.value.length
    const pad = caret > 0 && !/\s$/.test(input.value.slice(0, caret)) ? " @" : "@"
    input.value = input.value.slice(0, caret) + pad + input.value.slice(caret)
    input.setSelectionRange(caret + pad.length, caret + pad.length)
  }
  input.focus()
  if (char === "/") input.setSelectionRange(1, 1)
  updateTriggerMenu()
}

function onKeyDown(event: KeyboardEvent) {
  if (event.isComposing) return
  if (!menu.hidden && menuItems.length > 0) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const step = event.key === "ArrowDown" ? 1 : -1
      return highlight((menuIndex + step + menuItems.length) % menuItems.length)
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault()
      return menuItems[menuIndex]?.pick()
    }
  }
  if (event.key === "Escape" && !menu.hidden) {
    event.preventDefault()
    return closeMenu()
  }
  if (event.key === "Tab" && event.shiftKey) {
    event.preventDefault()
    return cycleMode()
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault()
    submit()
  }
}

function cycleMode() {
  const state = current
  if (!state || state.agents.length < 2) return
  const index = state.agents.findIndex((agent) => agent.id === state.agent)
  const next = state.agents[(index + 1) % state.agents.length]
  post({ type: "selectAgent", id: next.id })
}

// ---------- rendering ----------

function renderOverlay(state: ViewState) {
  const connection = state.connection
  overlay.hidden = connection.status === "ready"
  messages.hidden = connection.status !== "ready"
  if (connection.status === "idle" || connection.status === "starting")
    return overlay.replaceChildren(h("div", { class: "status" }, h("span", { class: "spinner" }), "Starting ShobAI Code…"))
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
      h("div", { class: "actions" }, button("Restart", () => post({ type: "restart" }), "primary")),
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

function emptyState() {
  const suggestion = (text: string) =>
    button(
      text,
      () => {
        input.value = text
        autosize()
        input.focus()
      },
      "suggestion",
    )
  return h(
    "div",
    { class: "empty" },
    h("div", { class: "empty-logo" }, "S"),
    h("div", { class: "empty-title" }, "What should we build?"),
    h(
      "div",
      { class: "empty-sub" },
      "ShobAI Code reads your project, edits files and runs commands. The open file goes along as context.",
    ),
    h(
      "div",
      { class: "suggestions" },
      suggestion("Explain how this project is organised"),
      suggestion("Find and fix a bug in the current file"),
      suggestion("Write tests for the current file"),
    ),
  )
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
    elements.push(busyLine())
  messages.replaceChildren(...(elements.length > 0 ? elements : [emptyState()]))
  if (nearBottom || switched) messages.scrollTop = messages.scrollHeight
}

// One busy line reused across renders, so its word keeps changing on its own timer instead of resetting on every update.
const busyWord = h("span", { class: "busy-word" }, `${nextBusyWord()}…`)
const busyElement = h("div", { class: "thinking" }, h("span", { class: "spinner" }), busyWord)
let busyTimer: ReturnType<typeof setInterval> | undefined

function busyLine() {
  busyTimer ??= setInterval(() => {
    if (!busyElement.isConnected) {
      clearInterval(busyTimer)
      busyTimer = undefined
      busyWord.textContent = `${nextBusyWord()}…`
      return
    }
    busyWord.textContent = `${nextBusyWord(busyWord.textContent?.slice(0, -1))}…`
    busyWord.classList.remove("changed")
    void busyWord.offsetWidth
    busyWord.classList.add("changed")
  }, 3500)
  return busyElement
}

function copyButton(text: () => string) {
  const element = button(icon("copy"), () => {
    post({ type: "copy", text: text() })
    element.replaceChildren(icon("check"))
    setTimeout(() => element.replaceChildren(icon("copy")), 1200)
  }, "copy", "Copy")
  return element
}

function renderMessage(message: ViewMessage): HTMLElement {
  if (message.kind === "user") {
    return h(
      "div",
      { class: "message user" },
      h("div", { class: "user-text" }, message.text),
      message.files.length > 0 &&
        h("div", { class: "files" }, ...message.files.map((file) => h("span", { class: "file-chip" }, icon("file"), file))),
    )
  }
  if (message.kind === "notice")
    return h("div", { class: "message notice-line" }, message.text, message.error && errorBox(message.error))
  const text = () =>
    message.parts
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n\n")
      .trim()
  return h(
    "div",
    { class: "message assistant" },
    ...message.parts.map((part) => renderPart(message.id, part)),
    message.streaming && h("span", { class: "cursor" }),
    message.retry &&
      h(
        "div",
        { class: "retry" },
        `${message.retry.message} — retrying${message.retry.retryAt ? ` at ${new Date(message.retry.retryAt).toLocaleTimeString()}` : ""} (attempt ${message.retry.attempt}).`,
      ),
    message.error && errorBox(message.error),
    !message.streaming && text() && h("div", { class: "message-actions" }, copyButton(text)),
  )
}

function renderPart(messageID: string, part: ViewPart): HTMLElement {
  if (part.type === "text") return markdown(part.text)
  if (part.type === "reasoning") 
    return h("details", { class: "reasoning" }, h("summary", {}, "Thinking"), h("div", { class: "reasoning-text" }, part.text))
  
  const id = `${messageID}:${part.key}`
  const details = h(
    "details",
    { class: `tool ${part.status}` },
    h(
      "summary",
      {},
      h("span", { class: `tool-status ${part.status}`, title: part.status }),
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
        icon("file"),
        h("span", { class: "diff-file", title: diff.file }, diff.file),
        h("span", { class: "added" }, `+${diff.additions}`),
        h("span", { class: "removed" }, `-${diff.deletions}`),
        button("Open diff", () => post({ type: "openDiff", messageID, diff, pending: messageID === "permission" }), "link"),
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
  const ok = ready()
  input.disabled = !ok
  input.placeholder = state.signin
    ? "Sign in to ShobAI to start chatting."
    : state.agent === "plan"
      ? "Plan mode: ask for a plan. Nothing will be changed."
      : "Ask ShobAI Code to build, fix or explain…"
  composer.classList.toggle("disabled", !ok)
  composer.classList.toggle("plan", state.agent === "plan")
  sendButton.hidden = state.busy
  stopButton.hidden = !state.busy
  sendButton.toggleAttribute("disabled", !ok)

  const agent = state.agents.find((item) => item.id === state.agent)
  modeButton.hidden = state.agents.length === 0
  modeButton.replaceChildren(icon(agent?.id === "plan" ? "plan" : "build"), h("span", {}, agent?.name ?? "Build"), icon("chevron"))
  const model = state.models.find((item) => item.key === state.model)
  modelButton.replaceChildren(icon("model"), h("span", { class: "model-name" }, model?.name ?? "Default model"), icon("chevron"))
  modelButton.toggleAttribute("disabled", state.models.length === 0)

  const efforts = currentModel()?.efforts ?? []
  effortButton.hidden = efforts.length === 0
  effortButton.replaceChildren(icon("effort"), h("span", {}, effortLabel(state.effort)), icon("chevron"))

  const access = ACCESS.find((item) => item.mode === state.access) ?? ACCESS[0]
  accessButton.replaceChildren(icon(access.icon), h("span", {}, access.short), icon("chevron"))
  accessButton.classList.toggle("bypass", state.access === "bypass")
  accessButton.classList.toggle("edits", state.access === "edits")
  accessButton.title = `Permissions: ${access.label}`

  contextMeter.hidden = state.contextPct === undefined
  if (state.contextPct !== undefined) {
    const pct = state.contextPct
    contextMeter.classList.toggle("high", pct >= 80)
    contextMeter.style.setProperty("--pct", String(pct))
    contextMeter.title = `Context ${pct}% full. Click to compact the chat and free it up.`
    contextMeter.replaceChildren(h("span", { class: "ring" }), h("span", {}, `${pct}%`))
  }

  // Menus show the current choice; refresh one that's open.
  if (menuKind === "mode") openModeMenu()
  if (menuKind === "model") openModelMenu()
  if (menuKind === "effort") openEffortMenu()
  if (menuKind === "access") openAccessMenu()
  if (menuKind === "add") openAddMenu()
  renderChips()
}

function renderChips() {
  const state = current
  const items: HTMLElement[] = []
  if (state?.context) {
    const chip = button(
      h("span", { class: "chip-body" }, icon("file"), h("span", {}, state.context.label)),
      () => post({ type: "toggleContext" }),
      `chip context${state.context.include ? "" : " off"}`,
      state.context.include ? "Current file, sent as context. Click to leave it out." : "Left out. Click to send it as context.",
    )
    items.push(chip)
  }
  const text = input.value
  for (const file of [...mentions]) {
    if (!text.includes("@" + file)) {
      mentions.delete(file)
      continue
    }
    items.push(
      h(
        "span",
        { class: "chip mention" },
        icon("file"),
        h("span", {}, file),
        button(
          icon("close"),
          () => {
            input.value = input.value.replace("@" + file + " ", "").replace("@" + file, "")
            mentions.delete(file)
            renderChips()
            input.focus()
          },
          "chip-remove",
          "Remove",
        ),
      ),
    )
  }
  chips.replaceChildren(...items)
  chips.hidden = items.length === 0
}

function errorBox(error: ViewError, dismiss?: () => void) {
  const actions: Child[] = [
    error.kind === "signin" && button("Sign in to ShobAI", () => post({ type: "signin" }), "primary"),
    error.link && button(linkLabel(error), () => post({ type: "openLink", url: error.link! }), "secondary"),
    dismiss && button("Dismiss", dismiss, "link"),
  ]
  return h("div", { class: `error-box ${error.kind}` }, h("div", {}, error.message), h("div", { class: "actions" }, ...actions))
}

function linkLabel(error: ViewError) {
  if (error.kind === "credits") return "Add credits"
  if (error.kind === "plan") return "See plans"
  return "Open link"
}

function markdown(text: string) {
  const element = h("div", { class: "markdown" })
  element.innerHTML = DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: false }) as string)
  // A copy button on each code block.
  element.querySelectorAll("pre").forEach((pre) => {
    const wrap = h("div", { class: "code-block" })
    pre.replaceWith(wrap)
    wrap.append(pre, copyButton(() => pre.textContent ?? ""))
  })
  return element
}

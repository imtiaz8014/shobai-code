import * as vscode from "vscode"
import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { ApiError, type ApiClient } from "./client"
import { errorMessage, viewSession, type Connection } from "./connection"
import { CHAT_VIEW_TYPE, DIFF_SCHEME } from "./constants"
import { autoApproves } from "./access"
import { byGroup, modelGroup } from "./models"
import { applyPatch, reversePatch } from "./patch"
import { Transcript, toolDiffs } from "./transcript"
import type { AccessMode, HostMessage, ViewCommand, ViewFileDiff, ViewModel, ViewPermission, ViewState, WebviewMessage } from "./view"
import type { CommandInfo, ModelInfo, ModelRef, PermissionRequest, PromptFile, ServerEvent, SessionInfo } from "./wire"

export type ChatActions = {
  signIn(): void
  install(): void
  newChat(): void
  /** A tab's chat changed (a new chat got its session): the sidebar's open list follows. */
  changed(): void
}

/** Virtual documents for diffs, shared by every tab. */
export class DiffStore implements vscode.Disposable {
  private readonly contents = new Map<string, string>()
  private readonly registration = vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, {
    provideTextDocumentContent: (uri) => this.contents.get(uri.query) ?? "",
  })

  uri(content: string, file: string) {
    const key = randomBytes(8).toString("hex")
    this.contents.set(key, content)
    if (this.contents.size > 50) this.contents.delete(this.contents.keys().next().value as string)
    return vscode.Uri.from({ scheme: DIFF_SCHEME, path: "/" + path.basename(file), query: key })
  }

  dispose() {
    this.registration.dispose()
  }
}

/**
 * The last text editor the user worked in. Once a chat tab has focus VS Code reports no active text editor, so the
 * context chip and attachment come from this one.
 */
export class EditorTracker implements vscode.Disposable {
  editor = vscode.window.activeTextEditor
  private readonly changed = new vscode.EventEmitter<void>()
  readonly onDidChange = this.changed.event
  private readonly disposables = [
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!editor || editor.document.uri.scheme !== "file") return
      this.editor = editor
      this.changed.fire()
    }),
    vscode.window.onDidChangeTextEditorSelection((event) => {
      if (event.textEditor !== this.editor) return
      this.changed.fire()
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      if (document !== this.editor?.document) return
      this.editor = undefined
      this.changed.fire()
    }),
  ]

  dispose() {
    this.disposables.forEach((disposable) => disposable.dispose())
    this.changed.dispose()
  }
}

/** One chat in an editor tab, backed by the window's shared connection. */
export class ChatTab implements vscode.Disposable {
  private transcript?: Transcript
  private client?: ApiClient
  /** The model the user picked, sent when creating a session; otherwise the server's default applies. */
  private pickedModel?: ModelRef
  /** The mode the user picked before the chat has a session (or since its last reply). */
  private pickedAgent?: string
  private permissions: PermissionRequest[] = []
  /** Whether a session is this chat's or one of its subagent sessions, whose permission requests show here too. */
  private family = new Map<string, Promise<boolean>>()
  private includeContext = true
  /** Permission mode, per tab. Bypass is never restored after a restart: a reopened tab asks again. */
  private access: AccessMode = "ask"
  /** Requests this tab already approved on its own, so each gets one reply. */
  private autoReplied = new Set<string>()
  private state: ViewState = {
    connection: { status: "idle" },
    messages: [],
    busy: false,
    permissions: [],
    models: [],
    signin: false,
    agents: [],
    commands: [],
    access: "ask",
  }
  private flush?: NodeJS.Timeout
  private timers = new Map<string, NodeJS.Timeout>()
  private readonly disposables: vscode.Disposable[] = []
  private readonly closed = new vscode.EventEmitter<void>()
  readonly onDidClose = this.closed.event

  constructor(
    readonly panel: vscode.WebviewPanel,
    private readonly connection: Connection,
    private readonly editors: EditorTracker,
    private readonly diffs: DiffStore,
    private readonly extensionUri: vscode.Uri,
    private readonly actions: ChatActions,
    sessionID?: string,
  ) {
    this.state.sessionID = sessionID
    panel.iconPath = {
      light: vscode.Uri.joinPath(extensionUri, "images", "button-dark.svg"),
      dark: vscode.Uri.joinPath(extensionUri, "images", "button-light.svg"),
    }
    panel.webview.options = { enableScripts: true, localResourceRoots: [extensionUri] }
    panel.webview.html = chatHtml(panel.webview, extensionUri)
    this.disposables.push(
      panel.webview.onDidReceiveMessage((message: WebviewMessage) => this.receive(message)),
      panel.onDidDispose(() => this.dispose()),
      connection.onDidChange(() => this.sync()),
      connection.onEvent((event) => this.handle(event)),
      editors.onDidChange(() => this.updateContext()),
    )
    this.updateContext()
    this.sync()
    void connection.connect()
  }

  get sessionID() {
    return this.state.sessionID
  }

  focus() {
    this.panel.reveal()
    void this.panel.webview.postMessage({ type: "focus" } satisfies HostMessage)
  }

  dispose() {
    this.timers.forEach((timer) => clearTimeout(timer))
    clearTimeout(this.flush)
    this.disposables.forEach((disposable) => disposable.dispose())
    this.disposables.length = 0
    this.closed.fire()
    this.closed.dispose()
  }

  /** Follows the shared connection: its state, sign-in, models and this chat's title; reopens the chat on a new client. */
  private sync() {
    const connection = this.connection
    this.state.connection = connection.state
    this.state.signin = connection.signin
    const session = connection.sessions.find((item) => item.id === this.state.sessionID)
    const activity = this.state.sessionID ? connection.activity.of(this.state.sessionID) : undefined
    // A dot on a background tab whose chat finished or waits for an approval, as in the sidebar.
    const dot = activity === "done" || activity === "waiting" ? "● " : ""
    this.panel.title = dot + shortTitle(session?.title ?? (this.state.sessionID ? "Chat" : "New chat"))
    if (connection.client !== this.client) {
      this.client = connection.client
      this.transcript = undefined
      this.permissions = []
      if (this.client && this.state.sessionID) void this.openSession(this.state.sessionID).catch((e) => this.showBanner(e))
    } else if (this.client && this.transcript) {
      // A reconnected event stream: refetch what may have been missed.
      this.debounce("messages", () => this.reloadMessages())
    }
    this.render()
  }

  private handle(event: ServerEvent) {
    const data = event.data
    const current = this.state.sessionID
    if (!current) return
    if (this.transcript?.apply(event)) {
      this.state.messages = this.transcript.messages
      this.state.busy = this.transcript.busy
      this.render()
    }
    if (
      event.type.startsWith("session.execution.") &&
      event.type !== "session.execution.started" &&
      data.sessionID === current
    ) {
      this.debounce("messages", () => this.reloadMessages())
      // A stopped turn can leave a request the server has already dropped.
      this.debounce("permissions", () => this.loadPermissions())
    }
    if (event.type === "permission.asked") void this.addPermission(data as unknown as PermissionRequest)
    if (event.type === "permission.replied") {
      this.permissions = this.permissions.filter((item) => item.id !== data.requestID)
      this.render()
    }
    if (event.type === "form.created" && (data.form as { sessionID?: string } | undefined)?.sessionID === current) {
      this.state.notice =
        "The agent is asking a question. The chat can't show questions yet; answer it in the terminal (ShobAI Code: Open in Terminal)."
      this.render()
    }
    if ((event.type === "form.replied" || event.type === "form.cancelled") && data.sessionID === current) {
      this.state.notice = undefined
      this.render()
    }
  }

  private async receive(message: WebviewMessage) {
    try {
      await this.dispatch(message)
    } catch (error) {
      this.showBanner(error)
    }
  }

  private async dispatch(message: WebviewMessage) {
    switch (message.type) {
      case "ready":
        return this.render()
      case "send":
        return this.send(message.text, message.files ?? [])
      case "command":
        return this.runCommand(message.name, message.text, message.files ?? [])
      case "selectAgent":
        return this.selectAgent(message.id)
      case "findFiles":
        return this.findFiles(message.id, message.query)
      case "copy":
        await vscode.env.clipboard.writeText(message.text)
        return void vscode.window.setStatusBarMessage("Copied", 1500)
      case "stop":
        if (this.state.sessionID) await this.client?.interrupt(this.state.sessionID)
        return
      case "newChat":
        return this.actions.newChat()
      case "selectModel":
        return this.selectModel(message.key)
      case "selectEffort":
        return this.selectEffort(message.id)
      case "setAccess":
        return this.setAccess(message.mode)
      case "pickFiles":
        return this.pickFiles(message.folders)
      case "permission":
        return this.replyPermission(message.id, message.reply)
      case "openDiff":
        return this.openDiff(message.diff, message.pending === true)
      case "openFile":
        return void vscode.window.showTextDocument(vscode.Uri.file(this.resolvePath(message.file)))
      case "openLink":
        if (/^https?:\/\//.test(message.url)) await vscode.env.openExternal(vscode.Uri.parse(message.url))
        return
      case "toggleContext":
        this.includeContext = !this.includeContext
        return this.updateContext()
      case "signin":
        return this.actions.signIn()
      case "install":
        return this.actions.install()
      case "restart":
        this.state.banner = undefined
        return this.connection.restart()
      case "dismissBanner":
        this.state.banner = undefined
        return this.render()
    }
  }

  private async send(text: string, mentions: string[]) {
    const client = this.client
    if (!client || !text.trim()) return
    if (this.connection.signin || !(await this.connection.verifySignIn())) return this.actions.signIn()
    const sessionID = this.state.sessionID ?? (await this.createSession(client))
    await client.prompt(sessionID, text, this.promptFiles(mentions))
  }

  /** A slash command: the extension's own (/compact) or the server's (/init, /review, …). */
  private async runCommand(name: string, text: string, mentions: string[]) {
    const client = this.client
    if (!client) return
    if (this.connection.signin || !(await this.connection.verifySignIn())) return this.actions.signIn()
    if (name === "compact") {
      if (!this.state.sessionID) return this.note("There's nothing to compact yet: this chat is empty.")
      await client.compact(this.state.sessionID)
      return this.note("Summarising this chat to free up context…")
    }
    const sessionID = this.state.sessionID ?? (await this.createSession(client))
    await client.command(sessionID, name, text, this.promptFiles(mentions))
  }

  /** The current file (unless switched off) and the files added with @, as attachments the server reads from disk. */
  private promptFiles(mentions: string[]): PromptFile[] {
    const files = this.includeContext ? contextFiles(this.editors.editor) : []
    const seen = new Set(files.map((file) => file.name))
    for (const mention of mentions) {
      if (seen.has(mention)) continue
      seen.add(mention)
      files.push({ uri: pathToFileURL(this.resolvePath(mention)).href, name: mention })
    }
    return files
  }

  private async selectAgent(id: string) {
    if (!this.connection.agents.some((agent) => agent.id === id)) return
    this.pickedAgent = id
    if (this.transcript) this.transcript.agent = id
    this.render()
    if (this.state.sessionID) await this.client?.switchAgent(this.state.sessionID, id)
  }

  private async findFiles(id: number, query: string) {
    const client = this.client
    if (!client) return
    const found = await client.findFiles(this.connection.directory, query).catch(() => [])
    const items = found.slice(0, 30).map((item) => item.path.replace(/\\/g, "/"))
    void this.panel.webview.postMessage({ type: "files", id, items } satisfies HostMessage)
  }

  private note(text: string) {
    this.state.notice = text
    this.render()
    clearTimeout(this.timers.get("note"))
    this.timers.set(
      "note",
      setTimeout(() => {
        if (this.state.notice !== text) return
        this.state.notice = undefined
        this.render()
      }, 6000),
    )
  }

  private async createSession(client: ApiClient) {
    const session = await client.createSession(this.connection.directory, this.pickedModel, this.pickedAgent)
    // Show it in the sidebar now; the server's session.created event refreshes the list after.
    if (!this.connection.sessions.some((item) => item.id === session.id))
      this.connection.sessions = [viewSession(session), ...this.connection.sessions]
    this.startTranscript(session)
    this.actions.changed()
    return session.id
  }

  private async openSession(sessionID: string) {
    const client = this.client
    if (!client) return
    const session = await client.getSession(sessionID)
    if (this.client !== client) return
    this.startTranscript(session)
    await Promise.all([this.reloadMessages(), this.loadPermissions()])
  }

  private startTranscript(session: SessionInfo) {
    this.transcript = new Transcript(session.id)
    this.transcript.model = session.model
    this.transcript.agent = session.agent ?? this.pickedAgent
    this.family = new Map([[session.id, Promise.resolve(true)]])
    this.transcript.busy = session.time.busy !== undefined && (session.time.idle ?? 0) < session.time.busy
    this.state.sessionID = session.id
    this.state.messages = []
    this.state.busy = this.transcript.busy
    this.state.notice = undefined
    this.permissions = []
    this.panel.title = shortTitle(session.title || "New chat")
    this.render()
  }

  private async reloadMessages() {
    const transcript = this.transcript
    if (!this.client || !transcript) return
    const list = await this.client.messages(transcript.sessionID)
    if (this.transcript !== transcript) return
    transcript.load(list)
    this.state.messages = transcript.messages
    this.render()
  }

  private async loadPermissions() {
    if (!this.client) return
    const transcript = this.transcript
    const all = await this.client.permissions(this.connection.directory)
    const shown = await Promise.all(all.map((request) => this.inFamily(request.sessionID)))
    if (this.transcript !== transcript) return
    this.permissions = all.filter((_, index) => shown[index])
    this.permissions.forEach((request) => transcript?.preview(request))
    if (transcript) this.state.messages = transcript.messages
    this.render()
    this.autoApprove()
  }

  private async addPermission(request: PermissionRequest) {
    const transcript = this.transcript
    if (!transcript || !(await this.inFamily(request.sessionID)) || this.transcript !== transcript) return
    this.permissions = [...this.permissions.filter((item) => item.id !== request.id), request]
    if (transcript.preview(request)) this.state.messages = transcript.messages
    this.render()
    this.autoApprove()
  }

  /**
   * Approves, once, the waiting requests the permission mode covers. Only requests reach here: actions a rule denies
   * never ask, so they stay denied. "once" never saves an approval for later chats.
   */
  private autoApprove() {
    const client = this.client
    if (!client || this.access === "ask") return
    for (const request of this.permissions) {
      if (!autoApproves(this.access, request.action) || this.autoReplied.has(request.id)) continue
      this.autoReplied.add(request.id)
      void client
        .replyPermission(request.sessionID, request.id, "once")
        .then(() => {
          this.permissions = this.permissions.filter((item) => item.id !== request.id)
          this.render()
        })
        .catch((error) => {
          this.autoReplied.delete(request.id)
          this.showBanner(error)
        })
    }
  }

  private async setAccess(mode: AccessMode) {
    if (mode === "bypass" && this.access !== "bypass") {
      const confirm = "Bypass permissions"
      const answer = await vscode.window.showWarningMessage(
        "Bypass permissions in this chat?",
        {
          modal: true,
          detail:
            "ShobAI Code will edit files and run commands without asking. Plan mode still makes no changes, and reading secret files such as .env still asks. Use it only in a project you trust and can restore (for example with git).",
        },
        confirm,
      )
      if (answer !== confirm) return
    }
    this.access = mode
    this.render()
    this.autoApprove()
  }

  /** Adds files or folders from VS Code's picker, as @ mentions. */
  private async pickFiles(folders: boolean) {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      canSelectFiles: !folders,
      canSelectFolders: folders,
      defaultUri: this.connection.directory ? vscode.Uri.file(this.connection.directory) : undefined,
      openLabel: folders ? "Add folders" : "Add files",
    })
    if (!picked?.length) return
    const items = picked.map((uri) => {
      const relative = path.relative(this.connection.directory, uri.fsPath)
      const inside = relative && !relative.startsWith("..") && !path.isAbsolute(relative)
      return (inside ? relative : uri.fsPath).replace(/\\/g, "/")
    })
    void this.panel.webview.postMessage({ type: "addFiles", items } satisfies HostMessage)
    this.panel.reveal()
  }

  /** Walks a session's parents (subagents can nest) to see whether it belongs to this chat. */
  private inFamily(sessionID: string): Promise<boolean> {
    const known = this.family.get(sessionID)
    if (known) return known
    const client = this.client
    const lookup = (async () => {
      if (!client) return false
      const session = await client.getSession(sessionID).catch(() => undefined)
      return session?.parentID ? this.inFamily(session.parentID) : false
    })()
    this.family.set(sessionID, lookup)
    return lookup
  }

  private async selectModel(key: string) {
    const separator = key.indexOf("/")
    if (separator === -1) return
    const model: ModelRef = { providerID: key.slice(0, separator), id: key.slice(separator + 1) }
    // Keep the effort level when the new model has it too.
    const variant = (this.transcript?.model ?? this.pickedModel)?.variant
    if (variant && modelVariants(this.connection.models, model).includes(variant)) model.variant = variant
    await this.useModel(model)
  }

  private async selectEffort(id: string | undefined) {
    const current = this.transcript?.model ?? this.pickedModel ?? this.defaultModel()
    if (!current) return
    if (id !== undefined && !modelVariants(this.connection.models, current).includes(id)) return
    await this.useModel({ providerID: current.providerID, id: current.id, ...(id ? { variant: id } : {}) })
  }

  /** The model a new chat gets when none was picked: the first in the list, as the server's default is. */
  private defaultModel(): ModelRef | undefined {
    const first = this.connection.models[0]
    return first ? { providerID: first.providerID, id: first.id } : undefined
  }

  private async useModel(model: ModelRef) {
    this.pickedModel = model
    if (this.transcript) this.transcript.model = model
    this.render()
    if (this.state.sessionID) await this.client?.switchModel(this.state.sessionID, model)
  }

  private async replyPermission(id: string, reply: "once" | "always" | "reject") {
    const request = this.permissions.find((item) => item.id === id)
    if (!request || !this.client) return
    await this.client.replyPermission(request.sessionID, id, reply)
    this.permissions = this.permissions.filter((item) => item.id !== id)
    this.render()
  }

  private async openDiff(diff: ViewFileDiff, pending: boolean) {
    const file = this.resolvePath(diff.file)
    const name = path.basename(file)
    // Open diffs beside the chat, so the chat tab stays in view.
    const options = { viewColumn: vscode.ViewColumn.Beside, preview: true }
    if (pending && diff.patch) return this.openPendingDiff(diff.patch, file, name)
    if (diff.snippet) {
      return vscode.commands.executeCommand(
        "vscode.diff",
        this.diffs.uri(diff.snippet.before, file),
        this.diffs.uri(diff.snippet.after, file),
        `${name} (edit)`,
        options,
      )
    }
    const current = diff.status === "deleted" ? "" : await readFile(file, "utf8").catch(() => undefined)
    const before = current === undefined || !diff.patch ? undefined : reversePatch(current, diff.patch)
    if (before === undefined) {
      const document = await vscode.workspace.openTextDocument({ content: diff.patch ?? "", language: "diff" })
      return vscode.window.showTextDocument(document, options)
    }
    const right = diff.status === "deleted" ? this.diffs.uri("", file) : vscode.Uri.file(file)
    return vscode.commands.executeCommand(
      "vscode.diff",
      this.diffs.uri(before, file),
      right,
      `${name} (ShobAI Code changes)`,
      options,
    )
  }

  /** A change the agent asks permission for isn't on disk yet: compare the file with the patch applied. */
  private async openPendingDiff(patch: string, file: string, name: string) {
    const options = { viewColumn: vscode.ViewColumn.Beside, preview: true }
    const current = await readFile(file, "utf8").catch(() => undefined)
    const after = applyPatch(current ?? "", patch)
    if (after === undefined) {
      const document = await vscode.workspace.openTextDocument({ content: patch, language: "diff" })
      return vscode.window.showTextDocument(document, options)
    }
    const left = current === undefined ? this.diffs.uri("", file) : vscode.Uri.file(file)
    return vscode.commands.executeCommand(
      "vscode.diff",
      left,
      this.diffs.uri(after, file),
      `${name} (proposed change)`,
      options,
    )
  }

  private resolvePath(file: string) {
    return path.isAbsolute(file) ? file : path.join(this.connection.directory, file)
  }

  private updateContext() {
    const label = contextLabel(this.editors.editor)
    this.state.context = label ? { label, include: this.includeContext } : undefined
    this.render()
  }

  private showBanner(error: unknown) {
    this.state.banner =
      error instanceof ApiError && error.status === 401
        ? { kind: "other", message: "The local ShobAI Code server rejected the chat's password. Restart the chat." }
        : { kind: "other", message: errorMessage(error) }
    this.render()
  }

  private debounce(key: string, run: () => Promise<void>) {
    clearTimeout(this.timers.get(key))
    this.timers.set(
      key,
      setTimeout(() => void run().catch((error) => this.showBanner(error)), 150),
    )
  }

  /** Posts the state to the webview at most every 40 ms, so streamed deltas don't flood it. */
  private render() {
    if (this.flush) return
    this.flush = setTimeout(() => {
      this.flush = undefined
      this.state.permissions = this.permissions.map(viewPermission)
      const model = this.transcript?.model ?? this.pickedModel
      this.state.models = viewModels(this.connection.models, model)
      this.state.model = model ? modelKey(model) : ""
      const agents = this.connection.agents
      this.state.agents = agents.map((agent) => ({ id: agent.id, name: agent.name, description: agent.description }))
      const agent = this.transcript?.agent ?? this.pickedAgent
      this.state.agent = agents.some((item) => item.id === agent) ? agent : agents[0]?.id
      this.state.commands = viewCommands(this.connection.commands, this.state.agents)
      this.state.contextPct = contextShare(this.transcript?.contextTokens, this.connection.models, model)
      this.state.effort = model?.variant
      this.state.access = this.access
      void this.panel.webview.postMessage({ type: "state", state: this.state } satisfies HostMessage)
    }, 40)
  }
}

/** Opens a chat tab, or restores one after a window reload. */
export function createChatPanel(column = vscode.ViewColumn.Active) {
  return vscode.window.createWebviewPanel(CHAT_VIEW_TYPE, "New chat", column, { retainContextWhenHidden: true })
}

export function chatHtml(webview: vscode.Webview, extensionUri: vscode.Uri) {
  return webviewHtml(webview, extensionUri, "webview.js", "tab")
}

export function webviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri, script: string, mode: string) {
  const nonce = randomBytes(16).toString("base64")
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", script))
  const style = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "chat.css"))
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `img-src ${webview.cspSource} data:`,
    `script-src 'nonce-${nonce}'`,
  ].join("; ")
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${style}">
<title>ShobAI Code</title>
</head>
<body class="${mode}">
<div id="app"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`
}

function shortTitle(title: string) {
  return title.length > 40 ? title.slice(0, 39) + "…" : title
}

function contextLabel(editor: vscode.TextEditor | undefined) {
  if (!editor || editor.document.uri.scheme !== "file") return undefined
  const relative = vscode.workspace.asRelativePath(editor.document.uri)
  const selection = editor.selection
  if (selection.isEmpty) return relative
  const start = selection.start.line + 1
  const end = selection.end.line + 1
  return start === end ? `${relative}#${start}` : `${relative}#${start}-${end}`
}

/** The last active file, or its selected lines, as a prompt attachment the server reads from disk. */
function contextFiles(editor: vscode.TextEditor | undefined): PromptFile[] {
  if (!editor || editor.document.uri.scheme !== "file" || editor.document.isClosed) return []
  const selection = editor.selection
  const lines = selection.isEmpty ? "" : `?start=${selection.start.line + 1}&end=${selection.end.line + 1}`
  return [
    {
      uri: pathToFileURL(editor.document.uri.fsPath).href + lines,
      name: vscode.workspace.asRelativePath(editor.document.uri),
    },
  ]
}

function modelKey(model: ModelRef) {
  return `${model.providerID}/${model.id}`
}

function viewModels(models: ModelInfo[], chosen: ModelRef | undefined): ViewModel[] {
  const list = byGroup(
    models.map((model) => ({
      key: modelKey(model),
      name: model.name,
      efforts: (model.variants ?? []).map((variant) => variant.id),
      group: modelGroup(model.providerID, model.id),
    })),
  )
  if (!chosen) return [{ key: "", name: "Default model", efforts: list[0]?.efforts ?? [] }, ...list]
  if (list.some((model) => model.key === modelKey(chosen))) return list
  return [{ key: modelKey(chosen), name: chosen.id, efforts: [] }, ...list]
}

function modelVariants(models: ModelInfo[], model: ModelRef) {
  const found = models.find((item) => item.providerID === model.providerID && item.id === model.id)
  return (found?.variants ?? []).map((variant) => variant.id)
}

/** The extension's own commands first, then the server's. */
function viewCommands(commands: CommandInfo[], agents: { id: string; name: string }[]): ViewCommand[] {
  const own: ViewCommand[] = [
    { name: "new", description: "Start a new chat", builtin: true },
    { name: "model", description: "Switch the model", builtin: true },
    { name: "compact", description: "Summarise this chat to free up context", builtin: true },
    ...agents.map((agent) => ({
      name: agent.id,
      description: agent.id === "plan" ? "Plan mode: read and plan, no changes" : `Switch to ${agent.name} mode`,
      builtin: true,
    })),
  ]
  const taken = new Set(own.map((command) => command.name))
  return [
    ...own,
    ...commands
      .filter((command) => !taken.has(command.name))
      .map((command) => ({ name: command.name, description: describeCommand(command) })),
  ]
}

function describeCommand(command: CommandInfo) {
  if (command.name === "init") return "Set up AGENTS.md: notes about this project for the agent"
  if (command.name === "review") return "Review changes (uncommitted, a commit, a branch or a PR)"
  if (command.name === "goal") return "Keep working until a goal is met"
  const text = command.description ?? ""
  return text ? text[0].toUpperCase() + text.slice(1) : ""
}

/** How full the model's context is, as a whole percentage. */
export function contextShare(tokens: number | undefined, models: ModelInfo[], model: ModelRef | undefined) {
  if (!tokens || !model) return undefined
  const limit = models.find((item) => item.providerID === model.providerID && item.id === model.id)?.limit?.context
  if (!limit) return undefined
  return Math.min(100, Math.max(0, Math.round((tokens / limit) * 100)))
}

function viewPermission(request: PermissionRequest): ViewPermission {
  return {
    id: request.id,
    action: request.action,
    resources: request.resources,
    message: request.message,
    canAlways: (request.save ?? []).length > 0,
    diffs: toolDiffs({}, request.metadata),
  }
}

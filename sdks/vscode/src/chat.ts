import * as vscode from "vscode"
import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { ApiClient, ApiError } from "./client"
import { DIFF_SCHEME, PROVIDER_ID } from "./constants"
import { applyPatch, reversePatch } from "./patch"
import { attachService, startPrivateServer, type PrivateServer } from "./server"
import { Transcript, classifyError, toolDiffs } from "./transcript"
import type { HostMessage, ViewFileDiff, ViewModel, ViewPermission, ViewState, WebviewMessage } from "./view"
import type {
  ModelInfo,
  ModelRef,
  PermissionRequest,
  PromptFile,
  ServerEvent,
  SessionInfo,
  StructuredError,
} from "./wire"

type Actions = {
  signIn(): Promise<vscode.Terminal | undefined>
  install(): void
  /** Finds the CLI, setting up the extension's own copy if needed; `command` is undefined when there is none. */
  cli(onProgress?: (percent: number) => void): Promise<{ command: string | undefined; configured: string }>
}

/** The chat panel: a webview view backed by a local ShobAI Code server. */
export class ChatPanel implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView
  private client?: ApiClient
  private server?: PrivateServer
  private events?: AbortController
  private transcript?: Transcript
  private directory = ""
  private models: ModelInfo[] = []
  /** The model the user picked, sent when creating a session; otherwise the server's default applies. */
  private pickedModel?: ModelRef
  private permissions: PermissionRequest[] = []
  /** Whether a session is the open one or one of its subagent sessions, whose permission requests show here too. */
  private family = new Map<string, Promise<boolean>>()
  private includeContext = true
  private state: ViewState = {
    connection: { status: "idle" },
    sessions: [],
    messages: [],
    busy: false,
    permissions: [],
    models: [],
    signin: false,
  }
  private flush?: NodeJS.Timeout
  private timers = new Map<string, NodeJS.Timeout>()
  private connecting?: Promise<void>
  /** While signed out, checks every few seconds for a new sign-in from `shobai login`. */
  private signinWatch?: NodeJS.Timeout
  private readonly disposables: vscode.Disposable[] = []
  private readonly diffContents = new Map<string, string>()

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly actions: Actions,
  ) {
    this.disposables.push(
      vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, {
        provideTextDocumentContent: (uri) => this.diffContents.get(uri.query) ?? "",
      }),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateContext()),
      vscode.window.onDidChangeTextEditorSelection(() => this.updateContext()),
    )
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view
    view.webview.options = { enableScripts: true, localResourceRoots: [this.context.extensionUri] }
    view.webview.html = this.html(view.webview)
    view.webview.onDidReceiveMessage((message: WebviewMessage) => this.receive(message), undefined, this.disposables)
    view.onDidDispose(() => (this.view = undefined), undefined, this.disposables)
    this.updateContext()
    // Start the server only once the panel opens, so terminal-only users never get one.
    void this.connect()
  }

  focus() {
    void this.view?.webview.postMessage({ type: "focus" } satisfies HostMessage)
  }

  /** Restarts the connection, for example after `shobai login` so the server picks up the new credentials. */
  async restart() {
    this.disconnect()
    this.state.signin = false
    this.state.banner = undefined
    await this.connect()
  }

  dispose() {
    this.disconnect()
    this.disposables.forEach((disposable) => disposable.dispose())
  }

  private connect() {
    this.connecting ??= this.open().finally(() => (this.connecting = undefined))
    return this.connecting
  }

  private async open() {
    const folder = vscode.workspace.workspaceFolders?.[0]
    if (!folder) return this.setConnection({ status: "error", message: "Open a folder to use ShobAI Code." })
    this.directory = normalizeDirectory(folder.uri.fsPath)
    const { command, configured } = await this.actions.cli((percent) =>
      this.setConnection({ status: "installing", percent }),
    )
    if (!command) return this.setConnection({ status: "missing-cli", command: configured })
    this.setConnection({ status: "starting" })
    try {
      const mode = vscode.workspace.getConfiguration("shobaiCode").get<string>("server")
      const endpoint =
        mode === "service"
          ? await attachService(command, this.directory)
          : await startPrivateServer({ command, cwd: this.directory }).then((server) => {
              this.server = server
              void server.exited.then(() => {
                if (this.server !== server) return
                this.server = undefined
                this.disconnect()
                this.setConnection({ status: "error", message: "The ShobAI Code server stopped." })
              })
              return server.endpoint
            })
      this.client = new ApiClient(endpoint)
      await this.client.info()
      // Ask for a sign-in up front, not after the first message fails.
      if (!(await this.isSignedIn(this.client))) this.setSignedOut(true)
      this.setConnection({ status: "ready" })
      this.listen()
      await Promise.all([this.loadSessions(), this.loadModels()])
      const latest = this.state.sessions[0]
      if (latest) await this.openSession(latest.id)
    } catch (error) {
      this.disconnect()
      this.setConnection({ status: "error", message: errorMessage(error) })
    }
  }

  /** True when unsure, so a server without the credential endpoint still works; a failed turn then asks to sign in. */
  private isSignedIn(client: ApiClient) {
    return client.signedIn(PROVIDER_ID).catch(() => true)
  }

  /**
   * Shows the sign-in banner. `watch` (no sign-in saved) also checks for a new one every few seconds; an expired
   * sign-in is still saved, so then the panel rechecks only after the sign-in terminal closes.
   */
  private setSignedOut(watch: boolean) {
    this.state.signin = true
    this.render()
    if (!watch || this.signinWatch) return
    this.signinWatch = setInterval(() => void this.checkSignIn(), 3000)
  }

  private stopSigninWatch() {
    if (this.signinWatch) clearInterval(this.signinWatch)
    this.signinWatch = undefined
  }

  private async checkSignIn() {
    const client = this.client
    if (!client) return this.stopSigninWatch()
    const signedIn = await client.signedIn(PROVIDER_ID).catch(() => false)
    if (!signedIn || this.client !== client) return
    this.stopSigninWatch()
    // A private server reads credentials when it starts, so restart it; an attached service only needs a refresh.
    if (this.server) return void this.restart()
    this.state.signin = false
    this.render()
    void this.loadModels()
  }

  private disconnect() {
    this.stopSigninWatch()
    this.events?.abort()
    this.events = undefined
    this.server?.stop()
    this.server = undefined
    this.client = undefined
    this.transcript = undefined
    this.state.sessionID = undefined
    this.state.messages = []
    this.state.busy = false
    this.permissions = []
  }

  private listen() {
    const client = this.client
    if (!client) return
    const controller = new AbortController()
    this.events = controller
    const loop = async (attempt: number): Promise<void> => {
      if (controller.signal.aborted || this.client !== client) return
      const connected = Date.now()
      await client.events(controller.signal, (event) => this.handle(event)).catch(() => undefined)
      if (controller.signal.aborted || this.client !== client) return
      // Deltas sent while disconnected are not replayed, so refetch the open session once the stream is back.
      await new Promise((resolve) => setTimeout(resolve, Math.min(500 * 2 ** attempt, 10_000)))
      this.debounce("messages", () => this.reloadMessages())
      return loop(Date.now() - connected > 30_000 ? 0 : attempt + 1)
    }
    void loop(0)
  }

  private handle(event: ServerEvent) {
    const data = event.data
    const current = this.state.sessionID
    if (this.transcript?.apply(event)) {
      this.state.messages = this.transcript.messages
      this.state.busy = this.transcript.busy
      this.render()
    }
    this.trackSignIn(event)
    if (
      event.type.startsWith("session.execution.") &&
      event.type !== "session.execution.started" &&
      data.sessionID === current
    ) {
      this.debounce("messages", () => this.reloadMessages())
      this.debounce("sessions", () => this.loadSessions())
      // A stopped turn can leave a request the server has already dropped.
      this.debounce("permissions", () => this.loadPermissions())
    }
    if (event.type === "permission.asked") void this.addPermission(data as unknown as PermissionRequest)
    if (event.type === "permission.replied") {
      this.permissions = this.permissions.filter((item) => item.id !== data.requestID)
      this.render()
    }
    if (["session.created", "session.renamed", "session.deleted", "session.archived"].includes(event.type))
      this.debounce("sessions", () => this.loadSessions())
    if (event.type === "model.updated" || event.type === "provider.updated")
      this.debounce("models", () => this.loadModels())
    if (event.type === "form.created" && (data.form as { sessionID?: string } | undefined)?.sessionID === current) {
      this.state.notice =
        "The agent is asking a question. The panel can't show questions yet; answer it in the terminal (ShobAI Code: Open in Terminal)."
      this.render()
    }
    if ((event.type === "form.replied" || event.type === "form.cancelled") && data.sessionID === current) {
      this.state.notice = undefined
      this.render()
    }
  }

  private trackSignIn(event: ServerEvent) {
    if (event.type === "session.step.ended") return void (this.state.signin = false)
    if (!["session.step.failed", "session.execution.failed", "session.retry.scheduled"].includes(event.type)) return
    const error = event.data.error as StructuredError | undefined
    if (error && classifyError(error).kind === "signin" && !this.state.signin) this.setSignedOut(false)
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
        return this.send(message.text)
      case "stop":
        if (this.state.sessionID) await this.client?.interrupt(this.state.sessionID)
        return
      case "newSession":
        this.transcript = undefined
        this.state.sessionID = undefined
        this.state.messages = []
        this.state.busy = false
        this.state.notice = undefined
        this.permissions = []
        return this.render()
      case "openSession":
        return this.openSession(message.sessionID)
      case "selectModel":
        return this.selectModel(message.key)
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
        return this.signIn()
      case "install":
        return this.actions.install()
      case "restart":
        return this.restart()
      case "dismissBanner":
        this.state.banner = undefined
        return this.render()
    }
  }

  private async send(text: string) {
    const client = this.client
    if (!client || !text.trim()) return
    if (this.state.signin) return void this.signIn()
    const sessionID = this.state.sessionID ?? (await this.createSession(client))
    const files = this.includeContext ? contextFiles() : []
    await client.prompt(sessionID, text, files)
  }

  private async createSession(client: ApiClient) {
    const session = await client.createSession(this.directory, this.pickedModel)
    this.state.sessions = [
      { id: session.id, title: sessionTitle(session), updated: session.time.updated },
      ...this.state.sessions,
    ]
    this.startTranscript(session)
    return session.id
  }

  private async openSession(sessionID: string) {
    const client = this.client
    if (!client) return
    const session = await client.getSession(sessionID)
    this.startTranscript(session)
    await Promise.all([this.reloadMessages(), this.loadPermissions()])
  }

  private startTranscript(session: SessionInfo) {
    this.transcript = new Transcript(session.id)
    this.transcript.model = session.model
    this.family = new Map([[session.id, Promise.resolve(true)]])
    this.transcript.busy = session.time.busy !== undefined && (session.time.idle ?? 0) < session.time.busy
    this.state.sessionID = session.id
    this.state.messages = []
    this.state.busy = this.transcript.busy
    this.state.notice = undefined
    this.permissions = []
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

  private async loadSessions() {
    if (!this.client) return
    const sessions = await this.client.listSessions(this.directory)
    this.state.sessions = sessions.map((session) => ({
      id: session.id,
      title: sessionTitle(session),
      updated: session.time.updated,
    }))
    this.render()
  }

  private async loadModels() {
    if (!this.client) return
    const models = await this.client.models(this.directory).catch(() => [])
    const enabled = models.filter((model) => model.enabled)
    // Until the CLI drops upstream's providers, the server also lists their models; show ShobAI's when it has them.
    const shobai = enabled.filter((model) => model.providerID === PROVIDER_ID)
    this.models = shobai.length > 0 ? shobai : enabled
    this.render()
  }

  private async loadPermissions() {
    if (!this.client) return
    const transcript = this.transcript
    const all = await this.client.permissions(this.directory)
    const shown = await Promise.all(all.map((request) => this.inFamily(request.sessionID)))
    if (this.transcript !== transcript) return
    this.permissions = all.filter((_, index) => shown[index])
    this.permissions.forEach((request) => transcript?.preview(request))
    if (transcript) this.state.messages = transcript.messages
    this.render()
  }

  private async addPermission(request: PermissionRequest) {
    const transcript = this.transcript
    if (!transcript || !(await this.inFamily(request.sessionID)) || this.transcript !== transcript) return
    this.permissions = [...this.permissions.filter((item) => item.id !== request.id), request]
    if (transcript.preview(request)) this.state.messages = transcript.messages
    this.render()
  }

  /** Walks a session's parents (subagents can nest) to see whether it belongs to the open session. */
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
    const model = { providerID: key.slice(0, separator), id: key.slice(separator + 1) }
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

  private async signIn() {
    const terminal = await this.actions.signIn()
    if (!terminal) return
    const watcher = vscode.window.onDidCloseTerminal((closed) => {
      if (closed !== terminal) return
      watcher.dispose()
      void this.checkSignIn()
    })
    this.disposables.push(watcher)
  }

  private async openDiff(diff: ViewFileDiff, pending: boolean) {
    const file = this.resolvePath(diff.file)
    const name = path.basename(file)
    if (pending && diff.patch) return this.openPendingDiff(diff.patch, file, name)
    if (diff.snippet) {
      return vscode.commands.executeCommand(
        "vscode.diff",
        this.virtual(diff.snippet.before, file),
        this.virtual(diff.snippet.after, file),
        `${name} (edit)`,
      )
    }
    const current = diff.status === "deleted" ? "" : await readFile(file, "utf8").catch(() => undefined)
    const before = current === undefined || !diff.patch ? undefined : reversePatch(current, diff.patch)
    if (before === undefined) {
      const document = await vscode.workspace.openTextDocument({ content: diff.patch ?? "", language: "diff" })
      return vscode.window.showTextDocument(document, { preview: true })
    }
    const right = diff.status === "deleted" ? this.virtual("", file) : vscode.Uri.file(file)
    return vscode.commands.executeCommand(
      "vscode.diff",
      this.virtual(before, file),
      right,
      `${name} (ShobAI Code changes)`,
    )
  }

  /** A change the agent asks permission for isn't on disk yet: compare the file with the patch applied. */
  private async openPendingDiff(patch: string, file: string, name: string) {
    const current = await readFile(file, "utf8").catch(() => undefined)
    const after = applyPatch(current ?? "", patch)
    if (after === undefined) {
      const document = await vscode.workspace.openTextDocument({ content: patch, language: "diff" })
      return vscode.window.showTextDocument(document, { preview: true })
    }
    const left = current === undefined ? this.virtual("", file) : vscode.Uri.file(file)
    return vscode.commands.executeCommand("vscode.diff", left, this.virtual(after, file), `${name} (proposed change)`)
  }

  private virtual(content: string, file: string) {
    const key = randomBytes(8).toString("hex")
    this.diffContents.set(key, content)
    if (this.diffContents.size > 50) this.diffContents.delete(this.diffContents.keys().next().value as string)
    return vscode.Uri.from({ scheme: DIFF_SCHEME, path: "/" + path.basename(file), query: key })
  }

  private resolvePath(file: string) {
    return path.isAbsolute(file) ? file : path.join(this.directory, file)
  }

  private updateContext() {
    const label = contextLabel()
    this.state.context = label ? { label, include: this.includeContext } : undefined
    this.render()
  }

  private setConnection(connection: ViewState["connection"]) {
    this.state.connection = connection
    this.render()
  }

  private showBanner(error: unknown) {
    this.state.banner =
      error instanceof ApiError && error.status === 401
        ? { kind: "other", message: "The local ShobAI Code server rejected the panel's password. Restart the panel." }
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
      this.state.models = viewModels(this.models, model)
      this.state.model = model ? modelKey(model) : ""
      void this.view?.webview.postMessage({ type: "state", state: this.state } satisfies HostMessage)
    }, 40)
  }

  private html(webview: vscode.Webview) {
    const nonce = randomBytes(16).toString("base64")
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview.js"))
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "media", "chat.css"))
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
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`
  }
}

function normalizeDirectory(directory: string) {
  // The server matches session directories exactly; VS Code reports Windows drive letters in lower case.
  return process.platform === "win32" ? directory.replace(/^[a-z]:/, (drive) => drive.toUpperCase()) : directory
}

function contextLabel() {
  const editor = vscode.window.activeTextEditor
  if (!editor || editor.document.uri.scheme !== "file") return undefined
  const relative = vscode.workspace.asRelativePath(editor.document.uri)
  const selection = editor.selection
  if (selection.isEmpty) return relative
  const start = selection.start.line + 1
  const end = selection.end.line + 1
  return start === end ? `${relative}#${start}` : `${relative}#${start}-${end}`
}

/** The active file, or its selected lines, as a prompt attachment the server reads from disk. */
function contextFiles(): PromptFile[] {
  const editor = vscode.window.activeTextEditor
  if (!editor || editor.document.uri.scheme !== "file") return []
  const selection = editor.selection
  const lines = selection.isEmpty ? "" : `?start=${selection.start.line + 1}&end=${selection.end.line + 1}`
  return [
    {
      uri: pathToFileURL(editor.document.uri.fsPath).href + lines,
      name: vscode.workspace.asRelativePath(editor.document.uri),
    },
  ]
}

function sessionTitle(session: SessionInfo) {
  return session.title || "New chat"
}

function modelKey(model: ModelRef) {
  return `${model.providerID}/${model.id}`
}

function viewModels(models: ModelInfo[], chosen: ModelRef | undefined): ViewModel[] {
  const list = models.map((model) => ({ key: modelKey(model), name: model.name }))
  if (!chosen) return [{ key: "", name: "Default model" }, ...list]
  if (list.some((model) => model.key === modelKey(chosen))) return list
  return [{ key: modelKey(chosen), name: chosen.id }, ...list]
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

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

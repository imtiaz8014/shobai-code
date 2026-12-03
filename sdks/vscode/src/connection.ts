import * as vscode from "vscode"
import { SignedOutError, fetchAccount } from "./account"
import { ApiClient } from "./client"
import { PROVIDER_ID } from "./constants"
import { attachService, startPrivateServer, type PrivateServer } from "./server"
import { classifyError } from "./transcript"
import { SessionActivity } from "./activity"

/** Workspace storage for the chats that finished while you were elsewhere. */
const DONE_KEY = "shobaiCode.unseenChats"
import type { ConnectionState, ViewAccount, ViewSession } from "./view"
import type { AgentInfo, CommandInfo, ModelInfo, ServerEvent, SessionInfo, StructuredError } from "./wire"

export type CliFinder = (onProgress?: (percent: number) => void) => Promise<{
  command: string | undefined
  configured: string
}>

/**
 * The window's link to a local ShobAI Code server, shared by the sidebar and every chat tab: the server, the event
 * stream, the sign-in state, the account, the models and the chat list.
 */
export class Connection implements vscode.Disposable {
  client?: ApiClient
  directory = ""
  state: ConnectionState = { status: "idle" }
  /** No sign-in saved, or ShobAI rejected it: the chat is locked until the user signs in. */
  signin = false
  account?: ViewAccount
  accountError?: string
  sessions: ViewSession[] = []
  /** Archived chats while the sidebar shows them, otherwise undefined. */
  archived?: ViewSession[]
  /** Whether you are looking at a chat right now (set by the extension from the active tab and window focus). */
  watching: (sessionID: string) => boolean = () => false
  /** What each chat is doing, for the sidebar's spinner and dots. */
  readonly activity: SessionActivity
  models: ModelInfo[] = []
  /** The chat's modes: the server's visible primary agents (Build, Plan). */
  agents: AgentInfo[] = []
  /** Slash commands the server offers (/init, /review, …). */
  commands: CommandInfo[] = []

  private server?: PrivateServer
  private events?: AbortController
  private connecting?: Promise<void>
  /** While no sign-in is saved, checks every few seconds for the one `shobai login` saves. */
  private signinWatch?: NodeJS.Timeout
  private timers = new Map<string, NodeJS.Timeout>()
  private readonly changed = new vscode.EventEmitter<void>()
  private readonly event = new vscode.EventEmitter<ServerEvent>()
  /** Fires on any change to the fields above. */
  readonly onDidChange = this.changed.event
  /** Every server event, for the chat tabs to pick out their own session's. */
  readonly onEvent = this.event.event

  constructor(
    private readonly cli: CliFinder,
    private readonly version: string,
    memento?: vscode.Memento,
  ) {
    this.activity = new SessionActivity(
      (sessionID) => this.watching(sessionID),
      memento?.get<string[]>(DONE_KEY) ?? [],
      (done) => void memento?.update(DONE_KEY, done),
    )
  }

  /** You opened or are looking at a chat: its "finished" dot goes. */
  markSeen(sessionID: string | undefined) {
    if (sessionID && this.activity.seen(sessionID)) this.changed.fire()
  }

  async renameSession(sessionID: string, title: string) {
    const name = title.trim()
    if (!this.client || !name) return
    await this.client.updateSession(sessionID, { title: name })
    await this.loadSessions()
  }

  async archiveSession(sessionID: string, archived: boolean) {
    if (!this.client) return
    await this.client.updateSession(sessionID, { archived })
    await Promise.all([this.loadSessions(), this.archived ? this.loadArchived() : undefined])
  }

  /** Shows or hides the archived chats under the chat list. */
  async showArchived(show: boolean) {
    if (!show) {
      this.archived = undefined
      return this.changed.fire()
    }
    this.archived = []
    await this.loadArchived()
  }

  private async loadArchived() {
    const client = this.client
    if (!client || !this.archived) return
    const sessions = await client.listSessions(this.directory, true)
    if (this.client !== client || !this.archived) return
    this.archived = sessions.map(viewSession)
    this.changed.fire()
  }

  connect() {
    this.connecting ??= this.open().finally(() => (this.connecting = undefined))
    return this.connecting
  }

  /** Restarts the server, for example after `shobai login` so it picks up the new sign-in. */
  async restart() {
    this.disconnect()
    this.signin = false
    await this.connect()
  }

  dispose() {
    this.disconnect()
    this.changed.dispose()
    this.event.dispose()
  }

  private async open() {
    const folder = vscode.workspace.workspaceFolders?.[0]
    if (!folder) return this.setState({ status: "error", message: "Open a folder to use ShobAI Code." })
    this.directory = normalizeDirectory(folder.uri.fsPath)
    const { command, configured } = await this.cli((percent) => this.setState({ status: "installing", percent }))
    if (!command) return this.setState({ status: "missing-cli", command: configured })
    this.setState({ status: "starting" })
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
                this.setState({ status: "error", message: "The ShobAI Code server stopped." })
              })
              return server.endpoint
            })
      const client = new ApiClient(endpoint)
      await client.info()
      this.client = client
      // Ask for a sign-in up front, not after the first message fails. Unsure (an older server) counts as signed in.
      if (!(await client.signedIn(PROVIDER_ID).catch(() => true))) this.setSignedOut(true)
      this.setState({ status: "ready" })
      this.listen()
      await Promise.all([this.loadSessions(), this.loadModels(), this.loadAccount(), this.loadTools()])
    } catch (error) {
      this.disconnect()
      this.setState({ status: "error", message: errorMessage(error) })
    }
  }

  private disconnect() {
    this.stopSigninWatch()
    this.events?.abort()
    this.events = undefined
    this.server?.stop()
    this.server = undefined
    this.client = undefined
    this.timers.forEach((timer) => clearTimeout(timer))
    this.timers.clear()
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
      await new Promise((resolve) => setTimeout(resolve, Math.min(500 * 2 ** attempt, 10_000)))
      // Events sent while disconnected are not replayed: tabs refetch on this "reconnected" change.
      this.changed.fire()
      this.debounce("sessions", () => this.loadSessions())
      return loop(Date.now() - connected > 30_000 ? 0 : attempt + 1)
    }
    void loop(0)
  }

  private handle(event: ServerEvent) {
    this.event.fire(event)
    this.trackSignIn(event)
    if (this.activity.apply(event)) this.changed.fire()
    if (this.archived && ["session.archived", "session.unarchived", "session.deleted"].includes(event.type))
      this.debounce("archived", () => this.loadArchived())
    if (["session.created", "session.renamed", "session.deleted", "session.archived", "session.unarchived"].includes(event.type))
      this.debounce("sessions", () => this.loadSessions())
    if (event.type.startsWith("session.execution.") && event.type !== "session.execution.started") {
      this.debounce("sessions", () => this.loadSessions())
      // A finished turn used credits: refresh the usage share.
      this.debounce("account", () => this.loadAccount(), 2000)
    }
    if (event.type === "model.updated" || event.type === "provider.updated") {
      this.debounce("models", () => this.loadModels())
      // `shobai logout` in a terminal removes the sign-in under the panel: lock the chat at once.
      this.debounce("verify", () => this.verifySignIn().then(() => undefined))
    }
  }

  private trackSignIn(event: ServerEvent) {
    if (event.type === "session.step.ended" && this.signin) {
      this.signin = false
      return this.changed.fire()
    }
    if (!["session.step.failed", "session.execution.failed", "session.retry.scheduled"].includes(event.type)) return
    const error = event.data.error as StructuredError | undefined
    if (error && classifyError(error).kind === "signin" && !this.signin) return this.setSignedOut(false)
    // Signed out another way (a terminal, or this device signed out on shobai.app), the turn fails as
    // "Model unavailable" instead of a 401: see if the sign-in is gone, or its token no longer works.
    void this.verifySignIn().then((signedIn) => (signedIn ? this.loadAccount() : undefined))
  }

  /** Rechecks that a sign-in is saved, and locks the chat behind the sign-in banner if not. */
  async verifySignIn() {
    const client = this.client
    if (!client) return false
    if (this.signin) return false
    const signedIn = await client.signedIn(PROVIDER_ID).catch(() => true)
    if (!signedIn && this.client === client && !this.signin) this.setSignedOut(true)
    return signedIn
  }

  /**
   * Locks the chat behind the sign-in banner. `watch` (no sign-in saved) also checks for a new one every few seconds;
   * an expired sign-in is still saved, so then the panel rechecks only after the sign-in terminal closes.
   */
  private setSignedOut(watch: boolean) {
    this.signin = true
    this.account = undefined
    this.changed.fire()
    if (!watch || this.signinWatch) return
    this.signinWatch = setInterval(() => void this.checkSignIn(), 3000)
  }

  private stopSigninWatch() {
    if (this.signinWatch) clearInterval(this.signinWatch)
    this.signinWatch = undefined
  }

  /** After `shobai login`: picks up the new sign-in, if there is one. */
  async checkSignIn() {
    const client = this.client
    if (!client) return this.stopSigninWatch()
    const signedIn = await client.signedIn(PROVIDER_ID).catch(() => false)
    if (!signedIn || this.client !== client) return
    this.stopSigninWatch()
    // A private server reads its sign-in when it starts, so restart it; an attached service only needs a refresh.
    if (this.server) return void this.restart()
    this.signin = false
    this.changed.fire()
    await Promise.all([this.loadModels(), this.loadAccount()])
  }

  /** Signs this computer out of ShobAI, like `shobai logout`. */
  async signOut() {
    const client = this.client
    if (!client) return
    const list = await client.credentials(PROVIDER_ID)
    for (const credential of list) await client.removeCredential(credential.id)
    if (this.client !== client) return
    this.setSignedOut(true)
  }

  async loadSessions() {
    const client = this.client
    if (!client) return
    const sessions = await client.listSessions(this.directory)
    if (this.client !== client) return
    this.sessions = sessions.map(viewSession)
    this.activity.fromList(sessions)
    this.changed.fire()
  }

  /** Modes and slash commands; they only change with the project's config, so once per connection is enough. */
  private async loadTools() {
    const client = this.client
    if (!client) return
    const [agents, commands] = await Promise.all([
      client.agents(this.directory).catch(() => [] as AgentInfo[]),
      client.commands(this.directory).catch(() => [] as CommandInfo[]),
    ])
    if (this.client !== client) return
    this.agents = agents.filter((agent) => agent.mode === "primary" && !agent.hidden)
    this.commands = commands
    this.changed.fire()
  }

  private async loadModels(attempt = 0) {
    const client = this.client
    if (!client) return
    const models = await client.models(this.directory).catch(() => [])
    if (this.client !== client) return
    // A fresh server loads the account's models a few seconds after it first sees the folder: until then it lists
    // none, or only the signed-out placeholder. Look again shortly, so the picker doesn't stay on one model.
    const placeholder = models.filter((model) => model.providerID === PROVIDER_ID).length <= 1
    if (placeholder && attempt < 4 && !this.signin)
      this.debounce("models-retry", () => this.loadModels(attempt + 1), 3000 * (attempt + 1))
    const enabled = models.filter((model) => model.enabled)
    // Until the CLI drops upstream's providers, the server also lists their models; show ShobAI's when it has them.
    const shobai = enabled.filter((model) => model.providerID === PROVIDER_ID)
    this.models = shobai.length > 0 ? shobai : enabled
    this.changed.fire()
  }

  async loadAccount() {
    const client = this.client
    if (!client || this.signin) return
    try {
      const credential = await client.credential(PROVIDER_ID)
      const account = await fetchAccount({ credential, version: this.version })
      if (this.client !== client) return
      this.account = account
      this.accountError = undefined
    } catch (error) {
      if (this.client !== client) return
      if (error instanceof SignedOutError) return this.setSignedOut(false)
      this.accountError = "Couldn't load your ShobAI account. Check your connection."
    }
    this.changed.fire()
  }

  private setState(state: ConnectionState) {
    this.state = state
    this.changed.fire()
  }

  private debounce(key: string, run: () => Promise<void>, wait = 150) {
    clearTimeout(this.timers.get(key))
    this.timers.set(
      key,
      setTimeout(() => void run().catch(() => undefined), wait),
    )
  }
}

export function viewSession(session: SessionInfo): ViewSession {
  return { id: session.id, title: session.title || "New chat", updated: session.time.updated }
}

function normalizeDirectory(directory: string) {
  // The server matches session directories exactly; VS Code reports Windows drive letters in lower case.
  return process.platform === "win32" ? directory.replace(/^[a-z]:/, (drive) => drive.toUpperCase()) : directory
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

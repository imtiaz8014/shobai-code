import * as vscode from "vscode"
import { webviewHtml } from "./chat"
import { errorMessage, type Connection } from "./connection"
import type { SidebarHostMessage, SidebarMessage, SidebarState } from "./view"

export type SidebarActions = {
  newChat(): void
  openChat(sessionID: string): void
  signIn(): void
  signOut(): void
  install(): void
  openTerminal(): void
  /** Chats open in a tab, and the one in the active tab. */
  openChats(): { open: string[]; active?: string }
}

/** The activity-bar view: account, usage, a New chat button and the chat history. Chats open in editor tabs. */
export class Sidebar implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView
  private flush?: NodeJS.Timeout
  private readonly disposables: vscode.Disposable[] = []

  constructor(
    private readonly connection: Connection,
    private readonly extensionUri: vscode.Uri,
    private readonly actions: SidebarActions,
  ) {
    this.disposables.push(connection.onDidChange(() => this.render()))
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view
    view.webview.options = { enableScripts: true, localResourceRoots: [this.extensionUri] }
    view.webview.html = webviewHtml(view.webview, this.extensionUri, "sidebar.js", "sidebar")
    view.webview.onDidReceiveMessage((message: SidebarMessage) => void this.receive(message), undefined, this.disposables)
    view.onDidDispose(() => (this.view = undefined), undefined, this.disposables)
    // Refresh usage when the view comes back into sight.
    view.onDidChangeVisibility(() => view.visible && void this.connection.loadAccount(), undefined, this.disposables)
    void this.connection.connect()
  }

  dispose() {
    clearTimeout(this.flush)
    this.disposables.forEach((disposable) => disposable.dispose())
  }

  private async receive(message: SidebarMessage) {
    switch (message.type) {
      case "ready":
        return this.render()
      case "newChat":
        return this.actions.newChat()
      case "openSession":
        return this.actions.openChat(message.sessionID)
      case "renameSession":
        return this.connection.renameSession(message.sessionID, message.title).catch((error) => this.fail("Couldn't rename the chat", error))
      case "archiveSession":
        return this.connection
          .archiveSession(message.sessionID, message.archived)
          .catch((error) => this.fail(message.archived ? "Couldn't archive the chat" : "Couldn't restore the chat", error))
      case "showArchived":
        return this.connection.showArchived(message.show).catch((error) => this.fail("Couldn't load the archived chats", error))
      case "signin":
        return this.actions.signIn()
      case "signout":
        return this.actions.signOut()
      case "refreshAccount":
        return this.connection.loadAccount()
      case "openLink":
        if (/^https?:\/\//.test(message.url)) await vscode.env.openExternal(vscode.Uri.parse(message.url))
        return
      case "openTerminal":
        return this.actions.openTerminal()
      case "install":
        return this.actions.install()
      case "restart":
        return this.connection.restart()
    }
  }

  private fail(what: string, error: unknown) {
    void vscode.window.showErrorMessage(`${what}: ${errorMessage(error)}`)
  }

  render() {
    if (this.flush) return
    this.flush = setTimeout(() => {
      this.flush = undefined
      const connection = this.connection
      const state: SidebarState = {
        connection: connection.state,
        signin: connection.signin,
        account: connection.account,
        accountError: connection.accountError,
        sessions: connection.sessions.map((session) => ({ ...session, activity: connection.activity.of(session.id) })),
        archived: connection.archived,
        ...this.actions.openChats(),
      }
      void this.view?.webview.postMessage({ type: "state", state } satisfies SidebarHostMessage)
    }, 40)
  }
}

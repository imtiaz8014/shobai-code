import * as vscode from "vscode"
import path from "node:path"
import { ChatTab, DiffStore, EditorTracker, createChatPanel, type ChatActions } from "./chat"
import { Connection } from "./connection"
import { Sidebar } from "./sidebar"
import { resolveCli, terminalCommand } from "./cli"
import {
  CALLER_ENV,
  CHAT_VIEW_TYPE,
  CLI_COMMAND,
  CLI_VERSION,
  INSTALL_URL,
  LOGIN_TERMINAL_NAME,
  TERMINAL_NAME,
  VIEW_ID,
} from "./constants"
import { installManagedCli, managedCli, managedDir } from "./managed"
import { startsShobai } from "./terminal-keys"

export function activate(context: vscode.ExtensionContext) {
  const storage = context.globalStorageUri.fsPath
  let installing: Promise<string | undefined> | undefined

  // Integrated terminals find the extension's own copy of `shobai` too, once it is set up.
  const exposeManaged = () => {
    const dir = managedDir(storage, CLI_VERSION)
    context.environmentVariableCollection.description = "Adds the ShobAI Code CLI to PATH"
    context.environmentVariableCollection.prepend("PATH", dir + path.delimiter)
  }
  if (managedCli(storage, CLI_VERSION)) exposeManaged()

  /**
   * The CLI to run: the `shobaiCode.path` setting or `shobai` on PATH when installed, otherwise the extension's own
   * copy, downloaded once from npm. Undefined when a custom path is set but missing, or the download failed.
   */
  async function findCli(onProgress?: (percent: number) => void) {
    const configured = vscode.workspace.getConfiguration("shobaiCode").get<string>("path") || CLI_COMMAND
    const found = resolveCli(configured)
    if (found) return { command: found, configured }
    if (configured !== CLI_COMMAND) return { command: undefined, configured }
    const managed = managedCli(storage, CLI_VERSION)
    if (managed) return { command: managed, configured: managed }
    installing ??= Promise.resolve(downloadCli(onProgress)).finally(() => (installing = undefined))
    const downloaded = await installing
    return { command: downloaded, configured: downloaded ?? configured }
  }

  function downloadCli(onProgress?: (percent: number) => void) {
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Setting up ShobAI Code (one-time download)",
        cancellable: true,
      },
      async (progress, token) => {
        const abort = new AbortController()
        token.onCancellationRequested(() => abort.abort())
        let shown = 0
        try {
          const file = await installManagedCli({
            storage,
            version: CLI_VERSION,
            signal: abort.signal,
            progress: (done, total) => {
              if (!total) return
              const percent = Math.floor((done / total) * 100)
              if (percent <= shown) return
              progress.report({ increment: percent - shown, message: `${percent}%` })
              shown = percent
              onProgress?.(percent)
            },
          })
          exposeManaged()
          return file
        } catch (error) {
          if (!abort.signal.aborted) showDownloadFailed(error)
          return undefined
        }
      },
    )
  }

  function showDownloadFailed(error: unknown) {
    const reason = error instanceof Error ? error.message : String(error)
    void vscode.window
      .showErrorMessage(`Couldn't set up ShobAI Code: ${reason}`, "Retry", "Install steps")
      .then((choice) => {
        if (choice === "Retry") void connection.restart()
        if (choice === "Install steps") void vscode.env.openExternal(vscode.Uri.parse(INSTALL_URL))
      })
  }

  const connection = new Connection(findCli, String(context.extension.packageJSON.version ?? "0"), context.workspaceState)
  const editors = new EditorTracker()
  const diffs = new DiffStore()
  const tabs = new Set<ChatTab>()
  let activeTab: ChatTab | undefined

  /** Runs `shobai login`; the connection notices the new sign-in, or rechecks when the terminal closes. */
  async function signIn() {
    const terminal = await runInTerminal(LOGIN_TERMINAL_NAME, ["login"])
    if (!terminal) return
    const watcher = vscode.window.onDidCloseTerminal((closed) => {
      if (closed !== terminal) return
      watcher.dispose()
      void connection.checkSignIn()
    })
    context.subscriptions.push(watcher)
  }

  async function signOut() {
    const choice = await vscode.window.showWarningMessage(
      "Sign out of ShobAI on this computer?",
      { modal: true },
      "Sign out",
    )
    if (choice !== "Sign out") return
    await connection.signOut().catch((error) => vscode.window.showErrorMessage(`Couldn't sign out: ${error}`))
  }

  function addTab(panel: vscode.WebviewPanel, sessionID?: string) {
    const tab = new ChatTab(panel, connection, editors, diffs, context.extensionUri, chatActions, sessionID)
    tabs.add(tab)
    activeTab = tab
    connection.markSeen(sessionID)
    panel.onDidChangeViewState(() => {
      if (panel.active) {
        activeTab = tab
        connection.markSeen(tab.sessionID)
      } else if (activeTab === tab) {
        activeTab = undefined
      }
      sidebar.render()
    })
    tab.onDidClose(() => {
      tabs.delete(tab)
      if (activeTab === tab) activeTab = undefined
      sidebar.render()
    })
    sidebar.render()
    return tab
  }

  /** Opens a chat in an editor tab, or focuses the tab it is already open in. */
  function openChat(sessionID?: string) {
    const existing = sessionID
      ? [...tabs].find((tab) => tab.sessionID === sessionID)
      : [...tabs].find((tab) => !tab.sessionID)
    if (existing) return existing.focus()
    addTab(createChatPanel(), sessionID).focus()
  }

  // A chat you are looking at needs no "finished" dot; coming back to the window clears the active chat's.
  connection.watching = (sessionID) => vscode.window.state.focused && activeTab?.sessionID === sessionID
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => state.focused && connection.markSeen(activeTab?.sessionID)),
  )

  // Shift+Enter and Ctrl+Enter reach a terminal as a plain Enter, so the app can't tell them from "send". While the
  // focused terminal runs the app (our own ShobAI Code terminals, or a shell where `shobai` was started), the
  // keybindings in package.json send the keys' own codes instead; other terminals are untouched.
  const runningApp = new Set<vscode.Terminal>()
  const updateTerminalContext = () => {
    const terminal = vscode.window.activeTerminal
    const active = !!terminal && (terminal.name === TERMINAL_NAME || runningApp.has(terminal))
    void vscode.commands.executeCommand("setContext", "shobaiCode.terminalActive", active)
  }
  context.subscriptions.push(
    vscode.window.onDidStartTerminalShellExecution((event) => {
      if (!startsShobai(event.execution.commandLine.value)) return
      runningApp.add(event.terminal)
      updateTerminalContext()
    }),
    vscode.window.onDidEndTerminalShellExecution((event) => {
      if (!startsShobai(event.execution.commandLine.value)) return
      runningApp.delete(event.terminal)
      updateTerminalContext()
    }),
    vscode.window.onDidCloseTerminal((terminal) => {
      runningApp.delete(terminal)
      updateTerminalContext()
    }),
    vscode.window.onDidChangeActiveTerminal(updateTerminalContext),
  )
  updateTerminalContext()

  const chatActions: ChatActions = {
    signIn: () => void signIn(),
    install: showInstall,
    newChat: () => openChat(),
    changed: () => sidebar.render(),
  }

  const sidebar = new Sidebar(connection, context.extensionUri, {
    newChat: () => openChat(),
    openChat: (sessionID) => openChat(sessionID),
    signIn: () => void signIn(),
    signOut: () => void signOut(),
    install: showInstall,
    openTerminal: () => void vscode.commands.executeCommand("shobaiCode.openTerminal"),
    openChats: () => ({
      open: [...tabs].flatMap((tab) => (tab.sessionID ? [tab.sessionID] : [])),
      active: activeTab?.sessionID,
    }),
  })

  context.subscriptions.push(
    connection,
    editors,
    diffs,
    sidebar,
    { dispose: () => tabs.forEach((tab) => tab.dispose()) },
    vscode.window.registerWebviewViewProvider(VIEW_ID, sidebar, { webviewOptions: { retainContextWhenHidden: true } }),
    // Chat tabs come back after a window reload.
    vscode.window.registerWebviewPanelSerializer(CHAT_VIEW_TYPE, {
      deserializeWebviewPanel: async (panel, state: { sessionID?: string } | undefined) => {
        addTab(panel, typeof state?.sessionID === "string" ? state.sessionID : undefined)
      },
    }),
    vscode.commands.registerCommand("shobaiCode.newChat", () => openChat()),
    vscode.commands.registerCommand("shobaiCode.openTerminal", async () => {
      // A ShobAI Code terminal already exists => focus it
      const existing = vscode.window.terminals.find((terminal) => terminal.name === TERMINAL_NAME)
      if (existing) return existing.show()
      await openTerminal()
    }),
    vscode.commands.registerCommand("shobaiCode.openNewTerminal", () => openTerminal()),
    vscode.commands.registerCommand("shobaiCode.addFilepathToTerminal", () => {
      const fileRef = activeFileReference()
      const terminal = vscode.window.activeTerminal
      if (!fileRef || terminal?.name !== TERMINAL_NAME) return
      terminal.sendText(fileRef, false)
      terminal.show()
    }),
    vscode.commands.registerCommand("shobaiCode.openChat", () => {
      const last = activeTab ?? [...tabs].at(-1)
      if (last) return last.focus()
      openChat()
    }),
    vscode.commands.registerCommand("shobaiCode.restartServer", () => connection.restart()),
    vscode.commands.registerCommand("shobaiCode.login", () => signIn()),
    vscode.commands.registerCommand("shobaiCode.logout", () => signOut()),
  )

  async function openTerminal() {
    const terminal = await createTerminal(TERMINAL_NAME, [], {
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: false,
    })
    terminal?.show()
  }

  async function runInTerminal(name: string, args: string[]) {
    const terminal = await createTerminal(name, args)
    terminal?.show()
    return terminal
  }

  async function createTerminal(name: string, args: string[], location?: vscode.TerminalEditorLocationOptions) {
    const { command, configured } = await findCli()
    if (!command) {
      showInstall()
      return undefined
    }
    const terminal = vscode.window.createTerminal({
      name,
      iconPath: {
        light: vscode.Uri.joinPath(context.extensionUri, "images", "button-dark.svg"),
        dark: vscode.Uri.joinPath(context.extensionUri, "images", "button-light.svg"),
      },
      location,
      env: { [CALLER_ENV]: "vscode" },
    })
    // Run the command the user configured (not the resolved path), so the terminal's own PATH lookup applies.
    terminal.sendText(terminalCommand(configured, args))
    return terminal
  }
}

function showInstall() {
  void vscode.window
    .showErrorMessage(
      "ShobAI Code CLI not found. Check `shobaiCode.path` in settings (leave it as `shobai` to let the extension set it up), or install it with `npm i -g @shobai/code`.",
      "Install steps",
      "Open settings",
    )
    .then((choice) => {
      if (choice === "Install steps") void vscode.env.openExternal(vscode.Uri.parse(INSTALL_URL))
      if (choice === "Open settings")
        void vscode.commands.executeCommand("workbench.action.openSettings", "shobaiCode.path")
    })
}

function activeFileReference() {
  const editor = vscode.window.activeTextEditor
  if (!editor || !vscode.workspace.getWorkspaceFolder(editor.document.uri)) return undefined
  const reference = `@${vscode.workspace.asRelativePath(editor.document.uri)}`
  const selection = editor.selection
  if (selection.isEmpty) return reference
  // Convert to 1-based line numbers
  const start = selection.start.line + 1
  const end = selection.end.line + 1
  return start === end ? `${reference}#${start}` : `${reference}#${start}-${end}`
}

export function deactivate() {}

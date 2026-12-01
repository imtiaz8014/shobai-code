import * as vscode from "vscode"
import { ChatPanel } from "./chat"
import { resolveCli, terminalCommand } from "./cli"
import { CALLER_ENV, CLI_COMMAND, INSTALL_URL, LOGIN_TERMINAL_NAME, TERMINAL_NAME, VIEW_ID } from "./constants"

export function activate(context: vscode.ExtensionContext) {
  const panel = new ChatPanel(context, {
    signIn: () => runInTerminal(LOGIN_TERMINAL_NAME, ["login"]),
    install: showInstall,
  })

  context.subscriptions.push(
    panel,
    vscode.window.registerWebviewViewProvider(VIEW_ID, panel, { webviewOptions: { retainContextWhenHidden: true } }),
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
    vscode.commands.registerCommand("shobaiCode.openChat", async () => {
      await vscode.commands.executeCommand(`${VIEW_ID}.focus`)
      panel.focus()
    }),
    vscode.commands.registerCommand("shobaiCode.restartServer", () => panel.restart()),
    vscode.commands.registerCommand("shobaiCode.login", () => runInTerminal(LOGIN_TERMINAL_NAME, ["login"])),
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
    const configured = vscode.workspace.getConfiguration("shobaiCode").get<string>("path") || CLI_COMMAND
    const command = resolveCli(configured)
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
      "ShobAI Code CLI not found. Install it with `npm i -g @shobai/code`, then sign in with `shobai login`. If it's installed elsewhere, set `shobaiCode.path`.",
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

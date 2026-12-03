// Messages between the extension host and the chat webview. The webview never talks to the server itself.
// View models carry no cost or token numbers (no per-action cost display, by founder decision).

export type ErrorKind = "signin" | "credits" | "plan" | "rate" | "disabled" | "other"

export type ViewError = { kind: ErrorKind; message: string; link?: string; retryAt?: number }

export type ViewFileDiff = {
  file: string
  additions: number
  deletions: number
  status: "added" | "deleted" | "modified"
  /** Unified patch from the server. */
  patch?: string
  /** When only the replaced text is known (an `edit` call without a patch). */
  snippet?: { before: string; after: string }
}

export type ViewToolStatus = "pending" | "running" | "completed" | "error"

export type ViewPart =
  | { type: "text"; key: string; text: string }
  | { type: "reasoning"; key: string; text: string }
  | {
      type: "tool"
      key: string
      name: string
      title: string
      status: ViewToolStatus
      output?: string
      error?: string
      diffs: ViewFileDiff[]
    }

export type ViewMessage =
  | { kind: "user"; id: string; rev: number; text: string; files: string[] }
  | {
      kind: "assistant"
      id: string
      rev: number
      parts: ViewPart[]
      streaming: boolean
      error?: ViewError
      retry?: ViewError & { attempt: number }
    }
  | { kind: "notice"; id: string; rev: number; text: string; error?: ViewError }

export type ViewPermission = {
  id: string
  action: string
  resources: string[]
  message?: string
  canAlways: boolean
  diffs: ViewFileDiff[]
}

/** `activity`: a spinner while it works, a dot when it waits for you or finished while you were elsewhere. */
export type ViewSession = { id: string; title: string; updated: number; activity?: "waiting" | "busy" | "done" }

/** `efforts`: the model's effort levels (its variants, such as low, medium, high); empty when it has none. */
export type ViewModel = { key: string; name: string; efforts: string[]; group?: string }

/**
 * How permission requests are handled. `ask`: every request waits for the user. `edits`: file edits are approved
 * automatically, everything else asks. `bypass`: every request is approved automatically. Rules that deny an action
 * (Plan mode's no-edits rule, for example) never ask, so they hold in every mode.
 */
export type AccessMode = "ask" | "edits" | "bypass"

/** A mode (the server's primary agents): Build makes changes, Plan only reads and plans. */
export type ViewAgent = { id: string; name: string; description?: string }

/** A slash command. `builtin` ones (/new, /compact, /model, …) are handled by the extension itself. */
export type ViewCommand = { name: string; description: string; builtin?: boolean }

export type ConnectionState =
  | { status: "idle" }
  | { status: "starting" }
  | { status: "installing"; percent: number }
  | { status: "ready" }
  | { status: "missing-cli"; command: string }
  | { status: "error"; message: string }

/** Usage as shares of the plan's allowance, never credit numbers (same as the web Usage page). */
export type ViewUsage = { usedPct: number; period: "day" | "month"; endsAt?: string; renews?: boolean }

export type ViewAccount = { name?: string; plan: string; allowed: boolean; usage?: ViewUsage }

/** The sidebar: account, usage and chat history. Chats themselves open in editor tabs. */
export type SidebarState = {
  connection: ConnectionState
  signin: boolean
  account?: ViewAccount
  /** Set when the account couldn't be loaded (offline, ShobAI unreachable). */
  accountError?: string
  sessions: ViewSession[]
  /** Archived chats, when the list is shown. */
  archived?: ViewSession[]
  /** Chats open in a tab, and the one in the active tab. */
  open: string[]
  active?: string
}

export type SidebarHostMessage = { type: "state"; state: SidebarState }

export type SidebarMessage =
  | { type: "ready" }
  | { type: "newChat" }
  | { type: "openSession"; sessionID: string }
  | { type: "renameSession"; sessionID: string; title: string }
  | { type: "archiveSession"; sessionID: string; archived: boolean }
  | { type: "showArchived"; show: boolean }
  | { type: "signin" }
  | { type: "signout" }
  | { type: "refreshAccount" }
  | { type: "openLink"; url: string }
  | { type: "openTerminal" }
  | { type: "install" }
  | { type: "restart" }

/** One chat, shown in an editor tab. */
export type ViewState = {
  connection: ConnectionState
  sessionID?: string
  messages: ViewMessage[]
  busy: boolean
  permissions: ViewPermission[]
  models: ViewModel[]
  model?: string
  /** Set when the provider reported the user is not signed in. */
  signin: boolean
  banner?: ViewError
  notice?: string
  context?: { label: string; include: boolean }
  agents: ViewAgent[]
  agent?: string
  commands: ViewCommand[]
  /** How full the model's context is, 0–100. A share, not a token count. */
  contextPct?: number
  /** The chosen effort level (a variant of the model); unset is the model's default. */
  effort?: string
  access: AccessMode
}

export type HostMessage =
  | { type: "state"; state: ViewState }
  | { type: "focus" }
  /** Answer to `findFiles`: workspace-relative paths. */
  | { type: "files"; id: number; items: string[] }
  /** Files or folders picked with the + menu: paths to add like @ mentions. */
  | { type: "addFiles"; items: string[] }

export type WebviewMessage =
  | { type: "ready" }
  /** `files`: workspace-relative paths the user added with @. */
  | { type: "send"; text: string; files?: string[] }
  | { type: "command"; name: string; text: string; files?: string[] }
  | { type: "selectAgent"; id: string }
  | { type: "findFiles"; id: number; query: string }
  | { type: "copy"; text: string }
  | { type: "stop" }
  | { type: "newChat" }
  | { type: "selectModel"; key: string }
  /** An effort level of the current model; unset goes back to the model's default. */
  | { type: "selectEffort"; id?: string }
  | { type: "setAccess"; mode: AccessMode }
  /** Opens VS Code's file picker (`folders`: pick folders instead of files). */
  | { type: "pickFiles"; folders: boolean }
  | { type: "permission"; id: string; reply: "once" | "always" | "reject" }
  | { type: "openDiff"; messageID: string; diff: ViewFileDiff; pending?: boolean }
  | { type: "openFile"; file: string }
  | { type: "openLink"; url: string }
  | { type: "toggleContext" }
  | { type: "signin" }
  | { type: "install" }
  | { type: "restart" }
  | { type: "dismissBanner" }

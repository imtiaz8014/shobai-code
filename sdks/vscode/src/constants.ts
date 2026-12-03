// Names shared with the ShobAI Code CLI. The CLI is a fork of OpenCode, so the server still uses the upstream
// names below; if the CLI rebrand renames any of them, change them here only.

/** Default CLI command; overridable with the `shobaiCode.path` setting. */
export const CLI_COMMAND = "shobai"

/** CLI version the extension downloads when `shobai` isn't installed (npm `@shobai/code-<platform>`). */
export const CLI_VERSION = "0.1.0"

/** Env var the server adopts as its Basic-auth password (`packages/cli/src/env.ts`). */
export const SERVER_PASSWORD_ENV = "OPENCODE_PASSWORD"

/** Basic-auth username the server checks (`packages/server/src/auth.ts`). */
export const SERVER_USERNAME = "opencode"

/** Env var the CLI reads to know which client launched it. */
export const CALLER_ENV = "OPENCODE_CALLER"

/** Provider ID of ShobAI's models; the picker lists only these when the server has any. */
export const PROVIDER_ID = "shobai"

/** Install and help page shown when the CLI is missing. */
export const INSTALL_URL = "https://shobai.app/code"

export const TERMINAL_NAME = "ShobAI Code"
export const LOGIN_TERMINAL_NAME = "ShobAI sign-in"
export const VIEW_ID = "shobaiCode.chat"
/** Chat tabs in the editor area (restored after a window reload). */
export const CHAT_VIEW_TYPE = "shobaiCode.chatTab"
export const DIFF_SCHEME = "shobai-code-diff"

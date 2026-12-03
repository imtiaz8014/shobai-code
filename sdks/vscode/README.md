# ShobAI Code for VS Code

ShobAI's coding agent inside VS Code, Cursor and Windsurf. ShobAI Code is for ShobAI Plus and above, and it uses your ShobAI credits.

## Getting started

1. Install the extension and open a folder.
2. Open the ShobAI Code panel. The first time, the extension downloads the ShobAI Code CLI for your computer (about 100 MB, once). You don't need npm.
3. Click **Sign in to ShobAI** and approve the sign-in in your browser.

The `shobai` command then also works in VS Code's terminal. To use it in other terminals too, install it with `npm i -g @shobai/code` (the extension uses that copy when it's there). More at [shobai.app/code](https://shobai.app/code).

## Features

### Sidebar

Open the ShobAI Code icon in the activity bar.

- **Account and usage:** your plan and how much of today's or this month's usage is used, with a link to the full Usage page. Sign in or out here.
- **New chat:** opens a chat in an editor tab. Open several side by side.
- **Chat history:** the chats in this folder, newest first. Click one to reopen it in a tab, or to jump to its tab if it's already open.
- **Status:** a spinner shows a chat that is working, an amber dot one waiting for your approval, and a blue dot (with the name in bold) one that finished while you were in another tab, until you open it. A background chat tab shows the dot in its title too.
- **Rename and archive:** hover over a chat for the rename and archive buttons, or double-click a chat (or press `F2`) to rename it. **Show archived chats** lists archived chats with a restore button; sending a message in an archived chat also brings it back.

### Chat tabs

Each chat opens in its own editor tab, and open tabs come back after VS Code restarts.

- **Context:** the file you last worked in, or its selected lines, goes along with your message. Click the `@ file` chip to leave it out.
- **Live replies:** the reply streams in as markdown. Tool calls show collapsed, with their status.
- **File changes:** each change lists the file with its added and removed lines. **Open diff** shows it in VS Code's diff view.
- **Approvals:** when the agent asks to edit a file or run a command, choose **Allow once**, **Always allow** or **Deny**.
- **Modes:** **Build** reads, edits files and runs commands; **Plan** only reads and plans. Switch with the mode button under the message box, or `Shift+Tab`.
- **Model:** pick any model your plan includes from the model button under the message box.
- **Effort:** for models that think (DeepSeek V4 Flash, Kimi K2.6, GPT-6.1 Terra, Claude Opus 5.5), choose Low, Medium or High next to the model. Higher effort thinks longer and uses more credits.
- **Permissions:** the shield button under the message box. **Ask before changes** (the default) asks before every edit and command; **Auto-accept edits** makes edits at once and still asks before commands; **Bypass permissions** runs edits and commands without asking, after you confirm. Plan mode still makes no changes, and reading secret files such as `.env` always asks, in every mode. A chat reopened after a restart goes back to asking.
- **Add (+):** add files or a folder with VS Code's file picker, search the project, include or leave out the current file, or compact the chat.
- **Slash commands:** type `/` for `/new`, `/model`, `/compact` (summarise the chat to free up context), `/build`, `/plan`, `/init` (write AGENTS.md notes about the project) and `/review` (review your changes).
- **Files:** type `@` to search the project and add files to your message.
- **Context:** a small ring shows how full the model's context is. Click it (or use `/compact`) to free it up.
- **Copy:** copy a whole reply, or one code block.
- **Stop:** stop a running reply with the stop button.
- **Sign-in and account messages:** if you're signed out, **Sign in to ShobAI** runs `shobai login` in a terminal. Messages about credits, your plan or rate limits show as they come from ShobAI, with a link where one helps.

The sidebar and chat tabs share one private local server (`shobai serve`) for the window. It stops when VS Code closes. To share live chats with `shobai` in the terminal, set `shobaiCode.server` to `service`, which uses the CLI's background server.

### Terminal

- **Switch model:** click the model name under the prompt, type `/models`, or press `Ctrl+X` then `M`.
- **Effort:** click the effort level, type `/effort`, or press `Ctrl+T` to cycle it (models that think).
- **Permissions:** `/permissions` or `Ctrl+X` then `P` switches between asking and auto accepting; `auto` shows under the prompt while it's on.
- **Quick launch:** `Ctrl+Esc` (`Cmd+Esc` on Mac) opens `shobai` in a split terminal, or focuses the one already open.
- **New tab:** `Ctrl+Shift+Esc` (`Cmd+Shift+Esc` on Mac), or the ShobAI Code button in the editor title bar, opens another `shobai` terminal.
- **File references:** `Ctrl+Alt+K` (`Cmd+Alt+K` on Mac) inserts a reference to the current file or selection into the `shobai` terminal, for example `@src/app.ts#37-42`.

## Settings

| Setting             | Default   | What it does                                                                           |
| ------------------- | --------- | -------------------------------------------------------------------------------------- |
| `shobaiCode.path`   | `shobai`  | The CLI: `shobai` uses one on `PATH` or sets one up for you; or give a full path.      |
| `shobaiCode.server` | `private` | `private` starts a server for this window. `service` uses the CLI's background server. |

## Development

1. `cd sdks/vscode`, then `bun install`.
2. Open `sdks/vscode` in VS Code (not the repository root) and press `F5` to start an Extension Development Host.
3. Checks: `bun run check-types`, `bun run lint`, `bun run test:unit`, and `node esbuild.js --production` to build.
4. Package with `bun run vsix`. This writes `shobai-code-<version>.vsix` and doesn't publish it.

Manual test steps for the chat panel are in [TESTING.md](TESTING.md).

## Licence

MIT. Based on OpenCode (MIT), Copyright (c) 2025 opencode. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

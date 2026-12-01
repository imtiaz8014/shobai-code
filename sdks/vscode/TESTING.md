# Testing the ShobAI Code extension

## Automated checks

Run these from `sdks/vscode`:

```sh
bun install
bun run check-types      # extension host and webview
bun run lint
bun run test:unit        # server client, SSE parser, transcript mapping, patch reversal, CLI lookup
node esbuild.js --production
```

The unit tests replay `/api/event` streams recorded from the real v2.4.3 server (`test/fixtures/*.sse`). They also
check that every request the client makes exists in `packages/protocol/openapi.json`.

### Live server test

This starts the real server from this repository the same way the panel starts `shobai serve --stdio --port 0`. It
then runs a session against a stub provider: a prompt with a file attachment, the sign-in, credits and plan errors, and
`write` and `edit` tool calls whose permission requests are answered through the API. It checks the transcript the
panel would show, live and after a reload, including each tool call's file diff and the session's model. On Windows
it launches the server through a `.cmd` wrapper, as npm's `shobai.cmd` would be, and checks that no server process
survives a stop. It needs the root install (`bun install` at the repository root).

```sh
SHOBAI_CODE_LIVE=1 bun test test/live.test.ts          # bash
$env:SHOBAI_CODE_LIVE=1; bun test test/live.test.ts     # PowerShell
```

Set `SHOBAI_CODE_LIVE_FLAGS=release` as well to turn off the work-in-progress Code Mode flag, which development
builds turn on and releases leave off.

## Manual test of the panel

### Setup without a ShobAI account

Until the `shobai` CLI ships, point the extension at the CLI from this repository and a stub provider.

1. **Start the stub provider** in a terminal and keep it running. It prints an `OPENCODE_CONFIG_CONTENT=...` line.

   ```sh
   bun test/stub-provider.ts 4999
   ```

2. **Create a wrapper** named `shobai-dev.cmd` (Windows) that runs the CLI from source:

   ```bat
   @echo off
   bun run --cwd C:\path\to\repo\packages\cli src\index.ts %*
   ```

3. **Set the config** from step 1 as the user environment variable `OPENCODE_CONFIG_CONTENT`, then restart VS Code so
   it inherits the variable.
4. **Open the extension in a debug host:** open `sdks/vscode` in VS Code, press `F5`, and open any folder in the
   Extension Development Host.
5. **Point the extension at the wrapper:** set `shobaiCode.path` to the full path of `shobai-dev.cmd`.

With the real CLI, skip all five steps. Install it, run `shobai login`, and leave `shobaiCode.path` at `shobai`.

The stub answers by trigger word: `e401`, `e402`, `e403` and `e429` return those errors; `doedit` writes `hello.txt`;
`dochange` edits it to "hello world". Anything else gets a short markdown reply.

### Checklist

| #   | Do this                                                                                         | Expect                                                                                                                                             |
| --- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Click the ShobAI Code icon in the activity bar.                                                 | "Starting ShobAI Code…", then the empty state. No `shobai` process starts before the panel opens.                                                  |
| 2   | Set `shobaiCode.path` to `does-not-exist`, then run **ShobAI Code: Restart Chat Server**.       | The panel says the CLI isn't installed, with **Install steps** (opens https://shobai.app/code) and **Retry**. Put the path back.                   |
| 3   | Open a file, select lines 3–5.                                                                  | The chip above the input reads `@ file#3-5`. Click it: it reads "(off)" and is struck through. Click again to turn it back on.                     |
| 4   | Type `hello` and press Enter.                                                                   | Your message appears with the file chip. The reply streams in as markdown, with a code block. **Stop** shows while it runs, then **Send** returns. |
| 5   | Shift+Enter in the input.                                                                       | It adds a new line and doesn't send.                                                                                                               |
| 6   | Send `doedit`.                                                                                  | An "Allow edit?" card shows `hello.txt +1 -0` and **Open diff**. **Open diff** compares the file with the proposed change.                         |
| 7   | Click **Allow once**.                                                                           | The card goes away. A collapsed `write hello.txt` tool call shows ✓ with `hello.txt +1 -0`. `hello.txt` exists.                                    |
| 8   | Send `doedit` again and click **Deny**.                                                         | The tool call shows ✕ with the error, and the file is unchanged.                                                                                   |
| 9   | Send `dochange`, click **Allow once**, then **Open diff** under the `edit hello.txt` tool call. | VS Code's diff view opens: `hello` on the left, the file with `hello world` on the right.                                                          |
| 10  | Send `e401`.                                                                                    | The top banner says "You're signed out of ShobAI." with **Sign in to ShobAI**. The reply shows the same with a button.                             |
| 11  | Click **Sign in to ShobAI**.                                                                    | A "ShobAI sign-in" terminal runs `shobai login`. When it closes, the panel restarts its server and the banner clears.                              |
| 12  | Send `e402`.                                                                                    | "You're out of credits: …/usage" with **Add credits**, which opens the link.                                                                       |
| 13  | Send `e403`.                                                                                    | "ShobAI Code needs Plus or above: …/pricing" with **See plans**.                                                                                   |
| 14  | Send `e429`.                                                                                    | "Too many requests… retrying at <time> (attempt N)". **Stop** ends it.                                                                             |
| 15  | Send a long prompt, then click **Stop** while it streams.                                       | The reply stops and **Send** returns.                                                                                                              |
| 16  | Click **+ New**, then pick the earlier chat from the list.                                      | A new empty chat opens. Picking the earlier chat reloads its messages, tool calls and errors.                                                      |
| 17  | Switch the model in the picker.                                                                 | With the real CLI, ShobAI's models are listed, and the next reply uses the new model. (The stub config only lists the stub model.)                 |
| 18  | Switch VS Code between a dark, a light and a high-contrast theme.                               | The panel follows the theme.                                                                                                                       |
| 19  | Run **Developer: Open Webview Developer Tools**.                                                | No CSP violations or errors in the console.                                                                                                        |
| 20  | Check every reply, error and tool call.                                                         | No cost or token numbers appear anywhere.                                                                                                          |
| 21  | Run `Ctrl+Esc`, `Ctrl+Shift+Esc` and `Ctrl+Alt+K` in an editor.                                 | Version 1 behaviour: a `shobai` terminal opens or focuses, a new tab opens, and `@file#lines` is inserted in the `ShobAI Code` terminal.           |
| 22  | Set `shobaiCode.server` to `service` and restart the chat server.                               | The panel attaches to the CLI's background server (`shobai service status`). Chats started in the terminal `shobai` show live in the panel.        |
| 23  | Close VS Code.                                                                                  | The private `shobai serve` process exits (its stdin lease closes).                                                                                 |

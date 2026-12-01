# ShobAI Code

An AI coding agent for your terminal and VS Code, from [ShobAI](https://shobai.app/code).
It reads your project, edits files, runs commands and explains what it did. It's paid in taka with your ShobAI
plan and included with **Plus, Pro, Max and Ultra**.

## Install

**npm** (Windows, macOS, Linux):

```sh
npm i -g @shobai/code
shobai login
shobai
```

**Windows installer:** download `shobai-code-setup.exe` from the
[latest release](https://github.com/imtiaz8014/shobai-code/releases/latest), run it, then open a new terminal and
run `shobai login`.

**VS Code:** install "ShobAI Code" from the Visual Studio Marketplace or Open VSX. It adds a chat panel and
works in Cursor and Windsurf too.

`shobai login` opens shobai.app/code/link in your browser. Sign in, type the code shown in the terminal and
press Approve.

## Commands

| Command | What it does |
|---|---|
| `shobai` | Start the agent in the current folder |
| `shobai run "…"` | Run one request without the full-screen UI |
| `shobai login` / `logout` / `whoami` | Sign this computer in or out, or show the account |
| `shobai models` | List the models your plan includes |

## About this repo

ShobAI Code is based on [OpenCode](https://github.com/anomalyco/opencode) (MIT, Copyright (c) 2025 opencode).
The original README is in [README.opencode.md](README.opencode.md).

Our changes are listed in [SHOBAI.md](SHOBAI.md): the ShobAI provider and sign-in, the rebrand, the removed
upstream calls, packaging, and the VS Code extension in `sdks/vscode`.

Licence: MIT, see [LICENSE](LICENSE) and [NOTICE](NOTICE).
Problems: [open an issue](https://github.com/imtiaz8014/shobai-code/issues).

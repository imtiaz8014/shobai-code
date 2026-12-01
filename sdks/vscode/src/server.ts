import { spawn, execFile, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import { needsShell } from "./cli"
import { CALLER_ENV, SERVER_PASSWORD_ENV, SERVER_USERNAME } from "./constants"

export type Endpoint = { url: string; username: string; password: string }

export type PrivateServer = {
  endpoint: Endpoint
  /** Resolves with the exit code when the server process ends. */
  exited: Promise<number | null>
  stop(): void
}

/**
 * Starts a private server the way the CLI's own `--standalone` mode does: `serve --stdio --port 0` with a fresh
 * password. The server prints `{"url"}` on its first stdout line and treats EOF on stdin as the end of its lease, so
 * it also stops if VS Code is killed.
 */
export function startPrivateServer(input: {
  command: string
  args?: string[]
  cwd: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}): Promise<PrivateServer> {
  const password = randomBytes(32).toString("base64url")
  const args = [...(input.args ?? []), "serve", "--stdio", "--port", "0"]
  const shell = needsShell(input.command)
  const child = spawn(shell ? `"${input.command}"` : input.command, args, {
    cwd: input.cwd,
    env: { ...process.env, ...input.env, [SERVER_PASSWORD_ENV]: password, [CALLER_ENV]: "vscode" },
    stdio: ["pipe", "pipe", "pipe"],
    shell,
    windowsHide: true,
  })
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)))
  return new Promise((resolve, reject) => {
    let stdout = ""
    let stderr = ""
    let ready = false
    const timer = setTimeout(
      () => fail(new Error("The ShobAI Code server took too long to start")),
      input.timeoutMs ?? 60_000,
    )
    const fail = (error: Error) => {
      clearTimeout(timer)
      stop(child)
      reject(error)
    }
    child.once("error", fail)
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000)
    })
    void exited.then((code) =>
      fail(new Error(`The ShobAI Code server exited (code ${code})${stderr ? `: ${stderr.trim().slice(-600)}` : ""}`)),
    )
    child.stdout.on("data", (chunk: Buffer) => {
      // Keep draining stdout after the ready line so later server writes can't block on a full pipe.
      if (ready) return
      stdout += chunk.toString()
      const end = stdout.indexOf("\n")
      if (end === -1) return
      ready = true
      const line = stdout.slice(0, end).trim()
      const url = readyURL(line)
      if (!url) return fail(new Error(`Unexpected server output: ${line.slice(0, 200)}`))
      clearTimeout(timer)
      resolve({ endpoint: { url, username: SERVER_USERNAME, password }, exited, stop: () => stop(child) })
    })
  })
}

function readyURL(line: string) {
  try {
    const parsed = JSON.parse(line) as { url?: unknown }
    return typeof parsed.url === "string" ? parsed.url : undefined
  } catch {
    return undefined
  }
}

function stop(child: ChildProcess) {
  child.stdin?.end()
  if (child.exitCode === null) setTimeout(() => child.exitCode === null && child.kill(), 3000).unref()
}

/**
 * Attaches to the CLI's background service, which the terminal `shobai` also uses, so both see the same live
 * sessions. Starts it when it isn't running.
 */
export async function attachService(command: string, cwd: string): Promise<Endpoint> {
  await run(command, ["service", "start"], cwd)
  const url = (await run(command, ["service", "status"], cwd)).trim()
  if (!/^https?:\/\//.test(url)) throw new Error(`The ShobAI Code background server isn't running (${url})`)
  const password = (await run(command, ["service", "get", "password"], cwd)).trim()
  return { url, username: SERVER_USERNAME, password }
}

function run(command: string, args: string[], cwd: string) {
  const shell = needsShell(command)
  return new Promise<string>((resolve, reject) =>
    execFile(
      shell ? `"${command}"` : command,
      args,
      { cwd, shell, windowsHide: true, timeout: 60_000 },
      (error, stdout, stderr) => (error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout)),
    ),
  )
}

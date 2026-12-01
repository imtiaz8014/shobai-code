import { existsSync, statSync } from "node:fs"
import path from "node:path"

/**
 * Finds the CLI the way a shell would: an explicit path as given, otherwise each PATH directory with each PATHEXT
 * extension on Windows (npm installs `shobai.cmd` there). Returns undefined when it isn't installed.
 */
export function resolveCli(command: string, env: NodeJS.ProcessEnv = process.env, platform = process.platform) {
  const windows = platform === "win32"
  // npm puts an extensionless sh script next to `shobai.cmd`; Windows can only run the one with a PATHEXT extension.
  const extensions =
    windows && !path.extname(command) ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""]
  const candidates = (base: string) => extensions.map((extension) => base + extension.toLowerCase())
  if (command.includes("/") || command.includes("\\")) return candidates(command).find(isFile)
  const directories = (env.PATH ?? env.Path ?? "").split(windows ? ";" : ":").filter(Boolean)
  return directories.flatMap((directory) => candidates(path.join(directory, command))).find(isFile)
}

function isFile(file: string) {
  return existsSync(file) && statSync(file).isFile()
}

/** Node refuses to spawn `.cmd` and `.bat` files without a shell. */
export function needsShell(executable: string) {
  return /\.(cmd|bat)$/i.test(executable)
}

/** A command line for an integrated terminal. Quotes a path with spaces, using PowerShell's call operator on Windows. */
export function terminalCommand(executable: string, args: string[], platform = process.platform) {
  const quoted = executable.includes(" ")
    ? platform === "win32"
      ? `& "${executable}"`
      : `'${executable.replaceAll("'", "'\\''")}'`
    : executable
  return [quoted, ...args].join(" ")
}

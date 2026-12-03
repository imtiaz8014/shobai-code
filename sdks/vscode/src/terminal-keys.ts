/**
 * Whether a shell command starts the ShobAI Code terminal app: `shobai`, `shobai --standalone`, a full path to
 * `shobai.exe` (quoted or not), or PowerShell's `& 'C:\...\shobai.exe'`. Subcommands that don't open it
 * (`shobai login`, `shobai serve`) are left out.
 */
export function startsShobai(commandLine: string) {
  let rest = commandLine.trim().replace(/^&\s*/, "")
  let program: string
  const quote = rest[0]
  if (quote === '"' || quote === "'") {
    const end = rest.indexOf(quote, 1)
    if (end < 0) return false
    program = rest.slice(1, end)
    rest = rest.slice(end + 1)
  } else {
    program = rest.split(/\s+/)[0] ?? ""
    rest = rest.slice(program.length)
  }
  const name = program.split(/[\\/]/).pop() ?? ""
  if (!/^shobai(\.exe)?$/i.test(name)) return false
  const first = rest.trim().split(/\s+/)[0] ?? ""
  return first === "" || first.startsWith("-")
}

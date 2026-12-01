/**
 * Rebuilds a file's text from before a unified patch, given its text after the patch. The server reports edits as
 * patches only, so this gives VS Code's diff view its left side. Returns undefined when the patch no longer fits the
 * file (it changed since).
 */
export function reversePatch(after: string, patch: string): string | undefined {
  return replaceHunks(
    after,
    parseHunks(patch).map((hunk) => ({ start: hunk.newStart, find: hunk.newLines, replace: hunk.oldLines })),
  )
}

/** Applies a unified patch to the file's current text, for previewing an edit the agent asks permission for. */
export function applyPatch(before: string, patch: string): string | undefined {
  return replaceHunks(
    before,
    parseHunks(patch).map((hunk) => ({ start: hunk.oldStart, find: hunk.oldLines, replace: hunk.newLines })),
  )
}

function replaceHunks(text: string, hunks: { start: number; find: string[]; replace: string[] }[]) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const lines = text.split(/\r?\n/)
  // Walk hunks bottom-up so earlier line numbers stay valid while later ones are replaced.
  for (const hunk of [...hunks].reverse()) {
    // An empty side names the line before the change, not the first changed line.
    const start = hunk.find.length === 0 ? hunk.start : Math.max(hunk.start - 1, 0)
    const found = locate(lines, hunk.find, start)
    if (found === undefined) return undefined
    lines.splice(found, hunk.find.length, ...hunk.replace)
  }
  return lines.join(eol)
}

type Hunk = { oldStart: number; newStart: number; oldLines: string[]; newLines: string[] }

export function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = []
  for (const line of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header) {
      hunks.push({ oldStart: Number(header[1]), newStart: Number(header[2]), oldLines: [], newLines: [] })
      continue
    }
    const hunk = hunks.at(-1)
    if (!hunk || line.startsWith("\\")) continue
    const body = line.slice(1)
    if (line.startsWith(" ")) {
      hunk.oldLines.push(body)
      hunk.newLines.push(body)
    }
    if (line.startsWith("-")) hunk.oldLines.push(body)
    if (line.startsWith("+")) hunk.newLines.push(body)
  }
  return hunks
}

// The hunk's own position first, then the nearest match within a small window (a formatter may shift lines).
function locate(lines: string[], target: string[], start: number) {
  const fits = (at: number) => at >= 0 && target.every((line, offset) => lines[at + offset] === line)
  if (target.length === 0) return Math.min(start, lines.length)
  for (let distance = 0; distance <= 50; distance++) {
    if (fits(start - distance)) return start - distance
    if (fits(start + distance)) return start + distance
  }
  return undefined
}

import { createHash } from "node:crypto"
import { createWriteStream, existsSync } from "node:fs"
import { chmod, mkdir, readdir, rename, rm } from "node:fs/promises"
import path from "node:path"
import { Readable, Transform, Writable } from "node:stream"
import { pipeline } from "node:stream/promises"
import type { ReadableStream as WebReadableStream } from "node:stream/web"
import { createGunzip } from "node:zlib"

/**
 * The extension's own copy of the ShobAI Code CLI, so the extension works right after install without npm or PATH
 * setup. It is the same binary npm installs: the platform package `@shobai/code-<platform>` from the public npm
 * registry, checked against the registry's sha512 integrity before use, kept in the extension's global storage.
 */

const REGISTRY = "https://registry.npmjs.org"
const PACKAGE_SCOPE = "@shobai/code"

/** npm platform package suffix for this machine, or undefined when no build exists for it. */
export function platformPackage(platform = process.platform, arch = process.arch) {
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : ""
  if (!os || (arch !== "x64" && arch !== "arm64")) return undefined
  const name = `${os}-${arch}`
  return ["windows-x64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"].includes(name) ? name : undefined
}

function binaryName(platform = process.platform) {
  return platform === "win32" ? "shobai.exe" : "shobai"
}

/** Folder holding one version of the managed CLI. Its parent holds every version. */
export function managedDir(storage: string, version: string) {
  return path.join(storage, "cli", version)
}

/** The managed CLI's path when it is already set up, otherwise undefined. */
export function managedCli(storage: string, version: string) {
  const file = path.join(managedDir(storage, version), binaryName())
  return existsSync(file) ? file : undefined
}

export type Progress = (done: number, total: number) => void

/**
 * Downloads and unpacks the CLI for this machine unless it is already there. Returns its path.
 * Throws when the platform has no build, the download fails, or the integrity check fails.
 */
export async function installManagedCli(input: {
  storage: string
  version: string
  progress?: Progress
  signal?: AbortSignal
  fetch?: typeof fetch
}) {
  const existing = managedCli(input.storage, input.version)
  if (existing) return existing
  const platform = platformPackage()
  if (!platform) throw new Error(`ShobAI Code has no build for ${process.platform}-${process.arch} yet.`)
  const doFetch = input.fetch ?? fetch
  const name = `${PACKAGE_SCOPE}-${platform}`

  const metaResponse = await doFetch(`${REGISTRY}/${name.replace("/", "%2f")}/${input.version}`, {
    signal: input.signal,
  })
  if (!metaResponse.ok) throw new Error(`Couldn't find ${name}@${input.version} on npm (HTTP ${metaResponse.status}).`)
  const meta = (await metaResponse.json()) as { dist?: { tarball?: string; integrity?: string } }
  const tarball = meta.dist?.tarball
  const integrity = meta.dist?.integrity
  if (!tarball || !integrity?.startsWith("sha512-")) throw new Error(`npm returned no download for ${name}.`)
  // Only download from the registry itself.
  if (!tarball.startsWith(`${REGISTRY}/`)) throw new Error(`Unexpected download address for ${name}.`)

  const response = await doFetch(tarball, { signal: input.signal })
  if (!response.ok || !response.body) throw new Error(`Download of ${name} failed (HTTP ${response.status}).`)
  const total = Number(response.headers.get("content-length") ?? 0)

  const dir = managedDir(input.storage, input.version)
  await mkdir(dir, { recursive: true })
  const target = path.join(dir, binaryName())
  const partial = `${target}.partial`
  const hash = createHash("sha512")
  let done = 0
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk)
      done += chunk.length
      input.progress?.(done, total)
      callback(null, chunk)
    },
  })
  const entry = `package/bin/${binaryName()}`
  let found = false
  try {
    await pipeline(
      Readable.fromWeb(response.body as unknown as WebReadableStream),
      tap,
      createGunzip(),
      tarEntry(entry, partial, () => (found = true)),
      { signal: input.signal },
    )
    const actual = `sha512-${hash.digest("base64")}`
    if (actual !== integrity) throw new Error(`The ShobAI Code download for ${platform} failed its integrity check.`)
    if (!found) throw new Error(`The ${name} package has no ${binaryName()}.`)
    if (process.platform !== "win32") await chmod(partial, 0o755)
    await rename(partial, target)
  } catch (error) {
    await rm(partial, { force: true })
    throw error
  }
  await removeOtherVersions(input.storage, input.version)
  return target
}

async function removeOtherVersions(storage: string, keep: string) {
  const root = path.join(storage, "cli")
  const names = await readdir(root).catch(() => [] as string[])
  await Promise.all(
    names.filter((name) => name !== keep).map((name) => rm(path.join(root, name), { recursive: true, force: true })),
  )
}

/**
 * A writable that reads an uncompressed tar stream and writes the one entry named `wanted` to `file`.
 * Handles ustar names with a prefix; other entries (including pax headers) are skipped.
 */
export function tarEntry(wanted: string, file: string, onFound: () => void) {
  let buffer = Buffer.alloc(0)
  let remaining = 0 // data bytes left in the current entry
  let padding = 0 // zero bytes after the current entry's data
  let out: ReturnType<typeof createWriteStream> | undefined
  let ended = false

  const writeOut = (chunk: Buffer) =>
    new Promise<void>((resolve, reject) => {
      if (!out) return resolve()
      out.write(chunk, (error) => (error ? reject(error) : resolve()))
    })
  const closeOut = () =>
    new Promise<void>((resolve, reject) => {
      const stream = out
      out = undefined
      if (!stream) return resolve()
      stream.on("error", reject)
      stream.end(resolve)
    })

  async function consume() {
    while (true) {
      if (remaining > 0) {
        if (buffer.length === 0) return
        const take = Math.min(remaining, buffer.length)
        await writeOut(buffer.subarray(0, take))
        buffer = buffer.subarray(take)
        remaining -= take
        if (remaining === 0) await closeOut()
        continue
      }
      if (padding > 0) {
        if (buffer.length === 0) return
        const take = Math.min(padding, buffer.length)
        buffer = buffer.subarray(take)
        padding -= take
        continue
      }
      if (ended || buffer.length < 512) return
      const header = buffer.subarray(0, 512)
      buffer = buffer.subarray(512)
      if (header.every((byte) => byte === 0)) {
        ended = true
        return
      }
      const field = (start: number, length: number) =>
        header.subarray(start, start + length).toString("utf8").replace(/\0.*$/s, "")
      const name = field(0, 100)
      const prefix = field(345, 155)
      const full = prefix ? `${prefix}/${name}` : name
      const size = parseInt(field(124, 12).trim() || "0", 8)
      const type = field(156, 1) || "0"
      remaining = size
      padding = (512 - (size % 512)) % 512
      if ((type === "0" || type === "\0") && full === wanted) {
        out = createWriteStream(file)
        onFound()
        if (size === 0) await closeOut()
      }
    }
  }

  return new Writable({
    write(chunk: Buffer, _encoding, callback) {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
      consume().then(() => callback(), callback)
    },
    final(callback) {
      closeOut().then(() => callback(), callback)
    },
  })
}

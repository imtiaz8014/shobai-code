import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { gzipSync } from "node:zlib"
import { installManagedCli, managedCli, platformPackage, tarEntry } from "../src/managed"

const root = mkdtempSync(path.join(tmpdir(), "shobai-managed-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A minimal ustar archive. */
function tar(files: { name: string; data: Buffer; type?: string }[]) {
  const blocks: Buffer[] = []
  for (const file of files) {
    const header = Buffer.alloc(512)
    header.write(file.name, 0, "utf8")
    header.write("0000644\0", 100)
    header.write(file.data.length.toString(8).padStart(11, "0") + "\0", 124)
    header.write(file.type ?? "0", 156)
    header.write("ustar\0", 257)
    blocks.push(header, file.data, Buffer.alloc((512 - (file.data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return Buffer.concat(blocks)
}

const binary = process.platform === "win32" ? "shobai.exe" : "shobai"

describe("platformPackage", () => {
  test("maps the five builds and refuses others", () => {
    expect(platformPackage("win32", "x64")).toBe("windows-x64")
    expect(platformPackage("darwin", "arm64")).toBe("darwin-arm64")
    expect(platformPackage("linux", "arm64")).toBe("linux-arm64")
    expect(platformPackage("win32", "arm64")).toBeUndefined()
    expect(platformPackage("freebsd", "x64")).toBeUndefined()
    expect(platformPackage("linux", "ia32")).toBeUndefined()
  })
})

describe("tarEntry", () => {
  test("extracts only the wanted entry, across odd chunk sizes", async () => {
    const wanted = Buffer.from("x".repeat(1500) + "END")
    const archive = tar([
      { name: "package/README.md", data: Buffer.from("readme") },
      { name: "package/bin/shobai", data: wanted },
      { name: "package/package.json", data: Buffer.from("{}") },
    ])
    const chunks: Buffer[] = []
    for (let i = 0; i < archive.length; i += 333) chunks.push(archive.subarray(i, i + 333))
    const out = path.join(root, "tar-out")
    let found = false
    await pipeline(Readable.from(chunks), tarEntry("package/bin/shobai", out, () => (found = true)))
    expect(found).toBe(true)
    expect(readFileSync(out).equals(wanted)).toBe(true)
  })
})

describe("installManagedCli", () => {
  const payload = Buffer.from("#!/bin/sh\necho shobai\n")
  const tgz = gzipSync(tar([{ name: `package/bin/${binary}`, data: payload }]))
  const integrity = `sha512-${createHash("sha512").update(tgz).digest("base64")}`
  const fakeFetch = (tamper = false) =>
    (async (url: string | URL) => {
      const href = String(url)
      if (href.endsWith("/0.0.1")) {
        return Response.json({
          dist: { tarball: "https://registry.npmjs.org/x/-/x-0.0.1.tgz", integrity: tamper ? "sha512-AAAA" : integrity },
        })
      }
      return new Response(tgz, { headers: { "content-length": String(tgz.length) } })
    }) as typeof fetch

  test("downloads, checks integrity and installs once", async () => {
    if (!platformPackage()) return
    const storage = path.join(root, "store-ok")
    const seen: number[] = []
    const file = await installManagedCli({
      storage,
      version: "0.0.1",
      fetch: fakeFetch(),
      progress: (done) => seen.push(done),
    })
    expect(readFileSync(file).equals(payload)).toBe(true)
    expect(managedCli(storage, "0.0.1")).toBe(file)
    expect(seen.at(-1)).toBe(tgz.length)
  })

  test("refuses a download that fails the integrity check and leaves nothing behind", async () => {
    if (!platformPackage()) return
    const storage = path.join(root, "store-bad")
    await expect(installManagedCli({ storage, version: "0.0.1", fetch: fakeFetch(true) })).rejects.toThrow(
      /integrity/,
    )
    expect(managedCli(storage, "0.0.1")).toBeUndefined()
  })
})

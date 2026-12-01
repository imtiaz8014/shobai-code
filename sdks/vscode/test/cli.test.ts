import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { needsShell, resolveCli, terminalCommand } from "../src/cli"

const root = mkdtempSync(path.join(tmpdir(), "shobai-cli-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("resolveCli", () => {
  const empty = path.join(root, "empty")
  const bin = path.join(root, "bin")
  mkdirSync(empty)
  mkdirSync(bin)
  writeFileSync(path.join(bin, "shobai.cmd"), "@echo off\n")
  writeFileSync(path.join(bin, "shobai"), "#!/bin/sh\n")

  test("finds an npm .cmd shim through PATHEXT on Windows", () => {
    const env = { PATH: [empty, bin].join(";"), PATHEXT: ".EXE;.CMD" }
    // npm's extensionless sh script sits next to the shim, but Windows can't run it.
    expect(resolveCli("shobai", env, "win32")?.toLowerCase()).toBe(path.join(bin, "shobai.cmd").toLowerCase())
    expect(resolveCli("shobai.cmd", env, "win32")).toBe(path.join(bin, "shobai.cmd"))
  })

  // A POSIX PATH splits on ":", which a Windows drive letter would break.
  test.skipIf(process.platform === "win32")("finds a command on a POSIX PATH", () => {
    expect(resolveCli("shobai", { PATH: [empty, bin].join(":") }, "linux")).toBe(path.join(bin, "shobai"))
  })

  test("takes an explicit path as given", () => {
    expect(resolveCli(path.join(bin, "shobai.cmd"), {}, "win32")).toBe(path.join(bin, "shobai.cmd"))
    expect(resolveCli(path.join(bin, "shobai"), { PATHEXT: ".CMD" }, "win32")?.toLowerCase()).toBe(
      path.join(bin, "shobai.cmd").toLowerCase(),
    )
    expect(resolveCli(path.join(bin, "shobai"), {}, "linux")).toBe(path.join(bin, "shobai"))
  })

  test("returns undefined when it isn't installed", () => {
    expect(resolveCli("shobai", { PATH: empty }, process.platform)).toBeUndefined()
    expect(resolveCli(path.join(empty, "shobai"), {}, "linux")).toBeUndefined()
  })
})

describe("terminalCommand", () => {
  test("leaves a plain command alone", () => {
    expect(terminalCommand("shobai", ["login"], "win32")).toBe("shobai login")
  })

  test("quotes a path with spaces for PowerShell and POSIX shells", () => {
    expect(terminalCommand("C:\\Program Files\\shobai.cmd", [], "win32")).toBe('& "C:\\Program Files\\shobai.cmd"')
    expect(terminalCommand("/opt/my apps/shobai", ["login"], "darwin")).toBe("'/opt/my apps/shobai' login")
  })
})

test("needsShell", () => {
  expect(needsShell("C:\\npm\\shobai.CMD")).toBe(true)
  expect(needsShell("C:\\bin\\shobai.exe")).toBe(false)
})

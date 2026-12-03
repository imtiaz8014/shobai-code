import { describe, expect, test } from "bun:test"
import { startsShobai } from "../src/terminal-keys"

describe("startsShobai", () => {
  test("the app, with or without flags or a path", () => {
    for (const line of [
      "shobai",
      "shobai --standalone",
      "SHOBAI",
      String.raw`C:\Users\Admin\shobai-cli-local\code-windows-x64\bin\shobai.exe --standalone`,
      String.raw`& 'C:\Program Files\x\shobai.exe'`,
      String.raw`& "C:\Program Files\x\shobai.exe" --standalone`,
      "./node_modules/.bin/shobai -c",
    ])
      expect(startsShobai(line), line).toBe(true)
  })
  test("not subcommands or other programs", () => {
    for (const line of ["shobai login", "shobai serve --stdio", "git status", "shobaicode", "echo shobai", "npm i -g @shobai/code"])
      expect(startsShobai(line), line).toBe(false)
  })
})

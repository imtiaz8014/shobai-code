import { describe, expect, test } from "bun:test"
import { autoApproves } from "../src/access"

describe("autoApproves", () => {
  test("ask approves nothing", () => {
    for (const action of ["edit", "shell", "read", "webfetch"]) expect(autoApproves("ask", action)).toBe(false)
  })
  test("auto-accept edits approves edits only", () => {
    expect(autoApproves("edits", "edit")).toBe(true)
    for (const action of ["shell", "external_directory", "webfetch", "read"])
      expect(autoApproves("edits", action)).toBe(false)
  })
  test("bypass approves every request but secret-file reads", () => {
    for (const action of ["edit", "shell", "external_directory", "webfetch"]) expect(autoApproves("bypass", action)).toBe(true)
    expect(autoApproves("bypass", "read")).toBe(false)
  })
})

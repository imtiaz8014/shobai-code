import { describe, expect, test } from "bun:test"
import { applyPatch, reversePatch } from "../src/patch"

describe("applyPatch", () => {
  test("previews a pending edit on the current file", () => {
    const patch = "--- a.txt\n+++ a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n"
    expect(applyPatch("one\ntwo\nthree\n", patch)).toBe("one\nTWO\nthree\n")
  })

  test("previews a new file", () => {
    expect(applyPatch("", "--- h.txt\n+++ h.txt\n@@ -0,0 +1,1 @@\n+hello\n")).toBe("hello\n")
  })

  test("returns undefined when the file no longer matches", () => {
    expect(applyPatch("other\n", "--- a.txt\n+++ a.txt\n@@ -1,1 +1,1 @@\n-x\n+y\n")).toBeUndefined()
  })
})

describe("reversePatch", () => {
  test("restores a modified file across several hunks", () => {
    const before = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n") + "\n"
    const after = before.replace("line 3\n", "line three\n").replace("line 25\n", "line 25\ninserted\n")
    const patch = [
      "Index: a.txt",
      "===================================================================",
      "--- a.txt",
      "+++ a.txt",
      "@@ -1,6 +1,6 @@",
      " line 1",
      " line 2",
      "-line 3",
      "+line three",
      " line 4",
      " line 5",
      " line 6",
      "@@ -23,6 +23,7 @@",
      " line 23",
      " line 24",
      " line 25",
      "+inserted",
      " line 26",
      " line 27",
      " line 28",
      "",
    ].join("\n")
    expect(reversePatch(after, patch)).toBe(before)
  })

  test("a new file had no content", () => {
    const patch = "Index: hello.txt\n===\n--- hello.txt\n+++ hello.txt\n@@ -0,0 +1,1 @@\n+hello from stub\n"
    expect(reversePatch("hello from stub\n", patch)).toBe("")
  })

  test("a deleted file comes back from the patch alone", () => {
    const patch = "--- a.txt\n+++ a.txt\n@@ -1,2 +0,0 @@\n-one\n-two\n"
    expect(reversePatch("", patch)).toBe("one\ntwo\n")
  })

  test("keeps CRLF line endings", () => {
    const patch = "--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n-a\n+b\n c\n"
    expect(reversePatch("b\r\nc\r\n", patch)).toBe("a\r\nc\r\n")
  })

  test("finds a hunk that moved a few lines", () => {
    const patch = "--- a.txt\n+++ a.txt\n@@ -1,2 +1,2 @@\n-x\n+y\n z\n"
    expect(reversePatch("header\nmore\ny\nz\n", patch)).toBe("header\nmore\nx\nz\n")
  })

  test("returns undefined when the file changed since", () => {
    const patch = "--- a.txt\n+++ a.txt\n@@ -1,1 +1,1 @@\n-x\n+y\n"
    expect(reversePatch("something else\n", patch)).toBeUndefined()
  })
})

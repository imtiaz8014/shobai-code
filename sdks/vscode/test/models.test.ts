import { describe, expect, test } from "bun:test"
import { byGroup, modelGroup } from "../src/models"

describe("model groups", () => {
  test("ShobAI models group by maker, ShobAI's own first, server order kept inside a group", () => {
    const ids = [
      "deepseek/deepseek-v4-flash",
      "anthropic/claude-sonnet-5.5",
      "shobai/auto-code",
      "openai/gpt-6.1-terra",
      "moonshotai/kimi-k2.6",
      "anthropic/claude-opus-5.5",
    ]
    const sorted = byGroup(ids.map((id) => ({ id, group: modelGroup("shobai", id) })))
    expect(sorted.map((m) => `${m.group}: ${m.id}`)).toEqual([
      "ShobAI: shobai/auto-code",
      "Anthropic: anthropic/claude-sonnet-5.5",
      "Anthropic: anthropic/claude-opus-5.5",
      "DeepSeek: deepseek/deepseek-v4-flash",
      "Moonshot AI: moonshotai/kimi-k2.6",
      "OpenAI: openai/gpt-6.1-terra",
    ])
  })
  test("unknown makers are capitalised; ids without a maker are ShobAI's", () => {
    expect(modelGroup("shobai", "acme/x")).toBe("Acme")
    expect(modelGroup("shobai", "plain")).toBe("ShobAI")
  })
})

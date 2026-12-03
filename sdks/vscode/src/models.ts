const MAKERS: Record<string, string> = {
  shobai: "ShobAI",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  deepseek: "DeepSeek",
  moonshotai: "Moonshot AI",
  "x-ai": "xAI",
  "meta-llama": "Meta",
  mistralai: "Mistral",
  qwen: "Qwen",
  "z-ai": "Z.ai",
  minimax: "MiniMax",
}

/**
 * The model menu's group. ShobAI serves every model through one provider, so its models are grouped by the maker named
 * in the model id (`anthropic/claude-opus-5.5` is Anthropic). Matches `modelGroup` in the TUI.
 */
export function modelGroup(providerID: string, modelID: string) {
  if (providerID !== "shobai") return providerID
  const prefix = modelID.includes("/") ? modelID.slice(0, modelID.indexOf("/")) : "shobai"
  return MAKERS[prefix] ?? prefix.charAt(0).toUpperCase() + prefix.slice(1)
}

/** ShobAI's own models first, then makers A to Z; the server's order is kept inside each group. */
export function byGroup<T extends { group: string }>(items: T[]) {
  const rank = (group: string) => (group === "ShobAI" ? 0 : 1)
  return [...items].sort((a, b) => rank(a.group) - rank(b.group) || a.group.localeCompare(b.group))
}

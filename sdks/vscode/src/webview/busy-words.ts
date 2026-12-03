/** What the busy line says while the agent works. Same list as the TUI (packages/tui/src/component/busy-words.ts). */
export const BUSY_WORDS = [
  "Thinking",
  "Reading the code",
  "Connecting the dots",
  "Tinkering",
  "Piecing it together",
  "Brewing",
  "Untangling",
  "Sketching",
  "Tracing",
  "Crafting",
  "Polishing",
  "Wiring things up",
  "Mulling it over",
  "Digging in",
  "Sorting it out",
  "Cooking",
  "Assembling",
  "Weighing options",
  "Following the thread",
  "Lining things up",
  "Chasing it down",
  "Shaping",
  "Figuring it out",
  "Checking the details",
  "Puzzling",
  "Fine-tuning",
  "Weaving",
  "Building",
  "Exploring",
  "Working",
]

/** A different word from `current`, so a change is always visible. */
export function nextBusyWord(current?: string, random = Math.random) {
  const choices = BUSY_WORDS.filter((word) => word !== current)
  return choices[Math.floor(random() * choices.length)] ?? BUSY_WORDS[0]
}

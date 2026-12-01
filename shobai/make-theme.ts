#!/usr/bin/env bun
// Regenerates packages/tui/src/theme/assets/v2/shobai.json from upstream's default theme (opencode.json): the same
// theme with ShobAI brand green as the accent and interactive hue. Run it after a merge that changes opencode.json:
//   bun shobai/make-theme.ts
import path from "node:path"

const dir = path.resolve(import.meta.dir, "../packages/tui/src/theme/assets/v2")
const theme = await Bun.file(path.join(dir, "opencode.json")).json()

// Brand green is #0B6B4F (apps/web globals.css --c-brand). On dark backgrounds the 400 step is a lighter green so it
// stays readable; in light mode 400 is the brand colour itself.
const brand = {
  dark: {
    "100": "#e9f7f1",
    "200": "#9fcfbc",
    "300": "#6f9e8c",
    "400": "#2fbf8a",
    "500": "#1f7a5c",
    "600": "#123f31",
    "700": "#0d2a21",
    "800": "#081a14",
    "900": "#040d0a",
  },
  light: {
    "100": "#06261c",
    "200": "#4f6e63",
    "300": "#86a399",
    "400": "#0b6b4f",
    "500": "#9fd3bf",
    "600": "#cfeade",
    "700": "#e2f1ea",
    "800": "#f1f9f5",
    "900": "#fafdfb",
  },
}

for (const mode of ["light", "dark"] as const) {
  theme[mode].hue.brand = brand[mode]
  theme[mode].hue.accent = "$hue.brand"
  theme[mode].hue.interactive = "$hue.brand"
}

await Bun.write(path.join(dir, "shobai.json"), JSON.stringify(theme, null, 2) + "\n")
console.log("wrote", path.join(dir, "shobai.json"))

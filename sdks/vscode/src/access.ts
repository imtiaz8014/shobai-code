import type { AccessMode } from "./view"

/**
 * Whether a permission mode approves a request without asking. It only ever sees requests: an action a rule denies
 * (Plan mode's no-edits rule, a blocked file) is refused before it asks, so no mode can let it through.
 */
export function autoApproves(mode: AccessMode, action: string) {
  if (mode === "bypass") return true
  return mode === "edits" && action === "edit"
}

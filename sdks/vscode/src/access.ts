import type { AccessMode } from "./view"

/**
 * Whether a permission mode approves a request without asking. It only ever sees requests: an action a rule denies
 * (Plan mode's no-edits rule) is refused before it asks, so no mode can let it through. Reads that ask are reads of
 * secret files such as `.env` (other reads are allowed outright), so those always wait for the user.
 */
export function autoApproves(mode: AccessMode, action: string) {
  if (action === "read") return false
  if (mode === "bypass") return true
  return mode === "edits" && action === "edit"
}

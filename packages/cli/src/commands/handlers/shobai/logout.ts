import { intro, outro, spinner } from "@clack/prompts"
import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { handlePromptErrors } from "../../../ui/prompt"
import { createClient, request } from "../auth/shared"
import { credentials } from "./shared"

export default Runtime.handler(
  Commands.commands.logout,
  Effect.fn("cli.shobai.logout")(() =>
    Effect.gen(function* () {
      intro("Sign out of ShobAI")
      const client = yield* createClient()
      const list = yield* credentials(client)
      if (list.length === 0) return outro("You're not signed in.")
      const progress = spinner()
      progress.start("Signing out...")
      // Removing a ShobAI credential signs the device out remotely first (DELETE /v1/code/devices/current).
      yield* Effect.forEach(
        list,
        (credential) => request((signal) => client.credential.remove({ credentialID: credential.id }, { signal })),
        { discard: true },
      ).pipe(Effect.tapCause(() => Effect.sync(() => progress.stop("Sign-out failed", 1))))
      progress.stop("Signed out of ShobAI on this computer")
      outro("Done")
    }).pipe(handlePromptErrors),
  ),
)

import { intro, log, outro } from "@clack/prompts"
import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { handlePromptErrors } from "../../../ui/prompt"
import { createClient } from "../auth/shared"
import { describe, me, signIn } from "./shared"

export default Runtime.handler(
  Commands.commands.login,
  Effect.fn("cli.shobai.login")(() =>
    Effect.gen(function* () {
      intro("Sign in to ShobAI")
      const client = yield* createClient()
      yield* signIn(client)
      const account = yield* me(client).pipe(
        Effect.catch((error) => Effect.sync(() => log.warn(String(error))).pipe(Effect.as(undefined))),
      )
      if (account) describe(account)
      outro("You're ready. Run `shobai` in a project folder to start.")
    }).pipe(handlePromptErrors),
  ),
)

// ShobAI Code: the TUI entry, with a sign-in offer first when this computer isn't signed in to ShobAI.
import { confirm, intro, log, outro } from "@clack/prompts"
import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { errorMessage } from "../../../util/error"
import { prompt } from "../../../ui/prompt"
import { createClient } from "../auth/shared"
import upstream from "../default"
import { credentials, signIn } from "./shared"

export default Runtime.handler(Commands, (input) =>
  Effect.gen(function* () {
    // A private server would be started twice; there the first prompt's "Run `shobai login`" answer explains instead.
    if (!input.standalone) yield* offerSignIn(Option.getOrUndefined(input.server))
    return yield* upstream(input)
  }),
)

const offerSignIn = (server: string | undefined) =>
  Effect.gen(function* () {
    const client = yield* createClient({ server })
    if ((yield* credentials(client)).length > 0) return
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      log.warn("You're not signed in to ShobAI. Run `shobai login` first.")
      return
    }
    intro("Welcome to ShobAI Code")
    const answer = yield* prompt<boolean>(() =>
      confirm({ message: "You're not signed in to ShobAI yet. Sign in now in your browser?" }),
    )
    if (!answer) {
      outro("Run `shobai login` when you're ready.")
      return
    }
    yield* signIn(client)
    outro("Signed in")
  }).pipe(
    // Never block the TUI on this check: it opens anyway, and the first prompt explains a missing sign-in.
    Effect.catch((error) => Effect.sync(() => log.warn(`ShobAI sign-in check skipped: ${errorMessage(error)}`))),
  )

import { EOL } from "node:os"
import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { errorMessage } from "../../../util/error"
import { createClient } from "../auth/shared"
import { me } from "./shared"

export default Runtime.handler(
  Commands.commands.whoami,
  Effect.fn("cli.shobai.whoami")(
    function* (input) {
      const account = yield* me(yield* createClient())
      if (!account) {
        process.stderr.write("Not signed in. Run `shobai login`." + EOL)
        process.exitCode = 1
        return
      }
      if (input.json) {
        process.stdout.write(JSON.stringify(account, null, 2) + EOL)
        return
      }
      process.stdout.write(
        [
          `${account.user.name ?? "ShobAI user"} · ${account.plan.name} plan`,
          ...(account.device?.name ? [`Device: ${account.device.name}`] : []),
          ...(account.allowed ? [] : ["ShobAI Code needs the Plus plan or above: https://shobai.app/pricing"]),
        ].join(EOL) + EOL,
      )
    },
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(errorMessage(error) + EOL)
        process.exitCode = 1
      }),
    ),
  ),
)

const esbuild = require("esbuild")

const production = process.argv.includes("--production")
const watch = process.argv.includes("--watch")

/**
 * @type {import('esbuild').Plugin}
 */
const esbuildProblemMatcherPlugin = {
  name: "esbuild-problem-matcher",

  setup(build) {
    build.onStart(() => {
      console.log("[watch] build started")
    })
    build.onEnd((result) => {
      result.errors.forEach(({ text, location }) => {
        console.error(`✘ [ERROR] ${text}`)
        console.error(`    ${location.file}:${location.line}:${location.column}:`)
      })
      console.log("[watch] build finished")
    })
  },
}

const shared = {
  bundle: true,
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
  logLevel: "silent",
  plugins: [esbuildProblemMatcherPlugin],
}

async function main() {
  const contexts = await Promise.all([
    // Extension host
    esbuild.context({
      ...shared,
      entryPoints: ["src/extension.ts"],
      format: "cjs",
      platform: "node",
      target: "node20",
      outfile: "dist/extension.js",
      external: ["vscode"],
    }),
    // Chat webview (markdown and sanitizer bundled in; the webview loads nothing else)
    esbuild.context({
      ...shared,
      entryPoints: ["src/webview/main.ts"],
      format: "iife",
      platform: "browser",
      target: "es2022",
      outfile: "dist/webview.js",
    }),
    // Sidebar webview (account, usage, chat history)
    esbuild.context({
      ...shared,
      entryPoints: ["src/webview/sidebar.ts"],
      format: "iife",
      platform: "browser",
      target: "es2022",
      outfile: "dist/sidebar.js",
    }),
  ])
  if (watch) {
    await Promise.all(contexts.map((ctx) => ctx.watch()))
    return
  }
  await Promise.all(contexts.map((ctx) => ctx.rebuild()))
  await Promise.all(contexts.map((ctx) => ctx.dispose()))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

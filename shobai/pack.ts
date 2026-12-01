#!/usr/bin/env bun
/**
 * Lays out and packs the npm packages for ShobAI Code, the way OpenCode ships its own: a wrapper package
 * `@shobai/code` whose postinstall copies the right binary out of one of the per-platform packages
 * `@shobai/code-<os>-<arch>` (listed as optionalDependencies, so npm installs only the matching one).
 *
 *   bun shobai/pack.ts            # after packages/cli `bun run script/build.ts` (see SHOBAI.md)
 *
 * Output (nothing is published):
 *   dist/shobai/npm/<package>/    the package directories
 *   dist/shobai/npm/*.tgz         `npm pack`-style tarballs, ready for `npm publish <tgz>` once approved
 */
import { $ } from "bun"
import { cp, mkdir, readdir, rm } from "node:fs/promises"
import path from "node:path"

const root = path.resolve(import.meta.dir, "..")
const built = path.join(root, "packages/cli/dist")
const out = path.join(root, "dist/shobai/npm")
const repository = { type: "git", url: "git+https://github.com/imtiaz8014/shobai-code.git" }
const homepage = "https://shobai.app/code"
const description = "ShobAI Code: a coding agent for your terminal, paid with ShobAI credits"

await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })

const platforms: { name: string; version: string; directory: string }[] = []
for (const entry of await readdir(built, { withFileTypes: true })) {
  if (!entry.isDirectory() || !entry.name.startsWith("code-")) continue
  const manifest = await Bun.file(path.join(built, entry.name, "package.json")).json()
  if (!String(manifest.name).startsWith("@shobai/code-")) continue
  platforms.push({ name: manifest.name, version: manifest.version, directory: path.join(built, entry.name) })
}
if (platforms.length === 0) throw new Error(`No built platform packages in ${built}; run the build first`)
const versions = new Set(platforms.map((item) => item.version))
if (versions.size !== 1) throw new Error(`Platform package versions differ: ${[...versions].join(", ")}`)
const version = platforms[0].version

const readme = (title: string) =>
  [
    `# ${title}`,
    "",
    description + ".",
    "",
    "```sh",
    "npm install --global @shobai/code",
    "shobai login",
    "shobai",
    "```",
    "",
    "Needs a ShobAI Plus plan or above. ShobAI Code is based on OpenCode (MIT), Copyright (c) 2025 opencode.",
    "",
  ].join("\n")

async function common(directory: string, title: string) {
  await cp(path.join(root, "LICENSE"), path.join(directory, "LICENSE"))
  await cp(path.join(root, "NOTICE"), path.join(directory, "NOTICE"))
  await Bun.write(path.join(directory, "README.md"), readme(title))
}

for (const platform of platforms) {
  const directory = path.join(out, platform.name.replace("@shobai/", ""))
  await cp(path.join(platform.directory, "bin"), path.join(directory, "bin"), { recursive: true })
  const manifest = await Bun.file(path.join(platform.directory, "package.json")).json()
  await Bun.write(
    path.join(directory, "package.json"),
    JSON.stringify({ ...manifest, description: `${description} (${manifest.os[0]} ${manifest.cpu[0]} binary)`, homepage, repository }, null, 2) + "\n",
  )
  await common(directory, platform.name)
}

// The wrapper. Its bin starts as a stub that explains a skipped postinstall; postinstall replaces it with the binary.
const wrapper = path.join(out, "code")
await mkdir(path.join(wrapper, "bin"), { recursive: true })
const postinstall = (await Bun.file(path.join(root, "packages/cli/script/postinstall.mjs")).text())
  .replaceAll("OpenCode", "ShobAI Code")
  .replaceAll("opencode-install-", "shobai-install-")
await Bun.write(path.join(wrapper, "postinstall.mjs"), postinstall)
await Bun.write(
  path.join(wrapper, "bin", "shobai.exe"),
  [
    `echo "Error: @shobai/code's postinstall script was not run." >&2`,
    'echo "" >&2',
    'echo "This occurs when installation scripts are disabled." >&2',
    'echo "Reinstall with scripts enabled: npm install --global @shobai/code --foreground-scripts" >&2',
    "exit 1",
    "",
  ].join("\n"),
)
await Bun.write(
  path.join(wrapper, "package.json"),
  JSON.stringify(
    {
      name: "@shobai/code",
      version,
      description,
      homepage,
      bin: { shobai: "./bin/shobai.exe" },
      scripts: { postinstall: "node ./postinstall.mjs" },
      license: "MIT",
      repository,
      os: ["darwin", "linux", "win32"],
      cpu: ["arm64", "x64"],
      optionalDependencies: Object.fromEntries(platforms.map((item) => [item.name, item.version])),
    },
    null,
    2,
  ) + "\n",
)
await common(wrapper, "ShobAI Code")

for (const entry of await readdir(out, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  await $`bun pm pack --destination ${out} --quiet`.cwd(path.join(out, entry.name))
}
for (const file of (await readdir(out)).filter((name) => name.endsWith(".tgz")).toSorted()) {
  console.log(`${file}  ${(Bun.file(path.join(out, file)).size / 1024 / 1024).toFixed(1)} MB`)
}

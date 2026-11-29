// release-digest prints what a release can be compared against: the source
// fingerprint the binaries carry, then the sha256 of each one. The same script
// runs in CI on a tag (`release-digest` job) and on the releasing machine
// before anything is published, so the two lines can be compared instead of
// trusted — the bytes that ship are built locally, and this is the only way to
// say they came from the same source as the run CI verified (2026-11-29
// review).
//
// Usage: node scripts/release-digest.mjs [dir]   (dir defaults to native/bin)
import { existsSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { sha256Of, sourceHash } from "./build-native.mjs"

const dir = resolve(process.argv[2] ?? join(process.cwd(), "native", "bin"))
if (!existsSync(dir)) {
  console.error(`release-digest: no builds in ${dir} (run \`npm run native:all\` first)`)
  process.exit(2)
}
console.log(`source ${sourceHash()}`)
const files = readdirSync(dir).filter((n) => n.startsWith("codar-proxy-")).sort()
if (!files.length) {
  console.error(`release-digest: ${dir} holds no build`)
  process.exit(2)
}
for (const name of files) console.log(`${sha256Of(join(dir, name))}  ${name}`)

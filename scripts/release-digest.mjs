// release-digest prints what a release can be compared against: the source
// fingerprint the binaries carry, then the sha256 of each one. The same script
// runs in CI on a tag (`release-digest` job) and on the releasing machine
// before anything is published, so the two lines can be compared instead of
// trusted — the bytes that ship are built locally, and this is the only way to
// say they came from the same source as the run CI verified (2026-11-29
// review).
//
// Usage: node scripts/release-digest.mjs [dir]   (dir defaults to native/bin)
import { existsSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { binaryName, buildDir, buildTargets, sha256Of, sourceHash } from "./build-native.mjs"

// The five names are the table's, not "whatever starts with codar-proxy-":
// a directory holding four of them, an extra one, or a directory named like a
// build all used to exit 0 with a line that had no hash in it, and this file's
// whole job is to be the thing a release is compared against (2026-12-13
// review). The source line is this tree's; the digests are the directory's, so
// a directory that is not the one the gates checked says so rather than pairing
// two different trees.
// One argument at most, and no flags: every other gate here refuses an
// argument it does not know (build-native, native-packages, tarball,
// check-packed-install), because a flag the caller believes narrows the check
// and does not is a check that cannot fail. This one took argv[2] as a
// directory and ignored anything after it, so
// `release-digest.mjs native/bin --check` exited 0 with a full list
// (2026-12-15 review).
const args = process.argv.slice(2)
if (args.length > 1 || (args[0] ?? "").startsWith("-")) {
  console.error(`release-digest: takes at most one directory and no flags (got: ${args.join(" ") || "nothing"})`)
  process.exit(2)
}
const dir = resolve(args[0] ?? buildDir())
if (!existsSync(dir)) {
  console.error(`release-digest: no builds in ${dir} (run \`npm run native:all\` first)`)
  process.exit(2)
}
console.log(`source ${sourceHash()}`)
const expected = buildTargets.map(binaryName)
const present = new Set(readdirSync(dir).filter((n) => n.startsWith("codar-proxy-")))
const problems = []
for (const name of expected) {
  if (!present.has(name)) {
    problems.push(`${name} is missing`)
    continue
  }
  const file = join(dir, name)
  if (!statSync(file).isFile()) {
    problems.push(`${name} is not a file`)
    continue
  }
  if (!sha256Of(file)) problems.push(`${name} cannot be read`)
}
for (const name of present) if (!expected.includes(name)) problems.push(`${name} is not one of the five`)
if (problems.length) {
  console.error(`release-digest: ${dir} is not this tree's set of five:\n  ${problems.join("\n  ")}`)
  process.exit(2)
}
for (const name of expected) console.log(`${sha256Of(join(dir, name))}  ${name}`)

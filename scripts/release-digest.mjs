// release-digest prints what a release can be compared against: the source
// fingerprint the binaries carry, then the sha256 of each one. The same script
// runs in CI on a tag (`release-digest` job) and on the releasing machine
// before anything is published, so the two lines can be compared instead of
// trusted — the bytes that ship are built locally, and this is the only way to
// say they came from the same source as the run CI verified (2026-11-29
// review).
//
// Usage: node scripts/release-digest.mjs [dir]   (dir defaults to native/bin)
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { binaryName, BUILD_MANIFEST, BUILD_SEAL, buildDir, buildTargets, inspectTarget, newestSourceMtime, sealProblems, sha256Of, sourceHash } from "./build-native.mjs"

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
// The seal belongs to the tree, not to the directory being printed: it is the
// committed copy, and its job is to vouch for whichever directory a release
// reads — so a staging copy or a test's copy of native/bin is checked against
// the same record rather than silently missing one.
const sealFile = process.env.CODAR_SEAL_FILE ?? join(buildDir(), "..", BUILD_SEAL)
const dir = resolve(args[0] ?? buildDir())
if (!existsSync(dir)) {
  console.error(`release-digest: no builds in ${dir} (run \`npm run native:all\` first)`)
  process.exit(2)
}
// The directory's own record decides whether its digests may be printed beside
// this tree's source line. Without this the header's claim — "a directory that
// is not the one the gates checked says so rather than pairing two different
// trees" — was only true of a directory with files missing or extra: another
// tree's five builds, all named right, exited 0 and produced a SHA256SUMS that
// stated this source over those bytes (measured 2026-12-16 on a copy of
// native/bin whose manifest named a different source).
const manifestPath = join(dir, BUILD_MANIFEST)
let recorded = null
try {
  recorded = JSON.parse(readFileSync(manifestPath, "utf8"))
} catch (e) {
  console.error(`release-digest: ${dir} carries no usable ${BUILD_MANIFEST} (${e?.code ?? e.message}): these bytes cannot say which source produced them`)
  process.exit(2)
}
const mine = sourceHash()
if (recorded?.sourceHash !== mine) {
  console.error(`release-digest: ${dir} was built from another source (${String(recorded?.sourceHash ?? "none").slice(0, 12)}…, this tree is ${mine.slice(0, 12)}…)`)
  process.exit(2)
}
console.log(`source ${mine}`)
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
  const got = sha256Of(file)
  if (!got) {
    problems.push(`${name} cannot be read`)
    continue
  }
  // the manifest's own digest, so a mixed directory (a fresh build beside last
  // week's manifest) is caught here and not only by build-native --check
  const want = recorded?.builds?.[name]?.sha256
  // The same rule build-native --check keeps: an entry the manifest does not
  // hold is nothing saying these bytes came from this tree, and printing their
  // digest as a release fact is how a deleted entry beside a modified binary
  // passed (2026-12-22 review).
  if (!want) problems.push(`${name} is not in its ${BUILD_MANIFEST}`)
  else if (got !== want) problems.push(`${name} is not the build ${BUILD_MANIFEST} recorded (${got.slice(0, 12)}… vs ${want.slice(0, 12)}…)`)
  // and the inspection `--check --strict` makes of the same file: a build that
  // is not executable, or whose header, architecture or embedded fingerprint
  // is another target's, printed a digest here while `--check` refused it
  // (2026-12-22 re-review)
  // with the source's clock as `--check` asks it, so a build older than the
  // source it claims to come from is refused here too, not only there
  // (2026-12-22 re-review)
  const row = inspectTarget(dir, buildTargets.find((t) => binaryName(t) === name), newestSourceMtime())
  if (row.state !== "present") problems.push(`${name} ${row.reason ?? "is not a build of this target"}`)
}
for (const name of present) if (!expected.includes(name)) problems.push(`${name} is not one of the five`)
if (problems.length) {
  console.error(`release-digest: ${dir} is not this tree's set of five:\n  ${problems.join("\n  ")}`)
  process.exit(2)
}
// The committed half, and it runs last so a directory with a *named* fault
// reports that fault first. native/bin is gitignored and its builds.json sits
// beside the bytes it vouches for: a lane flipped a byte in two builds, wrote the
// new sha256 back into that manifest, and this script printed a SHA256SUMS naming
// this source over the tampered bytes while --check --strict, --buildinfo,
// native-packages --check and the tarball gate's install half all passed
// (2026-12-31 review). builds.lock.json is the copy that is committed, and the
// diff of a committed file is the alarm: what it removes is a quiet local tamper.
// It is no defence against a commit that changes both — nothing local is — and
// once 0.3.5 is published the registry's own integrity (native-packages) is the
// outside anchor for the bytes that shipped.
const sealed = sealProblems(dir, mine, buildTargets.map(binaryName), sealFile)
if (sealed.length) {
  console.error(`release-digest: ${dir} is not what ${sealFile} says:\n  ${sealed.join("\n  ")}`)
  process.exit(2)
}
for (const name of expected) console.log(`${sha256Of(join(dir, name))}  ${name}`)

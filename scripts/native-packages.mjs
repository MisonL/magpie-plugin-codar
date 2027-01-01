// native-packages.mjs: the platform packages the five proxy builds ship in.
//
// One package per build, not five builds in one package. The proxy is a static
// Go binary about 6 MB each, and every install of the old single package
// carried all five — 32.0 MB unpacked (npm 12.2.1, 0.2.4) — while one of them
// is ever run. Each platform's build now travels in its own package —
// magpie-plugin-codar-<os>-<cpu>, with os and cpu spelled the way npm and bun
// match them (see native/binary-name.mjs) — and the main package names all
// five in optionalDependencies, so a package manager installs the one that
// fits the machine and skips the rest. Measured 2026-11-15 on bun 1.4.4 and
// npm 12.2.1: from a tarball or from the registry, each installs exactly the
// matching package (bun before this was checked with @esbuild's own platform
// packages). Installing one here cannot be tested against the main package:
// a `file:` optionalDependencies entry is not filtered by platform at all, and
// bun installs every one of them.
//
// Nothing runs at install time: the main package finds the build by resolving
// the package it was given (lib/native.mjs binaryPath). That is the only shape
// that works for both package managers — bun blocks postinstall scripts of
// packages it does not trust (measured 2026-11-15), so a package that fetched
// or placed its build in an install script would silently have no proxy.
//
// This module is that packaging as functions: stage a platform package per
// target, check what has been staged, and say what the main package's manifest
// must carry for the packages to be reached.

import { spawnSync } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

// The names a platform package gets come from one file, which the runtime
// lookup uses to find these same packages: npm refuses a cpu it does not
// recognize (`cpu:["amd64"]` is EBADPLATFORM, npm 12.2.1, measured 2026-11-15)
// while bun ignores the field, and a second copy of the rule here is how the
// staged name and the resolved name came to differ (2026-12-22 review).
import { binaryFile, packageCpu, packageName } from "../native/binary-name.mjs"
import { artifactProblems, binaryName, buildDir, buildInfoOf, buildTargets, checkTargets, executableMagic, manifestProblems, newestSourceMtime, sourceHash } from "./build-native.mjs"

// verifyArtifacts is the release door's own reading of each build: the Go
// record says which program it is, for which platform, by which toolchain and
// with which TLS defaults; the manifest says the bytes are the ones this tree
// built. Empty means every target answered. A machine without Go cannot be
// asked, and publishing without asking is what this closes.
const verifyArtifacts = (dir) => {
  const out = []
  for (const t of buildTargets) {
    const name = binaryName(t)
    const got = buildInfoOf(join(dir, name))
    if (got === null) return [`\`go\` is not on PATH; it is what reads a build's own record`]
    const wrong = artifactProblems(got, t)
    if (wrong.length) out.push(`${name} ${wrong.join("; ")}`)
    const unsure = manifestProblems(dir, t)
    if (unsure.length) out.push(`${name}: ${unsure.join("; ")}`)
  }
  return out
}

// manifestCheck is verifyArtifacts' digest half, on its own: what a build must
// answer to `builds.json` before any gate stages or checks it. The source
// fingerprint is read once for the whole directory.
const manifestCheck = (dir) => {
  const hash = sourceHash()
  return buildTargets.flatMap((t) => {
    const unsure = manifestProblems(dir, t, hash)
    return unsure.length ? [`${binaryName(t)}: ${unsure.join("; ")}`] : []
  })
}

// Every target, in the order scripts/build-native.mjs builds them: the build
// table is the one authority for what exists, so this package layout cannot
// list a platform the build does not make. build-native.mjs must not import
// this module back — the table flows one way.
export const platformPackages = (targets = buildTargets) =>
  targets.map((t) => ({
    name: packageName(t.os, t.arch),
    os: t.os,
    cpu: packageCpu(t.arch),
    file: binaryFile(t.os, t.arch),
  }))

const readManifest = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return null
  }
}

// stagePackages writes one package per target into out, each holding its build
// at bin/<file> with the executable bit an npm tarball will keep (a build that
// arrives without it cannot be spawned, which is how the 0.2.1 tarball failed
// its own gate), and answers what it wrote. A build missing from bin is an
// error: a package staged without one would install and then have no proxy.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
export const repoLicense = () => join(repoRoot, "LICENSE")

export function stagePackages({ bin, out, version, targets = buildTargets, licensePath = repoLicense() }) {
  const staged = []
  for (const p of platformPackages(targets)) {
    const source = join(bin, p.file)
    if (!existsSync(source) || statSync(source).size < 4096) throw new Error(`${p.name}: no build at ${source}; run npm run native:all first`)
    const dir = join(out, p.name)
    const dest = join(dir, "bin", p.file)
    // a staging directory that outlived its release would otherwise ship its
    // stale files beside this build: npm packs what is there, not what was
    // just copied. The whole package directory is this release's to write.
    rmSync(dir, { recursive: true, force: true })
    // mkdirSync honours the umask, so a release packed under umask 000 staged a
    // package directory that anyone on the machine could write into, and only the
    // binary inside it was pinned (2027-01-01 review). A platform package is what
    // npm installs and what the plugin later spawns from.
    mkdirSync(join(dir, "bin"), { recursive: true, mode: 0o755 })
    chmodSync(dir, 0o755)
    chmodSync(join(dir, "bin"), 0o755)
    copyFileSync(source, dest)
    chmodSync(dest, 0o755)
    // The copy keeps this machine's mode for the *source*; a build that arrived
    // group- or world-writable (a permissive umask, a volume that honours nothing)
    // would otherwise be shipped that way (2027-01-01 review).
    // The package states MIT and its tarball used to carry no text of it: a
    // platform package is what npm actually installs, so the license has to
    // travel with it (2026-11-27 review).
    // from the repository, not from two levels above `bin`: CODAR_NATIVE_OUT
    // may put the builds anywhere, and staging a temp tree used to look for a
    // licence that is not there (2026-11-28 review)
    if (licensePath && existsSync(licensePath)) copyFileSync(licensePath, join(dir, "LICENSE"))
    const manifest = {
      name: p.name,
      version,
      description: `The Codar desktop transport for magpie-plugin-codar on ${p.os}/${p.cpu}. Install magpie-plugin-codar; this package is chosen for you.`,
      license: "MIT",
      os: [p.os],
      cpu: [p.cpu],
      files: ["bin", "LICENSE"],
    }
    writeFileSync(join(dir, "package.json"), JSON.stringify(manifest, null, 2) + "\n")
    chmodSync(join(dir, "package.json"), 0o644)
    staged.push({ ...p, dir })
  }
  return staged
}

// checkPackages reports each staged package as "present" or "broken" with a
// reason: the manifest names the package and the release's version, its os and
// cpu are npm's spelling of the target, and a non-empty executable build is
// there. The version is the argument rather than read off the main package, so
// a caller checking a different version sees every package drift at once.
export function checkPackages({ dir, version, targets = buildTargets, bin = null }) {
  return platformPackages(targets).map((p) => {
    const where = join(dir, p.name)
    const manifest = readManifest(join(where, "package.json"))
    if (!manifest) return { name: p.name, state: "broken", reason: "no package.json" }
    // The licence travels with the package whatever its manifest claims:
    // staging states MIT, and a manifest that omits the field must not turn
    // the missing text into a pass. Asked of the package itself, not of
    // wherever staging happens to sit: a temporary staging tree used to
    // resolve ../../LICENSE to /tmp and skip the check (2026-11-28 review).
    if (!existsSync(join(where, "LICENSE"))) {
      return { name: p.name, state: "broken", reason: "no LICENSE beside the build" }
    }
    // The manifest's file list is what npm packs. A list that does not carry
    // bin and LICENSE ships a package npm installs and the runtime cannot
    // spawn, or the licence text the manifest promises without it — and the
    // check used to read neither field (2026-12-20 review).
    const packed = Array.isArray(manifest.files) ? manifest.files : []
    if (!packed.includes("bin") || !packed.includes("LICENSE")) {
      return { name: p.name, state: "broken", reason: `files ${JSON.stringify(manifest.files)} does not carry bin and LICENSE` }
    }
    if (manifest.name !== p.name) return { name: p.name, state: "broken", reason: `its manifest names ${manifest.name}` }
    if (manifest.version !== version) return { name: p.name, state: "broken", reason: `version ${manifest.version}, the release is ${version}` }
    if (JSON.stringify(manifest.os) !== JSON.stringify([p.os]) || JSON.stringify(manifest.cpu) !== JSON.stringify([p.cpu])) {
      return { name: p.name, state: "broken", reason: `os/cpu ${JSON.stringify(manifest.os)}/${JSON.stringify(manifest.cpu)}, want ${JSON.stringify([p.os])}/${JSON.stringify([p.cpu])}` }
    }
    // The same question one level up, which the round that wrote the rule below did not
    // ask of itself: `bin` may be the link, and then the "staged file" inside it is a file
    // in somebody else's directory — a private tree holding one clean build read `present`
    // (2027-01-01 review, the lane that turned this repository's own "a gate file behind a
    // link is not a gate" rule onto the staged package). npm packs the link's target.
    // A *missing* directory is not this arm's business: the reason below already names it,
    // and an earlier arm that swallows ENOENT turns that sentence into "cannot be lstat'ed"
    // and leaves its own branch unreachable (2027-01-01 re-review, measured by removing
    // each directory and reading which reason the gate gives).
    for (const [label, up] of [["package directory", where], ["bin directory", join(where, "bin")]]) {
      let walk
      try {
        walk = lstatSync(up)
      } catch (err) {
        // A missing `bin` is the directory's own trouble and says so: falling through here
        // reports `bin/<file> missing`, which is the file-level sentence for a package that
        // has no directory at all, and leaves this gate's `no bin directory` reason (and any
        // row about it) unreachable (2027-01-01 re-review, measured by removing each one).
        if (err?.code === "ENOENT") {
          if (label === "bin directory") return { name: p.name, state: "broken", reason: "no bin directory" }
          continue
        }
        return { name: p.name, state: "broken", reason: `the ${label} cannot be lstat'ed` }
      }
      if (walk.isSymbolicLink()) return { name: p.name, state: "broken", reason: `the ${label} is a link, not a staged directory` }
    }
    let stat
    try {
      stat = statSync(join(where, "bin", p.file))
    } catch {
      return { name: p.name, state: "broken", reason: `bin/${p.file} missing` }
    }
    // A staged build is a file the packer will copy, not a pointer: `statSync`
    // follows a link, and npm packs the target's bytes from wherever it points,
    // so a symlink read as the platform's build (2026-12-31 review, from the same
    // shape --check already refuses in native/bin).
    let self
    try {
      self = lstatSync(join(where, "bin", p.file))
    } catch {
      return { name: p.name, state: "broken", reason: `bin/${p.file} cannot be lstat'ed` }
    }
    if (!self.isFile()) return { name: p.name, state: "broken", reason: `bin/${p.file} is a link, not a staged file` }
    // And the directory holds exactly that one file. A second build next to it
    // is packed too — npm packs the whole `bin` entry — so a linux binary
    // riding along in the darwin package passed the check (measured: the pack
    // grew by 6.2 MB) while `--check` still said `present` (2026-12-31 review).
    let binRows = []
    try {
      binRows = readdirSync(join(where, "bin"))
    } catch {
      return { name: p.name, state: "broken", reason: "no bin directory" }
    }
    const extra = binRows.filter((n) => n !== p.file)
    if (extra.length) return { name: p.name, state: "broken", reason: `bin holds ${extra.join(", ")} beside ${p.file}` }
    if (stat.size < 4096) return { name: p.name, state: "broken", reason: `bin/${p.file} only ${stat.size} bytes` }
    if (process.platform !== "win32" && (stat.mode & 0o111) === 0) return { name: p.name, state: "broken", reason: `bin/${p.file} not executable` }
    // The mirror of the exec-bit question, and the reason it is asked *here* rather
    // than left to `build-native --check`: this gate reads `native/packages`, and a
    // chmod 777 on a staged binary was reported `present` while the build beside it
    // stayed clean, because `--check` never looks inside a staged package
    // (2027-01-01 review). Windows again reports 0o666 for any writable file, so the
    // question is asked of platforms that can answer it.
    if (process.platform !== "win32" && (stat.mode & 0o022) !== 0) {
      return { name: p.name, state: "broken", reason: `bin/${p.file} is mode ${(stat.mode & 0o777).toString(8)}, writable by group or other` }
    }
    // With the build directory in hand, the staged file must BE that build:
    // staging copies, so anything else is a package carrying bytes the strict
    // check never saw (a stale file left in the staging tree from an earlier
    // version, or a hand edit). Size and mode alone passed all of those
    // (2026-11-27 review).
    // Even without the build directory, the file must start like a build for
    // this platform: existence, size and mode accepted a linux ELF under a
    // darwin package, and the only thing that noticed was a comparison with a
    // tree the caller may not have (2026-11-29 review).
    if (!bin) {
      let head
      try {
        head = readFileSync(join(where, "bin", p.file)).subarray(0, 4)
      } catch (e) {
        return { name: p.name, state: "broken", reason: `bin/${p.file} could not be read: ${e.message}` }
      }
      const want = executableMagic[p.os] ?? []
      if (want.length && !want.some((m) => head.subarray(0, m.length).equals(m))) {
        return { name: p.name, state: "broken", reason: `bin/${p.file} does not start like a ${p.os} executable` }
      }
    }
    if (bin) {
      try {
        const want = readFileSync(join(bin, p.file))
        const got = readFileSync(join(where, "bin", p.file))
        if (Buffer.compare(want, got) !== 0) return { name: p.name, state: "broken", reason: `bin/${p.file} is not the build in ${bin}` }
      } catch (e) {
        return { name: p.name, state: "broken", reason: `bin/${p.file} could not be compared with the build: ${e.message}` }
      }
    }
    return { name: p.name, state: "present" }
  })
}

// packsBuilds says a `files` entry puts native/bin in the main package. npm
// reads these as globs over the tree (a trailing "/**" and a bare directory both
// include everything under it), and "./native/bin" is the same path spelled the
// way people write it.
const packsBuilds = (entry) => {
  const said = String(entry ?? "")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "")
    .replace(/\/\*.*$/, "")
  // Everything npm can pull the builds in from: the whole native tree, the
  // build directory under any suffix (native/bin-win, native/bin-arm64), a
  // file glob inside it, and the staged platform packages themselves
  // (2026-11-28 review: only the exact "native/bin" used to be refused).
  if (said === "native" || said.startsWith("native/")) {
    return said === "native" || /^native\/(?:bin|packages)(?:$|[-/])/.test(said)
  }
  return false
}

// mainPackageProblems lists what a main-package manifest gets wrong about the
// platform packages, in words: every package named, each at exactly the
// release's version (a range lets the two drift apart, and a package at
// another version is one nobody asked for), and none of the builds in the
// package itself — five builds shipped twice is the size this replaced.
export function mainPackageProblems(manifest, targets = buildTargets) {
  const problems = []
  const optional = manifest.optionalDependencies ?? {}
  for (const p of platformPackages(targets)) {
    const at = optional[p.name]
    if (at === undefined) problems.push(`${p.name} is not in optionalDependencies`)
    else if (at !== manifest.version) problems.push(`${p.name} is pinned to ${at}; an exact ${manifest.version} is what installs with the main package`)
  }
  const groups = manifest.bundleDependencies ?? manifest.bundledDependencies
  // npm accepts a list or an object of names; both bundle what they name
  const named = Array.isArray(groups) ? groups : groups && typeof groups === "object" ? Object.keys(groups).filter((k) => groups[k]) : []
  if (named.some((g) => platformPackages(targets).some((p) => p.name === g))) {
    problems.push("a platform package is bundled into the main package")
  }
  const files = manifest.files ?? []
  // Every spelling npm packs the same directory from: "./native/bin",
  // "native/bin/**", "native", "native/**" all put the builds in the main
  // package, and only the bare exact string used to be refused
  // (2026-11-27 review).
  if (files.some((f) => packsBuilds(f))) {
    problems.push("files names native/bin: the builds are the platform packages' now, and five shipped twice is the size this replaced")
  }
  return problems
}

// ---- the command a release runs --------------------------------------------

const here = dirname(fileURLToPath(import.meta.url))
const pkgRoot = join(here, "..")
// staged is where a release writes the five packages before publishing them.
// Not `files`, not committed: a release stages it, publishes it, and leaves it
// (git ignores native/packages, as it ignores native/bin).
const staged = join(pkgRoot, "native", "packages")

// stageFromTree stages every package at the version the main package declares,
// and refuses when the main package's own manifest would not reach them.
export function stageFromTree({ out = staged } = {}) {
  const manifest = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"))
  const problems = mainPackageProblems(manifest)
  if (problems.length) throw new Error(`package.json: ${problems.join("; ")}`)
  return stagePackages({ bin: buildDir(pkgRoot), out, version: manifest.version })
}

// The command:
//   node scripts/native-packages.mjs            stage the five packages
//   node scripts/native-packages.mjs --check    report what has been staged
//                                               (exit 1 unless all five are
//                                               staged at the main version)
//   node scripts/native-packages.mjs --publish  stage, then publish each with
//                                               npm publish --access public
// A release publishes the platform packages before the main package: their
// exact versions are what its optionalDependencies name, and npm refuses a
// dependency it cannot find.
function main(argv) {
  const args = new Set(argv)
  const unknown = [...args].filter((a) => a !== "--check" && a !== "--publish" && a !== "--stage")
  if (unknown.length) {
    console.error(`native-packages: unrecognized argument ${unknown.join(" ")} (try --check, --stage or --publish)`)
    return 2
  }
  // One action per call. `--publish --check` published nothing and exited 0 —
  // the worst verdict of the lot, since the next step ships a main package
  // whose optionalDependencies name platform packages nothing uploaded
  // (2026-12-13 review).
  if (args.size > 1) {
    console.error(`native-packages: one of --check, --stage or --publish per call (got ${[...args].join(" ")})`)
    return 2
  }
  const manifest = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"))
  // The manifest is part of what "ready to publish" means: a package.json
  // whose optionalDependencies no longer name a platform package installs
  // without the proxy, and the staged set being complete does not show that.
  const problems = mainPackageProblems(manifest)
  if (problems.length) {
    for (const p of problems) console.error(`package.json: ${p}`)
  }
  // The builds are gated for --check too: it is the command CONTRIBUTING says
  // to run before tagging, and a staged set of five packages built from stale
  // sources read as "ready" (2026-11-26 review). Refusing here is the same
  // answer `npm publish`'s own strict check gives one step later, just before
  // anything irreversible.
  const builds = checkTargets(buildDir(pkgRoot), newestSourceMtime())
  const brokenBuilds = builds.filter((r) => r.state !== "present")
  // The manifest is the cheap half of the release door: it needs no toolchain,
  // and it is what tells a build whose bytes are not the ones `builds.json`
  // recorded from one that merely has the right magic, size and marker string.
  // --check --strict and release-digest both read it; --stage and --check did
  // not, so an appended chunk passed the staged gate and only --publish refused
  // it, and a package staged from that directory can be published by hand
  // (2026-12-23 review).
  const unrecorded = manifestCheck(buildDir(pkgRoot))
  // --stage writes the five packages and stops: a CI job that checks the
  // staged set has to build it first, and a bare `--check` on a checkout with
  // no staging tree reported every package "broken: no package.json"
  // (2026-11-28 review).
  if (args.has("--stage")) {
    if (problems.length) return 1
    if (unrecorded.length) {
      console.error(`native-packages: ${unrecorded.join("; ")}; run \`npm run native:all\` first`)
      return 1
    }
    if (brokenBuilds.length) {
      console.error(`native-packages: ${brokenBuilds.map((r) => `${r.name} ${r.reason ?? "no build"}`).join("; ")}; run \`npm run native:all\` first`)
      return 1
    }
    const wrote = stagePackages({ bin: buildDir(pkgRoot), out: staged, version: manifest.version })
    for (const p of wrote) console.log(`staged ${p.name}@${manifest.version}`)
    return 0
  }
  if (args.has("--check")) {
    for (const r of brokenBuilds) console.error(`native-packages: ${r.name} ${r.reason ?? "no build"}`)
    if (brokenBuilds.length) console.error("native-packages: run `npm run native:all` first")
    for (const why of unrecorded) console.error(`native-packages: ${why}`)
    const rows = checkPackages({ dir: staged, version: manifest.version, bin: buildDir(pkgRoot) })
    for (const r of rows) console.log(r.state === "present" ? `present ${r.name}@${manifest.version}` : `broken ${r.name}: ${r.reason}`)
    return problems.length || brokenBuilds.length || unrecorded.length || rows.some((r) => r.state !== "present") ? 1 : 0
  }
  if (problems.length) return 1
  // The builds are gated before anything is staged: --publish is the one step
  // whose result cannot be replaced or withdrawn (npm refuses to overwrite a
  // version), and it used to check only that a file of the right name was big
  // enough — a build for the wrong machine, or one older than the source it
  // names, would have been staged and published five times over before
  // `npm publish`'s own strict check refused the main package.
  if (brokenBuilds.length) {
    console.error(`native-packages: ${brokenBuilds.map((r) => `${r.name} ${r.reason ?? "no build"}`).join("; ")}; run \`npm run native:all\` first`)
    return 1
  }
  // An upload cannot be withdrawn, and the checks above read a file's shape
  // and its source string: the review of 2026-11-27 showed five 6 KB files of
  // magic bytes and a marker passing every one of them, because the record and
  // the digest were somebody else's step. They are this step's now.
  const unverified = verifyArtifacts(buildDir(pkgRoot))
  if (unverified.length) {
    console.error(`native-packages: ${unverified.join("; ")}`)
    return unverified.some((why) => /is not on PATH/.test(why)) ? 2 : 1
  }
  const wrote = stageFromTree()
  for (const p of wrote) console.log(`staged ${p.name}@${manifest.version} -> ${p.dir}`)
  if (!args.has("--publish")) return 0
  const rows = checkPackages({ dir: staged, version: manifest.version, bin: buildDir(pkgRoot) })
  const bad = rows.filter((r) => r.state !== "present")
  if (bad.length) {
    console.error(`native-packages: ${bad.map((r) => `${r.name} ${r.reason}`).join("; ")}`)
    return 1
  }
  // Before the first upload: a version any of these already has cannot be
  // replaced, and a run that stops half way leaves the rest of the version
  // behind it. Asking first turns that into one message with nothing published.
  const digests = {}
  const already = took(wrote, manifest.version, { integrities: digests })
  const plan = publishPlan(wrote, already, digests, (name) => packIntegrity(join(staged, name)))
  if (plan.conflicts.length) {
    console.error(
      `native-packages: ${plan.conflicts
        .map((c) => `${c.name} already has another tarball under ${manifest.version} (registry ${String(c.got).slice(0, 20)}…, this build ${String(c.want).slice(0, 20)}…)`)
        .join("; ")}; npm cannot replace it — bump the version`,
    )
    return 1
  }
  // A run that stopped half way left the packages it had published behind it,
  // and re-running the same version used to refuse everything. The packages
  // the registry holds with these bytes are done; the rest are published now
  // (2026-11-28 review).
  if (plan.skip.length) console.log(`already published with this build's digest: ${plan.skip.join(", ")}`)
  if (plan.unverified.length) {
    // Stop rather than claim a comparison that never happened: an operator must see that this
    // run did not check what the registry holds.
    throw new Error(
      `native-packages: ${plan.unverified.join(", ")} is already in the registry and this build's digest could not be read ` +
        "(npm not on PATH, a locked npm cache, or a new npm pack --json shape). Nothing was compared and nothing published; " +
        "make npm answer and re-run, or verify the published integrity by hand.",
    )
  }
  // Before anything is uploaded: the binary has to ship executable. Read from
  // the tarball npm would write, not from this machine's stat, so a release made
  // on Windows is asked the same question as one made here (2026-12-31 review).
  const modes = modeProblems(wrote.map((p) => ({ name: p.name, file: `bin/${p.file}`, mode: packModes(p.dir, `bin/${p.file}`) })))
  if (modes.length) {
    console.error(`native-packages: nothing was published:`)
    for (const m of modes) console.error(`  ${m}`)
    return modes.some((m) => m.includes("npm did not say")) ? 2 : 1
  }
  for (const p of wrote.filter((p) => plan.pending.includes(p.name))) {
    // --access public: a scoped name defaults to private, and these are
    // unscoped, but the flag is what npm documents for a first publish.
    // npm is npm.cmd on Windows, and a bare spawn does not look for .cmd
    // extensions at all: the publish loop would fail on its first package with
    // no name in the message. The shell path passes the command as one string,
    // for the same reason the tarball gate does.
    const argv = ["publish", "--access", "public"]
    const shell = process.platform === "win32"
    const out = shell
      ? spawnSync(["npm", ...argv].map((a) => (String(a).includes(" ") ? `"${a}"` : a)).join(" "), { cwd: p.dir, stdio: "inherit", shell: true })
      : spawnSync("npm", argv, { cwd: p.dir, stdio: "inherit" })
    if (out.status !== 0) {
      // A publish can fail after the registry took it — npm reports an error
      // it met while writing, and the packument lags the write by a moment.
      // Asking again is what tells "it is there, the client was wrong" (carry
      // on with the next package) from "nothing landed" (stop, bump).
      const expect = packIntegrity(p.dir)
      if (!expect) console.warn(`native-packages: ${p.name}: no local tarball digest (npm pack --dry-run --json did not answer); the registry answer cannot be compared with this build`)
      if (landed(p.name, manifest.version, { expect })) {
        console.log(`published ${p.name}@${manifest.version} (the client exited ${out.status}, the registry has it)`)
        continue
      }
      console.error(
        `native-packages: publishing ${p.name} failed (exit ${out.status})${landed.why ? `: ${landed.why}` : ""}; the packages before it are published, and this version cannot be completed — bump the version for the rest`,
      )
      return 1
    }
  }
  // What the registry holds at this version when the loop is done: every
  // package must be there, with these bytes. A version that is half published
  // is one nobody can install, and the run says so instead of leaving it to
  // the first user.
  const after = {}
  const listed = took(wrote, manifest.version, { integrities: after })
  const missing = wrote.map((p) => p.name).filter((n) => !listed.includes(n))
  if (missing.length) {
    console.error(`native-packages: the registry does not list ${missing.join(", ")} at ${manifest.version}; the version is half published — bump it`)
    return 1
  }
  const differ = wrote.filter((p) => {
    const want = packIntegrity(p.dir)
    const got = after[p.name] ?? ""
    return want && got && want !== got
  })
  if (differ.length) {
    console.error(`native-packages: the registry holds another tarball for ${differ.map((p) => p.name).join(", ")} at ${manifest.version}`)
    return 1
  }
  console.log(`published ${wrote.length} package(s) at ${manifest.version}`)
  return 0
}

// packIntegrity is the sha512 integrity of the tarball npm would upload from a
// staged package, read from `npm pack --dry-run --json` (it hashes the file it
// would write, and writes nothing). An answer this cannot read is "" — the
// publish fallback then checks the version alone, as before, rather than
// refusing a release over a tool that did not speak.
// packedOf reads what `npm pack --dry-run --json` says about one staged
// package: its integrity and, since 2026-12-31, the mode each file would ship
// with. The mode is the half the exec-bit question needs. `checkPackages` asks
// the file's own mode and skips the question on Windows, because a Windows
// `stat` mode means nothing here — which left the actual failure unguarded: a
// release made on Windows would have staged all five builds without an exec bit
// in the tarball, which is the 0.2.1 bug the chmod in stagePackages exists to
// prevent, and no check would have said so. npm records the mode it packs, and
// that is the same on every platform, so the publish path now reads it from
// there. An npm that does not answer is "" / null, and the publish refuses.
const packedOf = (dir) => {
  const argv = ["pack", "--dry-run", "--json"]
  const shell = process.platform === "win32"
  const out = shell
    ? spawnSync(["npm", ...argv].join(" "), { cwd: dir, encoding: "utf8", shell: true })
    : spawnSync("npm", argv, { cwd: dir, encoding: "utf8" })
  if (out.status !== 0) return null
  try {
    const said = JSON.parse(String(out.stdout ?? "").trim())
    const one = Array.isArray(said) ? said[0] : said
    return one ?? null
  } catch {
    return null
  }
}

// modeProblems is the guard as a question, so a row can ask it about a tarball
// this machine cannot build: an exec bit is what the runtime needs, and "npm did
// not say" is not "npm said it is fine".
export const modeProblems = (rows) => {
  const problems = []
  for (const { name, file, mode } of rows) {
    if (mode === null || mode === undefined) problems.push(`${name}: npm did not say what mode ${file} ships with`)
    else if ((mode & 0o111) === 0) problems.push(`${name}: ${file} would ship at ${(mode & 0o777).toString(8)}, without an exec bit`)
  }
  return problems
}

export const packModes = (dir, file) => {
  const one = packedOf(dir)
  const rows = Array.isArray(one?.files) ? one.files : []
  const hit = rows.find((r) => String(r?.path ?? "").replace(/^\//, "") === file)
  if (!hit) return null
  const mode = typeof hit.mode === "number" ? hit.mode : Number.parseInt(String(hit.mode ?? ""), 8)
  return Number.isFinite(mode) ? mode : null
}

export const packIntegrity = (dir) => {
  const argv = ["pack", "--dry-run", "--json"]
  const shell = process.platform === "win32"
  const out = shell
    ? spawnSync(["npm", ...argv].join(" "), { cwd: dir, encoding: "utf8", shell: true })
    : spawnSync("npm", argv, { cwd: dir, encoding: "utf8" })
  if (out.status !== 0) return ""
  try {
    const said = JSON.parse(String(out.stdout ?? "").trim())
    // npm 9 answers an array of entries; npm 10+ answers an object keyed by
    // package name (measured with npm 12.2.3 on 2026-11-28)
    const one = Array.isArray(said) ? said[0] : said?.integrity ? said : Object.values(said ?? {})[0]
    return typeof one?.integrity === "string" ? one.integrity : ""
  } catch {
    return ""
  }
}

// publishPlan says what a --publish run still has to do, given what the
// registry already has at this version. A package the registry holds with THIS
// build's digest is done (a previous run published it and stopped, and the
// version cannot be published again); one it holds with another digest is a
// conflict nothing can repair (npm refuses to overwrite a version), and the run
// stops before uploading anything. A registry that states no digest is answered
// on the version alone, as landed() is (2026-11-28 review). What may NOT be read as a match is
// our own side being unreadable: packIntegrity returns "" when npm is not on PATH, when
// npm pack --dry-run fails (this repository's own cache-lock note) or when npm changes its JSON
// shape — and a run that computed no digest reported "already published with this build's digest"
// over whatever bytes the registry held, calling somebody else's build ours (2026-12-31 review).
// An unreadable local digest is unverified, and the publish stops on it.
export const publishPlan = (wrote, taken, digests, integrityOf = () => "") => {
  const skip = []
  const conflicts = []
  const unverified = []
  for (const name of taken) {
    const want = integrityOf(name) || ""
    const got = (digests ?? {})[name] ?? ""
    if (!want) {
      // Nothing to compare with. The version cannot be published again, but no run may say the
      // bytes already there are these bytes.
      unverified.push(name)
      continue
    }
    if (got && want !== got) conflicts.push({ name, got, want })
    else skip.push(name)
  }
  const held = [...skip, ...unverified]
  return {
    skip,
    conflicts,
    unverified,
    pending: wrote.map((p) => p.name).filter((name) => !held.includes(name)),
  }
}

// landed asks whether a version is really in the registry after a publish
// said it failed. A registry answers a moment behind the write, so the answer
// is asked for a few times with a pause between; an unreachable registry is
// no evidence either way and does not count as a pass.
export const landed = (name, version, { tookFn = took, attempts = 4, pauseMs = 1500, expect = "" } = {}) => {
  landed.why = ""
  for (let i = 0; i < attempts; i++) {
    try {
      // took() writes each version's stated digest into the object it is given;
      // the array it answers carries only names. Reading `.integrity` off the
      // array made the comparison below unanswerable and every publish
      // "landed" (2026-11-28 review).
      const digests = {}
      const found = tookFn([{ name }], version, { integrities: digests })
      if (found.length) {
        if (!expect) return true
        // The version is there — but "there" is a name, and the tarball under
        // it is what a person installs: a registry that answered with another
        // digest published something else under this version, which npm
        // cannot take back (2026-11-27 review).
        // only the digests `took` was handed: `found` is an array of names and
        // never carried an `.integrity`, so reading one there was a fallback
        // that always answered undefined (2026-11-29 review)
        const got = digests[name] ?? ""
        if (got && got === expect) return true
        if (got && got !== expect) {
          landed.why = `the registry has ${got.slice(0, 24)}… under ${version}, not this build's ${String(expect).slice(0, 24)}…`
          return false
        }
        // a registry that states no integrity cannot be compared: the version
        // is there, which is all this can say
        return true
      }
    } catch {
      // keep asking: a preflight that cannot reach the registry proves nothing
    }
    if (i + 1 < attempts) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauseMs)
  }
  return false
}

// took names the packages in wrote that the registry already has at version.
// It reads the packument over HTTPS rather than shelling out to `npm view`:
// npm is npm.cmd on Windows, where spawnSync finds it only through a shell,
// and the version the registry was asked about came back wrong that way. A
// packument is the registry's own answer, the same one `npm view` reads.
export function took(wrote, version, { registry = process.env.npm_config_registry || "https://registry.npmjs.org", integrities = null } = {}) {
  const taken = []
  const base = registry.replace(/\/$/, "")
  for (const p of wrote) {
    // The child has its own clock and redirect cap; this one bounds even a
    // child that never reaches them (a loader error, a runtime that hangs).
    // A preflight that cannot get an answer must stop the publish it stands
    // in front of, not pass it with "a version nobody could ask about".
    const got = spawnSync(process.execPath, ["-e", readPackument, `${base}/${p.name}`, p.name], { encoding: "utf8", timeout: 30000 })
    if (got.error || got.status !== 0) {
      throw new Error(`${p.name}: the registry at ${base} could not be asked (${got.error?.message ?? `the child exited ${got.status}`}); nothing was published`)
    }
    let doc
    try {
      doc = JSON.parse(String(got.stdout ?? "").trim().split("\n").at(-1))
    } catch {
      doc = undefined
    }
    if (!doc) throw new Error(`${p.name}: the registry at ${base} did not answer with a version list; nothing was published`)
    if (doc.error && doc.error !== 404) throw new Error(`${p.name}: the registry answered ${doc.error}`)
    // versions is an array of the published versions, as the child printed it.
    if (Array.isArray(doc?.versions) && doc.versions.includes(version)) {
      taken.push(p.name)
      if (integrities && typeof doc?.integrity?.[version] === "string" && doc.integrity[version]) integrities[p.name] = doc.integrity[version]
    }
  }
  return taken
}

// readPackument runs in a child process as a script: a small program rather
// than a chain of synchronous calls, so the archive is decompressed off the
// main thread's stack. It prints {versions: [...]} or {error: status|message}.
// A redirect chain has a limit and every request a clock: a registry that
// points at itself is not an answer, and a preflight that never returned
// would hold the publish it stands in front of.
const readPackument = `
const [url, name] = process.argv.slice(1)
const get = (u, hops) => new Promise((resolve, reject) => {
  if (hops > 5) return reject(new Error("the registry redirected more than 5 times"))
  const req = require(u.startsWith("https:") ? "node:https" : "node:http").get(u, (res) => {
    if (res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 307 || res.statusCode === 308) {
      res.resume()
      const next = res.headers.location
      if (!next) return resolve({ status: res.statusCode })
      try { return resolve(get(new URL(next, u).href, hops + 1)) } catch (e) { return reject(e) }
    }
    const chunks = []
    res.on("data", (c) => chunks.push(c))
    res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }))
  })
  req.setTimeout(10000, () => req.destroy(new Error("the registry did not answer within 10 s")))
  req.on("error", reject)
})
get(url, 0).then(({ status, body }) => {
  if (status !== 200) return console.log(JSON.stringify({ error: status }))
  const doc = JSON.parse((body ?? Buffer.alloc(0)).toString("utf8"))
  const versions = Object.keys(doc.versions || {})
  // what the registry says each version's tarball IS, so a caller can compare
  // it with the bytes it meant to upload rather than with the version string
  const integrity = {}
  for (const v of versions) integrity[v] = String(doc.versions[v]?.dist?.integrity ?? "")
  console.log(JSON.stringify({ versions, integrity }))
}).catch((e) => console.log(JSON.stringify({ error: String(e && e.message || e) })))
`

const isMain = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isMain) {
  // A start that cannot run — a package.json that is not JSON, a staged
  // tree it cannot read — is one line in the release run's log, as
  // build-native answers one: the message says what broke. Node's raw
  // stack buried that line under frames.
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (e) {
    console.error(`native-packages: ${e?.message ?? e}`)
    process.exitCode = 1
  }
}

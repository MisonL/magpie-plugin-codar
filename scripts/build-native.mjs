// build-native.mjs builds codar-proxy for every platform the plugin ships to.
//
// The proxy has to come from the same Go toolchain as the Codar desktop
// sidecar for its TLS and HTTP/2 handshakes to be the sidecar's: the macOS and
// Linux sidecars are Go 1.24.3 builds with no DefaultGODEBUG, the Windows one
// is a Go 1.26.7 build whose go 1.24 directive leaves it with a go 1.24
// DefaultGODEBUG (read off its `go version -m`). A Go module's go directive
// decides which of the changed GODEBUG defaults (tlsmlkem, tlssha1,
// tlssecpmlkem, ...) are written into the binary, so native/go.mod stays at
// 1.24 for every target and the finished binaries are checked against the
// sidecar's own defaults.
//
// The binaries are not committed (`native/bin` is ignored). A release runs
// `npm run native:all` before staging, so each platform package carries its own
// build (since 0.3.0 the main tarball carries none); a checkout that never ran
// it has no binary, and the plugin falls back to its own fetch there — the suite
// and the tarball gate pass either way.
//
// Usage: node scripts/build-native.mjs [--all] [--check [--strict]] [--buildinfo] [--seal]
//   (no flags)  build the targets this machine can build: its own platform,
//               plus every darwin target on macOS and every linux target on
//               linux (CGO is off, so cross-compiling within an OS is free)
//   --all       build every target
//   --check     report what the binary directory holds, build none
//   --strict    with --check, exit 1 unless every target is present, looks
//               like a build for its platform, and is newer than the proxy's
//               own source (the release gate: a published package must carry
//               all five, a truncated or empty file with the right name must
//               not pass for one, and a build made before the source it
//               names must not ship as that source's)
//
// Environment: GO, to name the go command (default "go"); GO_1_24 and GO_1_26
// to name the 1.24.3 and 1.26.7 toolchains (defaults "go1.24.3" and
// "go1.26.7", fetched by the go command itself when GOTOOLCHAIN=auto);
// CODAR_NATIVE_OUT, to name the directory the builds are written to and
// --check reads (default native/bin).

import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

import { binaryFile } from "../native/binary-name.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..", "native")
// buildDir is where the builds live for every script that reads them — this
// one's --check, native-packages' staging and tarball.mjs's install check —
// and CODAR_NATIVE_OUT moves all of them at once. A check that validated one
// directory while the publish copied another is how a stale build could have
// reached a release line (found by the 2026-11-26 pre-release review).
export const buildDir = (pkgRoot = join(root, "..")) => (process.env.CODAR_NATIVE_OUT ? resolve(pkgRoot, process.env.CODAR_NATIVE_OUT) : join(pkgRoot, "native", "bin"))
const out = buildDir()

const go = process.env.GO || "go"
// The variable is named after the release line, not the patch: GO_1_24 names
// whatever 1.24.x is asked for (the documented spelling). Keying on the full
// "1.24.3" spelled a variable nobody could set.
export const toolchainVariable = (version) => `GO_${version.split(".").slice(0, 2).join("_")}`
export const toolchainFor = (version) => process.env[toolchainVariable(version)] || `go${version}`
const toolchain = toolchainFor

// windowsDefaults is the DefaultGODEBUG the Windows sidecar carries, read off
// Resources/bin/codar.exe in Codar-Setup-0.3.13.exe (`go version -m`). It is
// what go 1.24.0's directive produces when the build tool is Go 1.26.7, so the
// Windows build keeps a go 1.24 directive even though its toolchain is newer:
// tlssecpmlkem=0 alone changes the ClientHello (no X25519MLKEM768 group), and
// matching the sidecar matters more than matching its toolchain's default.
const windowsDefaults =
  "containermaxprocs=0,cryptocustomrand=1,decoratemappings=0,tlssecpmlkem=0,tlssha1=1,updatemaxprocs=0,urlstrictcolons=0,x509sha256skid=0"

// Each target: the platform name the plugin's lookup uses (Node's, so
// "win32"), the build's goos/goarch, the toolchain the sidecar uses there, the
// go directive that toolchain's build needs, and the DefaultGODEBUG the
// finished binary must report — the sidecar's own, or none.
const targets = [
  { os: "darwin", goos: "darwin", arch: "arm64", go: "1.24.3", directive: "1.24.0", godebug: "" },
  { os: "darwin", goos: "darwin", arch: "amd64", go: "1.24.3", directive: "1.24.0", godebug: "" },
  { os: "linux", goos: "linux", arch: "arm64", go: "1.24.3", directive: "1.24.0", godebug: "" },
  { os: "linux", goos: "linux", arch: "amd64", go: "1.24.3", directive: "1.24.0", godebug: "" },
  { os: "win32", goos: "windows", arch: "amd64", go: "1.26.7", directive: "1.24.0", godebug: windowsDefaults },
]

export const binaryName = (t) => binaryFile(t.os, t.arch)
// buildTargets is the table itself, for the suite: which toolchain and which
// GODEBUG defaults each platform's sidecar was built with.
export const buildTargets = targets
const builtIn = (dir) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith("codar-proxy-")) : [])
// buildArgs is what every shipped binary is built with. -trimpath keeps the
// build machine's paths out; -buildvcs=false keeps the VCS stamp out — it is
// on by default, it reads the checkout the build runs in rather than the
// source, and the 0.2.x builds carried vcs.revision=c90d4d9 (v0.1.2) with
// vcs.modified=true because they were made before the 0.2.0 tree. A stamp
// that disagrees with the source is worse than none for a review.
export const buildArgs = (output, hash = sourceHash()) => [
  "build", "-trimpath", "-buildvcs=false",
  // The fingerprint is the gate's evidence that these bytes came from these
  // sources: mtime says when a file was touched, and a copy touches it.
  "-ldflags", `-s -w -X main.sourceHash=${SOURCE_MARKER}${hash}`,
  "-o", output, "./cmd/codar-proxy",
]

// A real build of this program is several megabytes; anything under a page is
// a placeholder, a truncated copy or a text file that happens to have the name.
const minBinaryBytes = 4096

// executableMagic is what a build for each GOOS starts with: a PE image on
// Windows, ELF on Linux, and a little-endian 64-bit Mach-O on macOS (a fat
// archive is accepted too, though these builds are single-arch).
export const executableMagic = {
  windows: [Buffer.from([0x4d, 0x5a])],
  linux: [Buffer.from([0x7f, 0x45, 0x4c, 0x46])],
  darwin: [Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from([0xca, 0xfe, 0xba, 0xbe])],
}

// headerBytes covers the ELF and Mach-O headers plus a PE image's DOS header
// and the NT headers it points at (e_lfanew is usually 0x80).
const headerBytes = 8192

// archOf reads the machines a header names — a set, because a fat archive
// lists one per slice. The four magic bytes above say only "some ELF / PE /
// Mach-O", and both of a platform's builds start with the same ones, so a
// build renamed to the other architecture's file name passed the gate and
// shipped as a binary the plugin cannot exec. These fields differ.
const archOf = (head, goos) => {
  const name = (cpu, one, two) => (cpu === one ? "amd64" : cpu === two ? "arm64" : "")
  if (goos === "linux") {
    // ELF: EI_CLASS at 4 (2 = 64-bit), e_machine at 18, little-endian.
    if (head.length < 20 || head[4] !== 2) return new Set()
    return new Set([name(head.readUInt16LE(18), 0x3e, 0xb7)].filter(Boolean))
  }
  if (goos === "windows") {
    // PE: e_lfanew at 0x3c, then "PE\0\0" and the machine two fields in.
    if (head.length < 0x40) return new Set()
    const at = head.readUInt32LE(0x3c)
    if (at + 6 > head.length || head.toString("latin1", at, at + 4) !== "PE\0\0") return new Set()
    return new Set([name(head.readUInt16LE(at + 4), 0x8664, 0xaa64)].filter(Boolean))
  }
  // Mach-O. These builds are single-arch, but the gate reads a fat archive
  // too: its slices are listed big-endian in its header.
  const arches = new Set()
  if (head.length < 8) return arches
  if (head.readUInt32BE(0) === 0xcafebabe) {
    for (let i = 0, n = Math.min(head.readUInt32BE(4), 8); i < n; i++) {
      const at = 8 + i * 20
      if (at + 4 > head.length) break
      const arch = name(head.readUInt32BE(at), 0x01000007, 0x0100000c)
      if (arch) arches.add(arch)
    }
    return arches
  }
  const arch = name(head.readUInt32LE(4), 0x01000007, 0x0100000c)
  if (arch) arches.add(arch)
  return arches
}

// SOURCE_MARKER prefixes the source fingerprint every build carries. It is a
// string constant inside the binary (ldflags -X), so it survives -s -w and can
// be read with the file alone — no Go, no execution, no platform of its own.
export const SOURCE_MARKER = "codar-proxy-source:"

// sourceHash is a fingerprint of the program's own sources: every file the
// compiler can read under native/cmd (_test.go is not compiled in, and a
// README there is not an input), in walking order, path and bytes both, plus
// native/go.mod and native/go.sum. The module line ends up in the binary's own
// build record, so leaving go.mod out let two trees that differed only there
// share a fingerprint and produce different binaries (2026-11-29 review). It
// is read before the per-target rewrite, so every build carries the tree's own
// directive. What toolchain and CPU baseline the build actually used is
// `--buildinfo`'s question.
export const sourceHash = (root = join(here, "..")) => {
  const h = createHash("sha256")
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      // every file the compiler can read, not only .go: an assembly file, a
      // .syso, or a //go:embed target change the binary without changing a
      // line of Go. The test file is one thing left out — it is not compiled
      // in — and `.md`/`.txt` are left out as documentation beside the source:
      // this tree embeds none (no //go:embed in native/cmd), and if one ever
      // did, a markdown README would then have to join the walk (2026-12-19
      // review: the comment claimed every embed target while the filter
      // dropped two extensions).
      else if (!entry.name.endsWith("_test.go") && !/\.(?:md|txt)$/i.test(entry.name)) files.push(path)
    }
  }
  walk(join(root, "native", "cmd"))
  // go.mod and go.sum are part of what is compiled: the module line ends up in
  // the binary's own build record (`go version -m` scores `path` and `mod` from
  // it), and the go directive decides which toolchain `GOTOOLCHAIN` resolves
  // to. Leaving them out let two trees with different go.mod files share one
  // fingerprint and produce different binaries (2026-11-29 review).
  //
  // They are read once, before the build loop's per-target rewrite, and the
  // hash is passed into every buildArgs: reading go.mod inside the loop would
  // fingerprint the rewritten directive instead of the tree's.
  for (const name of ["go.mod", "go.sum"]) {
    const path = join(root, "native", name)
    if (existsSync(path)) files.push(path)
  }
  for (const path of files) {
    h.update(path.slice(root.length).split(sep).join("/"))
    h.update("\0")
    h.update(readFileSync(path))
    h.update("\0")
  }
  return h.digest("hex")
}

// newestSourceMtime is when the proxy's own source last changed — the .go
// files under native/cmd that go into each build (`_test.go` excluded: it is
// not compiled in, so a test-only change cannot make a build stale). A build older than
// one of them was made from something else; the release line once shipped
// builds made before the source they named, and a header-shaped file cannot
// tell anyone that. go.mod is left out on purpose: the build loop rewrites it
// per target and restores it after the last build, so its mtime says nothing
// about the binaries. An answer of null — the tree unreadable, or no .go in
// it — is not a pass: every target is refused, because a gate that cannot
// date the source must not wave a build through.
export const newestSourceMtime = (srcDir = join(root, "cmd")) => {
  let newest = 0
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      // _test.go is not compiled into the build: a test-only change cannot
      // make a binary stale (and would otherwise force five rebuilds)
      else if (entry.name.endsWith(".go") && !entry.name.endsWith("_test.go")) newest = Math.max(newest, statSync(path).mtimeMs)
    }
  }
  try {
    walk(srcDir)
  } catch {
    return null // the source cannot be read: nothing can be dated against it
  }
  return newest > 0 ? newest : null // no .go at all is not "no source change"
}

// inspectTarget reports one target's state in a directory: "present" when the
// file is a non-empty, executable, correctly-flavoured build; "missing" when
// it is not there; "broken" with a reason when it is there but cannot be what
// the plugin will exec. The name used to be the whole check, which let an
// empty file (or a `.gitignore`d placeholder) pass for a release.
// modeGuarded is the platform question of the mode arm, spelled as a function of its own
// so a row can ask it of both terms on any machine. The row that pins the arm is skipped
// on Windows, which left `process.platform !== "win32"` a term no test could reach: with
// only the `t.goos` half the arm was re-added, nothing went red (2027-01-01 review).
export const modeGuarded = (t, platform = process.platform) => t?.goos !== "windows" && platform !== "win32"

export const inspectTarget = (dir, t, sourceMtime = 0, want = sourceHash()) => {
  const name = binaryName(t)
  const path = join(dir, name)
  let stat
  try {
    stat = statSync(path)
  } catch {
    return { name, state: "missing" }
  }
  // `statSync` follows the link, so a symlink named like a build read as a
  // build: a *directory* of that name was refused, a pointer to something was
  // not (2026-12-31 review). Inert for the artifact — staging copies the bytes —
  // but the gate's sentence is "this is the build", and a pointer is not one.
  if (!stat.isFile()) return { name, state: "broken", reason: "not a regular file" }
  let self
  try {
    self = lstatSync(path)
  } catch {
    return { name, state: "broken", reason: "cannot be lstat'ed" }
  }
  if (!self.isFile()) return { name, state: "broken", reason: "is a link, not a file of this directory" }
  // The build is the process every card request hands its `Authorization` to, so
  // "who else can rewrite this file" is a gate question, not a packaging detail:
  // under a 000 umask the binary arrived 0777 and `--check` said `present`
  // (2027-01-01 review). 0755 is what a release builds at.
  // Asked of the target's own platform and not this machine's, and never on
  // Windows: libuv reports every writable file there as 0o666 whatever `chmod` was
  // asked for, so the arm turned every Windows build — in CI and in an install —
  // into a refusal, and shadowed the unrelated source-freshness assertion that ran
  // after it (measured on the first CI run that carried it, 2027-01-01: the Windows
  // jobs went red with `is mode 666, writable by group or other`). The exec-bit arm
  // below has kept the same platform rule since the day it was written.
  if (modeGuarded(t) && self.mode & 0o022) {
    return { name, state: "broken", reason: `is mode ${(self.mode & 0o777).toString(8)}, writable by group or other` }
  }
  if (stat.size < minBinaryBytes) return { name, state: "broken", reason: `only ${stat.size} bytes` }
  const head = Buffer.alloc(Math.min(headerBytes, stat.size))
  let read = 0
  let fd
  try {
    fd = openSync(path, "r")
    read = readSync(fd, head, 0, head.length, 0)
  } catch (e) {
    return { name, state: "broken", reason: `unreadable: ${e.message}` }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  const magics = executableMagic[t.goos] ?? []
  if (!magics.some((m) => head.subarray(0, m.length).equals(m))) {
    return { name, state: "broken", reason: `not a ${t.goos} executable (header ${head.subarray(0, 4).toString("hex")})` }
  }
  const arches = archOf(head.subarray(0, read), t.goos)
  if (!arches.has(t.arch)) {
    const named = [...arches].join("/")
    return { name, state: "broken", reason: named ? `built for ${named}, not ${t.arch}` : `header names no machine, so not ${t.arch}` }
  }
  // PE has no execute bit and Windows does not read one; on every other host
  // the build must still be runnable, or the plugin's spawn fails at use.
  if (t.goos !== "windows" && process.platform !== "win32" && (stat.mode & 0o111) === 0) {
    return { name, state: "broken", reason: "not executable" }
  }
  if (sourceMtime === null) {
    // an unreadable source is not a pass: the release line must never ship a
    // build whose freshness nothing could check
    return { name, state: "broken", reason: "the proxy's source cannot be read, so no build can be dated against it" }
  }
  if (sourceMtime > 0 && stat.mtimeMs < sourceMtime) {
    return { name, state: "broken", reason: "older than its source; run node scripts/build-native.mjs --all" }
  }
  // The fingerprint is what a copy cannot fake: `cp` refreshes the mtime, so a
  // stale binary from this same repo passed every other check. A build made
  // before this marker existed has none, and is refused like any other.
  if (want && !carriesSource(path, want)) {
    return { name, state: "broken", reason: "built from other sources than the tree has; run node scripts/build-native.mjs --all" }
  }
  return { name, state: "present" }
}

// checkTargets is the whole directory, in the table's order: what --check
// prints and --strict refuses.
// BUILD_PATH is the command path every build must carry in its own Go build
// record. A file with the right header, size and machine type can still be
// another program — an old copy from another module, or bytes that merely look
// like a binary — and the build record is the one thing that says which program
// it is. `go version -m` reads that record; nothing else in this repo does.
export const BUILD_PATH = "github.com/MisonL/magpie-plugin-codar/native/cmd/codar-proxy"

// buildInfoOf reads one file's build record. null means "no answer": Go is not
// installed (the tool that reads the record), and a release machine without it
// is told so rather than waved through. `go version -m` exits 1 on a file that
// is not a Go binary at all, which is the refusal this gate exists for.
export const buildInfoOf = (file, run = spawnSync) => {
  const out = run(process.env.GO || "go", ["version", "-m", file], { encoding: "utf8" })
  if (out?.error?.code === "ENOENT") return null
  const text = `${out?.stdout ?? ""}${out?.stderr ?? ""}`
  const lines = text.split("\n")
  const stated = lines.find((line) => line.startsWith("\tpath\t"))
  const field = (name) => lines.map((l) => new RegExp(`^\\tbuild\\t${name}=(.*)$`).exec(l)?.[1]).find((v) => v !== undefined) ?? ""
  return {
    ok: out?.status === 0 && stated?.trim() === `path\t${BUILD_PATH}`,
    said: stated?.trim() ?? text.trim().split("\n")[0] ?? "",
    // The record states the platform, the toolchain and the defaults the build
    // ran with: a file built for another platform, or by another Go, is the
    // proxy this repo builds and still not the artifact this target needs.
    goos: field("GOOS"),
    goarch: field("GOARCH"),
    godebug: field("DefaultGODEBUG"),
    // `go version -m` writes this line only when it is not the default v1
    goamd64: field("GOAMD64"),
    // A cgo build links against the machine's libc: the bytes are not the
    // static proxy the packages ship, and the sidecar's own build is
    // CGO_ENABLED=0 (main.go says so). It is recorded here for the check
    // below; an ambient `CGO_ENABLED=1` build used to pass every gate
    // (2026-12-05 review).
    cgo: field("CGO_ENABLED"),
    toolchain: lines[0]?.trim() ?? "",
  }
}

// artifactProblems names what is wrong with one build for one target, using the
// record the binary carries. A shape check reads the header; this reads what
// the compiler wrote down: the platform it was built for, the toolchain (the
// sidecar's own, pinned per target) and the GODEBUG defaults that decide its
// TLS behaviour. Empty means the artifact answers for this target.
export const artifactProblems = (got, t) => {
  const problems = []
  if (!got) return ["no build record could be read"]
  if (!got.ok) return [`not this repo's proxy (${got.said || "no build record"})`]
  if (got.goos !== t.goos) problems.push(`built for ${got.goos || "no platform"}, not ${t.goos}`)
  if (got.goarch !== t.arch) problems.push(`built for ${got.goarch || "no arch"}, not ${t.arch}`)
  // `go version -m` prints "<file>: go1.24.3 X:…" on its first line; the
  // version is the go-prefixed token in it, and the table states it without
  // the prefix.
  const built = (got.toolchain.match(/go\d+(?:\.\d+)*/) ?? [""])[0]
  if (built && built !== `go${t.go}`) problems.push(`built by ${built}, not go${t.go}`)
  // A build made with a raised CPU baseline needs a newer machine than the
  // package claims: GOAMD64=v3 is not v1 with a stamp, it is another binary
  // (2026-11-28 review). Absent means the default.
  if (t.arch === "amd64" && got.goamd64 && got.goamd64 !== "v1") {
    problems.push(`built for GOAMD64=${got.goamd64}, not the v1 baseline the packages claim`)
  }
  if (got.cgo !== "" && got.cgo !== "0") {
    problems.push(`built with CGO_ENABLED=${got.cgo}: a cgo build is not the static proxy the packages ship`)
  }
  if ((got.godebug ?? "") !== (t.godebug ?? "")) {
    problems.push(`DefaultGODEBUG=${got.godebug || "(none)"}, want ${t.godebug || "(none)"}`)
  }
  return problems
}

// BUILD_MANIFEST is what the build wrote: for each file, the sha256 of the
// bytes it produced, beside the platform, toolchain and TLS defaults it was
// built with. The fingerprint inside a binary is a string the linker wrote, and
// a string can be appended to any file — the review of 2026-11-27 appended it
// to a binary from other sources and watched every gate pass. A digest of the
// bytes cannot be appended to: it either is the file's digest or it is not.
export const BUILD_MANIFEST = "builds.json"

export const sha256Of = (file) => {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex")
  } catch {
    return ""
  }
}

// BUILD_SEAL is the committed half of the digest story. builds.json lives in
// native/bin, which is gitignored, beside the bytes it vouches for: a lane
// flipped a byte in two of the five builds, wrote the new sha256 back into that
// manifest, and watched --check --strict, --buildinfo, release-digest,
// native-packages --check and the tarball gate's install half all pass — the
// digest printed as a release fact was computed from the tampered bytes, and the
// record that named them sat in the same directory (2026-12-31 review). A copy
// that is committed cannot be tampered with quietly: the diff is the alarm. It
// is no defence against a malicious commit (nothing local is); it is what makes
// "these are the bytes the release verified" a claim someone can check.
export const BUILD_SEAL = "builds.lock.json"
export const sealDir = (dir = out) => resolve(dir, "..")
export const sealPath = (dir = out) => join(sealDir(dir), BUILD_SEAL)

// isLink asks the question inspectTarget already asks of a binary: is this path
// really a file of this directory? The seal and the manifest decide what the gate
// believes, and both were read and written by name — a pointer at either one made
// `--check --strict` say `present` about swapped bytes, and `--seal` wrote through
// it (2027-01-01 review). The binary path had had this refusal since 2026-12-31.
const isLink = (file) => {
  try {
    return lstatSync(file).isSymbolicLink()
  } catch {
    return false
  }
}

// atomicWrite states a mode instead of inheriting the writer's umask: under
// umask 000 every one of these files landed 0666, which is another user on the
// machine being able to rewrite the binary the plugin spawns and the module the
// plugin imports (2027-01-01 review). The temp name carries the pid because two
// builds can be running at once — see withLock for why that is not enough.
const atomicWrite = (file, text, mode = 0o644) => {
  if (isLink(file)) throw new Error(`${file} is a link, not a file of this directory`)
  const tmp = `${file}.${process.pid}.tmp`
  if (isLink(tmp)) unlinkSync(tmp)
  const fd = openSync(tmp, "wx", 0o600)
  try {
    writeFileSync(fd, text)
  } finally {
    closeSync(fd)
  }
  chmodSync(tmp, mode)
  renameSync(tmp, file)
}

// withLock serialises a read-modify-write. recordBuild merges one name into a
// file it has just read, so three concurrent builds wrote one entry, not three
// (measured 2027-01-01: `two.bin` alone survived). Atomicity alone would not fix
// that — it only stops the file being torn. A lock older than the budget is
// somebody's crash, not a live writer, so it is taken over rather than waited on —
// and the takeover is bounded like the wait, because a re-review found the first
// version looping without a budget or a sleep when the unlink failed (a lock in a
// directory this process may not write): 97.7% CPU, still spinning after a minute,
// where the same case should say "another build holds it" and exit.
const withLock = (file, fn, budgetMs = 120_000) => {
  const lock = `${file}.lock`
  const began = Date.now()
  const outOfTime = () => Date.now() - began > budgetMs
  const rest = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
  for (;;) {
    if (outOfTime()) throw new Error(`${lock} is held by another build`)
    try {
      const fd = openSync(lock, "wx", 0o600)
      try {
        writeFileSync(fd, String(process.pid))
      } finally {
        closeSync(fd)
      }
      break
    } catch (e) {
      if (e.code !== "EEXIST") throw e
      let stale = false
      try {
        stale = Date.now() - statSync(lock).mtimeMs > budgetMs
      } catch {
        rest()
        continue
      }
      if (stale) {
        try {
          unlinkSync(lock)
          continue
        } catch {
          // lost the takeover race, or the lock is somewhere this process may not
          // write. Neither is a reason to spin: fall back to the bounded wait.
          rest()
          continue
        }
      }
      rest()
    }
  }
  try {
    return fn()
  } finally {
    try {
      unlinkSync(lock)
    } catch {
      /* already taken over by someone who thought it stale */
    }
  }
}

export const readSeal = (dir = out, file = sealPath(dir)) => {
  try {
    const said = JSON.parse(readFileSync(file, "utf8"))
    return said && typeof said === "object" && typeof said.builds === "object" && said.builds !== null ? said : null
  } catch {
    return null
  }
}

// sealProblems compares a directory's bytes against the committed seal. A
// missing seal is a problem, not a pass: "nothing was recorded" is not evidence.
export const sealProblems = (dir = out, hash = sourceHash(), names = buildTargets.map(binaryName), file = sealPath(dir)) => {
  if (isLink(file)) return [`${file} is a link, not a file of this directory: the seal has to be the bytes the release commits`]
  const held = readSeal(dir, file)
  if (!held) return [`no ${BUILD_SEAL} at ${file} to compare against; run node scripts/build-native.mjs --seal after building`]
  if (held.sourceHash !== hash) return [`its ${BUILD_SEAL} is for other sources (${String(held.sourceHash ?? "none").slice(0, 12)}…)`]
  const problems = []
  for (const name of names) {
    const entry = held.builds[name]
    const now = sha256Of(join(dir, name))
    if (!entry || typeof entry !== "object" || typeof entry.sha256 !== "string") problems.push(`${name} is not sealed`)
    else if (!now) problems.push(`${name} cannot be read`)
    else if (now !== entry.sha256) problems.push(`${name} is not the sealed build (${now.slice(0, 12)}… vs ${entry.sha256.slice(0, 12)}…)`)
  }
  return problems
}

// writeSeal records the current manifest's digests as this tree's release fact.
// Only a directory that passes its own manifest may be sealed: --seal is the
// step where someone says "these bytes", and it must not be able to say it about
// bytes the manifest already disowns.
export const writeSeal = (dir = out) => {
  if (isLink(sealPath(dir))) return [`${sealPath(dir)} is a link, not a file of this directory: nothing was sealed`]
  const held = readManifest(dir)
  if (!held) return [`no ${BUILD_MANIFEST} to seal from; run node scripts/build-native.mjs --all first`]
  const builds = {}
  const problems = []
  for (const t of buildTargets) {
    const name = binaryName(t)
    const entry = held.builds?.[name]
    const now = sha256Of(join(dir, name))
    // One owner of "these bytes are the recorded ones": `manifestProblems` is the
    // same check `--check` runs, and it already covers a missing entry, an
    // unreadable file and a digest that moved. The first cut of this arm compared
    // `entry.sha256 !== now` beside it, which a re-review found could never be the
    // reason a seal was refused — an unpinned second copy of a rule is where the
    // two halves of a gate drift apart (2026-12-31 review).
    const mine = manifestProblems(dir, t)
    if (mine.length) {
      problems.push(...mine.map((m) => `${name}: ${m}`))
      continue
    }
    builds[name] = { sha256: now, goos: entry.goos ?? "", goarch: entry.goarch ?? "", go: entry.go ?? "" }
  }
  if (problems.length) return problems
  // A re-seal says what it moved. The committed file's diff is the alarm this
  // record exists to raise, so the act of moving it should not be silent: an
  // operator who runs --seal after a legitimate rebuild sees the five names and
  // the old digests, and an operator who does not mean to change them sees it too.
  // Nothing moved: keep the old stamp, so a no-op `--seal` cannot dirty the file
  // an operator is meant to read a diff of (2026-12-31 review).
  const kept = readSeal(dir)
  const unchanged = Boolean(kept) && kept.sourceHash === (held.sourceHash ?? sourceHash()) && Object.keys(builds).every((name) => kept.builds?.[name]?.sha256 === builds[name].sha256)
  if (unchanged && existsSync(sealPath(dir))) return []
  const was = readSeal(dir)
  if (was && typeof was.builds === "object") {
    for (const name of Object.keys(builds)) {
      const before = was.builds[name]?.sha256 ?? ""
      if (before && before !== builds[name].sha256) {
        console.log(`re-sealed ${name}: ${before.slice(0, 12)}… -> ${builds[name].sha256.slice(0, 12)}…`)
      }
    }
  }
  atomicWrite(
    sealPath(dir),
    `${JSON.stringify({ sealedAt: (kept && kept.sealedAt) || new Date().toISOString(), sourceHash: held.sourceHash ?? sourceHash(), builds }, null, 2)}
`,
  )
  return []
}

export const readManifest = (dir = out) => {
  // A pointer is not this directory's record; readSeal's caller is named above,
  // and manifestProblems names this one so `--check` does not tell someone to
  // rebuild over a link they did not make.
  if (isLink(join(dir, BUILD_MANIFEST))) return null
  try {
    const said = JSON.parse(readFileSync(join(dir, BUILD_MANIFEST), "utf8"))
    return said && typeof said === "object" && typeof said.builds === "object" && said.builds !== null ? said : null
  } catch {
    return null
  }
}

// recordBuild appends one file to the manifest, starting a new one when the
// sources changed (an entry for another tree's bytes is worse than none).
export const recordBuild = (dir, name, entry, hash = sourceHash()) => {
  const file = join(dir, BUILD_MANIFEST)
  if (isLink(file)) throw new Error(`${file} is a link, not a file of this directory`)
  withLock(file, () => {
    const held = readManifest(dir)
    const builds = held && held.sourceHash === hash ? { ...held.builds } : {}
    builds[name] = entry
    atomicWrite(file, `${JSON.stringify({ sourceHash: hash, builds }, null, 2)}\n`)
  })
}

// manifestProblems names why a directory's manifest cannot vouch for one
// target, or [] when it can: the manifest is this tree's, it knows this file,
// and the bytes on disk are the ones it recorded.
export const manifestProblems = (dir, t, hash = sourceHash()) => {
  if (isLink(join(dir, BUILD_MANIFEST))) return [`its ${BUILD_MANIFEST} is a link, not a file of this directory`]
  const held = readManifest(dir)
  if (!held) return [`no ${BUILD_MANIFEST} in ${dir}; run node scripts/build-native.mjs --all`]
  if (held.sourceHash !== hash) return [`its ${BUILD_MANIFEST} is for other sources; run node scripts/build-native.mjs --all`]
  const name = binaryName(t)
  const entry = held.builds[name]
  if (!entry || typeof entry !== "object") return [`${name} is not in its ${BUILD_MANIFEST}; run node scripts/build-native.mjs --all`]
  const now = sha256Of(join(dir, name))
  if (!now || now !== entry.sha256) return [`${name} is not the bytes this tree built (the manifest says ${String(entry.sha256).slice(0, 12)}…); run node scripts/build-native.mjs --all`]
  if (entry.goos !== t.goos || entry.goarch !== t.arch) return [`${name} is recorded as ${entry.goos ?? "?"}/${entry.goarch ?? "?"}, not ${t.goos}/${t.arch}`]
  // The toolchain and defaults are recorded per file and were never read back:
  // a manifest moved from another target's build (or edited) named this file
  // with the right platform and the wrong toolchain, and nothing said so
  // (2026-11-29 review). Absent fields are left alone — older manifests predate
  // them.
  if (entry.go && entry.go !== `go${t.go}`) return [`${name} is recorded as built by ${entry.go}, not go${t.go}`]
  if (entry.godebug !== undefined && entry.godebug !== (t.godebug ?? "")) return [`${name} is recorded as DefaultGODEBUG=${entry.godebug || "(none)"}, not ${t.godebug || "(none)"}`]
  if (t.arch === "amd64" && entry.goamd64 && entry.goamd64 !== "v1") return [`${name} is recorded as GOAMD64=${entry.goamd64}, not the v1 baseline`]
  // The toolchain's source is part of what "this build" means: two machines
  // with different proxies built with the same version string and possibly
  // different bytes.
  if (entry.goproxy && entry.goproxy !== (process.env.CODAR_GOPROXY || "https://proxy.golang.org,direct")) {
    return [`${name} was built through ${entry.goproxy}, not this environment's`]
  }
  // The other half of that argument, and it was recorded but never compared: a
  // build made with GOSUMDB=off fetched its toolchain unverified and passed
  // here (2026-12-13 review).
  if (entry.gosumdb && entry.gosumdb !== (process.env.CODAR_GOSUMDB || "sum.golang.org")) {
    return [`${name} was built with GOSUMDB=${entry.gosumdb}, not this environment's`]
  }
  return []
}

// carriesSource says whether a file carries this tree's fingerprint. It is the
// whole evidence a copy cannot fake: the string is inside the binary, written
// by the linker from the sources that were compiled.
export const carriesSource = (file, hash = sourceHash()) => {
  try {
    return readFileSync(file).includes(Buffer.from(`${SOURCE_MARKER}${hash}`))
  } catch {
    return false
  }
}

export const checkTargets = (dir = out, sourceMtime = newestSourceMtime()) =>
  targets.map((t) => inspectTarget(dir, t, sourceMtime)) // null sourceMtime fails every row

// missingTargets is the builds a directory does not have, by file name: what
// --check reports, and what --strict refuses.
export const missingTargets = (dir = out) => checkTargets(dir).filter((r) => r.state !== "present").map((r) => r.name)

// only when run as the script: the suite imports binaryName to check that a
// build is named the file the lookup opens, and importing must not start a
// toolchain download or exit the test process. Compared by real path on both
// sides, as scripts/catalog.mjs does.
const isMain = (() => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

function build(argv) {
  const args = new Set(argv)
  // An argument this script does not know is exit 2, the same answer the
  // tarball gate and the catalog generator give: a misspelt --strict used to
  // be ignored, and a release-time check silently ran without it.
  const unknown = [...args].filter((a) => a !== "--all" && a !== "--check" && a !== "--strict" && a !== "--buildinfo" && a !== "--seal")
  if (unknown.length) {
    console.error(`build-native: unrecognized argument ${unknown.join(" ")} (try --all, --check, --strict, --buildinfo or --seal)`)
    return 2
  }
  // --buildinfo is its own pass and its own flag: it needs a Go toolchain to
  // read the record, which --check (a file's shape) does not, and a machine
  // that has the builds but not Go should learn that rather than fail silently.
  // --strict is a modifier of --check, and alone it used to fall through to the
  // build path: a caller who wrote "check everything" and dropped the --check
  // got a *repair* and exit 0, which is the mistake the check itself was fixed
  // for on 2026-11-27 (2026-12-13 review).
  if (args.has("--strict") && !args.has("--check")) {
    console.error("build-native: --strict changes --check and means nothing alone (try --check --strict)")
    return 2
  }
  // Two passes that answer different questions, in one call: --buildinfo
  // returns before --check's freshness walk, so a tree with a stale build went
  // green. Refused rather than silently half-run (2026-12-13 review).
  // --seal writes native/builds.lock.json, the committed record of these bytes.
  // It asks the same questions --check asks (a real file, this tree's manifest,
  // this target's shape) before it will attest anything: sealing is saying "these
  // bytes", and it must not be able to say it about a build the check refuses.
  if (args.has("--seal")) {
    const stamp = newestSourceMtime()
    const mine = sourceHash()
    const problems = []
    for (const t of targets) {
      const name = binaryName(t)
      const row = inspectTarget(out, t, stamp, mine)
      if (row.state !== "present") problems.push(`${name} ${row.reason ?? "is not a build of this target"}`)
      // The manifest and digest questions are asked once, inside writeSeal — the
      // row below prints them with the same names. Asking them here *and* there is
      // how a re-review found an arm of writeSeal that no test could ever reach:
      // whichever half a mutation removed, the other half answered, so neither was
      // pinned (2026-12-31). One owner, and the row that plants a byte the manifest
      // disowns now names writeSeal's check specifically: writeSeal is called below
      // with the same directory and answers the manifest questions itself.
    }
    if (!problems.length) problems.push(...writeSeal(out))
    if (problems.length) {
      console.error(`build-native: nothing was sealed:
  ${problems.join("\n  ")}`)
      return 1
    }
    console.log(`sealed ${sealPath(out)} for source ${mine.slice(0, 12)}…`)
    return 0
  }
  if (args.has("--buildinfo") && args.has("--check")) {
    console.error("build-native: run --check and --buildinfo as two calls; they answer different questions (2026-12-13)")
    return 2
  }
  if (args.has("--buildinfo")) {
    let bad = 0
    let sawGo = true
    for (const t of targets) {
      const file = join(out, binaryName(t))
      if (!existsSync(file)) {
        // A file this pass cannot read is not a pass: the answer it is asked
        // for ("is this artifact the proxy this tree builds?") is "no".
        bad++
        console.error(`build-native: ${binaryName(t)} is not there to be identified`)
        continue
      }
      const got = buildInfoOf(file)
      if (got === null) {
        sawGo = false
        console.error("build-native: `go` is not on PATH; it is what reads a build's own record")
        return 2
      }
      if (!got.ok) {
        bad++
        console.error(`build-native: ${binaryName(t)} is not this repo's proxy (${got.said || "no build record"})`)
        continue
      }
      // The record also says which platform, which toolchain and which TLS
      // defaults the build ran with. A file copied from another target — or
      // built by a developer's newer Go — is this repo's proxy and still not
      // this target's artifact; the build path asserts the same three things
      // (2026-11-27 review), and this is the pass that reads the artifact as
      // it is shipped.
      const wrong = artifactProblems(got, t)
      if (wrong.length) {
        bad++
        console.error(`build-native: ${binaryName(t)} ${wrong.join("; ")}`)
        continue
      }
      if (!carriesSource(file)) {
        bad++
        console.error(`build-native: ${binaryName(t)} is this repo's proxy but not this tree's build; run node scripts/build-native.mjs --all`)
        continue
      }
      // The fingerprint above is a string; the manifest is the bytes. A file
      // from other sources with this tree's marker appended passes the string
      // and fails the digest (2026-11-27 review).
      const unsure = manifestProblems(out, t)
      if (unsure.length) {
        bad++
        console.error(`build-native: ${binaryName(t)}: ${unsure.join("; ")}`)
        continue
      }
      console.log(`identified ${binaryName(t)}`)
    }
    // No post-loop `!sawGo` guard: a target whose toolchain cannot answer already
    // returned 2 inside the loop, so this line could not be reached — the shape
    // this file calls an unreachable ok branch (2026-12-31 review).
    if (bad) {
      console.error(`build-native: ${bad} build(s) are not the proxy this repo builds; run node scripts/build-native.mjs --all`)
      return 1
    }
    return 0
  }
  if (args.has("--check")) {
    const rows = checkTargets(out)
    // A build whose header and fingerprint marker survive a truncation reads as
    // present: an interrupted copy (ENOSPC, a killed job) leaves a file that
    // starts right and is short, and --check --strict passed it while
    // --buildinfo refused the same file (2026-12-13 review). Where the manifest
    // is there to say what the bytes should be, the bytes are compared; a tree
    // that was never built has no manifest, and that is the build's own step,
    // not this one's answer.
    const manifestPath = join(out, BUILD_MANIFEST)
    if (existsSync(manifestPath)) {
      // A manifest that cannot be parsed used to become {} and skip the byte
      // comparison, so a corrupt file (a half-written one after a killed
      // build) let --check --strict exit 0 over builds nothing had vouched
      // for (2026-12-20 review). It is a refusal to answer, not an empty
      // answer.
      const held = readManifest(out)
      if (!held) {
        console.error(`build-native: ${manifestPath} cannot be read as a build manifest; run node scripts/build-native.mjs --all`)
        return 2
      }
      const recorded = held.builds
      // A manifest written for other sources says nothing about this tree's:
      // release-digest refuses that directory (exit 2) and this check used to
      // pass it, reading only the entries it names (2026-12-22 re-review).
      if (held.sourceHash !== sourceHash()) {
        for (const r of rows) {
          if (r.state !== "present") continue
          r.state = "broken"
          r.reason = `its ${BUILD_MANIFEST} is for other sources; rebuild it`
        }
      } else {
        for (const r of rows) {
          if (r.state !== "present") continue
          const want = recorded[r.name]?.sha256
          // A present file the manifest does not name is a file nothing vouched
          // for. Dropping a target's entry from builds.json beside a modified
          // binary used to read as this tree's build here while --buildinfo
          // refused the same directory: the two checks answered one tree
          // differently, and the release door reads this one (2026-12-22 review).
          if (!want) {
            r.state = "broken"
            r.reason = `is not in ${BUILD_MANIFEST} at all; rebuild it`
            continue
          }
          const got = sha256Of(join(out, r.name))
          if (got !== want) {
            r.state = "broken"
            r.reason = `its bytes differ from ${BUILD_MANIFEST} (${got.slice(0, 12)}… vs ${want.slice(0, 12)}…); rebuild it`
          }
        }
      }
    } else {
      // No manifest with builds present: a tree copied from somewhere else, or
      // a fresh clone's first build interrupted. release-digest refuses the
      // same directory and --buildinfo refuses the same directory; this check
      // printed five `present` and exited 0 (2026-12-22 re-review).
      for (const r of rows) {
        if (r.state !== "present") continue
        r.state = "broken"
        r.reason = `has no ${BUILD_MANIFEST} beside it; rebuild it`
      }
    }
    // A `codar-proxy-*` file that is not one of this tree's targets is a
    // leftover from an older target list: nothing reads it, and a release
    // built beside it would carry a binary nothing names (2026-12-22 re-review).
    const targetNames = new Set(rows.map((r) => r.name))
    // a directory that is not there yet is the fresh clone's normal state, and
    // it answered with an ENOENT stack instead of the five missing rows
    // (2026-12-22 re-review)
    const strays = existsSync(out) ? readdirSync(out).filter((n) => n.startsWith("codar-proxy-") && !targetNames.has(n)) : []
    // Printed after the comparison: a truncated build read as "present" on the
    // line above the refusal that named it (2026-12-13, the review's own
    // measurement had that shape).
    for (const r of rows) {
      console.log(r.state === "present" ? `present ${r.name}` : r.state === "missing" ? `missing ${r.name}` : `broken ${r.name}: ${r.reason}`)
    }
    // One line, after the per-target rows: five "missing" from an *installed*
    // package is not a broken build, it is a tree that never had one — npm ships no
    // `native/bin`, and nothing here can tell the person which of the two they are
    // looking at (2026-12-31 review).
    if (!existsSync(out)) console.log("build-native: there is no native/bin here, so nothing was built in this tree; a checkout makes one with `npm run native` (every platform: `npm run native:all`)")
    for (const n of strays) console.log(`unknown ${n}: not one of this tree's targets; remove it`)
    const bad = rows.filter((r) => r.state !== "present")
    if (bad.length || strays.length) {
      const missing = bad.filter((r) => r.state === "missing").length
      // --strict used to be the only refusing spelling: `--check` alone printed
      // five missing targets and exited 0, so a release step that dropped the
      // flag waved the release through (2026-11-27 review). The flag still
      // selects the wording, not the answer.
      const strayNote = strays.length ? `; ${strays.length} file(s) that are not targets` : ""
      console.error(
        `build-native: ${bad.length} target(s) unusable (${missing} missing)${strayNote}${args.has("--strict") ? "" : " — this is --check, and it is a refusal too; --strict is accepted for compatibility"}; run node scripts/build-native.mjs --all`,
      )
      return 1
    }
    return 0
  }

  const all = args.has("--all")
  const mine = process.platform === "darwin" || process.platform === "linux" || process.platform === "win32" ? process.platform : ""
  const chosen = all ? targets : targets.filter((t) => t.os === mine)
  if (!chosen.length) {
    console.error(`build-native: no target for ${process.platform}; use --all`)
    return 1
  }

  mkdirSync(out, { recursive: true, mode: 0o755 })
  // go build and mkdirSync both honour the umask, so on a machine with a
  // permissive one the directory the plugin spawns its binary from was 0777 and
  // every build in it group- and world-writable (2027-01-01 review). State it.
  try {
    chmodSync(out, 0o755)
  } catch {
    /* someone else's directory, someone else's problem to read */
  }
  // once, before any go.mod rewrite: the marker every target carries is this
  // tree's, not a copy with one target's directive in it
  const hash = sourceHash(join(root, ".."))
  for (const t of chosen) {
    // The go directive is the module's, so a target that needs another one
    // gets its own copy of go.mod, put back afterwards.
    const original = join(root, "go.mod")
    const originalText = readFileSync(original, "utf8")
    const current = /^go (.*)$/m.exec(originalText)?.[1]
    const patched = current !== t.directive
    if (patched) writeFileSync(original, originalText.replace(/^go .*$/m, `go ${t.directive}`))
    try {
      const name = binaryName(t)
            // GOEXPERIMENT is pinned to "none": a value inherited from the
      // releaser's own `go env` is not this program's, and it either breaks
      // the pinned toolchain (Go 1.24.3 does not know `greenteagc`, which a
      // newer local go env file may set) or changes the binary behind the
      // build's back. "none" is the plain build of each pinned toolchain;
      // CODAR_GOEXPERIMENT names a different one deliberately. The Windows
      // sidecar's own experiment list is not readable from the binary here,
      // so this is the neutral choice rather than a measured one.
      const experiment = process.env.CODAR_GOEXPERIMENT ?? "none"
      // GOFLAGS can carry `-overlay`, which compiles a file other than the one
      // on disk while the fingerprint still names the tree's sources
      // (2026-11-28 review). Setting it to "" does NOT clear it: cmd/go reads
      // GOFLAGS through cfg.Getenv, which falls back to the user's go env file
      // when the variable is empty — so `go env -w GOFLAGS=-overlay=…` still
      // applied, and a program built from other sources kept this tree's
      // marker, build record and manifest (2026-11-29 review, reproduced with
      // Go 1.24.3). GOENV=off is what actually takes the env file out of the
      // build; GOWORK=off keeps a go.work in some parent directory out of it.
      // Explicit -ldflags wins over a GOFLAGS one, so the marker itself was
      // never spoofable that way — the other flags were.
      const env = {
        ...process.env,
        CGO_ENABLED: "0",
        GOOS: t.goos,
        GOARCH: t.arch,
        GOTOOLCHAIN: toolchain(t.go),
        GOEXPERIMENT: experiment,
        GOENV: "off",
        GOWORK: "off",
        GOFLAGS: "",
        // The toolchain is downloaded through GOPROXY and checked against
        // GOSUMDB, and both used to be whatever the releaser's environment
        // said: a private proxy could serve a different toolchain under
        // go1.24.3's name and nothing recorded where it came from
        // (2026-11-29 review). The public defaults are pinned; an air-gapped
        // or mirrored machine names its own through CODAR_GOPROXY, and the
        // value is written into builds.json so a release says which source it
        // used. GOPRIVATE/GONOSUMDB/GOINSECURE are cleared: each of them is a
        // way to skip the checksum database for a module that is not private.
        GOPROXY: process.env.CODAR_GOPROXY || "https://proxy.golang.org,direct",
        GOSUMDB: process.env.CODAR_GOSUMDB || "sum.golang.org",
        GOPRIVATE: "",
        GONOSUMDB: "",
        GOINSECURE: "",
        ...(t.arch === "amd64" ? { GOAMD64: "v1" } : {}),
        ...(t.arch === "arm64" ? { GOARM64: "v8.0" } : {}),
      }
      // -buildvcs=false: VCS stamping is on by default and reads the
      // checkout the build runs in, not the source the binary is built from.
      // The 0.2.x builds carried vcs.revision=c90d4d9 (v0.1.2) because they
      // were made before the 0.2.0 tree, and the version they name is wrong
      // whenever the working tree is dirty; a stamp that disagrees with the
      // source is worse than none for a review.
      const result = spawnSync(go, buildArgs(join(out, name), hash), { cwd: root, env, stdio: "inherit" })
      if (result.status !== 0) throw new Error(`${go} build failed for ${t.os}/${t.arch} (exit ${result.status ?? result.signal})`)
      try {
        chmodSync(join(out, name), 0o755)
      } catch {
        /* read-only volume: the build itself already failed or did not */
      }
      const info = execFileSync(go, ["version", "-m", join(out, name)], { env, encoding: "utf8" })
      const got = info.match(/DefaultGODEBUG=(\S+)/)?.[1] ?? ""
      const cpu = info.match(/(?:^|\s)GOAMD64=(v\d)(?:\s|$)/)?.[1] || (t.arch === "amd64" ? "v1" : "")
      const toolchainUsed = info.split("\n")[0].trim()
      console.log(`${name}: ${toolchainUsed}${got ? ` DefaultGODEBUG=${got}` : " (no DefaultGODEBUG)"}`)
      if (got !== t.godebug) {
        // The defaults decide the ClientHello (tlssecpmlkem, tlssha1) and a
        // few wire details; a build that does not carry the sidecar's own is
        // not the sidecar's client, so it is refused rather than shipped.
        throw new Error(`${name} carries DefaultGODEBUG=${got || "(none)"}, want ${t.godebug || "(none)"}: the go directive is wrong for this platform's sidecar`)
      }
      // What was built, as bytes: the manifest is what a gate downstream can
      // compare against without a Go toolchain, and what an appended
      // fingerprint cannot satisfy (see BUILD_MANIFEST).
      recordBuild(out, name, {
        sha256: sha256Of(join(out, name)),
        goos: t.goos,
        goarch: t.arch,
        go: (toolchainUsed.match(/go\d+(?:\.\d+)*/) ?? [""])[0],
        godebug: got,
        ...(cpu ? { goamd64: cpu } : {}),
        // where the toolchain came from, so a release can be asked later
        goproxy: env.GOPROXY,
        gosumdb: env.GOSUMDB,
      // The hash the binary itself carries, computed before the loop: without
      // it recordBuild hashed the tree again from inside the block that has
      // go.mod patched to this target's directive, so the manifest named a
      // source the tree does not have and the gate that reads it refused a
      // build made from that very tree (2026-12-13 review; dormant while every
      // target's directive equals go.mod's own).
      }, hash)
    } finally {
      if (patched) writeFileSync(original, originalText)
    }
  }
  console.log(`built ${chosen.length} target(s) into ${out} (${builtIn(out).length} present)`)
  return 0
}

if (isMain) {
  try {
    process.exitCode = build(process.argv.slice(2))
  } catch (e) {
    console.error(`build-native: ${e.message}`)
    process.exitCode = 1
  }
}

# Contributing

Thanks for looking at this. A few things about the plugin are load-bearing, and
the test suite pins each of them — the notes below say why, so a change that
trips one is a change to argue for, not to route around.

## Deliberate limits

Two things the reviews raised a second time and that stay as they are, with the
reason written down so the next review does not have to rediscover it:

- **The ready file is the handshake, not a socket probe.** A start reads the
  address the proxy wrote into its own private directory, checks it carries the
  nonce this start generated, names this start's pid, names the exact socket
  path (on POSIX) or a loopback port (on Windows), and connects. It does not
  authenticate the peer on the connection. The alternative — reporting the
  address and token over a private stdout pipe — moves the same secret from a
  0600 file in a directory only this user can write into, to a pipe with the
  same owner; a process of the same user can read either one, and the Codar
  desktop app's own token file is already readable by it. The file stays for
  the sweep to find abandoned proxies by.
- **`landed()` asks the version first, then whose bytes.** A publish that
  reports an error asks the packument again; when the version is there, the
  `dist.integrity` it states is compared with the digest
  `npm pack --dry-run --json` gives the staged directory
  (`packIntegrity()`), so a registry that took different bytes under this
  version is reported rather than counted as published. A registry that
  states no integrity is answered on the version alone — npm has no way to
  correct it then. Two publishers racing at the same name and version is a
  serial-release procedure's problem: publish the platform packages first,
  then the main package, in one run. A run that stopped half way is finished
  by running `--publish` again: a package the registry holds with this build's
  digest is skipped, another digest stops the run before it uploads, and the
  end of the run confirms all five are there.

## The rules the suite defends

**Where each file lives.**
`index.mjs` at the root is the entry magpie's `main`/`exports` point at, and
it loads three modules from here, one line each: `lib/internal.mjs` (the
reader and the `testables` object), `lib/catalog.mjs` (the fallback catalog)
and `lib/guarded.mjs` (the ordinary fetch the plugin falls back on, held to the
proxy's redirect rule and kept off any proxy the environment names — Bun's `fetch`
follows `HTTP(S)_PROXY` where Node's does not, and the sidecar ignores it for every
official host). Everything else the plugin runs lives in `lib/`: the
sign-in page (`lib/signinpage.mjs`) and the native transport
(`lib/native.mjs`).
`scripts/` holds the tools a developer or a release runs, and each one is
reachable from somewhere: `build-native.mjs` builds and verifies the proxy,
`native-packages.mjs` stages and publishes its five packages, `tarball.mjs`
gates the packed artifact, `check-packed-install.mjs` and
`check-proxy-start.mjs` are the checks CI runs where the suite cannot (Windows
and macOS), and `release-digest.mjs` makes the sums a release is compared
against. `catalog.mjs` writes `lib/catalog.mjs`, and it is the one gate
`prepublishOnly` does not run: its `--check` reads the vendor's **public**
endpoint — no token, no config, and a local config whose token has expired is
skipped for the anonymous read — so CI is meant to run it weekly in
`.github/workflows/catalog.yml`, and it is the first step of the release
sequence. The trigger is proven: the 2026-12-14 slot ran (GitHub delivered it
at 19:24 UTC, about sixteen hours late) and failed on real drift, which a later
regeneration fixed. GitHub can deliver a scheduled slot hours late, so "no run"
at the slot is not yet a broken trigger; run the check by hand before a release
regardless. `test/` holds the
suite, and `native/` the Go proxy with its
per-platform builds. A new module belongs in `lib/` unless it is a tool or a
test; keep the entry module's imports to one line each so the load path stays
obvious.

**The entry module exports only plugin functions.** magpie's loader takes
*every* function a module exports as a plugin entry (`servers()` in the host
walks `Object.values(mod)`), and OpenCode 1.x refuses the whole package when
`main` exports anything that is not a plugin — `testables` in `index.mjs` did
exactly that. So `index.mjs` exports only `CodarPlugin`, and exports it by name
only: OpenCode 2.x reads a package's default as its setup object and has no
fallback for a 1.x plugin's named functions (the note atop the community
`opencode2.mjs`), so the entry module carries no default export either. The
readers and the `testables` object live in `lib/internal.mjs`, which the plugin and
the tests import. `test/plugin.test.mjs` pins the entry module's export list,
and magpie-community/plugins' `scripts/check.mjs` is the fuller gate.

**Never print the token.** Error messages pass through `scrubLine`, which cuts
the token where it is known — even when the server folded a control character
into it — and cuts credential-shaped strings where it is not (a JWT by its
`eyJ`/base64url shape, an `sk-…`, a `Bearer …`, a long secret). Answers are
refused while they are read (`readAnswer`'s `MAX_ANSWER_BYTES` cap, on the
stream and on a body that offers none), so an oversized vendor body cannot end
up in an error either. The tests assert no message contains the token.

**A refusal is read the same way everywhere.** One walk decides what a vendor
answer says, and every reader of that shape takes its answer from it:
`refusalWithin` finds the node that refuses (at any wrapping depth — `code`,
`error.code`, `detail.code`, `data.code`, or a word code), and `refusalOf`
names its status, its sentence and whether it is an expiry. The rule is not
tidiness: every defect of this kind has been two readers deciding differently.
A refusal under `error.code: 401` was thrown as 200 by the balance readers, so
the host was never told the account had expired; `catalogOf` and
`runningActivities` served that refusal's stale payload while `freeModelOf`
answered null for the identical body; a credential spelled in character
references was cut on one path and shown on another. `test/plugin.test.mjs` has
a table test that puts seven refusal envelopes through three readers and
requires the same verdict from all of them — extend it when you add a reader,
and put the shared walk in one place rather than a fourth copy of the rule.

**A claim needs a positive signal.** The daily check-in reads `code: 200`, or
`success: true`, or the vendor's own success wording; a 200 JSON that names
none of them (`{}`, `[]`, a maintenance note) is a failure the host retries,
not a day settled at zero points. A message that also carries a failure word
(失败, not successful, rate limit, …) is not a claim even when it carries a
success word — in either order ("not successful", "success not confirmed") —
the retry that follows costs a request, while a false claim settles the day.
A wait beside a refusal is a claim in exactly two shapes: the
message says the day was already claimed, or the refusal is a 400 business
code with a readable `retry_after` (the rolling 24-hour window's own pair);
a failure word takes either away. `401`/`403`
are read before `success: false`, and `account_restricted` is told apart from
an expired sign-in.

Both branches — a 2xx answer and an HTTP error carrying the same body — read
one envelope, one refusal and one negation (`deepRefusal`, `deniedFlat`,
`successDenied` in `index.mjs`): a refusal two wrappers deep fails whatever
the status, a success word the next sentence denies is no claim, and a day's
own sentence ("24小时内仅可领取一次") wins over a flat `success: false` the
same way on both, because the vendor's flag speaks for the call and the
sentence for the day. A test sends one body over 200/400/409/500 and pins
one reading; add a shape there rather than to one branch.

**The fallback catalog is generated, not hand-written.** `node scripts/catalog.mjs`
rewrites `lib/catalog.mjs` through the plugin's own `catalogOf` — the same rules the
live path uses. Anything that is not a usable run exits `2` and writes nothing
— a failed read, a failed write, or an argument it does not know (only
`--check` is one): an answer that could not be fetched is "ask again", never
"the catalog moved". Don't edit
`lib/catalog.mjs` by hand except to repair a record the vendor will not fix.

**`CODAR_HOME` is read verbatim, not trimmed.** The app's sidecar takes the
value as it is; both readers (the plugin's `configPath` and the generator's
`configPathOf`) do the same, with an empty value meaning "not set". A trim on
one side points the two at different files.

**User model edits are magpie's, not this plugin's.** Name, price, reasoning
levels, context and output edits live in magpie's own settings and are applied
*after* the plugin returns its model list; the `given` a hook receives carries
only the catalog defaults this plugin wrote. Do not merge `given` back over the
vendor's entries — that freezes the catalog at the day the plugin shipped.

**Timeouts stay under the host's deadlines.** magpie gives a usage read 20
seconds and a check-in 2 minutes; the plugin's budgets (exported as `timing`
on `testables`) and its per-request timeout are pinned against those figures.

**`npm run sweep:members` asks whether a row names each member of each word list.**
The suite's tables pin *answers*; this asks the second question — would anything go red
if this word were deleted — one member at a time, in a scratch copy of the tree whose
mutated file is restored after every case. It reports a member that names rows, one that
names none (which the reader has to decide is an alias or a gap, and record), and
BADCONTEXT when its own anchor no longer resolves: a driver that matched nothing used to be
read as "unpinned", twice. Members under an optional quantifier (`内?`) need the tighten
operator, not the delete one, because deleting them is the identity.

## Development

```bash
npm test                           # the whole suite (a 127.0.0.1 registry, no vendor calls)
npm run test:ui                    # the sign-in page only: one headless Chrome for the file,
                                   # swept and reaped when the run ends (CODAR_UI_TESTS=0
                                   # turns the browser off, CODAR_UI_REUSE=0 asks for one
                                   # browser per test)
bun test test/guarded.test.mjs test/native.test.mjs test/plugin.test.mjs test/signinpage-ui.test.mjs test/style.test.mjs test/token-rules.test.mjs  # the runtime magpie actually loads plugins on
node scripts/catalog.mjs --check   # is lib/catalog.mjs still what the vendor says?
```

The tests stub `fetch`; nothing here talks to the vendor. One preflight
(`scripts/tarball.mjs`) serves a `127.0.0.1` registry, and a run of `npm test`
may ask `registry.npmjs.org` for one check — `CODAR_OFFLINE=1` skips the one ask
to `registry.npmjs.org`; the local-registry
preflight still runs, since it needs no outside network, and no test sends a
request to a speedai host. `scripts/check-packed-install.mjs` installs the two
local tarballs directly; npm may still ask a registry for the five optional
platform packages, and the install succeeds without one. Fixtures follow the
clock, so they don't expire on a given day. `test/style.test.mjs` pins the
formatting rules in `.editorconfig` (LF for every shipped text file, one final
newline for `.mjs` and `.md`, no trailing whitespace and two-space indent for
`.mjs`) across `.mjs`, `.md`, `.json`, `.yml` and `.yaml` files,
discovered from the tree (`.github` included; dot-directories such as `.git` are skipped),
so a new one of those is covered the moment it lands.
Its other rules are the ones a bug already paid for: a test that spawns a
child must allow itself more time than the child's limit (Bun's default is 5
s, so the smaller budget decides), every action a workflow uses is pinned to
a commit, and a dated CHANGELOG heading must name a version that has a tag.
A stand-in that stands in for the proxy keeps the proxy's own contract — it
stops when its stdin closes, because the real one drains `os.Stdin` and the
transport spawns it with a pipe — and a test spawns one, closes its stdin
and fails if it is still running: the stand-ins that did not watch stdin
left twenty-five processes alive on one machine before that test existed.

CI runs the suite on Node 20–24, on Bun across Linux / macOS / Windows, and on
Node on Windows and macOS. The install path is proven on linux-x64 (the
`tarball` job), win32-x64 (the Windows job, which starts the real binary and
asks it to refuse a missing token and a foreign host) and darwin for whatever
architecture the `macos` runner is. darwin-x64 and linux-arm64 have no runner,
and `node scripts/check-packed-install.mjs` proves the platform of the machine
it runs on (its own `process.platform`/`process.arch`): run it on a machine of
the target platform if you have one; otherwise those two paths are covered only
by the manifest and binary checks (`native-packages.mjs --check`,
`build-native.mjs --check --strict`, `--buildinfo`) and say so in the release
notes. The `tarball` job packs the artifact, copies the checkout's `test/`
into the unpacked package (the package ships no tests) and runs the suite on
both runtimes: `files` decides what ships, and a test that references a file
outside it passes in a checkout and fails for users. The Windows job runs the
same gate without Bun, which exercises its `.cmd` and CRLF branches; an
argument it does not know is exit 2, so a misspelt `--require-bun` cannot
silently skip the Bun half. `prepublishOnly` runs the gate before every
publish, while a bare `npm pack` does not — use `node scripts/tarball.mjs` to
check an artifact by hand, with `--require-builds` when a tree without
`native/bin` should be an error rather than a skip.

Every job carries a timeout. A `bun (macos-latest)` job can still be cancelled
with **zero steps** and no log: the annotations say "The job was not acquired by
Runner of type hosted even after multiple attempts", which is GitHub giving up on
a hosted macOS arm64 runner about 15 minutes after the job is queued. Measured as
an A/B on the same workflow (2026-12-18): 15m02s and 15m01s to cancellation with
a 15-minute budget, and 15m01s with a 45-minute one, while the rerun was queued,
got a runner and finished in 2m14s. No budget prevents it — `gh run rerun
--failed` is the answer. What the budgets do is bound the work, and the step's is
the smaller number on purpose: a step that outruns its budget *fails* and keeps
its log, where a cancelled job has nothing to read. `test/style.test.mjs` holds
that every job has a budget above the sum of its steps', that every step which
runs a process carries one of its own, that the suite steps set
`CODAR_OFFLINE=1`, and that a job whose step runs the suite in the checkout
(`node --test`, `bun test` — inline or as a named block step) checks out tags
(`fetch-depth: 0`) so the CHANGELOG's tag check is not skipped there; the
tarball job runs its suite inside the unpacked package, which has no `.git`
at all, so it does not fetch tags and can not.

## The native proxy binaries

Moved here from the README on 2026-12-04: this is the manual, and the front
page should say what the thing does rather than how its five packages are
built. Nothing below changed in the move.

Each platform's build ships in its own npm package, and the main package names
all five in `optionalDependencies`:

| package | os | cpu |
| --- | --- | --- |
| `magpie-plugin-codar-darwin-arm64` | `darwin` | `arm64` |
| `magpie-plugin-codar-darwin-x64` | `darwin` | `x64` |
| `magpie-plugin-codar-linux-arm64` | `linux` | `arm64` |
| `magpie-plugin-codar-linux-x64` | `linux` | `x64` |
| `magpie-plugin-codar-win32-x64` | `win32` | `x64` |

The proxy lives in a private (0700) directory under the temp root, made for it
by the plugin and holding its socket and ready file. On Windows those modes
are the read-only bit and nothing more: the ready file's access token is
protected by a per-user directory rather than by an ACL. The runtime's `%TEMP%`
is already per user in the ordinary case; when it is not — a service whose
`TEMP` is unset falls back to the shared `%windir%\temp` — the plugin makes
its directory under `%LOCALAPPDATA%\codar-plugin` instead, which is per user by
construction. Should `%LOCALAPPDATA%` be missing too, it falls back to
`%USERPROFILE%\AppData\Local`. A machine where the only directory left is the
shared `%windir%\temp` does not start the proxy at all — the request takes the
plain fetch — rather than leaving a live token in a directory other users can
read. The plugin removes that
directory when the proxy exits, and so does the proxy itself on its way out —
so a plugin process killed outright, whose own cleanup never runs, still
leaves nothing behind once the proxy it started sees its stdin close. When
both die without a handler, the next start sweeps such a directory away, and
only on proof: the ready file records the proxy's pid, and a shell is dropped
only when that process is gone. A directory the sweep cannot judge (an older
build's ready with no pid, no ready at all) is left standing rather than
guessed at; an empty one with no ready file is removed once it is a day old,
since nothing is ever going to appear in it.

A package manager installs the one whose `os`/`cpu` match the machine and skips
the other four, so an install is one 5.83–6.66 MB build (2.43–2.81 MB of tarball — the win32 build
sits at the top of the unpacked range, so re-measure these numbers whenever the
proxy grows — plus the main package's 473 kB, measured 2026-12-31) instead of all five: 31.1 MB unpacked
(31,068,286 B) became 5.83–6.66 MB on disk and a 13.1 MB download (13,085,999 B) became 2.43–2.81 MB.
The five platform ranges were re-measured byte for byte on 2026-12-31 from the staged packages under
`native/packages` — uncompressed 5,834,288 / 5,984,957 / 6,223,402 / 6,364,661 / 6,660,978 B, npm's own
tarball sizes 2,429,715 / 2,517,693 / 2,645,111 / 2,686,824 / 2,806,656 B — and the two totals are sums of
those five, not separate measurements: 31,068,286 B unpacked and 13,085,999 B of tarball. (The linux-x64
build moved 4 kB the same day the redirect rules in `main.go` changed, which is exactly the case this
sentence exists to catch: `native-packages --stage` re-stages, so every number here is re-read after a
Go change, never carried over.) (This entry once
called the 13.1 MB the vendor's desktop installer; that is a different artifact, the app archive quoted in
the sidecar section below, and a lane that added the five numbers caught the mix-up.) The `cpu` field is
npm's spelling — `x64`, never Go's `amd64`, which npm refuses outright with
`EBADPLATFORM` — while the binary inside keeps the Go-flavoured file name
(`codar-proxy-darwin-amd64`), which is the name the plugin looks for.

The plugin finds the build by resolving the platform package it was given
(`lib/native.mjs`, `binaryPath`), not by computing a path from `process.arch`:
what landed was the package manager's decision, and on Apple Silicon an x64
runtime under Rosetta reports `x64` and needs the x64 build. A working tree
without those packages falls back to `native/bin`, and an install with no
platform package at all (an `npm install --omit=optional`, say) falls back to
the plugin's ordinary fetch — the old fingerprint, see the README's [Notes](https://github.com/MisonL/magpie-plugin-codar/blob/main/README.md#notes).

Nothing runs at install time: there is no postinstall script. That is deliberate
— Bun blocks postinstall scripts of packages it does not trust (measured on Bun
1.4.4; magpie had moved to 1.4.5 by 2026-12-01, and the suite passes there too),
so a package that placed its build in an install script would silently have no
proxy on the runtime magpie actually uses.

Where the builds come from:

- **Built locally, not in a release workflow.** `npm run native:all` (the second release step in `CONTRIBUTING.md`; the first is `catalog.mjs --check`, which reads the vendor's public catalog endpoint and so runs anywhere — on a fresh clone or a CI runner, no token and no config, with the config used only when it is there; `.github/workflows/catalog.yml` runs that same check weekly so drift is noticed before a release rather than during one (the 2026-12-14 slot ran about sixteen hours late and failed on real drift; the 2026-12-21 slot ran about seven hours late and passed; a scheduled slot can arrive hours late, so run it by hand before releasing) — and it is deliberately not part of the push CI — the suite is offline, and a job that goes red when a third party is down teaches people to ignore red) builds every target on the machine running the release, with `CGO_ENABLED=0`, `GOOS`/`GOARCH` per target, and `GOTOOLCHAIN=go1.24.3` (darwin, linux) or `GOTOOLCHAIN=go1.26.7` (win32) — the exact toolchains the Codar desktop sidecars use, re-read against the 0.3.27 stable package (first read 2026-11-27 from 0.3.21, re-verified 2026-12-02 and 2026-12-24, the last against 0.3.27) — with `-trimpath` and `-buildvcs=false`. `npm version` does not run it, and `prepublishOnly` does not build: it refuses to publish unless four checks pass — every build is there, is what its header and machine say it is, is not older than the proxy's own source, and carries this tree's fingerprint (`build-native.mjs --check --strict`); each build's own Go record names this repo, its platform, its toolchain and the sidecar's `DefaultGODEBUG`, and its bytes match the sha256 the build wrote (`--buildinfo`); the packed tarball runs its suite on both runtimes and installs into a scratch project (`tarball.mjs --require-bun --require-builds`); and the staged platform packages hold exactly these builds (`native-packages.mjs --check`).
- **The binaries in the published platform packages are reproducible from the tag, and that is now a checkable claim.** `native/bin` is not committed, so a fresh checkout of `vX.Y.Z` has no binaries — but a rebuild with the same toolchains and a clean environment gives the same bytes, and `builds.json` records the sha256 of each one. (Measured 2026-11-29: five targets rebuilt in another directory, twice, one with a cold `GOCACHE`, matched the shipped digests exactly.) The build pins what it reads: `-trimpath`, `-buildvcs=false`, `GOOS`/`GOARCH`/`CGO_ENABLED`, `GOEXPERIMENT=none`, `GOAMD64=v1`/`GOARM64=v8.0`, the toolchain per target, `GOENV=off` and `GOWORK=off` — the last two matter because an empty `GOFLAGS` does not clear it, and a `go env -w GOFLAGS=-overlay=…` would otherwise compile another file while the fingerprint still named this tree's sources. The fingerprint covers every file the compiler can read under `native/cmd` (`.go`, assembly, a `.syso`, an embedded asset) plus `native/go.mod`/`go.sum`. A binary whose marker, build record or recorded digest disagrees with the tree is refused before anything is uploaded. Since 0.2.4 each one carries no VCS stamp (`-buildvcs=false`) and no build path (`-trimpath`), so `go version -m` reports the module as `(devel)` rather than naming a commit — a stamp read from the checkout the build ran in named the wrong commit on the 0.2.0–0.2.3 builds.
- **Seal before you tag.** After `npm run native:all`, run `npm run native:seal` and commit
  `native/builds.lock.json` with the release: that file is the record `release-digest` compares the
  shipping bytes against, and it is the only digest copy that is not sitting in the gitignored directory
  it vouches for (see "What the gates themselves were checked against"). A tag whose `release-digest` job
  disagrees with the committed seal is a stop-and-read, not a warning to suppress — it means the bytes CI
  built are not the bytes somebody recorded, which after 2026-12-31 the job says by name. CI's macOS job
  seals its own download before running the suite, because a different toolchain is expected to produce
  different bytes and a green suite must not depend on which runner built them. Read the point honestly: `--seal` will seal any
  directory whose own `builds.json` agrees with it, so it is no defence against whoever runs it — the
  defence is that sealing changes a *committed* file, that a re-seal prints the names that moved with
  both of their digests (and only those — a one-name change is one line, measured 2026-12-31), that
  `--seal` refuses a directory whose bytes disagree with its own manifest and writes nothing then, and
  that a release diff nobody wanted is a release nobody should tag. A row drives all of it through the
  CLI in a scratch directory (`CODAR_NATIVE_OUT`), because before that row existed the only *automated*
  caller of `--seal` was the macOS job (a person follows the release steps above), which meant the record every release is compared against was the one part
  of the gate no test could turn red. One consequence is stated rather than discovered at a tag: the
  tag-only `release-digest` job now also demands byte-equality with the releasing machine's committed
  lock, so a tag whose runner built with another toolchain goes red by design and has to be read, not
  rerun away.
- **A tag is what CI verifies — after the packages are out.** Pushing a `v*` tag runs the whole suite and, in a `release-digest` job, reuses the five builds the `native` job made and prints `SHA256SUMS` (the source fingerprint and each binary's digest) with the same script the releasing machine runs. `npm publish` happens before that push, so the tag's file is the *confirmation*, not the gate: the release step that can still stop anything is the local `node scripts/release-digest.mjs > /tmp/SHA256SUMS.v<version>` run in the release line below, and its output must be compared with the tag's job before declaring the release done. A mismatch means the published bytes did not come from this tree — deprecate the version (npm will not let the number be reused) and say so in the release notes. `npm publish --provenance` would say it cryptographically, but it needs a public repository or a paid plan, and this one has neither.
- **What can be checked, and what CI checks.** Anyone can rebuild with `go run`/`npm run native:all` and run `out=$(gofmt -l .) && test -z "$out" && go vet ./... && go test ./...` in `native/` — the formatting check is not decoration: `gofmt -l` exits 0 whether or not it lists a file, so the list must be empty for the command to mean anything (`main_test.go` had been unformatted since it was written, 2026-12-10), where the proxy's tests pin what it sends and how it decides (the forwarded hosts and headers, the proxy decision, the last-address dialer). Every release also ships the source in the package, so the code the binary was built from is readable side by side. CI's `native` job builds all five targets from the same source with the same toolchains and refuses a binary whose `DefaultGODEBUG` differs from its platform sidecar's; it uploads the result for the `tarball`, Windows and macOS jobs to install and run — the binaries in CI are not the ones published (they are built on the releasing machine and the gates read `builds.json`), so a user who wants to verify what they installed must rebuild and compare the digest. The gate also installs the packed main package into a scratch project through a registry served from a local directory, and requires that install to land exactly this machine's platform package and that the plugin starts it: a bare unpack cannot show that, and the release that shipped five builds in one package shipped for two minor versions because nothing checked the install path.

**The darwin builds are not signed or notarized.** They run on an ordinary Mac, but a machine with a mandatory-signing policy or an MDM allow-list can refuse to `spawn` them, and the plugin then falls back to its ordinary fetch — the request still goes out, with the runtime's own TLS shape instead of the desktop's, and nothing tells the person which one carried it. Signing needs a Developer ID certificate at build time; until then, a managed Mac may use the fallback without noticing.

What the proxy does, briefly: it listens on a private socket in the temp directory (loopback TCP on Windows) and forwards only the four vendor hosts the desktop's cloud-network controller accepts, with only the headers the plugin lists. It holds no credential of its own — the token is passed in per request — and it writes one file, the ready file in its own temp directory that tells the plugin where it is listening, its own pid (so a later start can tell a dead shell from a wedged live one), the nonce the parent handed it over stdin (so a ready planted by another process is not taken as this start's), on Linux its PID namespace (so a sweep running in another namespace cannot read its live proxy as gone), and on Windows the per-run header token that proves a request came from the plugin (written with mode 0600, which on Windows is the read-only bit; see the note above). It writes nothing else.

### What the request itself looks like

The proxy is a rebuild of the Codar desktop sidecar's provider client (the
0.3.13 binaries, re-read through 0.3.27): the sidecar's `http.DefaultTransport.Clone()` shape, with the
TLS floor at 1.2, its last-known-address `DialContext`, and a direct connection to
**every** host in the desktop's official set with `HTTP(S)_PROXY` ignored. The desktop
gets there through internal/cloudnet: `newProviderHTTPClient`'s own branch is
`CODAR_MODE != "desktop" && requiresDirect(base)`, so in desktop mode it leaves the
clone's `Proxy` alone and hands the transport to the scoped wrap, whose
`(*Manager).newTransport` clones a transport and zeroes its `Proxy` — and the set that
routes a request there, `cloudnet.officialHosts`, is the same four names this proxy
allowlists (their addresses are the four `mapassign` calls in `cloudnet.init`,
transport.go:24-27, read out of both 0.3.27 binaries on 2026-12-25). This program
decides the same question in one step at `applyProxyPolicy`, off the same set. It is built with Go 1.24.3 where
the macOS and Linux sidecars are, and Go 1.26.7 over a `go 1.24` module where
the Windows one is, reproducing that sidecar's `DefaultGODEBUG`
(`tlssecpmlkem=0` among them). Both toolchains were re-read from the current
stable desktop (0.3.27, 2026-12-24) and still match. `GOEXPERIMENT=none` is not
part of the match — the experiments it turns off are not on the TLS path — and
that was checked the only way it can be: capturing the ClientHello from both
builds and finding every static structure identical (only its random and
`key_share`, random by design, differ).

On the wire the proxy sends only the headers the plugin listed — `Authorization`
and `Content-Type` for a card request, plus `X-Api-Key` and `Anthropic-Version`
for a chat one. Host is the vendor's name alone (the sidecar builds every URL
from a bare `https://<host>` base, so no `:443` ever appears); `User-Agent`,
`Accept-Encoding` and everything else are Go's, as on the sidecar's requests.
The User-Agent is Go's automatic one and follows the ALPN choice the server
makes (`Go-http-client/1.1` where the server selects http/1.1, as
`api.claw.speedai.com` does; `Go-http-client/2.0` where it selects h2, as
`api.kuaipaper.com` does). Chat uses the same transport: the loader answers a
`fetch`, the answer is streamed back as it arrives, and the proxy bounds
silence rather than total length, so a long answer is not cut at a deadline
meant for short ones. `chat.headers` still sets the Go client's `User-Agent`
for the host's own outbound requests, which is a separate path.

### Where the two transports had drifted (2026-12-31 review)

`lib/guarded.mjs` is written as "fetch with the proxy's rule", so a machine with no build for its
platform and a machine with one are supposed to answer a vendor the same way. A lane that read the
two side by side — driving `main.go`'s real `ServeHTTP`/`clientFor`/`checkRedirect` through
`httptest.NewTLSServer` next to `guardedFetch` with a scripted transport — found four answers that
meant two things, each landing on the expensive side from the JS road:

- **A `307` whose Location answers 200.** The proxy stops: its outgoing body is an `io.NopCloser`
  with no `GetBody`, so net/http cannot replay it, and the 307 is the answer. The fallback re-sent a
  string body and followed, which handed `login` a token and sent the write twice. Two rows pinned
  the divergent half, and the note in `guarded.mjs` asserted the two agreed. The fallback now stops
  at a 307/308 that would replay a body and follows a bodiless one, as Go's client does;
  `main_test.go` pins the proxy's stop (giving the request a `GetBody` turns it red).
- **A `Location` only one parser can read.** WHATWG deletes a tab standing inside an address and
  folds a full-width letter into the ASCII host; `net/url` refuses both. One header meant a hop that
  landed 200 here and a 502 there. `hopOf` refuses a control character in the raw value and an
  authority the platform mapped (`mapsAuthority`); a non-ASCII *path* still hops, because Go escapes
  those and the vendor's own answers carry Chinese paths.
- **A self-referential `Location`.** The proxy asked the same endpoint five times with the same
  credential before its own hop cap refused, where `hopOf` stopped at the first. `checkRedirect`
  refuses a hop back to the address just sent, and a Go test counts the upstream hits.
- **Framing.** `Transfer-Encoding` was a substring test, so `xchunked` chose chunk framing and
  dropped the `Content-Length` beside it; a `Content-Length` written twice with the same value was
  refused where net/http's `readTransfer` accepts it; and a status below 100 was skipped as if
  interim, which ate the real head and then reported the socket as closed. The length rule and the
  framing rule are measured against `http.ReadResponse`, not guessed: a lone `chunked` (in either
  case) frames, every other coding and every comma shape (`gzip, chunked`, `chunked, gzip`,
  `chunked, identity`, `chunked, chunked`, `chunked,`, `,chunked`, `chunked ,`, `xchunked`, `identity`,
  and a field that is present but empty (`unsupported transfer encoding: \"\"` there, a refusal here) is
  "unsupported transfer encoding" in both, and `7`/`7` is one length where `7`/`8` is none. The
  re-review corrected two things here: the first cut took the *last token* of the list, and this
  paragraph claimed all three rules mirrored Go. They do not. A status below 100 is the plugin's own
  refusal — Go's `ReadResponse` hands a `099` back and lets the transaction go on — and it is written
  down as ours, not as a mirror.

The proxy's own sentences reach the card as well. `proxyErrorText` passed net/http's quoted echo of
an unparseable Location through, which printed a one-time code and an address as the plugin's error
text; it cuts the quoted span now, and the plain-text body at the refusal site goes through
`scrubLine` like every other echoed sentence. `scrub` maps our *connection-class* vocabulary
(`read ECONNRESET`, `codar-proxy: connection closed before the answer`) to 「和科搭的连接中断了，请重试」 and
nothing else: the proxy's gate sentences (`host not allowed`) stay, because 2026-11-29 kept them for
naming which rule answered, and `scrub` serves three roads, so it makes no claim about the day.
Finally, the sign-in page's `/send` had a cooldown that a vendor refusal gave back and no lifetime
bound — one solved captcha replayed the route 100 times and the vendor answered 100 times, with no
429 — so `maxSends` spends an attempt per refusal, the way `/verify`'s budget always has.

### The page, the host, and the numbers on the card (2027-01-01 review)

The sign-in page keeps the credential out of the browser and the browser out of the credential, and it
is also a **local server with a protocol**: `Host` must name this origin before routing (a name that
resolves to loopback gets 403 — measured with raw sockets, because `fetch` drops `Host`), `Origin` must
too, a non-`application/json` POST is 415, the path carries 128 bits, and the listener sits on
127.0.0.1 alone (the machine's LAN address answers `ECONNREFUSED`). Vendor prose reaches the DOM through
`textContent` only, and `safeQr` decides what may become an `img.src` (`javascript:`, `file:` and plain
`http:` never do; a loopback decoy logged zero requests).

Two rules a review had to add, both of them "one owner, two owners":

- **The stage has one writer, and the page must be allowed to speak to it.** `wait()` is the host's
  promise, so a page that has stopped asking has to say so: the replaced-code road and the too-large-body
  road painted their last screen and left `stage: "waiting"`, and magpie answered 「登录已取消」 for a
  sign-in the person had watched fail, after the listener's whole TTL. `POST /end` carries the page's
  sentence (bounded, scrubbed, `clean`/`know`/`cut` like any other vendor text) into the listener's own
  state machine; a sign-in that already holds a token answers 409, so the route cannot undo a success,
  and its worst case is the cancel the person could do by closing the tab. The rule is the one the
  vendor-refusal road already kept ("left unsettled, the host sat on the page for the listener's whole
  TTL"); what was missing was that the page's own ending was never given that word.
- **A box that will not show a code must say so.** `guarded()` dimmed the QR box only where it parks an
  answer for another tab, so on the tab the person is reading, a refused image URL left the box saying
  「正在获取二维码…」 — the blank-box lie `img.onerror` exists to prevent, reached by the other road to the
  same box. The branch veils with its own sentence and makes the box the redraw click that sentence names.

The card's figures are the same kind of rule. A number has to be one the card can **write down**: a float
was already refused because points are whole, and the review measured that `9007199254740993` drew
「9007199254740992 点」 and a 300-digit run drew 「1e+300 点」 — a number the vendor did not give.
`exactlyWhole` (integer, within `MAX_SAFE_INTEGER`) answers the balance road and, through `countable`, the
free-model quotas; the second site is what stops a stated-but-unwritable `remaining_quota` from being
redrawn as 「免费使用中（不限量）」, which is an over-claim, not a fallback. A `null` quota is still the
vendor's own "no total" and still reads 不限量 — a reading, kept, and named in Known unknowns.

### What the gates themselves were checked against (2026-12-31 review)

Two roads in that same tree were read by the other lane, and each had one owner who did
the rule halfway.

**The config hook dropped the plugin's address on catalog rows only.** The line carried the
comment "the same rule as the models hook", and the branch that a vendor-only row — a model
the vendor added after the last `catalog.mjs` regeneration, already picked by magpie — falls
into was `: m`: handed back verbatim, so `providers.json` kept saying `api.claw.speedai.com`
under a `provider.api` the person had re-pointed to their own proxy, while the models hook
moved the very same row on the same run. Both arms call `dropOwnAddress` now; the row uses a
non-catalog id and asserts the *absence* of the URL (that is what the rule means for a row
there is no record to merge into), and it keeps a person's own address where they wrote one.
The sibling row got its own `api` object, because the first version spread it shallowly
(`{ ...row, id: stray }`) and shared the `api` **object** with the listed row. That is hygiene,
not a pinned property, and the story first told about it was wrong: the re-review shallow-ed
the spread again and **no row turned red**, because the assertion reads the stray row's own
`api`, which the merge had already rewritten through the shared pointer in the same pass — so
the row caught the reverted hook either way. Writing "a green row that tests nothing" from
reading the code, when the experiment says otherwise, is the mistake this loop keeps making;
the measured claim is "one less way for a future assertion to be blind".

**`closeProxy` scheduled its escalation instead of waiting for it.** `stopChild`'s
SIGKILL-after-2s was an unref'd timer nobody awaited, which is fine for the shipped binary
(it reaps itself on stdin EOF, measured) and wrong for the case the comment names — a wedged
or replaced binary that traps SIGTERM and ignores stdin close: `closeProxy` returned, the
host exited inside the window, and the child survived with the directory already removed.
`stopChild` now returns a promise and `closeProxy` awaits it: it resolves as soon as the
child is gone, and the post-kill grace is 500 ms, so the ordinary path costs milliseconds. That grace
timer is kept **ref'd**, which is the part a machine had to teach: after the kill the child handle is
unref'd and the grace timer was the only handle left, so on a loaded Linux runner the process decided the
loop was empty before the child's `exit` event arrived, and Node 22's test runner reported every remaining
test in the file as cancelled — "Promise resolution is still pending but the event loop has already
resolved" (CI run 53010009758, 2026-12-31; it passed locally on macOS under Node 22 and only showed up on
the runner, which is why the fix came with a comment rather than a theory).
The row starts that stand-in through the transport and asserts the pid is dead when
`closeProxy` resolves; dropping the `await` turns it red in about a second (measured 1.00 s;
the first line here said 2.6 s, which is what the same row costs when the file runs with its
neighbours and the machine is busy).

Also: when a row is driven by `--test-name-pattern`, **print the test's name in the output and
read it**. A pattern is a substring regex over test names, not over assertion messages: an
earlier verification this round passed a pattern drawn from an `assert` message, ran one
unrelated test, and reported green for a mutation that the intended row would have caught.

A lane read `scripts/` instead of `lib/`, and planted a defect in each gate's subject to see whether
the gate notices. Ten findings, all closed; the two that mattered were about the gates vouching for
themselves.

**`release-digest` used to read its own evidence out of the directory it was attesting.**
`native/bin/builds.json` lives *in* `native/bin`, which is gitignored: flipping a byte in two of the
five builds and writing the new sha256 back into that manifest made `--check --strict`,
`--buildinfo`, `release-digest`, `native-packages --check` and the tarball gate's install half all
pass — the script printed a `SHA256SUMS` stating this tree's source over bytes no gate had ever
compared to a record outside the directory. `native/builds.lock.json` is the copy that is committed:
`npm run native:seal` (`build-native.mjs --seal`) writes it from a directory that already passes its
own manifest and `inspectTarget`, and `release-digest` refuses any byte that disagrees with it, after
its named checks so a directory with a specific fault still reports that fault first. What this does
*not* buy is stated rather than implied: a commit that changes the binaries and the lock together is
invisible to every local check, and the outside anchor for the bytes that actually shipped is the
registry's own integrity, which `native-packages` compares once a version is published.

**A publish could report a match it never computed.** `packIntegrity` returns "" when npm is missing,
when `npm pack --dry-run` fails (the repository's own cache-lock note) or when npm changes its JSON
shape — and `publishPlan` read an empty local digest as "the registry already holds this build's
digest", so a run could print `published 5 package(s) at 0.3.5` over bytes that were somebody else's.
An unreadable local digest is now `unverified`: the package is not published again (npm refuses a
second 0.3.5) and the run stops and says that nothing was compared. A registry that states no digest
is still answered on the version alone, as `landed()` is — the two "no digest" answers are different,
and that difference is the finding.

A gate that answers with the wrong sentence has no row that can pin the right one: the link check added
  above `bin/<build>` first lstat'ed the *directory*, so a missing `bin` read "cannot be lstat'ed" and the
  gate's own `no bin directory` reason became unreachable; letting ENOENT fall through instead reported
  `bin/<file> missing`, the file-level sentence for a package with no directory. Only a row caught the
  second attempt. Both sentences are asserted now, with the restore (2027-01-01 re-review).

Three smaller ones, same shape. `native-packages --check` asked `statSync` about `bin/<build>`, which
follows a symlink, and never listed the directory: a symlink read as a staged build, and a *second*
build riding along inside the same `bin` (npm packs the entry, so the darwin tarball grew by a linux
binary and the check still said `present`). It now lstats the file and requires `bin` to hold exactly
the one name the package states. The exec-bit question was skipped on Windows, which is the platform
where the answer is least readable, so the mode is now read from `npm pack --dry-run --json` before
anything is uploaded — the same number on every machine, and "npm did not answer" is a refusal rather
than a pass. `build-native --check` also refuses a symlinked build now, and the dead post-loop
`if (!sawGo) return 2` in its `--buildinfo` pass is gone: a target whose toolchain cannot answer
already returned inside the loop, so the guard was an unreachable ok branch of exactly the kind this
repository documents elsewhere.

The sweep driver had the bug the repository's own traps warn about: `runCase` restored the file in a
`finally` that sat on the *second* child, so a mutation that broke syntax returned from the first
catch and left the mutant in place; the next case read it as its baseline, its own "restore" wrote it
back, and both a poisoned `RED` and a poisoned `GREEN` disappeared from the tally that the docs quote.
One `try` now covers both children, and the driver refuses an argument it does not know and a
`--group` that selects nothing (both used to exit 0, `--auditt` running the ordinary sweep and
printing a tally that looked like the audit's answer). `runCase` is exported so a row can plant a
syntax-breaking mutation and assert the file came back — which is what the fix needed and what no
number of prose in AGENTS.md could substitute.

What the gate audit did *not* find: `release-digest` refuses a missing manifest, another tree's
manifest, a sixth `codar-proxy-*` and a directory named like a build; `build-native --check` refuses
stale builds and stray targets; `catalog.mjs --check` refuses a single changed field, a hand-added
field and an empty answer; the audit reports `UNDECLARED`, `PHANTOM` and `DRIFT`; and the proxy
environment agrees on both roads and both runtimes — `guardedFetch` and the Go proxy leave a
user-named `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY` alone, where a bare `fetch(new Request(url))` on Bun
sends the credential to it.

### What the shipped artifact was checked against (2026-12-31 review)

The repo tree and the packed tarball are two worlds that have to answer the same questions, and a lane
that read the boundary itself found the one place this plugin dies on a machine that installed it
correctly: `modelsOf` read `m.id` off whatever `lib/catalog.mjs` held. A record deleted by hand with its
comma left behind is valid ESM and invalid JSON, so the element arrives as `undefined` and the
`TypeError` escapes the `config` hook — which this file already says means the provider does not exist
at startup — while `provider.models`, catching the same error, served 0 models with no error line where
the clean tree serves 23. One file, two readers, two answers, the silent one worse. `catalogOf` has
dropped a non-record since 2026-12-24 and the suite's own row about it opens by naming "the same
`Promise.all` trap as the config hook" while testing only `catalogOf`: a row can state a hazard and
guard the wrong reader for a year. The filter is shared now (a plain object with a non-empty string id),
pinned by loading a copy of the plugin whose catalog file was rewritten with a leading elision, and by a
direct pass of `null`, a bare string, an array, an id-less object and an empty id through `modelsOf`. A
query-string re-import of the same copied `index.mjs` does **not** work for this — the module patches a
module-level object on load, so a second load of the same path collides; a damaged-file case needs a
second temp directory.

Three smaller green-lies came out of the same walk. `npm run native:test` in an installed package
answers exit 0 over `[no test files]`, because the package ships the proxy's source and not its test,
while the shipped README offers that command as the way to verify the transport: the script now requires
the file, and the README says which commands are checkout-only. `build-native --check` in an install
prints five `missing` lines and a refusal, which reads as a broken build rather than as a tree that npm
never gave a `native/bin` to: the reason is printed with the counts. And `scripts/catalog.mjs --check`,
the only thing the weekly cron runs, folded a duplicated id into last-wins and reported an unchanged
file on a 24-record list — `parseCatalog` refuses it by name now, beside the three hand-edit shapes it
already refused, which is the same argument as `parseCatalog` refusing a `null` record: a gate that
cannot *say* what it saw is a gate that reports success.

Measured and holding, so nobody re-derives it: the packed import closure resolves completely (seven
modules, no repo-only read, no runtime `.md`, `native/bin` reached only behind `existsSync`); the four
hooks answer offline from a registry install on node 24 and bun 1.4.4; an `optionalDependencies` miss, a
renamed binary and a mode-444 binary all fall back (29 ms) with a sentence that says which; the
`x64`/`amd64` fold resolves a foreign platform package flat, nested and under bun's isolated linker; the
exec bit survives npm on all five platform packages; both transports return byte-identical bodies from
the installed artifact; and the generator reproduces the committed file byte for byte while refusing
every refusal-rendered-as-200 shape without writing a thing.

### What the credential's footprint was checked against (2027-01-01 review)

A lane read every byte the plugin writes and every string it lets out, on the theory
that a credential's life is longer than the request that carries it. Four things were
fixed; the rest is recorded so the next reader does not re-derive it.

- **The gate's own records.** `native/builds.lock.json` and `native/bin/builds.json`
  are refused when either is a symlink, and written `wx`+rename rather than by name.
  Before this, a link at the **manifest** made `--check --strict` answer `present` about a
  swapped binary — `--check` never reads the seal, whose only reader is `release-digest` —
  and a link at the seal is what `--seal` wrote through, into whatever it pointed at. A
  re-review read the call graph after the first telling of this named the seal for both
  halves (2027-01-01); the attack was real and the file was wrong, so the two are separated
  here. The binary path had refused a pointer since 2026-12-31; the files that decide what
  the gate believes are the ones a swap actually needs.
- **Modes.** `writeFileSync` and `mkdirSync` take their mode from the umask, so under
  `umask 000` a build left `native/bin` and the spawned binary 0777, `catalog.mjs`
  wrote the module `index.mjs` imports at 0666, `native-packages --stage` staged
  world-writable package directories, and the Windows per-user temp root (where the tcp
  ready file holds the proxy's nonce) arrived 0777 — and on Windows that mode is not
  the protection at all, since this repository measured `0o666` for every writable file
  there: what keeps that directory private is that `%LOCALAPPDATA%` belongs to one user,
  and the 0700 is defence in depth for a POSIX run of the same code. A link planted at
  `<LOCALAPPDATA>\codar-plugin` is refused rather than followed, so the `chmod` cannot
  land on somebody else's target; the shared temp is returned instead, which is the
  answer `tempIsShared` declines the start over (2027-01-01). The gate's own scratch tree in
  `scripts/tarball.mjs` was built 0777 too. Every writer that *creates* a file states its
  mode now (`build-native.mjs`, `catalog.mjs`, `native-packages.mjs`, `tarball.mjs`);
  `lib/native.mjs`'s own root is 0700; and `build-native.mjs`'s `go.mod` rewrite is a plain
  `writeFileSync`, which preserves the mode the file already had — recorded rather than
  changed. `--check` refuses a build carrying `S_IWGRP|S_IWOTH` on the platforms that can
  answer the question, and `native-packages --check` asks the same of the **staged** file,
  because a re-review found that `build-native --check` never reads `native/packages` at
  all: a chmod 777 on a staged binary was a clean `present` (2027-01-01). The same gate then
  learned the link question one level up: it had asked whether the staged *file* was a
  pointer and never whether `native/packages/<pkg>/bin` was one, so a private directory
  holding one clean build read `present` while npm packed the link's target (2027-01-01, the
  lane that turned "a gate file behind a link is not a gate" onto the round's own fix).
  Neither refusal is asked on Windows, where libuv reports 0o666 for any writable file, nor
  means anything on a volume that reports one mode for everything (an exFAT image and an SMB
  mount both answer 0700 whatever `chmod` was told) — and that platform half is now
  `modeGuarded(t, platform)`, a predicate with a truth-table row of its own, because the row
  that pinned the arm is *skipped* on the one platform the term names, so deleting it turned
  nothing red on any machine. `grep -rn umask` used to answer nothing.
- **Who may rewrite what the plugin spawns or imports.** The runtime's scratch is
  private on every road (measured at umask 077/022/000: dir 700, `proxy.sock` 600,
  `ready.json` 600, and `main.go`'s own `MkdirAll(0o700)`+`Chmod(0o600)` cannot be
  widened); `mkdtempSync` is 0700 whatever the umask; a planted `<ready>.part` symlink
  is not written through; and no runtime module writes file *content* — `lib/native.mjs`
  creates and clears its own private directories and nothing else — so the only credential
  file on the machine is the one the person or the desktop wrote.
- **A fixture that looks like a key is assembled at runtime.** GitHub's push
  protection blocked a commit of this suite over a `xoxb-…` test string in
  `test/plugin.test.mjs` (2027-01-01) — the fixtures here exist to *be* the shapes the
  gate cuts, so the one that another vendor's documentation spells out is built by
  `["xox", "b"].join("")` rather than spelled out. Not obfuscation to fool a scanner:
  the shipped package carries no such string, and the row still asserts the cut.
- **One shape gate, three roads.** `catalogCredentialShaped` is asked of the vendor's
  list (since 2026-12-20), of the person's own `provider.codar.models` table as the
  `config` hook merges it, **and** of the same table on the live road
  (`provider.models`, which is what magpie renders) — three, not the two this section
  used to name, and the third was the one left open: it asked only `echoesIn`, never
  read `modelCredential` and had no length bound, so an AWS-shaped id was served whole
  at any length and a key parked behind 9,000 filler characters was served whole too
  (2027-01-01). `unservableRow(named, nameText)` is now the single question
  (`MAX_SERVED_FIELD_CHARS = 512`); the live road keeps the catalog's own two answers —
  an id that no request can ask for costs the record, a name that carries one costs the
  word and falls back to its id — and gates the id first, because the fallback is
  `String(m.id ?? k)` and a rename of a credential-bearing name would otherwise write
  the credential back. The 2026-11-29 rename was never a guard for that file.
- **A credential is not a key to send in any spelling.** `tokenOf` refused a wholly
  entity-encoded run only, so `&#101;eyJ…` was a 133-character string the loader handed
  out as `apiKey` and the refresh put in an `Authorization` header, while
  `echoesKey`/`cutKey`/`scrubShapes` read the same bytes as the account's key and
  `unusableKey` answered "nothing signed in". Any `&#…;` now disqualifies a key; a
  percent sign does not, because an opaque key may legitimately carry `%20` (2027-01-01).
- **The chat request, and the headers it carries.** `gatedChat` hands the person the
  vendor's own answer whenever the refusal is not one of the two client gates; that promise
  now stops at a credential or a personal number, because a refusal body quoting
  `sk-…` or a phone is drawn by magpie as the error line (2027-01-01, from the lane that
  read the streaming road end to end). A refusal whose `content-type` claims
  `text/event-stream` is read and translated like any other refusal body — the carve-out
  that left it alone was pinned with a 403 fixture and so guarded the refusal rather than
  the stream, and the "hand back the very Response" assertion now sits on a 200, which is
  the only answer that can really be streaming. Both rewrite arms delete
  `content-encoding` and `content-length`: `res.text()` is decoded text, so the old headers
  described bytes that no longer exist. On the no-build road `keepChatHeaders` — built from
  `FORWARDED`, in `lib/native.mjs` beside that list — sends the proxy's header set instead (a row
  compares `FORWARDED` with the Go `forwarded` list it mirrors; nothing did before, and the hop
  limits on that same boundary have had a comparing row since 2026-12-19)
  of the host's entire bag, at both of the fallback's two entries; the `user-agent` is left
  divergent on purpose (Go names itself, JS names the plugin) because the vendor's gate may
  read it and nobody has measured which one it reads.
  The re-review of that fix (2027-01-01) found three assumptions behind it. **Which bodies are
  read** is now a deny-list, not an allow-list: a 403 with no `content-type`, an
  `application/xml` page or an `application/octet-stream` body had been handed back whole, which is
  the same credential leak reached through a header the endpoint does not set; only a type naming a
  container is returned untouched, because buffering one would destroy a payload for a sentence never
  seen in one. That list is **anchored**: it began as a substring test, which passed `application/zipper`
  and `application/pdfs` unscrubbed because they merely *start* with a word on it — a media type is one
  token, so parameters are stripped and the token is compared (the families `image/`, `video/`, `audio/`,
  `font/`, `multipart/` match as prefixes because `image/*` *is* a family; the sealed types match exactly).
  **How much is read** is one pass over `MAX_REFUSAL_BODY` (256 KiB): `scrubShapes` takes a `limit`, so the
  body road widens the reach rather than copying the shape table, and a body past it — or past what the
  anchored arms can bound — is answered with a **sentence**, never with a slice. The earlier fix windowed
  the pass at 8,192 and then sliced the answer at 64 KiB, which is the same truncation moved outward, and it
  lost one character at every boundary its own comment claimed was handled. Windowing also hides the real limit rather than crossing it: the *marker* arms are anchored (`sk-`, the issuer prefixes, `api_key=`, `Bearer `), so a key glued inside an unbroken run of letters is not a token to them at any reach — measured with `sk-`, `AKIA`, a GitHub and a Google key each between 8 KB and 300 characters of filler, and again with a guard tail relaxed. Two functions answer that, from **one table**: `gluedShape` reads the pass's bodies with the boundaries taken off (`SK_MARK`/`SK_RUN`, `ISSUER_KEYS[].body`, `ASSIGN_BODY` and `BEARER_BODY` are shared constants, because a guard keeping its own copy of the list is what drifted once — its `sk` tail sat at `{12,}` while the pass read `{8,}`, so a short glued key walked under it with the parity row green), and it keeps the pass's own judges (`skModelish`, the digit-or-uppercase tail) so 「high-risk-activity」 and 「claude-sonnet-4-5-20250929」 are still served byte for byte. `jwtShape` is deliberately *not* in that list: its first alternative never had boundaries to lose, so a glued JWT is cut by the pass and the body ships rewritten — measured at this commit and pinned as its own expectation in the row, with the two answers asserted separately. `runBounded` covers the markerless case the pass itself gives a width for: a bare 32+ hex run that survived the pass (a digest its label introduces is exempt). It refuses both to *ship* such a body and to *quote* one in the sentence that replaces a body, which is how a 48-character key escaped inside the words 「应答过长，未读（…）」. What is left uncovered is said rather than guessed: a markerless non-hex run glued between words cannot be told from a vendor naming a model by shape alone, so it ships — see the container entry in AGENTS.md's known unknowns. And **the assertion each arm had** was true of one arm only: deleting the two
  `headers.delete` lines from the passthrough arm left 762 tests reporting zero failures, so the
  claim was written from the code rather than from a red row. Nothing here is a length authority:
  the deleted pair is the honest answer, and the runtime adds its own ambient `accept-encoding`, so
  the header rule closes the caller's copy, not the transport's.
- **The child's stderr.** Kept, never forwarded, and scrubbed where it is kept — which is
  the only site a row can bite:
  `the proxy did not start (<line>)` and `chatFetch.said` carry the reason without any
  credential shape, because `CODAR_PROXY_BIN` may name the desktop's own binary, whose
  stderr is not this project's to trust. The second site is defence in depth with no row of
  its own — reverting it alone stays green, since the keep site has already sanitised the
  string — and is stated as such rather than claimed as covered (2027-01-01).
  `recordBuild`'s lock is waited on with a bound in both of its branches, so a leftover
  that cannot be unlinked says `held by another build` and exits instead of spinning. The Go binary's own seven log lines print
  hosts and paths, never a token (measured).
- **What is believed about the file the plugin signs in from.** Every hostile shape is
  answered with a sentence rather than a half-read value: truncated, empty, corrupt
  tail, missing, unreadable (`EACCES`), a directory at the path, `token` as an array or
  a number, an unknown spelling — and an *extra* field still reads, which is what keeps
  a desktop that adds `renewedAt` from costing the person their sign-in. A symlink at
  that path is **followed** on purpose: the plugin never writes it, so there is no
  write-through to fear, and refusing would break a machine where the profile is linked.
  Its *mode* is not read (see Known unknowns).

Measured and holding: the nonce does not travel in the child's environment for a native
binary and a stale inherited one is not handed on; a home path with a credential-shaped
segment is masked in the sentence; no runtime module prints to stdout/stderr (seven files,
`grep -c` each zero); a vendor echo of the token, an `sk-` key, a `Location`, a JWT
`Retry-After` or a phone number does not reach the card; the local sign-in page never sees
the credential (HTML, `/status`, `/send`, `/verify`); a hostile catalog answer cannot plant
an address, a key, an `sk-` id or a prototype key; `catalog.mjs` refuses to write an echoed
token and three concurrent generators converge leaving no temp file (measured by hand on
2027-01-01 against the `wx`+rename writer — no row runs three generators, which is said
here so the next reader does not go looking for one); no shipped file holds a *live* credential. The
runtime does carry credential **shapes** on purpose — `lib/internal.mjs` ships the
`KNOWN_JWT` sentinel that the scrub tests against (the one Slack-shaped fixture is assembled at
runtime, because GitHub's push protection blocks a commit that spells it), `main_test.go` its loopback fixtures,
and the page templates their bidi and zero-width cases — which is the same thing that made
magpie's scanner flag the package in 2026-12-17. A sentence that said "nothing credential-
shaped ships" was wrong the day it was written and is corrected here rather than left for a
scanner to rediscover.

### The day's wait, and how long an answer may hold (2026-12-31 review)

Two ceilings, one number: a check-in's stated wait is trusted up to 26 hours and nothing more.
The endpoint's own answers say so — two consecutive `until` values exactly 24.00 h apart,
`retry_after` measured ≈ 23 h — and `until` is "the moment this answer stops holding", so the old
ceiling of a week let 「今天已领」 sit on the card for six days that each reopened in 24 hours: up to six
claims lost, every one of them stated as landed. A row said the wrong thing out loud for a week
("a wait the window can produce — up to a week — is handed on as it is"), which is the shape this loop
has learned to read as a pinned bug rather than a decision; the row now pins 23 hours as handed on and
six days as refused, and the ceiling is the day's. The cheap side is one extra ask half an hour later.

The same review closed the other half of the disagreement. Every refusal road that wrote 「（约 N 后可重试）」
on the card returned *no* `until`, so magpie re-asked on its own cadence while the sentence promised a
wait — the two halves of one answer saying different things, on four statuses and on both the 2xx and
the error branch. Each of them now carries the same clamped number: `waitHeld(secs)` on the error
branch, `heldCard`/`heldDeep` on the 2xx one, and a row for each of the three depths. A refusal that
names no wait still carries none: it settles nothing, which is the older row's point and still holds.

### What the 307 stop costs

Stopping the replay of a body at a `307`/`308` makes the two transports agree, and it also makes a
vendor that legitimately 307-redirects a POST unreachable on *both* roads where the fallback used to
land it. Every write in the plugin is a POST — login, refresh, points, check-in, the SMS send, the QR
scene — so the narrowing is worth naming rather than burying: the bodiless half of Go's behaviour is
kept (a `307` after a GET still follows, and a `302`/`303` after a POST still becomes a GET), and no
live answer of the redirecting shape has ever been seen. It is recorded in AGENTS.md as a known
unknown, because "consistent with the proxy" and "correct about the vendor" are two different claims.

## After a release
Two things a user can meet that the suite cannot see, because both are about a
tree they already have:

- **A custom `api` gains `/v1`** on the first start after 0.3.1 (see README's
  Upgrading). If an issue says the provider stopped answering right after an
  upgrade, ask for the address they set and whether it already ended in `/v1`
  before reading anything else.
- **A leftover platform package from the previous version** resolves by name
  (`lib/native.mjs`'s `installedBinary`), starts, fails the ready handshake and
  costs one five-second timeout before the fallback. It is not reused and not
  picked up: every start makes its own directory. A report of "it is slow for
  the first card after an upgrade" is this, and the second start is normal.

## Against the real API

The vendor's endpoints are unversioned, and its own desktop client is the
authority on how each field is read — the comments in `lib/internal.mjs` name the
functions in `app.asar` each reader follows. When a shape changes, widen the
reader and add a test that sends the new shape; run
`node scripts/catalog.mjs --check` after a catalog change.

## Re-reading the desktop

The proxy imitates the Codar desktop's Go sidecar, and the imitation is only
worth anything while the sidecar still looks the way the comments say. The
desktop ships on its own schedule — 0.3.13 when the proxy was written, 0.3.21
thirteen days later, 0.3.27 four weeks after that — and nothing here notices a new
one. A Go toolchain change
in the vendor's build would move the TLS ClientHello (`tlssecpmlkem` decides
whether X25519MLKEM768 is offered) and every comment would still read true.

Re-read it before a release that matters, or whenever someone reports a
fingerprint problem. The whole procedure is four commands:

```bash
# 1. what is current
curl -sL https://img.kuaipaper.com/codar/desktop/stable/latest-mac.yml | head -2
curl -sL https://img.kuaipaper.com/codar/desktop/stable/latest.yml | head -2

# 2. the macOS sidecar (the universal package ships both slices, and
#    `go version -m` on the fat file reports only the first one: thin it with
#    `lipo -thin arm64` before reading an architecture out of it)
curl -sL -o /tmp/c.zip "https://img.kuaipaper.com/codar/desktop/stable/Codar科搭-<version>-universal-mac.zip"
python3 -c 'import zipfile,shutil;z=zipfile.ZipFile("/tmp/c.zip")
[shutil.copyfileobj(z.open(i),open("/tmp/sidecar","wb")) for i in z.infolist()
 if i.filename.encode("cp437").decode("utf-8").endswith("Resources/bin/codar")]'
chmod +x /tmp/sidecar && go version -m /tmp/sidecar | grep -E "go1|build\s"

# 3. the Windows sidecar: extract app-64.7z from the installer, then
#    resources/bin/codar.exe, and read it the same way
#
# 4. compare with what native/bin carries
go version -m native/bin/codar-proxy-win32-amd64.exe | grep -E "go1|DefaultGODEBUG"
```

What has to match, and why:

- **`go1.24.3` on macOS and Linux, `go1.26.7` on Windows.** The toolchain, not
  this project, decides what the ClientHello carries.
- **Windows' `DefaultGODEBUG`.** Byte for byte, including `tlssecpmlkem=0`. The
  Windows sidecar is a go 1.24 module built by a newer toolchain, which is what
  makes its defaults the go 1.24 set — a different toolchain bakes in a
  different set and `--buildinfo` refuses the build.
- **The provider client's shape.** Read from the binary (Clone, the `DialContext`
  write, the Windows `DesktopTransport` wrap), not from a version string. The
  0.3.27 read corrected two things about it: there is a second write to the same
  `DialContext` slot (`retryCloudGatewayDial`, behind a `CODAR_MODE` test only the
  vendor's web and cloud builds pass), and the branch that zeroes `Proxy` is
  `mode != "desktop" && requiresDirect(base)`, not the `||` the comment had carried
  since 0.3.13 — so a desktop-mode sidecar leaves that block alone and reaches a
  direct connection through the cloudnet wrap instead. Either reading lands on the
  same wire for the four forwarded hosts, which is why no build changed shape over
  it; a read that moved the *outcome* is the one that would need the proxy changed.

`GOEXPERIMENT=none` does **not** have to match: it is this project's pin for
reproducibility, and the experiments it disables are not on the TLS path —
verified on 2026-12-02 by capturing the ClientHello from a go1.24.3 build with
and without it and comparing every static structure (identical; only the client
random and `key_share` differ).

If a read shows a different toolchain, the fix is a new `native/bin` with the
new `GOTOOLCHAIN` and a re-read of the provider client — plus a `CHANGELOG` line
saying which version it was read from, so the next reader knows how old the
claim is. Downloads are ~300 MB and ~140 MB; do not wire this into CI, whose
runners have neither the bandwidth budget nor a reason to test the vendor's
release schedule.

## Documentation

`SECURITY.md` says where a credential-shaped report goes, and what this plugin
already promises about the token and the password — read it before deciding a
finding is one. `.github/ISSUE_TEMPLATE/` asks a reporter for the two version
numbers and the platform, which is most of the diagnosis.

`AGENTS.md` is the short version for an agent picking this repository up: the
file map, the commands, the vendor facts that took probing to establish, and the
traps. It points here for the long form, so the two are kept in step by
pointing rather than by repeating.

Everything a reader sees is English: the README, this file, `CHANGELOG.md`,
GitHub release notes, the npm metadata, every code comment, and the generator's
terminal messages. Two kinds of Chinese stay, because they are behaviour rather
than prose: the strings the plugin matches against the vendor's answers (成功,
失败, 24小时内仅可领取一次) and the labels and messages magpie's Chinese UI shows
(科搭令牌（留空读本机）, 登录已过期，请重新登录). Do not translate either — a translated
label stops matching its UI, and a translated pattern stops matching the vendor.

## Versioning and releases

The version in `package.json` is the single source of truth; git tags are
`v<version>`, and `CHANGELOG.md` holds one dated section per version in
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) form. The project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html), with the
pre-1.0 reading: a new feature or a behaviour change is a minor bump, a fix is
a patch, and 1.0.0 is reserved for the point where the plugin's reader
contract is stable.

Every user-visible change lands under `## [Unreleased]` first, in one of
Added / Changed / Fixed / Removed. A release leaves exactly one section for the
version it cuts, dated: `## [X.Y.Z] - YYYY-MM-DD`, with `npm version`'s number,
and a fresh empty `## [Unreleased]` above it.

Exactly one: this tree reached 0.3.5 twice — a release commit decided the
version without tagging it, leaving a dated section and an `unreleased` one.
If two sections exist again, merge them first: one occurrence of each heading,
Added / Changed / Removed / Fixed / Security, the undeclared half on top. A
registry package whose version has no CHANGELOG section is a mistake nobody
catches later. Then:

```bash
set -euo pipefail                # a red gate must stop the paste: below this line are a tag,
                                 # five publishes and an `npm publish`, and none of them undoes
                                 # itself (2027-01-01 review — without it, the recipe ran on
                                 # through a digest that exited 2)
node scripts/catalog.mjs --check # public endpoint, no token; exit 2 means ask again
npm run native:all                # the five platform builds, freshly
npm run native:seal               # write the committed seal `release-digest` compares against.
                                  # `native:all` does NOT seal (only `--seal` writes it), so a
                                  # build-touching release without this line tags a commit whose
                                  # `native/builds.lock.json` is the *previous* release's and then
                                  # exits 2 at the digest — after the tag, before the publish
                                  # (2027-01-01 review, measured on a copy after touching
                                  # `main.go` and rebuilding: `--check --strict`, `--buildinfo`
                                  # and `native-packages --check` all passed on the stale seal)
# package.json is already 0.3.5 (the version this section is cutting): do NOT
# run npm version then — it would bump a version that is already the release's.
# Only when the working version is not the one being cut:
#   npm version <patch|minor|major> --no-git-tag-version
# and edit the five optionalDependencies pins to match. The section to date is the
# one with entries — today that is [0.3.5] - unreleased; rename THAT to
# [X.Y.Z] - <today's date> and leave an empty [Unreleased] above it.
# Also fix the two footer link refs at the bottom of CHANGELOG.md:
#   [Unreleased]: .../compare/v<prev>...HEAD   -> .../compare/v<X.Y.Z>...HEAD
#   [X.Y.Z]:      .../compare/v<prev>...HEAD   -> .../compare/v<prev>...v<X.Y.Z>
# (the compare target is only right once the tag exists; leave the release
# section itself pointing at the new tag).
git add -u && git add CHANGELOG.md && git commit -m "release: v<version>"
node scripts/build-native.mjs --check --strict   # builds are real, fresh, this source
node scripts/native-packages.mjs                 # stage the five from native/bin
node scripts/native-packages.mjs --stage         # stage and stop (this is what CI runs)
node scripts/native-packages.mjs --check         # staged set agrees with package.json
node scripts/build-native.mjs --buildinfo        # each Go record says this repo, this toolchain
node scripts/check-packed-install.mjs            # packed install starts the proxy
node scripts/tarball.mjs --require-bun --require-builds  # packed suite, both runtimes
node scripts/release-digest.mjs > /tmp/SHA256SUMS.v<version>  # the gate before anything is tagged; out of the tree so it is never committed
git tag -a v<version> -m "v<version>"            # annotated, and only once the digest passed:
                                 # a tag names the commit, and the commit is the thing a
                                 # published version cannot be moved off. The tag was cut from
                                 # above the digest for exactly this (2027-01-01 review)
node scripts/native-packages.mjs --publish       # the five platform packages first
npm publish                                      # prepublishOnly re-runs the gates
git push origin main && git push origin v<version>  # tag after the packages are up
gh release create v<version> --target <release commit> --title v<version> --notes "<CHANGELOG section>"
# close only what this release answers, and in words that say what it now does:
# of the open issues, #9 and #11 are the 403 gate and #10 the 429 form of the
# same vendor client_not_supported refusal. gatedChat rewrites a 403 and a
# gate-worded 429 into a sentence the person can act on; a plain 429 keeps the
# vendor's own Retry-After, by design. A comment that just says "fixed" hides
# that boundary from the next person who reads the issue.
gh issue close <numbers> --reason completed --comment "Shipped in v<version>: <what changed, and what was deliberately left>"
```

A few things that have to be done in this order:

- **The gates run before the first publish, not after it.** npm cannot replace or
  withdraw a published version, and `--publish` uploads five packages one after
  another — a gate that failed afterwards would leave half a version behind.
- **The platform packages go before the main one, at the same version.** The
  main package names them at its own exact version; publishing it first would
  install with an optional dependency npm cannot find, which is an install that
  quietly has no proxy.
- **The tag is pushed after the packages are up.** The tag itself is created
  before the publish in the sequence above, but it is only pushed with the
  commit, after the publish has succeeded: a tag pushed before a failed
  publish would be public alone, naming a commit nothing verified.
- **`npm version` alone leaves the five pins behind** (the 0.3.1 release learned
  this the hard way): bump the version and the pins in one commit.
- **Staging precedes its check.** `--check` reads the staged set, so a tree
  still holding the previous version's staging fails it for that reason alone.
  The no-argument run stages from the current `native/bin` and `package.json`;
  `--publish` stages the same set again before uploading.

The two packed runs carry `CODAR_OFFLINE=1` (`prepublishOnly`'s tarball step and
`npm run test:tarball`, pinned by a guard in `test/style.test.mjs`): the suite inside
them asks the registry only whether a version is taken, and a publish should not stop
because a third party had a bad minute. The skip list the online path uses is the
fallback for people who run the gate without the flag — it knows `Socket is closed`,
`ERR_SOCKET_CLOSED`, `ECONNABORTED`, `other side closed` and `the registry did not
answer`, and a table test in both directions pins it (`test/native.test.mjs`). The
first cut of that list was written from one run's output (2026-12-25, bun's socket
spellings); a second attempt against a listening-but-deaf local registry on
2026-12-25 produced `the registry did not answer within 10 s` on both runtimes
instead, so the list is what has been seen, not a proven mechanism, and the flag is
what actually protects a release.

`prepublishOnly` runs `build-native --check --strict` (a build must exist for
every platform, be newer than the proxy's source, and carry this tree's source
fingerprint — a copied binary refreshes an mtime, and the fingerprint is what a
copy cannot carry), `--buildinfo` (each file's Go build record must name this
repo's `cmd/codar-proxy`, this platform and toolchain; no Go means exit 2),
`tarball.mjs --require-bun --require-builds` (the packed suite plus an install
check with bun and npm) and `native-packages --check`. The freshness rule is
the built file's mtime against the newest `.go` under `native/cmd`; a copy that
traveled by archive still needs `npm run native:all` in this checkout.

`sha256sum -c SHA256SUMS` is run **inside `native/bin`**, because the five names
in it are bare file names: from the repository root every line reports "NO SUCH
FILE" (measured 2026-12-23), which reads like a broken digest and is only a
wrong working directory.

    cd native/bin && sha256sum -c /tmp/SHA256SUMS.v<version>; cd ../..

Read from there it prints one warning — "1 line is improperly formatted" —
because the first line is the source fingerprint, not a checksum, and a `#`
does not silence it (measured: GNU and BSD both read a comment as malformed).
All five digests verify and the exit code is 0. Pushing the tag runs the
`release-digest` job, which makes the same file from the same source and
pinned toolchains: equal digests mean the published binaries came from the
commit the tag names. That job runs after `npm publish`, so it confirms what
the local file above already gated; a difference found there is a deprecation,
not a held-back release. They are not the same bytes in general (the published
ones are built on the releasing machine), and a private repository on a free
plan cannot use `--provenance`, so this comparison is the provenance.

An install is one platform's build: `npm install magpie-plugin-codar` (or bun)
pulls the ~2.5 MB package whose `os`/`cpu` match the machine and skips the
other four. Nothing runs at install time — bun blocks postinstall scripts of
packages it does not trust, so a build placed by a script would silently be
missing on the runtime magpie uses. The `cpu` field is npm's spelling (`x64`,
`arm64`); npm refuses `amd64`, which is why the platform package is named for
Node's architecture and the binary inside keeps Go's.

`npm pack --dry-run` lists what ships: the plugin modules, the catalog and
its generator, the tarball gate, the build script and the platform-package
stager, the Go proxy's source, the README, the changelog and the licence — and
no `native/bin`: the builds travel in the platform packages, and a main
package carrying them again is five builds shipped twice. Nor does it ship
the test suite (`test/` and the proxy's `native/cmd/codar-proxy/main_test.go` — the path, not a bare `main_test.go`, which matches no file): those are 53.9% of the unpacked
package (1,653,921 B of its 3,067,455 B, measured 2026-12-31 — re-deriving that total means editing the copy's own `files` list, which moves the figure by a few bytes — a run that writes the two entries with different spacing sees
1,653,921 B against 3,067,466 B instead — so compare a run against itself, not against this sentence) and no user imports them.
The tarball gate copies the checkout's `test/` directory into the unpacked
package before it runs the
suite, so what the suite proves is unchanged — the packed runtime files are
complete — and `files` stays the list of what users receive; the gate refuses a
tarball that carries test code back. The tarball gate ships because
`test:tarball` is in `package.json`: a script entry that points at a file
outside `files` is a command that fails for everyone who installs the package.
`test` is the checkout's entry and names the six suite files; from an
installed copy (which ships no `test/`) it fails on the missing files rather
than passing an empty run.

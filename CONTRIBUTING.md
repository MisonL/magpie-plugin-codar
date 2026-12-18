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
proxy's redirect rule). Everything else the plugin runs lives in `lib/`: the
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
sequence. That trigger is unproven: the first scheduled slot (2026-12-14)
passed with no run, and `AGENTS.md` carries the dated re-check. Run it by hand
before a release until it has been seen firing. `test/` holds the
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

## Development

```bash
node --test                        # the whole suite (a 127.0.0.1 registry, no vendor calls)
bun test                           # the runtime magpie actually loads plugins on
node scripts/catalog.mjs --check   # is lib/catalog.mjs still what the vendor says?
```

The tests stub `fetch`; nothing here talks to the vendor. One preflight
(`scripts/tarball.mjs`, `scripts/check-packed-install.mjs`) reads a
`127.0.0.1` registry, and a bare `node --test` run may ask
`registry.npmjs.org` for one check — `CODAR_OFFLINE=1` skips the one ask to
`registry.npmjs.org`; the local-registry preflights still run, since they need
no outside network, and no test sends a request to a speedai host. Fixtures follow the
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
`tarball` job), win32-x64 (the Windows job, where the check starts the real
binary and asks it to refuse a missing token and a foreign host) and darwin for
whatever architecture the `macos` runner is — arm64 on the current images, so
`macos-latest` is what executes `magpie-plugin-codar-darwin-arm64`. The other
two builds (darwin-x64, linux-arm64) have no runner in this repository's plan,
so those are verified locally with `node scripts/check-packed-install.mjs`
before a release. A `tarball` job packs the artifact, copies the checkout's
`test/` into the unpacked package (the package ships no tests) and runs the
suite inside it on both runtimes
(`node scripts/tarball.mjs --require-bun`): `files` decides what ships, and a
test that references a file outside it passes in a checkout and fails for
users. The Windows job runs the gate too (without Bun), which is where its
`.cmd` and CRLF branches are exercised: an argument it does not know is
exit 2 and a misspelt `--require-bun` cannot silently skip the Bun half. `prepublishOnly` runs the same gate
before every publish; a bare `npm pack` does not run it, so use
`node scripts/tarball.mjs` when checking an artifact by hand (add
`--require-builds` to make a tree without `native/bin` an error rather than a
named skip). Every job in the workflow carries a timeout, so a hung vendor or a
stalled child process cannot hold a runner for hours — but the two numbers
mean different things, and the workflow says which is which. A **step**'s
timeout is the work: it is small (8 minutes for the suite), and a step that
outruns it *fails*, which keeps the log that says what happened. A **job**'s
timeout is the queue as well as the work, because GitHub counts it from the
moment the job is queued rather than from the moment a runner picks it up: a
job whose budget equals its work is cancelled by the wait. That is not a
theory — twice a `bun (macos-latest)` job was cancelled after its full 15
minutes with **zero steps** and no log at all, because the hosted macOS arm64
runner was never acquired (runs 48524257911 and 50034871748, 2026-12-10 and
2026-12-17; the annotations say "The job was not acquired by Runner of type
hosted even after multiple attempts"). The attempt that finally got a runner
had waited 25 minutes, so the macOS jobs now carry 45 and the rest 10–15, and
`test/style.test.mjs` holds the relation: a job's budget must be above its
steps', and a job that can land on a macOS runner must have room for the
queue.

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
the other four, so an install is one 5.8–6.6 MB build (2.4–2.8 MB of tarball,
plus the main package's 0.54 MB, measured 2026-12-12) instead of all five: 32.0 MB unpacked became
about 7 MB on disk and a 13.3 MB download became about 3 MB. The `cpu` field is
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

- **Built locally, not in a release workflow.** `npm run native:all` (the second release step in `CONTRIBUTING.md`; the first is `catalog.mjs --check`, which reads the vendor's public catalog endpoint and so runs anywhere — on a fresh clone or a CI runner, no token and no config, with the config used only when it is there; `.github/workflows/catalog.yml` is meant to run that same check weekly so drift is noticed before a release rather than during one — that trigger has not been seen firing yet (2026-12-14 slot passed with no run; the dated re-check is in `AGENTS.md`, so run it by hand before releasing) — and it is deliberately not part of the push CI — the suite is offline, and a job that goes red when a third party is down teaches people to ignore red) builds every target on the machine running the release, with `CGO_ENABLED=0`, `GOOS`/`GOARCH` per target, and `GOTOOLCHAIN=go1.24.3` (darwin, linux) or `GOTOOLCHAIN=go1.26.7` (win32) — the exact toolchains the Codar desktop sidecars use, re-checked against the 0.3.21 stable package on 2026-12-02 — with `-trimpath` and `-buildvcs=false`. `npm version` does not run it, and `prepublishOnly` does not build: it refuses to publish unless four checks pass — every build is there, is what its header and machine say it is, is not older than the proxy's own source, and carries this tree's fingerprint (`build-native.mjs --check --strict`); each build's own Go record names this repo, its platform, its toolchain and the sidecar's `DefaultGODEBUG`, and its bytes match the sha256 the build wrote (`--buildinfo`); the packed tarball runs its suite on both runtimes and installs into a scratch project (`tarball.mjs --require-bun --require-builds`); and the staged platform packages hold exactly these builds (`native-packages.mjs --check`).
- **The binaries in the published platform packages are reproducible from the tag, and that is now a checkable claim.** `native/bin` is not committed, so a fresh checkout of `vX.Y.Z` has no binaries — but a rebuild with the same toolchains and a clean environment gives the same bytes, and `builds.json` records the sha256 of each one. (Measured 2026-11-29: five targets rebuilt in another directory, twice, one with a cold `GOCACHE`, matched the shipped digests exactly.) The build pins what it reads: `-trimpath`, `-buildvcs=false`, `GOOS`/`GOARCH`/`CGO_ENABLED`, `GOEXPERIMENT=none`, `GOAMD64=v1`/`GOARM64=v8.0`, the toolchain per target, `GOENV=off` and `GOWORK=off` — the last two matter because an empty `GOFLAGS` does not clear it, and a `go env -w GOFLAGS=-overlay=…` would otherwise compile another file while the fingerprint still named this tree's sources. The fingerprint covers every file the compiler can read under `native/cmd` (`.go`, assembly, a `.syso`, an embedded asset) plus `native/go.mod`/`go.sum`. A binary whose marker, build record or recorded digest disagrees with the tree is refused before anything is uploaded. Since 0.2.4 each one carries no VCS stamp (`-buildvcs=false`) and no build path (`-trimpath`), so `go version -m` reports the module as `(devel)` rather than naming a commit — a stamp read from the checkout the build ran in named the wrong commit on the 0.2.0–0.2.3 builds.
- **A tag is what CI verifies.** Pushing a `v*` tag runs the whole suite and, in a `release-digest` job, reuses the five builds the `native` job made and prints `SHA256SUMS` (the source fingerprint and each binary's digest) with the same script the releasing machine runs. Comparing the two files before and after `git push origin v<version>` is how "these bytes came from this commit" is checked; `npm publish --provenance` would say it cryptographically, but it needs a public repository or a paid plan, and this one has neither.
- **What can be checked, and what CI checks.** Anyone can rebuild with `go run`/`npm run native:all` and run `test -z "$(gofmt -l .)" && go vet ./... && go test ./...` in `native/` — the formatting check is not decoration: `gofmt -l` exits 0 whether or not it lists a file, so the list must be empty for the command to mean anything (`main_test.go` had been unformatted since it was written, 2026-12-10), where the proxy's tests pin what it sends and how it decides (the forwarded hosts and headers, the proxy decision, the last-address dialer). Every release also ships the source in the package, so the code the binary was built from is readable side by side. CI's `native` job builds all five targets from the same source with the same toolchains and refuses a binary whose `DefaultGODEBUG` differs from its platform sidecar's; it uploads the result for the `tarball`, Windows and macOS jobs to install and run — the binaries in CI are not the ones published (they are built on the releasing machine and the gates read `builds.json`), so a user who wants to verify what they installed must rebuild and compare the digest. The gate also installs the packed main package into a scratch project through a registry served from a local directory, and requires that install to land exactly this machine's platform package and that the plugin starts it: a bare unpack cannot show that, and the release that shipped five builds in one package shipped for two minor versions because nothing checked the install path.

**The darwin builds are not signed or notarized.** They run on an ordinary Mac, but a machine with a mandatory-signing policy or an MDM allow-list can refuse to `spawn` them, and the plugin then falls back to its ordinary fetch — the request still goes out, with the runtime's own TLS shape instead of the desktop's, and nothing tells the person which one carried it. Signing needs a Developer ID certificate at build time; until then, a managed Mac may use the fallback without noticing.

What the proxy does, briefly: it listens on a private socket in the temp directory (loopback TCP on Windows) and forwards only the four vendor hosts the desktop's cloud-network controller accepts, with only the headers the plugin lists. It holds no credential of its own — the token is passed in per request — and it writes one file, the ready file in its own temp directory that tells the plugin where it is listening, its own pid (so a later start can tell a dead shell from a wedged live one), on Linux its PID namespace (so a sweep running in another namespace cannot read its live proxy as gone), and on Windows the per-run header token that proves a request came from the plugin (written with mode 0600, which on Windows is the read-only bit; see the note above). It writes nothing else.

### What the request itself looks like

The proxy is a rebuild of the Codar desktop sidecar's provider client (the
0.3.13 binaries): the sidecar's `http.DefaultTransport.Clone()` shape, with the
TLS floor at 1.2, its last-known-address `DialContext`, and a direct connection
to the gateway with `HTTP(S)_PROXY` ignored. It is built with Go 1.24.3 where
the macOS and Linux sidecars are, and Go 1.26.7 over a `go 1.24` module where
the Windows one is, reproducing that sidecar's `DefaultGODEBUG`
(`tlssecpmlkem=0` among them). Both toolchains were re-read from the current
stable desktop (0.3.21, 2026-11-27) and still match. `GOEXPERIMENT=none` is not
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
thirteen days later — and nothing here notices a new one. A Go toolchain change
in the vendor's build would move the TLS ClientHello (`tlssecpmlkem` decides
whether X25519MLKEM768 is offered) and every comment would still read true.

Re-read it before a release that matters, or whenever someone reports a
fingerprint problem. The whole procedure is four commands:

```bash
# 1. what is current
curl -sL https://img.kuaipaper.com/codar/desktop/stable/latest-mac.yml | head -2
curl -sL https://img.kuaipaper.com/codar/desktop/stable/latest.yml | head -2

# 2. the macOS sidecar (the "universal" package still ships an amd64 sidecar)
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
  write, the Windows `DesktopTransport` wrap), not from a version string.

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

Exactly one, because this tree reached 0.3.5 twice. A `release: v0.3.5` commit
decided the version without tagging it, so the file ended up holding both a
`## [Unreleased]` section (55 entries, written after that commit) and a
`## [0.3.5] - unreleased` one (112 entries, written before it) — and following
the sentence above literally then produced two `## [0.3.5]` headings, or dated
one of them and dropped the other half from the release notes while its code
shipped (2026-12-05 release review). If both exist again, merge them first: one
occurrence of each sentence, Added / Changed / Removed / Fixed / Security, the
undeclared half on top. A release that ships a
registry package with no CHANGELOG entry for its own version is a mistake
nobody catches later — the file records why a version exists, and a missing
one cannot be filled in faithfully after the fact. Then:

```bash
node scripts/catalog.mjs --check # the fallback catalog still matches the vendor's answer
# It needs no token: the endpoint is public, so this runs on a fresh clone and
# in CI (weekly, catalog.yml — a trigger not yet seen firing; run it by hand
# before a release, see AGENTS.md's dated check). prepublishOnly does not run
# it, which is why it
# is the release sequence's first check — and the one that therefore went four
# records stale unnoticed once, with a context window at twice its real size on
# the model the fallback serves (2026-12-02 review).
# A failed fetch exits 2 and means "ask again"; a green run means the file the
# next offline user gets is the one the vendor is serving today.
npm run native:all # the five platform builds, freshly
# `npm version` alone commits package.json's own version and leaves the five
# optionalDependencies pins behind (the 0.3.1 release learned this the hard
# way): bump the version and edit the five pins together, commit that one
# change as the release commit, and tag it, so the commit the tag names
# carries pins that match its own version.
npm version <patch|minor|major> --no-git-tag-version # package.json's version only
# then edit package.json's five optionalDependencies to the same version,
# rename [Unreleased] in CHANGELOG.md to [X.Y.Z] - <today's date>, and leave a
# fresh empty [Unreleased] above it: the release commit's notes are that
# section, and prepublishOnly cannot tell whether they were written
git add -u && git add CHANGELOG.md && git commit -m "release: v<version>"
node scripts/build-native.mjs --check --strict      # the five builds are real — headers, bits, no stub, newer than the proxy's source, and (where builds.json is there) bytes matching the sha256 it recorded, which is what catches a truncated copy — before any of them is staged, published, or shipped
node scripts/native-packages.mjs                    # stage the five from native/bin at this version
node scripts/native-packages.mjs --check            # the five stage at this version, and the manifest reaches them
node scripts/build-native.mjs --buildinfo           # each build's own record says it is this repo's proxy, for this platform, by the pinned toolchain, and its bytes are the ones the build recorded
node scripts/check-packed-install.mjs               # the packed pair installs with npm and the proxy runs (Windows CI does this)
node scripts/tarball.mjs --require-bun --require-builds  # every gate first: the packed suite, the install check, Bun and npm both present on PATH (a missing manager is exit 2 under this spelling, not a quieter check)
# Tag only once every gate has passed: a tag made before them names a commit
# nothing verified, and an interrupted release leaves it behind.
git tag -a v<version> -m "v<version>"               # annotated: --follow-tags pushes annotated tags only
node scripts/release-digest.mjs > SHA256SUMS        # the source fingerprint and the five digests, before anything is uploaded
node scripts/native-packages.mjs --publish          # the five platform packages, first
npm publish                                         # prepublishOnly re-runs the same gates: --strict builds and the fingerprint, --buildinfo, the packed suite and install check (--require-bun --require-builds), the staged set (--check)
git push origin main && git push origin v<version>   # after the packages are up: a tag pushed before a failed publish would be public alone
# Verify a download with `sha256sum -c SHA256SUMS` from the directory the
# binaries are in. It prints exactly one warning — "1 line is improperly
# formatted" — because the fingerprint on the first line is not a checksum, and
# a `#` does not silence it (measured: GNU sha256sum and BSD shasum both read a
# comment line as malformed). All five lines verify and the exit code is 0; the
# warning is the fingerprint, and comparing it is what the release step is for.

# The tag push runs CI (`release-digest` job), which makes the same SHA256SUMS
# from the same source and the pinned toolchains. Compare it with the local
# file: equal digests mean the published binaries came from the commit the tag
# names. They cannot be the same bytes in general — the published ones are
# built on the releasing machine — so this is the check that replaces "trust
# the laptop". A private repository on a free plan cannot use
# `npm publish --provenance` (it needs a public repo or paid OIDC), so this
# comparison is the provenance this project has.
gh release create v<version> --target <the release commit> --title v<version> --notes "<the CHANGELOG section>"
# The release closes the issues it answers, in the same breath: a fix that
# shipped but whose issue is still open reads as a bug that is still there.
# Both of these have been fixed on main since 0.3.5 was prepared and are held
# open for this step (2026-12-10): #9 and #10 are the client gate's 403 and 429
# rewritten into CLIENT_GATED / ACCOUNT_RESTRICTED, pinned by tests.
gh issue close 9 10 --reason completed --comment "Fixed on main before this release; the sentences now come from the plugin, not the vendor."
```

The staging step comes before its check: `--check` reads the staged set, and a
tree still holding the previous version's staging fails it for that reason
alone. The no-argument run stages from the current `native/bin` and main
`package.json`; `--publish` stages the same set again before it uploads, so a
stale staging directory is never what reaches the registry.

**The gates run before the first publish, not after it.** A platform package
published at a version cannot be replaced or withdrawn (npm refuses to
overwrite a version), and `--publish` uploads five of them one after another:
a gate that fails afterwards leaves half a version behind. `node
scripts/tarball.mjs --require-bun --require-builds` packs, runs the suite on
both runtimes, installs the main package against the staged platform packages
with both bun and npm, and starts the proxy the install landed; `node
scripts/native-packages.mjs --check` then says the staged set and
`package.json`'s `optionalDependencies` agree at this version. Only then
publish.

**The platform packages are published before the main one, and at the same
version.** The main package's `optionalDependencies` name them at its own exact
version, so publishing it first would install with an optional dependency npm
cannot find — an install that quietly has no proxy. `node
scripts/native-packages.mjs --publish` stages all five from `native/bin` and
publishes them; `--check` says what is staged and refuses a version that is not
the main package's. `prepublishOnly` starts with
`node scripts/build-native.mjs --check --strict`, which refuses a release that
has no build (or only a stub where one belongs) for any platform, a build older
than the proxy's own source, and a build whose embedded source fingerprint is
not this tree's — `cp` refreshes an mtime, so a copied binary used to pass the
clock rule; the fingerprint is what a copy cannot carry. `--buildinfo` then
reads each file's Go build record (`go version -m`) and refuses a file that is
not this repo's `cmd/codar-proxy` at all; a machine without Go gets exit 2
rather than a silent pass. After that it runs the tarball gate with
`--require-bun --require-builds`, which installs the packed main package in a
scratch project with bun and with npm and requires each install to land this
machine's platform package and start its proxy. The freshness rule is the
built file's mtime against the newest `.go` under `native/cmd`, and a source
tree it cannot read refuses every build rather than passing them; a copy that
traveled by archive or a clock skewed backwards still needs `npm run
native:all` (or `node scripts/build-native.mjs --all`) run in this checkout
before the release.

An install is one platform's build: `npm install magpie-plugin-codar` (or bun)
pulls the ~2.5 MB package whose `os`/`cpu` match the machine and skips the other
four. Nothing runs at install time — bun blocks postinstall scripts of packages
it does not trust, so a build placed by a script would silently be missing on
the runtime magpie uses. The `cpu` field is npm's spelling (`x64`, `arm64`);
npm refuses `amd64` outright, which is why the platform package is named for
Node's architecture and the binary inside keeps Go's.

`npm pack --dry-run` lists what ships: the plugin modules, the catalog and
its generator, the tarball gate, the build script and the platform-package
stager, the Go proxy's source, the README, the changelog and the licence — and
no `native/bin`: the builds travel in the platform packages, and a main
package carrying them again is five builds shipped twice. Nor does it ship
the test suite (`test/` and `main_test.go`): those were 52% of the unpacked
package (2026-12-17 review) and no user imports them. The tarball gate copies
the checkout's `test/` directory into the unpacked package before it runs the
suite, so what the suite proves is unchanged — the packed runtime files are
complete — and `files` stays the list of what users receive; the gate refuses a
tarball that carries test code back. The tarball gate ships because
`test:tarball` is in `package.json`: a script entry that points at a file
outside `files` is a command that fails for everyone who installs the package.

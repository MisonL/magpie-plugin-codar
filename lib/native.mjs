// Native requests: the plugin's catalog, check-in and points requests leave
// through the Codar desktop's own Go transport, not Bun's TLS stack.
//
// The desktop calls its vendor from a Go sidecar (Resources/bin/codar in the
// 0.3.13 packages), and request fingerprints differ between that transport
// and Bun's fetch: a different TLS ClientHello (cipher order, curves, key
// share), HTTP/2 settings, no Origin/Referer/Sec-* headers, a Go User-Agent.
// native/cmd/codar-proxy rebuilds the sidecar's provider client from its
// binary (see the comment at the top of that file) and this module talks to
// it over a private socket in the temp directory, so everything the plugin
// sends to the gateway comes out of Go's net/http with the sidecar's settings.
//
// The binary is optional. It is built per platform by scripts/build-native.mjs
// into native/bin; when it is missing, or cannot start, or the host is not one
// the proxy forwards, fetchImpl falls back to the plugin's ordinary fetch.
// That fallback is the old fingerprint, and the README says so; this module
// never pretends otherwise.
//
// Protocol: the proxy listens on a Unix socket (POSIX) or a loopback port
// (Windows, where the plugin cannot be sure a Unix socket is reachable) and
// publishes {"transport", "address", "pid", "nonce", "nsid", "token"} in a ready
// file it writes with mode 0600: `nonce` echoes the handle this spawn was given
// over stdin (so a planted ready is not this start's), `nsid` marks a Linux PID
// namespace, and `token` exists in TCP mode only. Each request is plain
// HTTP/1.1 with the vendor's Host, the plugin's Authorization and Content-Type,
// and in TCP mode the token. The proxy drops everything else and sends the
// request itself.

import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { chmodSync, closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readlinkSync, readSync, realpathSync, rmSync } from "node:fs"
import { opendir } from "node:fs/promises"
import { createRequire } from "node:module"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve, win32 as win32Path } from "node:path"
import { fileURLToPath } from "node:url"

import { binaryFile, packageName } from "../native/binary-name.mjs"
import { guardedFetch } from "./guarded.mjs"
import { MAX_ANSWER_BYTES, scrubLine } from "./internal.mjs"

const here = dirname(fileURLToPath(import.meta.url))

// hosts are the ones the desktop's own cloud-network controller treats as
// official (electron/cloud-network.cjs, OFFICIAL_HOSTS). The proxy enforces
// the same list; this copy keeps non-official URLs on the ordinary fetch
// without a failed round trip.
export const hosts = new Set(["codar-web.speedai.com", "api.claw.speedai.com", "api.kuaipaper.com", "test.api.kuaipaper.com"])

// FORWARDED is native/cmd/codar-proxy's `forwarded` list, spelled the way a
// header is written. The proxy enforces its own copy; this one decides what
// sendVia writes, so a name added here without there (or the other way round)
// would be dropped rather than forwarded.
export const FORWARDED = ["Authorization", "Content-Type", "X-Api-Key", "Anthropic-Version"]

// keepChatHeaders is the fallback's copy of the rule above: a chat request carries what
// the desktop carries and nothing else that happened to sit in the host's header bag. The
// proxy road enforces that list while writing its own request line; the no-build road used
// to hand over the whole bag, and measured 2027-01-01 that meant the person's `cookie`,
// the host's `x-magpie-*` framing and an `accept-encoding` the proxy never asked for all
// reached the vendor's own host. Same origin, so nothing crossed a trust boundary — but an
// ambient cookie is not this plugin's to ship, and two transports answering one request
// differently is the shape this repository keeps being told about. `user-agent` stays the
// plugin's own: the proxy lets Go name itself, and impersonating that from JS is a claim
// nobody has measured, so the divergence is recorded in the docs instead.
// It lives here, beside FORWARDED, because chatFetch's own non-official branch needs it:
// filtering only in the caller's fallback left that road sending the whole bag.
const CHAT_KEEP = new Set([...FORWARDED.map((n) => n.toLowerCase()), "user-agent"])
export const keepChatHeaders = (init) => {
  if (!init?.headers) return init
  const given = new Headers(init.headers)
  const kept = new Headers()
  for (const name of CHAT_KEEP) {
    const value = given.get(name)
    if (value) kept.set(name, value)
  }
  return { ...init, headers: kept }
}

// MAX_ANSWER_BYTES bounds one answer, counted as it arrives; it is declared
// once, in internal.mjs, and read from there so the transport's cap and the
// buffered read's (readAnswer counts through the body stream, so its cap
// applies while reading) cannot drift apart. Without a cap here the whole
// answer would sit in memory first. A caller may pass maxBytes in init; the
// default is that same 8 MiB.
export { MAX_ANSWER_BYTES }

// STREAM_ANSWER_BYTES bounds a streamed answer, which is not held in memory:
// the figure is a guard against a peer that never stops, not a budget the
// answer has to fit in. A chat conversation can run longer than a catalog
// answer by an order of magnitude and still be over before this.
const STREAM_ANSWER_BYTES = 64 * 1024 * 1024

// answerCap is the byte ceiling one answer gets, asked the same way on both
// transports. A stream takes the smaller of its own ceiling and the caller's;
// a buffered answer takes the caller's, or the buffered default. `bounded`
// used to take the caller's number on its own, so a caller naming 100 MiB read
// 100 MiB on the fetch fallback and was cut at 64 MiB through the proxy — two
// readers of one limit (2026-12-22 review).
export const answerCap = ({ stream = false, maxBytes = 0 } = {}) => {
  const asked = Number(maxBytes) > 0 ? Number(maxBytes) : 0
  return stream ? Math.min(STREAM_ANSWER_BYTES, asked > 0 ? asked : STREAM_ANSWER_BYTES) : asked > 0 ? asked : MAX_ANSWER_BYTES
}

// NO_ANSWER_MS bounds one exchange whose caller passed no signal: a peer that
// neither answers nor hangs up must not leave the promise pending. request()
// always passes a signal, so this only covers direct callers.
const NO_ANSWER_MS = 2 * 60 * 1000

// STREAM_IDLE_MS is that same bound once a stream has started: silence is what
// it measures, so a model that keeps talking is never cut off mid-answer.
const STREAM_IDLE_MS = 5 * 60 * 1000

// binaryPath names the proxy build for this platform: the one the platform
// package installed, and failing that the build in the checkout (native/bin,
// which scripts/build-native.mjs writes and a working tree has). CODAR_PROXY_BIN
// overrides both.
//
// Which platform package landed was decided by the package manager, from the
// os/cpu fields, so this asks what is installed instead of recomputing it: on
// Apple Silicon under Rosetta the runtime reports arch x64 and needs the x64
// build, and a name computed from anything else would open a file that is not
// there. The other architecture of the same platform is tried second, because
// a package manager that installed the wrong one still installed a runnable
// build for this machine, which is better than no proxy at all.
export function binaryPath(platform = process.platform, arch = process.arch) {
  // A relative override is resolved once, here: spawn runs with cwd set to
  // the binary's own directory, and a relative path passed through that cwd
  // looked for sub/sub/proxy.mjs and exited before it started (2026-12-20
  // review).
  if (process.env.CODAR_PROXY_BIN) return resolve(process.env.CODAR_PROXY_BIN)
  for (const candidate of [arch, arch === "arm64" ? "x64" : "arm64"]) {
    const installed = installedBinary(platform, candidate)
    if (installed) return installed
  }
  return join(here, "..", "native", "bin", binaryFile(platform, arch))
}

// installedBinary is the build inside the platform package for platform/arch,
// or null when that package is not installed. Resolution goes through the
// package's own name, so it follows node_modules the way any other dependency
// does — the host may install plugins somewhere other than this tree. The
// path is checked on disk rather than trusted: require.resolve caches what it
// resolved, and a package directory that went away since then is not a proxy.
function installedBinary(platform, arch) {
  try {
    const found = require.resolve(`${packageName(platform, arch)}/bin/${binaryFile(platform, arch)}`)
    return existsSync(found) ? found : null
  } catch {
    return null
  }
}
const require = createRequire(import.meta.url)

// disabled reports whether this environment asks the plugin not to start the
// proxy. The suite does not rely on it (withFetch sets testables.nativeFetch to
// null instead, which a dynamic import cannot race); it is for the tarball
// gate and for anyone who wants the plain fetch path on purpose.
export function disabled() {
  return process.env.CODAR_PLUGIN_DISABLE_NATIVE === "1"
}

// started caches the running proxy: one per plugin instance, started on the
// first official-host request. running is the object it resolved to, so a
// proxy that exits can be forgotten and the next request can start another.
// A start that failed is forgotten too, and no new one is attempted for the
// retry pause: one transient failure (a spawn error, the ready deadline, a
// machine waking from sleep) must not cost the session its transport, and a
// failing start must not be re-run on every request either.
let started
let running
let closing
let failedAt = 0
// failWhy is why the last start failed, in the words the caller is told: a
// build that exists but will not come up is a different report than a machine
// with no build at all, and the message is what a bug report quotes.
let failWhy = ""
// RETRY_MS is how long a failed start is remembered. CODAR_PROXY_RETRY_MS
// overrides it for the suite, which cannot wait out a real pause.
const RETRY_MS = 20 * 1000
const retryMs = () => (Number(process.env.CODAR_PROXY_RETRY_MS) > 0 ? Number(process.env.CODAR_PROXY_RETRY_MS) : RETRY_MS)
const retrying = () => failedAt > 0 && Date.now() - failedAt < retryMs()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// The ordinary deaths each clean their own: the exit handler here removes
// the directory, the proxy removes the socket and ready file (and the
// directory, when it is empty) on its own way out. What none of them sees
// is the death that runs no handler: a host SIGKILLed while its proxy dies
// too, or a transient CLI host that ends between the ready write and an
// orderly close. One directory per such death, under the temp root,
// forever — a machine that runs this plugin a year carries a year of them.
// A start therefore sweeps: a directory under our prefix, old past the
// grace, owned by this user, whose ready records a process that is gone is a
// dead proxy's shell and goes. Anything else stays however old — see
// proxyDead for what each shape means — because the sweep deletes only what
// it can prove dead, never what it merely cannot reach.
const SWEEP_PREFIX = "codar-plugin-"
const SWEEP_GRACE_MS = 5 * 60 * 1000
// An empty codar-plugin-* directory is one a start left before it wrote its
// ready file, and no pid can prove it dead; a day of age is proof enough that
// no start is still about to use it (see sweepStaleDirs).
const EMPTY_SHELL_AGE_MS = 24 * 60 * 60 * 1000

// proxyDead says whether the proxy a directory belonged to is gone. The
// answer has to come from the process, not the socket: a listener whose Unix
// accept queue is full answers ECONNREFUSED on macOS exactly as a dead socket
// does (measured 2026-11-23), and a paused proxy stops answering altogether,
// so no connect can tell a wedged live proxy from a dead one. The proxy
// therefore records its pid in the ready file, and only a ready whose
// recorded process is gone is death.
//
// Everything else is kept, deliberately:
//  - a live pid (or one this user may not signal, EPERM), whatever the socket
//    says;
//  - a directory with no ready at all — a start between mkdtemp and its ready
//    write, or a proxy paused in that window — because nothing recorded can
//    prove it gone;
//  - a ready without a pid (an older build), unreadable, a FIFO (a plain read
//    would block forever), oversized, or in a shape this sweep does not know.
// A pid later reused by another process keeps a dead shell (harmless: one
// manual clean-up covers it); it can never delete a live one, which is the
// only direction that matters — death needs the kernel's own ESRCH, and a
// permission or error answer proves nothing either way.
//
// ESRCH is a statement about THIS process's PID namespace, not about the
// machine: kill(pid, 0) says "no such pid here", and a temp root shared
// across two PID namespaces (containers, one uid) would let one sweep call
// the other namespace's live proxy dead. The proxy therefore marks its
// namespace inode in the ready file, and the sweep judges a pid only when
// the marks can be compared and match; a mark it cannot match is unproven.
const pidAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // only the kernel's own ESRCH says no such process: a permission error
    // means a process this user may not signal, and anything else (EIO, an
    // odd EINVAL) is a question the machine did not answer — dead needs proof
    return e?.code !== "ESRCH"
  }
}
const READY_PATH = "ready.json"
// O_NOFOLLOW refuses a link at the final component where the OS has it;
// Windows has no such flag in Node (fs.constants leaves it undefined, and an
// undefined flag ORs away to 0), which is why the identity check below is the
// part every platform runs. O_NONBLOCK so a planted FIFO opens instead of
// blocking this thread forever.
const READY_OPEN = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)
// nsidHere is this process's PID-namespace inode where the OS shows one
// (Linux's /proc), and null where it does not — macOS and Windows have no
// PID namespaces, and a container that hides /proc says nothing either way.
let nsidSeen = undefined
const nsidHere = () => {
  if (nsidSeen === undefined) {
    try {
      // the namespace file is a magic link: readlink shows its target
      // ("pid:[4026531836]"), which is the inode's name, while realpath of
      // such a link fails (the target is not a path)
      nsidSeen = readlinkSync("/proc/self/ns/pid")
    } catch {
      nsidSeen = null
    }
  }
  return nsidSeen
}
export const proxyDead = (dir) => {
  let fd
  try {
    // One open decides the shape and reads the bytes, both through the same
    // descriptor: a check on the path and then a read of the path let a
    // same-user plant swap in a symlink between them (Codex, 2026-11-24).
    fd = openSync(join(dir, READY_PATH), READY_OPEN)
    const ready = fstatSync(fd)
    if (!ready.isFile() || ready.size > 4096) return false
    // The path's own inode must be the descriptor's: on POSIX O_NOFOLLOW has
    // already refused a link, and this also catches a swap between the open
    // and this stat; on Windows, where the open follows a link silently,
    // this is the only check and it is the one that holds (measured
    // 2026-11-24: a regular file's lstat and fstat agree on dev/ino, a
    // symlink's differ).
    const named = lstatSync(join(dir, READY_PATH))
    if (named.dev !== ready.dev || named.ino !== ready.ino) return false
    const bytes = Buffer.alloc(ready.size)
    readSync(fd, bytes, 0, ready.size, 0)
    // an in-place rewrite of the same inode between fstat and read would
    // hand this sweep bytes the shape check never saw (Codex, 2026-11-24):
    // any change in size or write time across the read is kept, not judged
    const after = fstatSync(fd)
    if (after.size !== ready.size || after.mtimeMs !== ready.mtimeMs) return false
    const said = JSON.parse(bytes.toString("utf8"))
    // The proxy writes the pid as a decimal string, and only that shape is
    // read. A JSON number, a boolean that Number() would coerce (true → 1),
    // a hex or space-padded spelling: no pid this sweep may act on.
    const raw = said?.pid
    const pid = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN
    // 1 is the OS's own first process, never a proxy this plugin spawned.
    // 4194304 is Linux's pid_max ceiling (64-bit; 32768 on 32-bit) and a
    // sane bound elsewhere: macOS tops out at 99999, and a Windows pid above
    // the bound only means a dead shell is kept, which is the safe way.
    if (!Number.isInteger(pid) || pid <= 1 || pid > 4194304) return false
    // the namespace mark, when the proxy wrote one, must be this sweep's own:
    // ESRCH only speaks for the namespace it was asked in. A mark that is
    // present but not matchable (here has no /proc, or a different inode) is
    // unproven, and unproven is kept. A ready with no mark (macOS, Windows,
    // an older build) has no cross-namespace claim to disprove.
    const ns = said?.nsid
    if (typeof ns === "string") {
      const here = nsidHere()
      if (here === null || here !== ns) return false
    } else if (ns !== undefined) {
      return false // a mark in a shape this sweep does not understand
    }
    return !pidAlive(pid)
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// readyFrom is startProxy's own read of the ready file, held to the same
// open the sweep uses: one descriptor decides the shape and the bytes, and the
// path's inode must be the descriptor's. Not a hardening for its own sake —
// this start runs in the one host process every plugin shares, and a same-user
// process can plant a ready.json in the seconds between the spawn and the
// proxy's own write; the plain read it used to be would have handed sendVia
// whatever socket that file named, and the account's Authorization with it.
export const readyFrom = (dir) => {
  const route = join(dir, READY_PATH)
  let fd
  try {
    fd = openSync(route, READY_OPEN)
    const ready = fstatSync(fd)
    if (!ready.isFile() || ready.size === 0 || ready.size > 4096) return null
    const named = lstatSync(route)
    if (named.dev !== ready.dev || named.ino !== ready.ino) return null
    const bytes = Buffer.alloc(ready.size)
    let off = 0
    while (off < ready.size) {
      const n = readSync(fd, bytes, off, ready.size - off, off)
      if (!n) break
      off += n
    }
    const after = fstatSync(fd)
    if (after.size !== ready.size || after.mtimeMs !== ready.mtimeMs) return null
    const info = JSON.parse(bytes.subarray(0, off).toString("utf8"))
    return info && typeof info === "object" ? info : null
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// readyIsOurs says the ready answers this spawn and no other. The pid alone
// was not enough on Windows: the port is the OS's choice, and a same-user
// process can write a ready carrying the real child's pid and a loopback port
// of its own between the spawn and the child's own write, which sendVia would
// then send the account's Authorization to. The nonce is made here and handed
// to the child through its environment, so only this child can echo it
// (2026-11-28 review). A ready without one is not this start's.
export const readyIsOurs = (info, nonce) =>
  Boolean(nonce) && typeof info?.nonce === "string" && info.nonce === nonce

// readyAddressOk says the ready names the listener THIS start asked for. On
// POSIX the plugin told the proxy its socket path, so the answer must name
// exactly that path: accepting any name inside the private directory let a
// same-user process write a ready after the spawn, carrying the real child's
// pid, that named a link to its own socket — and sendVia would have written
// the account's Authorization there. On Windows the OS chooses the port, so
// loopback is what can be compared.
export const readyAddressOk = (info, expected, platform = process.platform) => {
  const said = typeof info?.address === "string" ? info.address : ""
  if (!said) return false
  // the transport has to be the one this platform's proxy makes: a ready that
  // said "tcp" on POSIX reached connect(NaN, path) and threw a RangeError out
  // of the request instead of falling back, which is the opposite of what a
  // start that cannot be trusted is supposed to do (2026-12-05 review)
  const want = platform === "win32" ? "tcp" : "unix"
  if (String(info?.transport ?? "") !== want) return false
  // Windows has no socket path: the ready names a loopback port, and the two
  // spellings of loopback the proxy may report are both this start's. The Go
  // side refuses anything that is not loopback, so a wider pattern here cannot
  // admit a listener the proxy would have made for someone else.
  if (platform === "win32") {
    const m = /^(?:127\.0\.0\.1|\[::1\]|localhost):(\d{1,5})$/.exec(said)
    const port = m ? Number(m[1]) : 0
    return port > 0 && port <= 65535
  }
  return said === expected
}

// tempRoot is where a start's private directory goes, and where the sweep
// looks for abandoned ones — the same answer both times, or the sweep would
// never see what starts made.
//
// Windows in the ordinary case has a per-user temp. The exception is a service
// whose TEMP is unset, where the runtime falls back to %windir%\temp: every
// user on the machine can read what lands there, and the ready names the
// socket and (in tcp mode) the token that proves a request came from this
// plugin. %LOCALAPPDATA% is per user by construction, so a start uses it when
// the temp root is that shared one.
// winPath is a Windows path read the way the two guards below need to read
// one: `/` is a separator, `.` and `..` name the directories they stand for, a
// `\\?\` or `\\.\` prefix is the runtime's own extended-length marker and
// names the path after it (`\\?\UNC\server\share` names the UNC path
// `\\server\share`, and was folded into a relative `UNC\…` before), a
// component's trailing dots and spaces are folded away, and the name is
// case-insensitive. Spelling it out once matters because the two guards ask
// the same question about the same directory: a TEMP written
// `C:\Windows\.\Temp` was neither folded into the shared root by the equality
// test (so no per-user directory was chosen) nor seen as shared by the refusal
// (so the start went ahead) — the live token landed in the world-readable
// directory either way, which is the leak both exist to close. A shared root
// spelled with forward slashes was the same story one way round (2026-11-28,
// 2026-12-05, 2026-12-13 reviews; the dot forms, the extended-length forms and
// the Win32 name rules 2026-12-22).
//
// The fold is deliberately conservative on names Win32 may treat as distinct
// (a component ending in a dot or space, an extended-length path the runtime
// leaves verbatim): a temp this cannot say is private is treated as shared,
// which refuses the start instead of putting a live token in a directory it
// could not prove private. The cost is a start that falls back to fetch.
const winPath = (p) => {
  let said = String(p ?? "")
  // an extended-length UNC path names the UNC path itself: `\\?\UNC\server
  // \share` is `\\server\share`, and stripping the four-character prefix
  // alone left `UNC\server\share`, which never matched the plain spelling
  // (2026-12-22 re-review)
  if (/^\\\\[?.]\\UNC\\/i.test(said)) said = `\\\\${said.slice(8)}`
  else if (/^\\\\[?.]\\/.test(said)) said = said.slice(4)
  const norm = win32Path.normalize(said)
  const cut = norm
    .split("\\")
    .map((part) => (part === "." || part === ".." ? part : part.replace(/[. ]+$/, "")))
    .join("\\")
  return cut.replace(/[\\/]+$/, "").toLowerCase()
}

// sharedRoots are the directories every user on the machine can write to: the
// fallback temp a service without TEMP lands in, ProgramData, and Public. Only
// the first was known until 2026-12-05; a service whose TEMP pointed at either
// of the other two kept its live tcp token where the others could read it, and
// 0600 is not an ACL on Windows.
const sharedRoots = (env) => [
  winPath(`${env.SystemRoot || "C:\\Windows"}\\temp`),
  winPath(env.ProgramData || "C:\\ProgramData"),
  winPath(env.PUBLIC || "C:\\Users\\Public"),
].filter((r) => r !== "")

const underShared = (env, path) => {
  const q = winPath(path)
  return sharedRoots(env).some((r) => q === r || q.startsWith(`${r}\\`))
}

// sharedTemp is that question as one answer, spelled the way the spelling below
// has to be read: a temp directory named through a `.` or a `..`, or with the
// case of the vendor's own spelling changed, is still the directory every user
// on the machine can read, and a text compare of the raw name saw it as
// somebody's own — the token that must not sit where others can read it sat
// there anyway (2026-12-22 review). Folded case and a resolved path are the
// whole rule, and nothing here touches the filesystem, which is what makes it
// answerable from a test on any platform.
export const sharedTemp = (env = process.env, temp = tmpdir(), platform = process.platform) => platform === "win32" && underShared(env, temp)

export const tempRoot = (env = process.env, platform = process.platform, temp = tmpdir()) => {
  if (!sharedTemp(env, temp, platform)) return temp
  // %LOCALAPPDATA% first, then the same per-user tree derived from the
  // profile (a service can lack the former and still have the latter), and
  // the shared temp only when neither is there.
  const local = env.LOCALAPPDATA || (env.USERPROFILE ? join(env.USERPROFILE, "AppData", "Local") : "")
  if (!local || !existsSync(local)) return temp
  const own = join(local, "codar-plugin")
  // A link planted at that path would make the mode below land on whatever it points
  // at, and the "this directory is mine" claim would be about somebody else's
  // directory. Declining is honest because the caller asks `tempIsShared` on the
  // answer, and the shared root is the one that refuses the start (2027-01-01 review,
  // the same rule the gate's own records learned: a file behind a link is not that file).
  try {
    if (lstatSync(own).isSymbolicLink()) return temp
  } catch {
    /* absent: the mkdir below is what creates it */
  }
  try {
    // A per-user directory under a umask of 000 arrived 0777, and this is where the
    // tcp road's ready file (which carries the nonce that authorises the proxy) lives
    // (2027-01-01 review). mkdtemp is 0700 whatever the umask; mkdirSync is not. The
    // mode is defence in depth ONLY: this branch runs just on Windows, where this
    // repository measured that every writable file reports 0o666 whatever `chmod` was
    // asked for (a70ad4a, from CI). What makes the directory private is that
    // %LOCALAPPDATA% is per user; the mode only helps a POSIX run of the same code.
    mkdirSync(own, { recursive: true, mode: 0o700 })
    try {
      chmodSync(own, 0o700)
    } catch {
      /* the fallback below is the shared temp, which is swept anyway */
    }
  } catch {
    return temp
  }
  return own
}

// tempIsShared says the private directory this start would use is one every
// user on the machine can read. The Windows service case lands here: TEMP is
// unset, the runtime falls back to %windir%\temp, and LOCALAPPDATA is not there
// either (tempRoot then returns the shared root). The ready file names the tcp
// token that proves a request came from this plugin, and 0600 is not an ACL on
// Windows — another user could read a live token and borrow the proxy for the
// vendor's TLS shape while it runs. A start that cannot keep its token to
// itself does not start: the request falls back to the plain fetch, the same
// trade the no-private-directory case already makes (2026-11-28 review).
export const tempIsShared = (env = process.env, platform = process.platform, temp = tmpdir()) => {
  if (!sharedTemp(env, temp, platform)) return false
  return sharedTemp(env, tempRoot(env, platform, temp), platform)
}

// Synchronous on purpose: a start must finish forgetting the dead before it
// spawns its own proxy, and an async body would only promise that. Callers
// may still await it — a plain value awaits to itself.
//
// The directory listing is the expensive part and it is not this plugin's data:
// a temp root holding a quarter of a million names costs readdirSync 0.5-0.9 s,
// all of it with the event loop blocked (2026-12-13 review). The sweep therefore
// has an async twin, sweepStaleDirsAsync, which walks the same rule with
// fs.opendir and yields every SWEEP_YIELD entries; the deferred sweep uses it.

// sweepStaleDirsAsync is sweepStaleDirs for the deferred call: the *listing* is
// the expensive part on a large temp root (readdirSync of 244k names measured
// 0.9 s with the loop blocked), so it is read with fs.opendir and the loop
// yields every SWEEP_YIELD entries. The judging after that touches only our own
// prefix, which is a handful of names.
const SWEEP_YIELD = 4096
const sweepStaleDirsAsync = async (options = {}) => {
  const root = options.root ?? tempRoot()
  let handle
  const names = []
  try {
    handle = await opendir(root)
  } catch (e) {
    // Not swallowed silently: a missing or unreadable temp root is the ordinary
    // "nothing to sweep", but a programming error here must not read as one.
    if (e?.code && e.code !== "ENOENT" && e.code !== "EACCES" && e.code !== "EPERM") throw e
    return []
  }
  try {
    let n = 0
    for await (const entry of handle) {
      if (entry.name.startsWith(SWEEP_PREFIX)) names.push(entry.name)
      if (++n % SWEEP_YIELD === 0) await new Promise((r) => setImmediate(r))
    }
  } finally {
    try {
      await handle.close?.()
    } catch {}
  }
  return sweepStaleDirs({ ...options, root, names })
}

export const sweepStaleDirs = ({ root = tempRoot(), minAgeMs = SWEEP_GRACE_MS, skip = [], names: listed = null } = {}) => {
  const skipped = new Set(skip.map((p) => { try { return realpathSync(p) } catch { return p } }))
  const removed = []
  let names = listed
  if (!names) {
    try {
      names = readdirSync(root)
    } catch {
      return removed
    }
  }
  for (const name of names) {
    if (!name.startsWith(SWEEP_PREFIX)) continue
    const dir = join(root, name)
    // this very start's own directory, whatever the clock says. Compared by
    // real path: the temp root itself is a symlink on macOS (/var/folders),
    // so the join() spelling and the realpath do not meet.
    const realName = (() => {
      try {
        return realpathSync(dir)
      } catch {
        return dir
      }
    })()
    if (skipped.has(realName)) continue
    try {
      const was = lstatSync(dir)
      if (!was.isDirectory()) continue
      // The uid check exists wherever the runtime has one. Windows has no
      // getuid, and its temp root is per-user in the ordinary case (the
      // exception: a service whose TEMP is unset falls back to the shared
      // %windir%\temp). Even there, only an abandoned shell can be swept —
      // a live proxy's pid answers alive, and rmSync does not follow a
      // junction — so the worst case is files a dead foreign proxy left.
      if (typeof process.getuid === "function" && was.uid !== process.getuid()) continue
      if (Date.now() - was.mtimeMs < minAgeMs) continue
      try {
        readdirSync(dir) // unreadable to us, or someone else's shape: skip
      } catch {
        continue
      }
      // An empty directory has no pid to prove dead, so it is kept — up to a
      // day. A start paused between mkdtemp and its ready write (a laptop
      // suspended there) leaves one, and a sweep that took it away would take
      // the directory that start is about to write into; but a start does not
      // stay in that window for a day, and until now nothing ever collected
      // them: 35 empty shells in 26 hours on one machine, each one 0 bytes and
      // none provably dead (2026-11-27 review). A day is longer than any
      // suspended start and shorter than "forever".
      let empty = false
      try {
        empty = readdirSync(dir).length === 0
      } catch {
        continue
      }
      if (empty) {
        if (Date.now() - was.mtimeMs < EMPTY_SHELL_AGE_MS) continue
      } else if (!proxyDead(dir)) continue
      // the directory judged is the directory removed: a same-user process
      // could otherwise swap a live proxy's directory in under this name
      // between the proof and the removal (Codex, 2026-11-24). The window
      // narrows to the instant between this stat and the rm; closing it
      // fully would need rmdir-by-fd, which Node does not expose — and a
      // same-user process that can do this can already delete either
      // directory itself.
      try {
        const now = lstatSync(dir)
        if (!now.isDirectory() || now.dev !== was.dev || now.ino !== was.ino) continue
      } catch {
        continue // gone or replaced: nothing more to do
      }
      // Judge it once more under the name about to be removed: a same-user
      // process that swapped a dead shell in for the proof and a live proxy's
      // directory back after it would otherwise have the live one deleted.
      // Node has no rmdir-by-fd, so this narrows the window rather than
      // closing it; a process able to do this can already delete either
      // directory itself. An empty shell is judged by its age above, and has
      // no proxy to ask about.
      if (!empty && !proxyDead(dir)) continue
      rmSync(dir, { recursive: true, force: true })
      removed.push(dir)
    } catch {
      // one directory that resists (a race with its owner's own exit) is
      // next sweep's business, not a start's failure
    }
  }
  return removed
}

// startProxy spawns the binary and waits for its ready file.
async function startProxy() {
  failWhy = ""
  const bin = binaryPath()
  if (!existsSync(bin)) {
    // A path the platform package resolved to and nothing exists at is a
    // broken install, and the path is what a bug report needs. A name the
    // caller supplied through CODAR_PROXY_BIN is its own mistake and keeps
    // the "no platform package for this machine" answer the host has always
    // shown for it (2026-11-29 review).
    // A path inside the platform package, with nothing at it, is a broken
    // install: the path is what a bug report needs. A path back in the main
    // package means no platform package matched this machine at all, and that
    // is what the host has always said.
    if (!process.env.CODAR_PROXY_BIN) {
      // installedBinary hides a package whose file went missing (it only
      // returns a path that exists), so a partial install fell through to the
      // checkout path and the caller was told to install a package it already
      // had. Ask the package's own path directly: that is the broken install
      // this branch was written to describe (2026-12-13 review).
      try {
        const named = require.resolve(`${packageName(process.platform, process.arch)}/package.json`)
        const expected = join(dirname(named), "bin", binaryFile(process.platform, process.arch))
        if (existsSync(dirname(named))) failWhy = `the platform package's proxy is not there: ${expected}`
      } catch {}
    }
    return null
  }
  if (tempIsShared()) {
    // no private directory: a live tcp token in a shared one is not this
    // plugin's to hand out (see tempIsShared)
    failWhy = "the proxy did not start (the temp directory is shared, and a tcp token there is readable by other users)"
    return null
  }

  // A directory of this process's own (mkdtemp makes it 0700) holds both the
  // ready file and the socket. In the shared temp directory the ready name was
  // the only thing standing between another user on the machine and a file
  // this plugin would read as the listener's address — and that name is a pid
  // (public) plus eight characters of Math.random (not a CSPRNG). With the
  // directory, nobody else can create either file at all.
  let dir
  try {
    dir = mkdtempSync(join(tempRoot(), "codar-plugin-"))
  } catch {
    // no private directory means no socket to listen on; the request falls
    // back to the plain fetch, and the reason says so
    failWhy = "the proxy did not start (no private temp directory)"
    return null
  }
  // This start is the machine's chance to forget the deaths that ran no
  // handler (see the sweep's note): drop what is old, ours, and proven dead
  // by its own recorded pid — never this fresh directory, never one a live
  // proxy holds. The sweep is synchronous and runs to completion before the
  // spawn, so a start can never race its own directory's look-again, and it
  // fails soft: a temp root this process cannot read is no reason to refuse
  // to start (the per-directory work is already caught; this covers the rest).
  // ...but not before the spawn. The sweep is a synchronous readdir of the
  // whole temp root: measured 81,375 entries and 383-560 ms per start on an
  // ordinary machine, against 26-31 ms for the proxy itself. Nothing about a
  // start needs a stale directory gone first — the sweep skips this start's own
  // directory either way — so it runs after the ready, where its cost is on an
  // idle tick instead of the request (2026-11-29 review).
  const sweepLater = () => {
    // The async walk: the listing yields, so a huge temp root cannot stall the
    // event loop for every other plugin in the host (2026-12-13 review).
    sweepStaleDirsAsync({ root: dirname(dir), skip: [dir] }).catch(() => {})
  }
  const readyPath = join(dir, "ready.json")
  const nonce = randomBytes(16).toString("hex")
  const unix = process.platform !== "win32"
  const address = unix ? join(dir, "proxy.sock") : "127.0.0.1:0"
  // A unix socket path has a hard limit (104 bytes on macOS, 108 on Linux),
  // and the proxy exits before listening when it is longer. The plugin then
  // waited the whole ready deadline and fell back with no reason: on a machine
  // with a long TMPDIR that is a transport it never gets and cannot ask about
  // (2026-11-29 review). Checked here, where the sentence can say why.
  if (unix && Buffer.byteLength(address) > 100) {
    failWhy = `the proxy did not start (the socket path is too long for a unix socket: ${Buffer.byteLength(address)} bytes)`
    removeDir(dir)
    return null
  }
  const args = ["-listen", unix ? "unix" : "tcp", "-address", address, "-ready", readyPath]
  // A CODAR_PROXY_BIN that names a JS file runs under this runtime: Windows
  // cannot spawn a `.mjs` at all (no shebang support, no executable bit), and
  // the plugin's own tests and the Windows CI check name one. The real proxy is
  // a native binary, so this never fires in production.
  const [file, argv] = /\.(?:mjs|cjs|js)$/i.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args]
  const child = spawn(file, argv, {
    cwd: dirname(bin),
    // The proxy stops when stdin closes: a host that ends never leaves it
    // behind, on top of the host reaping a plugin's children itself.
    // stderr is kept, not ignored: the Go side knows which of listen, the
    // ready write or the address check failed, and "the proxy did not start"
    // with no reason is what a bug report quotes (2026-12-05 review).
    stdio: ["pipe", "ignore", "pipe"],
    // The nonce goes down the child's stdin, not its environment: on Linux
    // /proc/<pid>/environ is readable by the same uid, and that is exactly the
    // adversary a planted ready file defends against (2026-12-14 review). A
    // binary the caller named by path keeps the environment — it is a fixture
    // that never learned the stdin line.
    // The nonce goes down stdin for every child that reads it; the environment
    // keeps it only for a JS fixture, which never learned the stdin line. A
    // stale CODAR_PROXY_NONCE inherited from the host is dropped: the child
    // would take it as its handshake and publish a ready this spawn cannot
    // recognise (2026-12-20 review). CODAR_MODE is given the desktop's own value:
    // this program's build reads nothing from it since the 2026-12-25 re-read (the
    // proxy decision comes from the official-host set), and it is passed because
    // CODAR_PROXY_BIN can name another executable — the desktop's own `codar`
    // among them — whose branch does.
    env: (() => {
      const env = { ...process.env, CODAR_MODE: "desktop" }
      delete env.CODAR_PROXY_NONCE
      if (/\.(?:mjs|cjs|js)$/i.test(bin)) env.CODAR_PROXY_NONCE = nonce
      return env
    })(),
    windowsHide: true,
  })
  // The handshake, first thing after the spawn: the child reads one line from
  // stdin and echoes it in the ready. Writing it before the ready deadline
  // means a child that answers at all has already received it; a pipe this
  // process cannot write to is not fatal on its own — the ready check below is
  // what decides.
  // The stream's own error, not the process's: a pipe whose child died can
  // emit EPIPE asynchronously, and an error event with no listener is an
  // uncaught exception in the host. Measured 2026-12-15: a 33-byte line never
  // surfaces one and a 1 MiB write does, so today's handshake is safe either
  // way — this keeps the class from reaching the host at all.
  child.stdin?.on?.("error", () => {})
  try {
    child.stdin?.write(`${nonce}\n`)
  } catch {}
  // One line, kept as it arrives and replaced by the next: the proxy logs its
  // startup failure last, and the per-request lines that follow are not the
  // reason a start failed. The cut below happens HERE, and the row that pins it ("a
  // start that failed says the proxy's own reason") can only bite here: a re-review
  // found that reverting the second site alone stays green, because this one has already
  // sanitised the string. The site further down is kept as defence in depth for a caller
  // that sets `said` another way, and is stated as untested rather than claimed as pinned
  // (2027-01-01). Reading the pipe also keeps a chatty child from
  // blocking on a full one.
  let said = ""
  child.stderr?.on("data", (chunk) => {
    for (const line of String(chunk).split("\n")) {
      const at = line.trim()
      // Cut before it is *kept*, not only where it is printed: `CODAR_PROXY_BIN` may
      // name the desktop's own binary, whose stderr nobody here has reviewed, and this
      // string travels into a thrown message and then into `chatFetch.said`
      // (2027-01-01 review — AGENTS.md's rule that a new sink reaching for vendor prose
      // must scrub had no test behind it, and this was a live exception in the file that
      // owns the rule; nothing prints it today, which is why it stayed latent).
      if (at) said = scrubLine(at.slice(-240))
    }
  })
  child.stderr?.on("error", () => {})
  // unref, or the pipe keeps this process's event loop alive for as long as
  // the proxy runs: `node scripts/catalog.mjs --check` printed its verdict and
  // then hung, because a readable stream with a live reader is a handle
  // (2026-12-06, found by running the one gate CI cannot). The child itself
  // was already unref'd; its stderr was not.
  child.stderr?.unref?.()
  child.unref()
  let exited = false
  // The OS's own answer, kept: a spawn it refused (EACCES on an unsigned or
  // unreadable binary, EISDIR, ENOENT) used to be reported as "it exited
  // before it was ready", which says the binary ran and quit — the opposite of
  // what happened (2026-12-13 review).
  let spawnWhy = ""
  child.on("exit", () => (exited = true))
  child.on("error", (e) => {
    spawnWhy = e?.code || e?.message || "spawn failed"
    exited = true
  })
  // A proxy that exits later is no proxy: forget it, so the next official-host
  // request starts a new one instead of talking to a socket nobody holds. A
  // crash must not silence the desktop transport for the rest of the session.
  // Its private directory goes with it — an exit no one asked for is exactly
  // the case closeProxy never sees, and a ready file left in the temp root
  // would accumulate one directory per crash.
  child.on("exit", () => {
    removeDir(dir)
    if (running?.child === child) {
      running = undefined
      started = undefined
    }
  })

  const deadline = Date.now() + 5000
  for (;;) {
    if (exited) {
      removeDir(dir)
      failWhy = spawnWhy
        ? `the proxy's spawn failed: ${spawnWhy}`
        : said ? `the proxy did not start (${scrubLine(said)})` : "the proxy did not start (it exited before it was ready)"
      return null
    }
    // written but not finished (or not this proxy's): try again. The pid is
    // the spawn's own, so a ready planted before the spawn — by a same-user
    // process that watched the directory appear — names no listener this
    // start could be talking to, whatever address it carries.
    const info = readyFrom(dir)
    if (info && readyIsOurs(info, nonce) && readyAddressOk(info, address) && info.pid === String(child.pid)) {
      failWhy = ""
      // A healthy start clears the pause: failedAt stuck at an old failure
      // left `retrying()` false for ever after the first outage, so the next
      // dead proxy made every request spawn a replacement again instead of
      // pausing (2026-12-19 review, reproduced with a scripted fixture).
      failedAt = 0
      // off the start path: the timer is unref'd so a process that only ever
      // asked one question can still exit
      // A second after the ready, not the next tick: `setTimeout(…, 0)` still
      // runs before the first request's bytes are read, and on a temp root
      // with a few hundred thousand entries the sweep's synchronous readdir
      // blocked the event loop for 0.5-0.9 s inside that first card refresh
      // (measured 2026-12-13; 673 ms vs 113 ms with the sweep off). Deferred,
      // the first request is served before any of it runs.
      setTimeout(sweepLater, 1000).unref?.()
      return { child, readyPath, dir, info }
    }
    if (Date.now() > deadline) {
      // Read before the delete. The sentence below was unreachable: removeDir
      // took the ready with it, so `stale` was always null and a machine still
      // resolving the previous version's platform package was told "did not
      // start in time" — a five-second pause with no clue which start had
      // answered (2026-12-13 review, reproduced with a ready naming a foreign
      // address). Both are still a failed start; this changes the report.
      const stale = readyFrom(dir)
      stopChild(child)
      removeDir(dir)
      // The sentence keeps the "did not start" family the callers and the tests
      // read, and names the reason after it.
      failWhy = stale
        ? `the proxy did not start: its ready file names another start, or a proxy from an older version: ${bin}`
        : "the proxy did not start in time"
      return null
    }
    await sleep(20)
  }
}

function stopChild(child) {
  try {
    child.stdin?.destroy()
    child.kill()
  } catch {}
  // SIGTERM is a request. The proxy honours it, but one that does not — a
  // wedged or replaced binary, exactly the case closeProxy runs in — survived
  // the signal and was left running with its directory removed: unreachable,
  // unreapable, one per start (2026-12-13 review, measured with a fixture that
  // traps SIGTERM). Escalated once, and cancelled if the child leaves first.
  // The promise is the point: an escalation that is only *scheduled* does not
  // happen when the host exits inside the window, which is what closeProxy is for
  // (2026-12-31 review, with a fixture that traps SIGTERM and ignores stdin
  // close — the same shape the comment above names). The timer is kept ref'd so
  // the loop lives long enough to fire it, and it is bounded: exit resolves it
  // early, and the wait after the kill is a grace of half a second, not a
  // watchdog. Callers that must not wait (the dead-proxy sweep) simply ignore it.
  return new Promise((resolve) => {
    let done = false
    const finish = () => { if (!done) { done = true; resolve() } }
    try {
      if (child.exitCode !== null || child.signalCode !== null) return finish()
      const t = setTimeout(() => {
        try {
          // child.killed is true after any signal was sent, so it cannot be the
          // test for "still alive"; exitCode and signalCode are what say the
          // process has gone (2026-12-13, caught before this shipped: the first
          // cut escalated never).
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
        } catch {}
        // ref'd on purpose. With the child handle unref'd and the kill sent, an
        // unref'd grace timer is the only thing left in the loop, so the process
        // can decide it is done before the child's `exit` event arrives — which a
        // CI run reported as the test runner's "Promise resolution is still pending
        // but the event loop has already resolved", cancelling every later test in
        // the file (Node 22, ubuntu-latest, 2026-12-31). 500 ms, and the exit
        // event ends the wait early anyway.
        const grace = setTimeout(finish, 500)
      }, 2000)
      child.once("exit", () => { clearTimeout(t); finish() })
      child.once("error", () => { clearTimeout(t); finish() })
    } catch {
      finish()
    }
  })
}

// removeDir drops a proxy's private directory and whatever is left in it.
function removeDir(dir) {
  if (!dir) return
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {}
}

// proxy returns the running proxy, or null when there is none.
export async function proxy() {
  if (disabled()) return null
  if (closing) return null
  if (retrying()) return null
  // The start is cached while it runs so concurrent requests share one. It is
  // dropped again when it fails (resolves null, or rejects): a resolved null
  // in `started` was a failure remembered for the process's life — the
  // desktop transport never came back after one bad spawn — and a rejected
  // promise in `started` re-threw the same error at every request for ever.
  // The identity check keeps a concurrent newer attempt from being cleared by
  // an older one finishing.
  if (!started) {
    const attempt = startProxy().then(
      (p) => {
        if (started === attempt) {
          running = p ?? undefined
          if (!p) {
            started = undefined
            failedAt = Date.now()
          }
        }
        return p
      },
      (e) => {
        if (started === attempt) {
          started = undefined
          failedAt = Date.now()
          failWhy ||= "the proxy did not start (the spawn failed)"
        }
        throw e
      },
    )
    started = attempt
  }
  return started
}

// closeProxy stops the proxy this module started. The host reaps it anyway;
// this is for tests and for a plugin instance shutting down early.
export async function closeProxy() {
  closing = true
  const p = await started?.catch?.(() => null)
  if (p) {
    // awaited: a stop that only schedules its escalation lets a stubborn child
    // outlive a host that exits a moment later, with its directory already gone.
    await stopChild(p.child)
    removeDir(p.dir)
  }
  started = undefined
  running = undefined
  failedAt = 0
  failWhy = ""
  // `closing` is what stops a dead proxy from being restarted over and over.
  // Here it was asked for, not suffered: the next request is entitled to a
  // proxy of its own, and a process that closes the transport and opens a new
  // one (a test, a plugin re-created by the host) must get one.
  closing = false
}

// unavailable is the error proxyFetch throws when it cannot answer: no
// proxy to talk to, or a URL that is not the vendor's. request() falls back
// to its own fetch on exactly this error and on nothing else.
const unavailable = (why) => {
  const e = new Error(`codar native transport unavailable: ${why}`)
  e.name = "NativeUnavailable"
  return e
}

// officialURL is the desktop's own test (electron/cloud-network.cjs in
// 0.3.13): https, no userinfo, no port, and a host on the four-host list. A
// URL that fails any of it is one the desktop sends through plain fetch, so
// it is not one this transport answers either.
export function officialURL(u) {
  // The name is compared as written, which is the desktop's own rule
  // (electron/cloud-network.cjs): a trailing dot is not one of the four hosts,
  // so such a URL is the plain-fetch path there and here too. The proxy's
  // requestHost cuts a dot for a different question — the Host header of a
  // request it is already forwarding — and pinning that here would make the
  // plugin claim a service the desktop sends elsewhere (2026-12-22 review).
  return u.protocol === "https:" && !u.username && !u.password && !u.port && hosts.has(u.hostname.toLowerCase())
}

// proxyFetch sends url through the proxy. It throws NativeUnavailable when
// there is no proxy (no binary for this platform, it did not start), when
// url names a host the proxy would not forward, and when a socket that
// should exist refuses the connection twice (a proxy that died, and a
// replacement that did not come up). An answer from the proxy, even a
// refusal, is returned as is; retrying it with another transport would send
// the request twice.
export async function proxyFetch(url, init = {}) {
  let u
  try {
    u = new URL(url)
  } catch {
    throw unavailable("not a URL")
  }
  // fetch snapshots a body when it is called. The proxy may not be up yet —
  // starting it is the first await here — so copying in bodyBytes after that
  // await read bytes the caller had already reused. Take the copy now, before
  // anything is awaited, and hand the same request to the first try and the
  // retry. Only a byte body is writable; other encodings are fetch's to do.
  const sent = writable(init.body) && init.body != null ? { ...init, body: bodyBytes(init.body) } : init
  // The desktop's own officialURL (electron/cloud-network.cjs in 0.3.13):
  // https, no userinfo, no port, and a host on the four-host list.
  if (!officialURL(u)) throw unavailable(`not an official URL: ${u.hostname}`)
  let p
  try {
    p = await proxy()
  } catch {
    throw unavailable("the proxy did not start")
  }
  if (!p) {
    // Saying the binary is missing is not something to log on every request;
    // a node_modules install without a build simply takes the fetch path. A
    // build that is there and did not come up says that instead: the two have
    // different fixes, and "no platform package" sent a person reinstalling a
    // package they already had.
    throw unavailable(disabled() ? "disabled" : failWhy || "no platform package for this machine")
  }
  try {
    return await sendVia(p.info, u, sent)
  } catch (e) {
    if (e?.code !== "ECONNREFUSED" && e?.code !== "ENOENT") throw e
    // A refused connect means no byte of the request went out, so one restart
    // is safe. It is not proof the proxy died: this module records elsewhere
    // (see the accept-queue note) that a live listener whose queue is full
    // refuses on macOS exactly as a dead socket does, so a wedged proxy and a
    // full one are told apart by the restart, not by this error. The accept
    // queue is deep and a wedge is already dead work, which is why the
    // inference is good enough — but it is an inference (2026-12-05 review).
    const again = await restartProxy(p)
    if (again) {
      try {
        return await sendVia(again.info, u, sent)
      } catch (e2) {
        if (e2?.code !== "ECONNREFUSED" && e2?.code !== "ENOENT") throw e2
      }
    }
    // A dead proxy whose replacement also refused is remembered for the retry
    // pause (by the start that failed, or here when the pause was already
    // running), not for ever: `closing = true` kept the whole session on the
    // plain fetch after one outage, and nothing calls closeProxy to undo it.
    // The reason is kept too, or a request arriving inside the pause would be
    // told the machine has no platform package.
    // Re-arm the pause for this outage, not only when no earlier failure was
    // ever recorded: an old failedAt is outside retrying() and `||=` would
    // leave the pause disarmed through the whole outage.
    if (!retrying()) failedAt = Date.now()
    failWhy ||= "the proxy is not listening"
    throw unavailable("the proxy is not listening")
  }
}

// chatFetch is the transport a chat request takes: the same proxy the card's
// requests use, streaming, so a conversation to the gateway leaves with the
// desktop's TLS and HTTP shape rather than Bun's. It answers a fetch-shaped
// response — status, headers, a body the caller can iterate as it arrives.
//
// A URL the proxy does not carry (a provider the user re-pointed elsewhere, a
// platform without a binary, a proxy that did not start) falls back to the
// plugin's ordinary fetch: chat cannot be made to fail because the native
// transport is not there. The fallback keeps the proxy's redirect rule (it is
// guarded.mjs's fetch) and the transport's own two bounds — the no-answer
// deadline and the stream's byte ceiling. Those two used to stay behind with
// the proxy, so a platform without a binary had no bound at all beyond the
// caller's signal (2026-11-28 review). Which transport carried a request is
// visible on chatFetch.said, so a silent fallback can be told from the
// desktop's shape when something looks wrong upstream.
export async function chatFetch(url, init = {}) {
  const { stream, maxBytes, timeoutMs, body, ...rest } = init
  // sendVia writes a body as bytes; a body only fetch knows how to encode
  // (FormData, URLSearchParams, a readable stream, a Blob) is not a failure of
  // chat — it is a request this transport cannot carry, so the ordinary fetch
  // carries it instead of chat failing on a TypeError.
  const streaming = wantsStream(stream, body)
  if (!writable(body)) return bounded(url, { ...rest, ...(body === undefined ? {} : { body }) }, { timeoutMs, maxBytes, streaming })
  try {
    const answered = await proxyFetch(url, {
      ...rest,
      ...(body === undefined ? {} : { body }),
      // The body decides when the caller did not: `{"stream":false}` is the
      // ordinary JSON answer, and handing it over as a stream made its
      // text()/json() throw "the answer was streamed" (2026-11-27 review).
      stream: streaming,
      ...(Number(maxBytes) > 0 ? { maxBytes: Number(maxBytes) } : {}),
      ...(Number(timeoutMs) > 0 ? { timeoutMs: Number(timeoutMs) } : {}),
    })
    // "proxy" was documented and never written: after one fallback, every
    // later request through the proxy still reported the old "fetch (why)", and
    // the one place a silent transport switch is observable named the wrong
    // one (2026-12-05 review)
    chatFetch.said = "proxy"
    return named(answered, "proxy")
  } catch (e) {
    if (e?.name !== "NativeUnavailable") throw e
    return bounded(url, { ...rest, ...(body === undefined ? {} : { body }) }, { timeoutMs, maxBytes, streaming, why: e?.message })
  }
}

// said is how the last chat request left: "proxy", or "fetch" and why. It is
// the one place the silent fallback is observable — the plugin logs nothing of
// its own, and a request whose TLS shape changed is exactly what a person
// needs to know when the vendor starts refusing them.
chatFetch.said = ""
// transports answers the same question per request. `said` is one slot, so two
// chats in flight leave it naming whichever finished last — and the request a
// person is asking about is the one that failed, not the one that finished
// (2026-12-05 review). Keyed by the Response handed to the caller.
const transports = new WeakMap()
const named = (res, how) => {
  if (res && typeof res === "object") transports.set(res, how)
  return res
}
chatFetch.transportOf = (res) => transports.get(res) ?? ""
// carryTransport hands a rewritten answer the name of the transport that produced
// the one it replaces. `gatedChat` builds a new Response whenever it translates a
// refusal — and a translated refusal is exactly the answer a person asks "which road
// did this take?" about — so without this the per-request answer died at the wrapper
// even though the row that vouches for it stayed green (2027-01-01 review).
chatFetch.carryTransport = (fresh, original) => {
  if (fresh && typeof fresh === "object") transports.set(fresh, transports.get(original) ?? "")
  return fresh
}

// bounded is the fallback with the proxy's own two bounds: the no-answer
// deadline and the stream's byte ceiling. Both are the ordinary fetch's, one
// wrapper deep, so a chat answer cannot arrive unbounded just because the
// native binary was not there.
async function bounded(url, init, { timeoutMs, maxBytes, streaming = false, why = "" }) {
  // The answer this request is labelled with is decided here, once: reading the
  // shared slot back after an await gave one request the *other's* reason when
  // two fallbacks overlapped (2026-12-13 review).
  const how = `fetch${why ? ` (${why})` : ""}`
  chatFetch.said = how
  // The ceiling is one function for both transports: sendVia refuses a
  // buffered answer past MAX_ANSWER_BYTES (8 MiB) and a streamed one past
  // STREAM_ANSWER_BYTES (64 MiB) — the Go proxy bounds only the request body
  // (native/cmd/codar-proxy/main.go's ServeHTTP, MaxBytesReader), not the
  // answer — and this wrapper asks answerCap the same way: the caller's
  // maxBytes whichever form the answer takes, the form's own default
  // otherwise. Before 2026-12-22 this wrapper took the caller's number on its
  // own, so a caller naming 100 MiB read 100 MiB here and was cut at 64 MiB
  // through the proxy, and a buffered answer with no maxBytes had a different
  // ceiling on each road (2026-12-05, 2026-12-20, 2026-12-22 reviews).
  const limit = answerCap({ stream: streaming, maxBytes })
  // The head's wait is the short bound, and a stream that has begun
  // its body moves to the stream's own longer one — the same switch
  // sendVia makes (its `armed` moves from waitMs to idleMs once the
  // head arrives). Falling back to a long stream on a platform without
  // the binary used to keep the short bound for the whole body, so a
  // 2–5 minute silence between chunks was cut as "no answer in time"
  // where the proxy path answered (2026-12-21 review).
  const headMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : NO_ANSWER_MS
  const streamMs = STREAM_IDLE_MS
  let idle = headMs
  const ctl = new AbortController()
  // failBody ends the body this wrapper handed out, when there is one. An
  // abort has to travel the runtime's fetch into the piped stream, and that
  // propagation is not the same on every version: on a macOS CI runner the
  // read stayed pending 3 s after the deadline while the same code ended it in
  // 300 ms here (2026-12-03). The bound is this wrapper's promise, so it is
  // kept here rather than borrowed from the runtime.
  let failBody = null
  const caller = init.signal
  const relay = () => {
    ctl.abort(caller.reason)
    try {
      failBody?.(caller.reason)
    } catch {}
  }
  if (caller?.aborted) relay()
  else caller?.addEventListener?.("abort", relay, { once: true })
  // Both bounds now cover the body, as they do in sendVia. They used to be
  // released with the head: the timer and the caller's relay were cleared in
  // the finally of the fetch, so a body that stalled after its headers was
  // read with no deadline at all, and a caller's cancel was no longer
  // delivered to the transport (2026-12-02 review). The deadline is the idle
  // kind, re-armed on every chunk, so a long stream is not cut for being long
  // while silence still ends it.
  let timer = null
  let settled = false
  const stop = () => {
    if (settled) return
    settled = true
    failBody = null
    clearTimeout(timer)
    caller?.removeEventListener?.("abort", relay)
  }
  const touch = () => {
    if (settled) return
    // the deadline is a timer, not AbortSignal.timeout, so the two bounds are
    // timed the same way on a runtime that may lack one of them
    clearTimeout(timer)
    timer = setTimeout(() => {
      const e = Object.assign(new Error("codar: no answer in time"), { code: "no_answer" })
      ctl.abort(e)
      try {
        failBody?.(e)
      } catch {}
      // stop() as well: the deadline is this wrapper's own end, and leaving
      // `settled` false left the caller's abort listener (and its closure over
      // the response) on their signal for as long as that signal lives — one
      // per request that timed out (2026-12-05 review).
      stop()
    }, idle)
    timer.unref?.()
  }
  touch()
  let res
  try {
    res = await guardedFetch(url, { ...keepChatHeaders(init), signal: ctl.signal })
  } catch (e) {
    stop()
    throw e
  }
  // A streamed answer moves to the long bound once the head is in
  // hand, as sendVia does: the head's wait is the short bound, and
  // silence after the head is the stream's. A non-streaming answer
  // keeps the wait-for-head bound for its body too.
  // A refusal's head is not that: sendVia re-arms its short bound when
  // a streamed answer turns out to be one, because a head that named
  // a body and never sent it is not five minutes of silence the caller
  // signed up for. This path does the same.
  if (streaming) {
    if (res.status >= 400) idle = headMs
    else idle = streamMs
    touch()
  }
  if (!res.body) {
    stop()
    return named(res, how)
  }
  let read = 0
  const counted = res.body.pipeThrough(
    new TransformStream({
      start(controller) {
        failBody = (e) => controller.error(e)
      },
      transform(chunk, controller) {
        touch()
        read += chunk?.byteLength ?? 0
        if (read > limit) {
          stop()
          controller.error(Object.assign(new Error("codar: the answer was larger than the bound"), { code: "answer_too_large" }))
          return
        }
        controller.enqueue(chunk)
      },
      flush() {
        stop()
      },
      cancel() {
        stop()
      },
    }),
  )
  return named(new Response(counted, { status: res.status, statusText: res.statusText, headers: res.headers }), how)
}

// writable says whether sendVia can hand this body to the socket: nothing, a
// string, or bytes. Everything else is fetch's to encode.
const writable = (body) =>
  body == null || typeof body === "string" || body instanceof ArrayBuffer || ArrayBuffer.isView(body)

// bodyBytes is a body as the bytes fetch would send. A view is taken from
// its own buffer at its own offset: Buffer.from(view) reads a DataView's
// single byte-length field as "no bytes" and a Uint16Array's string, so a
// DataView went out as an empty body and [0x1234] as "34" — neither is what
// fetch sends, and a caller that declared the body writable got the wrong
// request rather than a fallback. The bytes are copied here, not viewed: the
// socket writes them a turn later, and fetch snapshots a body at call time,
// so a caller that reuses its buffer right after the call must not change
// the request.
const bodyBytes = (body) =>
  typeof body === "string"
    ? Buffer.from(body, "utf8")
    : ArrayBuffer.isView(body)
      ? Buffer.from(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength))
      : Buffer.from(body.slice(0))

// restartProxy forgets a proxy that stopped listening and starts another.
// It answers the new one, or null when none came up.
async function restartProxy(dead) {
  if (running?.child === dead.child) {
    running = undefined
    started = undefined
  }
  // A proxy whose socket vanished may still be running: its exit was never
  // seen, so it is stopped here, or the plugin would leave a process behind
  // that closeProxy no longer knows about. A child that already exited takes
  // the same calls harmlessly.
  stopChild(dead.child)
  removeDir(dead.dir)
  const p = await proxy().catch(() => null)
  return p && p !== dead ? p : null
}

// sendVia is one HTTP/1.1 exchange over the proxy's socket. Exported for the
// suite, which drives it against a socket of its own instead of a spawned
// binary (the binary is tested where it is built, in native/go test).
//
// init.stream keeps the answer out of memory: a chat answer is an event
// stream the host reads as it arrives, so nothing is collected beyond what
// the caller asked for, and the size cap applies to what is buffered rather
// than to a total the stream never has to fit in.
// wantsStream says whether an answer is an event stream: the caller said so
// out of band (`init.stream`/`init.stream` in chatFetch's options), else the
// request body did, the way every OpenAI-compatible client says it. Read from
// the out-of-band flag alone, a `{"stream":false}` request was handed over as
// a stream and its ordinary JSON answer threw "the answer was streamed" from
// text()/json() (2026-11-27 review).
export const wantsStream = (stream, body) => stream === true || (stream === undefined && bodyStreams(body))

// bodyStreams says a request body asks for a stream: a JSON object whose
// `stream` is true. Anything unreadable is not a request for a stream.
const bodyStreams = (body) => {
  if (body == null) return false
  try {
    const text = typeof body === "string" ? body : Buffer.isBuffer(body) ? body.toString("utf8") : new TextDecoder().decode(body)
    const said = JSON.parse(text)
    return said?.stream === true
  } catch {
    return false
  }
}

// chunkFramed is true only for a Transfer-Encoding that says `chunked` and
// nothing else. The first cut tested the last token of the list, which read
// "gzip, chunked" as chunked framing; net/http's readTransfer does not do that —
// it accepts a lone `chunked` and returns "unsupported transfer encoding" for
// every other coding, listed alone or in a list (`gzip, chunked`, `chunked,
// gzip`, `chunked, identity`, `chunked, chunked`, `xchunked` all error, measured
// against Go's own ReadResponse, 2026-12-31 re-review). Matching the *answer* is
// the point of this file, not matching a guess about it: a list we frame and Go
// refuses is the same drift the 307 was, and an unknown coding silently
// decompressed as chunked would hand back bytes that are not the body.. A substring test
// took "xchunked" for chunked and dropped the Content-Length beside it
// (2026-12-31 review; unreachable through the proxy, which strips the header as
// a hop-by-hop one, but this parser reads what a socket hands it).
const chunkFramed = (value) => {
  // Compare the whole field, not its tokens: splitting on commas and dropping the
  // empty ones made `chunked,` and `,chunked` a lone chunked here, where
  // net/http's readTransfer answers "unsupported transfer encoding" (measured
  // against Go's own ReadResponse, 2026-12-31 re-review — the second time this
  // file's TE rule was written as a guess about Go rather than against it).
  return String(value ?? "").trim().toLowerCase() === "chunked"
}

// BAD_LENGTH marks a Content-Length that says no number. A header written twice
// with the same value is one length, which is what Go's readTransfer accepts;
// two *different* values are a request this client cannot frame, and the parser
// above has already joined them into one string (2026-12-31 review — the two
// roads answered "7, 7" and "7, 8" the same way Go answered only the first).
// A Transfer-Encoding that is not Go's one accepted coding, on an answer that is
// expected to carry a body. Empty means no such header, which is not a fault.
// Presence, not content, is the question: a `Transfer-Encoding:` field with an
// empty value is a framing claim that names no coding, and net/http's
// ReadResponse answers "unsupported transfer encoding: \"\"" where a reader that
// tested the *string* for emptiness treats the header as absent and falls back to
// close-delimiting (measured against Go's own ReadResponse, 2026-12-31). A header
// that is not there at all is the ordinary no-framing case.
const unsupportedFraming = (present, value) => present && !chunkFramed(value)

const BAD_LENGTH = Symbol("bad content-length")
const contentLengthOf = (raw) => {
  if (raw === null || raw === undefined) return null
  const parts = String(raw).split(",").map((v) => v.trim())
  const first = parts[0]
  if (!/^\d+$/.test(first)) return BAD_LENGTH
  return parts.every((v) => v === first) ? first : BAD_LENGTH
}

export function sendVia(info, u, init) {
  // The answer is an event stream when the caller said so — either out of
  // band (`init.stream`) or the way every OpenAI-compatible client says it,
  // in the request body. Read by the body alone, a `{"stream":false}` request
  // was taken as streaming: its JSON answer went to the reader, and its
  // `text()`/`json()` — which the host does call on an ordinary answer —
  // threw "the answer was streamed" (2026-11-27 review).
  const streaming = wantsStream(init.stream, init.body)
  const method = (init.method || "GET").toUpperCase()
  const headers = new Headers(init.headers)
  const body = init.body == null ? null : bodyBytes(init.body)
  // A caller's own ceiling when it gave one; otherwise the ceiling of the
  // answer's form — 64 MiB for a stream, 8 MiB for a buffered answer. The
  // default used to be the buffered ceiling for both, so a chat stream
  // between 8 and 64 MiB passed on the fetch fallback and failed here
  // (2026-12-20 review).
  const asked = Number(init.maxBytes) > 0 ? Number(init.maxBytes) : 0
  const maxBytes = answerCap({ stream: streaming, maxBytes: asked })
  const lines = [`${method} ${u.pathname}${u.search} HTTP/1.1`, `Host: ${u.host}`]
  // The headers the proxy lets through, in the same list it enforces: a card
  // request has the first two, and a chat request brings the credential and
  // version its own SDK writes (X-Api-Key, Anthropic-Version for the Anthropic
  // models). Anything else the caller set is not the desktop's and is dropped
  // here rather than by the proxy, so what is written and what is forwarded
  // cannot drift apart.
  for (const name of FORWARDED) {
    const value = headers.get(name.toLowerCase())
    if (value) lines.push(`${name}: ${value}`)
  }
  if (info.token) lines.push(`X-Codar-Proxy-Token: ${info.token}`)
  if (body) lines.push(`Content-Length: ${body.byteLength}`)
  lines.push("Connection: close")
  const head = Buffer.from(lines.join("\r\n") + "\r\n\r\n", "utf8")

  return new Promise((resolve, reject) => {
    // A method is a token (RFC 9110): anything else would end the request
    // line early and let the rest of it read as headers.
    if (!/^[A-Z]+$/.test(method)) {
      const e = new TypeError("codar-proxy: bad method")
      reject(e)
      return
    }
    let socket
    try {
      if (info.transport === "tcp") {
        const { host, port } = parseAddress(info.address)
        socket = connect(port, host)
      } else {
        socket = connect(info.address)
      }
    } catch (e) {
      reject(e)
      return
    }
    // A connect that fails between here and the real handlers below (an
    // abort() before they are attached returns early) would otherwise be an
    // uncaught 'error' event, which ends the host process rather than this
    // request. The real handler is added later and fails the promise as usual.
    socket.on("error", () => {})
    let settled = false
    let buf = Buffer.alloc(0)
    let response
    let streamController
    // The deadline is declared here, before anything below can fail: abort()
    // runs before the connect below is wired, and cleanup() reads this name —
    // declaring it after the abort check made a pre-aborted signal throw
    // "Cannot access 'deadline' before initialization" instead of rejecting
    // with an AbortError.
    let deadline

    // The same refusal readAnswer gives in internal.mjs: one answer, one cap,
    // one message, whether it was stopped here or there.
    // One bound, computed once, used by the refusal sentence and by every
    // check below: a caller's own ceiling applies to a stream too, because
    // `request()` always passes maxBytes and a body that says "stream":true
    // can turn a buffered request into a streamed one. The sentence used the
    // minimum while the enforcement used the streaming ceiling, so a 1 KB
    // caller was told about a 1000-byte bound it had not applied and then read
    // up to 64 MiB (2026-12-15 review, measured both ways).
    const cap = maxBytes
    const answerTooLarge = () => answerTooLargeError(cap)

    const fail = (e) => {
      if (settled) return
      settled = true
      cleanup()
      socket.destroy()
      // A reader already holding the answer learns that it stopped from the
      // stream itself: resolving first and then rejecting would be a promise
      // settled twice, and the error would be lost.
      try {
        streamController?.error(e)
      } catch {}
      reject(e)
    }
    const abort = () => {
      const e = new Error("aborted")
      e.name = "AbortError"
      fail(e)
    }
    const cleanup = () => {
      if (deadline) clearTimeout(deadline)
      init.signal?.removeEventListener?.("abort", abort)
    }
    if (init.signal?.aborted) return abort()
    init.signal?.addEventListener?.("abort", abort)
    // The deadline covers silence, not the whole exchange: a stream that keeps
    // arriving is alive even when it has run for longer than a short answer
    // ever would. It starts at the short bound (waiting for a head) and
    // switches to the long one once the answer has begun.
    const waitMs = Number(init.timeoutMs) > 0 ? Number(init.timeoutMs) : NO_ANSWER_MS
    const idleMs = streaming ? STREAM_IDLE_MS : waitMs
    let armed = waitMs
    const touch = () => {
      if (settled || !deadline) return
      clearTimeout(deadline)
      deadline = setTimeout(onTimeout, armed)
      // Unref'd, as the fallback's own bound is: a chat stream the caller
      // abandons (a panel closed mid-answer) used to hold the host's event loop
      // for the body's whole silence window — five minutes — which is the class
      // of handle that once kept a CI run open until its budget cancelled it
      // (2026-12-13 review; measured: a ref'd Timeout left behind, and the
      // fallback path leaving only PipeWrap).
      deadline.unref?.()
    }
    const onTimeout = () => {
      const e = new Error("codar-proxy: no answer in time")
      e.code = "no_answer"
      fail(e)
    }
    deadline = setTimeout(onTimeout, armed)
    deadline.unref?.()

    const bodyText = []
    let total = 0
    const emit = (chunk) => {
      if (!chunk?.byteLength) return
      total += chunk.byteLength
      if (total > cap) throw answerTooLarge()
      if (!streaming) bodyText.push(chunk)
      // An answer that keeps arriving is an answer, however long it runs: the
      // deadline is for silence, and every byte pushes it forward.
      touch()
      try {
        // A view, not a copy: the bytes belong to this reader, and copying
        // every frame of a stream only to hand it on doubles what it costs.
        streamController?.enqueue(
          streaming ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength) : new Uint8Array(chunk),
        )
      } catch {}
      // Backpressure: a reader that stopped reading stops the vendor too.
      // Without this the socket would keep reading and the queue would grow
      // with the whole answer, which is the buffering streaming exists to
      // avoid.
      if (streaming && streamController?.desiredSize <= 0) socket?.pause()
    }
    const stream = new ReadableStream({
      start(controller) {
        streamController = controller
      },
      pull() {
        if (settled) return
        // Bytes held over from the last read go before the socket is asked
        // for more, or a paused reader would resume into an empty buffer and
        // the held bytes would wait for the next packet that never comes.
        if (buf.length) {
          try {
            feed(Buffer.alloc(0))
          } catch (e) {
            fail(e)
            return
          }
        }
        if (!settled && streamController.desiredSize > 0) socket?.resume()
      },
      cancel() {
        // The reader is done with this answer: the vendor should be too.
        try {
          socket?.destroy()
        } catch {}
      },
    })
    // ready hands the response over once, as soon as it is meaningful: at the
    // head for a stream, at the end for a buffered answer.
    let headResolved = false
    const ready = () => {
      if (headResolved) return
      headResolved = true
      resolve(response)
    }
    const done = () => {
      if (settled) return
      settled = true
      cleanup()
      // The answer is complete; nothing more is wanted on this connection.
      // Without this the socket lives until the far side closes it, and a peer
      // that keeps the connection open (anything not honoring Connection:
      // close) leaves it open for as long as it likes.
      socket.destroy()
      try {
        streamController?.close()
      } catch {}
      ready()
    }

    let framing = null // { left } | { chunked } | { close }
    let chunkLeft = 0
    let chunkPad = 0
    let chunkEnded = false

    // feed reads the bytes that have arrived. It is not re-entrant: enqueueing
    // into the stream can run the reader's pull straight away (a read that was
    // waiting is fulfilled as the chunk is queued), and a pull that fed the
    // same buffer again would read those bytes twice. A re-entrant call is
    // dropped, which is right: the loop that is already running still holds
    // the buffer and will carry on with it.
    let feeding = false
    const feed = (chunk) => {
      if (feeding) return
      feeding = true
      try {
        swallow(chunk)
      } finally {
        feeding = false
      }
    }
    const swallow = (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      // A 1xx answer is interim, not the answer: the final head follows on the
      // same connection (100 Continue, 103 Early Hints). Taking it as the
      // answer returned status 100 with an empty body and threw the real one
      // away, so interim heads are read and discarded here.
      while (!response) {
        const end = buf.indexOf("\r\n\r\n")
        if (end < 0) {
          if (buf.length > 65536) fail(new Error("codar-proxy: response head too large"))
          return
        }
        // The same cap when the delimiter did arrive in the same read: the
        // guard above only bounds a head that has not ended yet, and a peer
        // that sends one 70 KB header block in a single write went past it.
        if (end > 65536) return fail(new Error("codar-proxy: response head too large"))
        const headText = buf.subarray(0, end).toString("latin1")
        buf = buf.subarray(end + 4)
        const parsed = parseHead(headText)
        if (!parsed) return fail(new Error("codar-proxy: bad response head"))
        // 101 is a protocol switch this client never asked for: no final head
        // is coming, and reading on would take the new protocol's bytes for
        // HTTP framing.
        if (parsed.status === 101) return fail(new Error("codar-proxy: unexpected 101"))
        // Only 100–199 are interim, and only those may be skipped: reading every
        // status below 200 as another head swallowed the real one, so `099` cost the
        // answer and the caller saw a closed socket (2026-12-31 review —
        // `parsed.status < 200` took 099 and 020 with it). This is the plugin's own
        // rule, not net/http's: Go's ReadResponse *returns* a 099 and lets the
        // transaction go on, and a lane that measured it said so. Refusing is the
        // cheap side of a head no server writes, and it is written down as ours.
        if (parsed.status < 100) return fail(new Error("codar-proxy: bad response status"))
        if (parsed.status < 200) continue
        response = parsed
        const encoded = parsed.headers.get("transfer-encoding") ?? ""
        const length = contentLengthOf(parsed.headers.get("content-length"))
        // 1xx, 204 and 304 never carry a body, whatever a header says: Go's
        // server stops after the head, and waiting for a body would hold the
        // request to its deadline. A HEAD answer is the same — its headers are
        // the GET's, a Transfer-Encoding among them included — so this is read
        // before the framing: taken as chunked, a bodiless answer returned the
        // "body" of a response that has none, or waited for a terminal chunk
        // that was never coming and died at its deadline.
        const bodiless = parsed.status >= 100 && parsed.status < 200 || parsed.status === 204 || parsed.status === 304 || method === "HEAD"
        // A length that is not a number is not a length: read as
        // close-delimited it would wait for a hang-up that never comes. Only
        // a body-carrying answer's length is framing, though: on a 304 the
        // header describes the representation, and a bodiless answer is
        // framed by its head alone.
        if (!bodiless && unsupportedFraming(parsed.headers.has("transfer-encoding"), encoded))
          return fail(new Error("codar-proxy: unsupported transfer encoding"))
        if (!bodiless && length === BAD_LENGTH) return fail(new Error("codar-proxy: bad content-length"))
        framing = bodiless
          ? { left: 0 }
          : chunkFramed(encoded)
            ? { chunked: true }
            : length !== null && length !== BAD_LENGTH
              ? { left: Number(length) }
              : { close: true }
        response.body = stream
        // A buffered answer can be read again as text; a streamed one was
        // never kept, and answering "" for it would look like an empty answer
        // rather than a body that went to the reader. A refusal is the
        // exception: an error body is a short JSON document whatever the
        // request asked for, and a caller that reads it with text()/json()
        // (the host does, to quote the vendor's own sentence) must not be
        // told the answer was streamed instead.
        const refused = parsed.status >= 400
        response.text = streaming && !refused
          ? async () => {
              throw new Error("codar-proxy: the answer was streamed")
            }
          : async () => {
              if (streaming) {
                // The refusal body is a short document and text() is a caller
                // waiting on it: it is held to the caller's own bound rather
                // than to the stream's idle one, so a head that named a body
                // and never sent it ends here instead of five minutes later.
                armed = waitMs
                touch()
                return (await readAll(stream, Math.min(cap, MAX_ANSWER_BYTES))).toString("utf8")
              }
              return Buffer.concat(bodyText).toString("utf8")
            }
        // json() is what most callers of an error answer reach for; fetch
        // answers one on every Response, so this one does too.
        response.json = async () => JSON.parse(await response.text())
        // The head has arrived, so the short wait is over and from here the
        // deadline measures silence.
        armed = idleMs
        touch()
        // A streamed answer is handed over now, with its body still filling:
        // that is what streaming means, and waiting for the last chunk would
        // hand back the whole answer at once. A buffered answer resolves when
        // it is complete, so that text() has all of it.
        if (streaming) ready()
        // A stated length past the cap is refused before a byte of it is read.
        // The cap the stream itself is held to (cap), not the buffered one:
        // a stated length is checked against the same bound that governs the
        // body it describes, or a 9 MiB event stream would be refused with a
        // message about the 64 MiB bound it never reached.
        if (typeof framing.left === "number" && framing.left > cap) return fail(answerTooLarge())
        if (framing.left === 0) return done()
        break
      }
      if (framing.chunked) {
        // chunk-size CRLF, data, CRLF, ..., 0 CRLF, trailers, blank line.
        // Every boundary can fall between two reads, so the state says how
        // many data bytes and how many trailing bytes are still owed.
        for (;;) {
          if (chunkEnded) {
            const end = buf.indexOf("\r\n")
            // trailer lines are a few dozen bytes; a peer that never sends the
            // blank line must not be able to grow this buffer without bound
            if (end < 0) {
              if (buf.length > 65536) return fail(new Error("codar-proxy: bad chunk"))
              return
            }
            buf = buf.subarray(end + 2)
            if (end === 0) return done()
            continue
          }
          if (chunkLeft === 0 && chunkPad === 0) {
            const lineEnd = buf.indexOf("\r\n")
            if (lineEnd < 0) {
              // same cap as the response head: a size line that never ends is
              // not a size line
              if (buf.length > 65536) return fail(new Error("codar-proxy: bad chunk"))
              return
            }
            const line = buf.subarray(0, lineEnd).toString("latin1")
            buf = buf.subarray(lineEnd + 2)
            // RFC 9112 chunk-size: hex digits, then an optional extension.
            // parseInt alone takes "-1" and "1x", and a negative size made
            // this loop neither consume nor return: a synchronous hang.
            const sizeText = line.split(";", 1)[0].trim()
            if (!/^[0-9a-fA-F]+$/.test(sizeText)) return fail(new Error("codar-proxy: bad chunk size"))
            const size = parseInt(sizeText, 16)
            if (!Number.isSafeInteger(size)) return fail(new Error("codar-proxy: bad chunk size"))
            if (size === 0) {
              chunkEnded = true
              continue
            }
            // One chunk larger than the whole cap is an answer past the cap.
            if (size > cap) return fail(answerTooLarge())
            chunkLeft = size
            chunkPad = 2
          }
          if (chunkLeft > 0) {
            const take = Math.min(chunkLeft, buf.length)
            if (take) {
              emit(buf.subarray(0, take))
              chunkLeft -= take
              buf = buf.subarray(take)
            }
            if (chunkLeft > 0) return
          }
          // Between chunks the wire carries exactly CRLF (RFC 9112 §7.1), and
          // the two bytes are checked one at a time: the boundary can fall
          // between two reads, so chunkPad counts what is still owed. Skipping
          // them unread took any two bytes for the delimiter, and a peer that
          // wrote something else had its bytes read as the next size line.
          if (chunkPad > 0) {
            while (chunkPad > 0) {
              if (buf.length === 0) return
              if (buf[0] !== (chunkPad === 2 ? 0x0d : 0x0a)) return fail(new Error("codar-proxy: bad chunk delimiter"))
              buf = buf.subarray(1)
              chunkPad -= 1
            }
          }
        }
      }
      if (typeof framing.left === "number") {
        const take = Math.min(framing.left, buf.length)
        emit(buf.subarray(0, take))
        framing.left -= take
        buf = buf.subarray(take)
        if (framing.left === 0) done()
        return
      }
      // no stated length: whatever arrives is the body, until the socket closes
      emit(buf)
      buf = Buffer.alloc(0)
    }

    socket.on("connect", () => {
      if (body) socket.write(Buffer.concat([head, body]))
      else socket.write(head)
    })
    socket.on("data", (d) => {
      try {
        feed(d)
      } catch (e) {
        fail(e)
      }
    })
    socket.on("error", (e) => fail(e))
    socket.on("close", () => {
      if (response && framing?.close) done()
      else if (!settled) fail(new Error("codar-proxy: connection closed before the answer"))
    })
  })
}


// answerTooLargeError is the one shape a bound overrun has, on the buffered
// path and on the refusal body readAll drains: a message naming the bound and
// the same code (2026-12-21 review).
const answerTooLargeError = (cap) => {
  const e = new Error(cap >= 1024 * 1024 ? `厂商应答超过 ${cap / 1024 / 1024} MB，已放弃` : `厂商应答超过 ${cap} 字节，已放弃`)
  e.code = "answer_too_large"
  return e
}

// readAll drains a stream into one buffer. It is only used for a refusal's
// body (a short JSON document) and is capped to the smaller of the caller's
// own ceiling and the buffered answer's: a peer that answers an error with a
// huge stream must not grow it without bound, and a caller that asked for
// 1 KB must not be handed 8 MB through the side door (2026-12-21 review).
async function readAll(stream, cap = MAX_ANSWER_BYTES) {
  const reader = stream.getReader()
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value?.byteLength) continue
    total += value.byteLength
    if (total > cap) {
      try {
        await reader.cancel()
      } catch {}
      throw answerTooLargeError(cap)
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

function parseHead(text) {
  const lines = text.split("\r\n")
  const m = /^HTTP\/1\.[01] (\d{3})(?: (.*))?$/.exec(lines[0] || "")
  if (!m) return null
  const headers = new Map()
  for (const line of lines.slice(1)) {
    const i = line.indexOf(":")
    if (i <= 0) continue
    const name = line.slice(0, i).trim().toLowerCase()
    const value = line.slice(i + 1).trim()
    headers.set(name, headers.has(name) ? `${headers.get(name)}, ${value}` : value)
  }
  const status = Number(m[1])
  // The third argument fetch hands forEach is the Headers itself, so a caller
  // that reads the collection inside the callback (`all.get(name)`) works the
  // same here; `shim` is that object, filled in below.
  const shim = {
    get: (name) => headers.get(String(name).toLowerCase()) ?? null,
    has: (name) => headers.has(String(name).toLowerCase()),
    forEach: (cb, thisArg) => {
      for (const [name, value] of headers) cb.call(thisArg, value, name, shim)
    },
    entries: () => headers.entries(),
    [Symbol.iterator]: () => headers.entries(),
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: m[2] || "",
    headers: shim,
  }
}

function parseAddress(address) {
  // "[::1]:8080" is host and port around a bracketed host; a bare IPv6
  // address has no port and is not something the ready file writes.
  const close = address.lastIndexOf("]")
  if (address.startsWith("[") && close > 0) {
    return { host: address.slice(1, close), port: Number(address.slice(close + 2)) }
  }
  const i = address.lastIndexOf(":")
  return i < 0 ? { host: address, port: NaN } : { host: address.slice(0, i), port: Number(address.slice(i + 1)) }
}

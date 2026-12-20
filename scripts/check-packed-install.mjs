// Checks the install path on a machine the suite cannot use: tarballs packed
// from native/bin, installed by npm into a scratch project, then the installed
// plugin's own binaryPath opened and run. The packed-install test in
// test/native.test.mjs is skipped on Windows (npm is a .cmd shim there and the
// check's own local registry cannot be reached through it), so without this the
// Windows install — the tarball's file list, npm's shim handling, and the
// binaryPath the installed plugin resolves — was checked nowhere.
//
// It needs no registry for the two local tarballs it installs, which is the
// part the suite's registry-based check cannot do on Windows; npm may still ask
// a registry for the five optional platform packages, and the install succeeds
// without one. That also means it does NOT prove optionalDependencies pick this
// machine's package; the registry-based check in scripts/tarball.mjs does, on
// Linux (2026-11-27 review; wording aligned with README 2026-12-20 review).
//
// Usage: node scripts/check-packed-install.mjs   (exit 0 = installed and ran)
//        CODAR_NATIVE_OUT names where the builds are, as everywhere else.
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { request as httpRequest } from "node:http"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const require = createRequire(import.meta.url)

// An argument this script does not know is exit 2, the same answer the other
// gates give: a flag someone believes narrows the check and does not is a check
// that cannot fail (2026-12-13 review).
const unknown = process.argv.slice(2)
if (unknown.length) {
  console.error(`check-packed-install: unrecognized argument ${unknown.join(" ")} (this check takes none)`)
  process.exit(2)
}

const pkgRoot = join(require.resolve("../package.json"), "..")

// fail throws instead of calling process.exit: an exit inside the try skipped
// the finally that removes the scratch tree, so every failure left a packed
// npm install behind in the temp directory (2026-12-13 review).
const fail = (code, message) => {
  throw Object.assign(new Error(`check-packed-install: ${message}`), { exitCode: code, quiet: true })
}

// fail() throws so the finally below can remove the scratch tree; before that
// tree exists the throw has no such wrapper, and an uncaught one printed a
// stack and exited 1 where the gate promises a quiet exit 2 — a caller reading
// "one line, exit 2" read neither (2026-12-20 review).
process.on("uncaughtException", (e) => {
  if (e?.quiet) {
    console.error(e.message)
    process.exitCode = e.exitCode ?? 1
    return
  }
  console.error(e?.stack ?? e)
  process.exitCode = 1
})

const { buildDir } = await import("./build-native.mjs")
const bin = buildDir(pkgRoot)
if (!existsSync(bin)) fail(2, `no builds in ${bin}; this check needs them (run \`npm run native:all\` first)`)

const { packageName } = await import("../native/binary-name.mjs")
const { packedPackage, quoteArg, shellSafe } = await import("./tarball.mjs")
const platform = packageName(process.platform, process.arch)
const platformDir = join(pkgRoot, "native", "packages", platform)
// native/packages is generated, not checked in: a fresh clone (and CI) has
// none. Staged every time, not only when the directory is missing: a staging
// left by an earlier run is not this `bin`'s, and the review of 2026-11-27
// showed a stale 0.3.4 package reporting "installed and ran" beside a 0.3.5
// main package, with `CODAR_NATIVE_OUT` never consulted at all (2026-11-27
// review).
{
  const { stageFromTree } = await import("./native-packages.mjs")
  try {
    stageFromTree()
  } catch (e) {
    fail(2, `the platform packages could not be staged from ${bin}: ${e.message}`)
  }
  if (!existsSync(join(platformDir, "package.json"))) fail(2, `no package directory for ${platform} after staging`)
}

// starts runs the installed proxy once and asks it the questions that need no
// network: does it listen (the ready the parent would read), and does it refuse
// a bad token and a host it does not carry. Both refusals are answered before
// any forwarding, so this probe never reaches the vendor.
async function starts(file, dir) {
  mkdirSync(dir, { recursive: true })
  const unix = process.platform !== "win32"
  const ready = join(dir, "ready.json")
  const address = unix ? join(dir, "proxy.sock") : "127.0.0.1:0"
  const child = spawn(file, ["-listen", unix ? "unix" : "tcp", "-address", address, "-ready", ready], {
    stdio: ["pipe", "ignore", "ignore"],
    windowsHide: true,
  })
  try {
    const info = await waitReady(ready, 10_000)
    if (!info) return { ok: false, why: "no ready file within 10 s" }
    const target = unix
      ? { socketPath: String(info.address) }
      : { host: "127.0.0.1", port: Number(String(info.address).split(":").pop()) }
    const ask = (headers) =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          { ...target, method: "POST", path: "/v1/models", headers: { Host: "not-the-vendor.example", "Content-Length": "0", ...headers } },
          (res) => {
            let body = ""
            res.on("data", (d) => (body += d))
            res.on("end", () => resolve({ status: res.statusCode, body }))
          },
        )
        req.on("error", reject)
        req.end()
      })
    if (!unix) {
      const noToken = await ask({})
      if (noToken.status !== 403 || !/bad token/.test(noToken.body)) return { ok: false, why: `a request without the token answered ${noToken.status}: ${noToken.body.trim()}` }
      const wrong = await ask({ "X-Codar-Proxy-Token": "not-the-token" })
      if (wrong.status !== 403 || !/bad token/.test(wrong.body)) return { ok: false, why: `a wrong token answered ${wrong.status}: ${wrong.body.trim()}` }
    }
    const alien = await ask(info.token ? { "X-Codar-Proxy-Token": info.token } : {})
    if (alien.status !== 403 || !/host not allowed/.test(alien.body)) return { ok: false, why: `a foreign host answered ${alien.status}: ${alien.body.trim()}` }
    if (child.exitCode !== null) return { ok: false, why: `the proxy exited (${child.exitCode}) while answering` }
    return { ok: true }
  } finally {
    try {
      child.stdin?.destroy()
      child.kill()
    } catch {}
  }
}

const waitReady = async (path, ms) => {
  const until = Date.now() + ms
  for (;;) {
    try {
      const info = JSON.parse(readFileSync(path, "utf8"))
      if (info && typeof info.address === "string" && info.address) return info
    } catch {}
    if (Date.now() > until) return null
    await new Promise((r) => setTimeout(r, 25))
  }
}

const work = mkdtempSync(join(tmpdir(), "codar-packed-install-"))
try {
  const tarballs = [packedPackage(pkgRoot, work), packedPackage(platformDir, work)]
  const project = join(work, "project")
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "codar-install-check", private: true, version: "0.0.0" }, null, 2))

  // npm.cmd on Windows: one command string through the shell, as the tarball
  // gate's own run() does, or the spawn cannot find it at all.
  const npmArgs = ["install", "--no-audit", "--no-fund", "--ignore-scripts", ...tarballs]
  const shell = process.platform === "win32"
  if (shell) {
    // shellSafe throws its refusal (a path a cmd.exe line cannot carry, e.g.
    // one holding %): one rule for both Windows gates instead of this file's
    // weaker private copy (2026-12-13 review).
    try {
      shellSafe(npmArgs, true)
    } catch (e) {
      fail(2, e.message)
    }
  }
  const out = shell
    ? spawnSync(["npm", ...npmArgs.map((a) => quoteArg(a, true))].join(" "), { cwd: project, encoding: "utf8", shell: true })
    : spawnSync("npm", npmArgs, { cwd: project, encoding: "utf8" })
  if (out.status !== 0) fail(1, `npm could not install the packed pair (exit ${out.status}): ${out.stderr || out.stdout}`)

  const installedMain = join(project, "node_modules", "magpie-plugin-codar")
  const installedPlatform = join(project, "node_modules", platform)
  if (!existsSync(join(installedMain, "package.json"))) fail(1, "the main package was not installed")
  if (!existsSync(join(installedPlatform, "package.json"))) fail(1, `${platform} was not installed beside it`)

  // The plugin's own answer, from the installed copy: this is what the host
  // calls to find the proxy, and it must land inside the platform package
  // rather than in the checkout that packed it.
  const native = await import(pathToFileURL(join(installedMain, "lib", "native.mjs")).href)
  const file = native.binaryPath()
  // Both sides through realpath: the temp root is a symlink on macOS, and the
  // plugin answers the resolved path.
  const real = (p) => { try { return realpathSync(p) } catch { return p } }
  if (!file || !real(file).startsWith(real(installedPlatform))) fail(1, `binaryPath() answered ${file}, outside ${installedPlatform}`)
  const stat = existsSync(file) ? readFileSync(file).length : 0
  if (stat < 1_000_000) fail(1, `the installed proxy is ${stat} bytes`)

  // It runs: -version prints the source fingerprint the release scripts embed.
  // A build that cannot start at all (wrong machine, truncated, not executable)
  // fails here rather than at the person's first chat.
  const ran = spawnSync(file, ["-version"], { encoding: "utf8", timeout: 30_000 })
  const said = `${ran.stdout ?? ""}${ran.stderr ?? ""}`
  if (ran.status !== 0) fail(1, `the installed proxy did not run (exit ${ran.status}): ${said.trim()}`)
  // The value, not its shape: a marker appended to another build prints the
  // same shape and a different hash, and the release is this tree's or it is
  // not (2026-11-27 review).
  const { SOURCE_MARKER, sourceHash } = await import("./build-native.mjs")
  const want = `${SOURCE_MARKER}${sourceHash()}`
  if (said.trim() !== want) fail(1, `the installed proxy named ${said.trim() || "nothing"}, not this tree's ${want}`)
  // And it starts: the build answers a listener and refuses what it must. On
  // Windows this is the only place the real win32 binary is ever started — the
  // plugin's own tests run a JS fixture there, so the tcp branch, the ready
  // file and the token check were checked nowhere (2026-11-29 review). Both
  // refusals are answered before any forwarding, so this probe sends nothing
  // to the vendor.
  const started = await starts(file, join(work, "start"))
  if (!started.ok) fail(1, `the installed proxy did not start: ${started.why}`)
  console.log(`check-packed-install: ${platform} installed, ran and started (${said.trim()})`)
} catch (e) {
  // The one place an exit code is set now that fail() throws: the scratch tree
  // is gone by then, and an unexpected error still exits non-zero with its
  // stack rather than reading as a pass.
  if (e?.quiet) {
    console.error(e.message)
    process.exitCode = e.exitCode ?? 1
  } else {
    process.exitCode = 1
    throw e
  }
} finally {
  // Windows keeps a handle on a file its child just closed; retry, and never
  // let cleanup decide the result.
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } catch {}
}

// The sign-in page's script, run the way a person runs it: in a real browser,
// against this module's own listener, with every vendor call stubbed here.
//
// The page's script is a string, and reading it for the right words only says
// the words are there. The three defects this file pins were all of that kind —
// code that ran, ran in the wrong tab, and left the page a person had to close
// to recover (2026-11-27 review). So each test below opens the served page in
// headless Chrome over the DevTools protocol, drives it with synthesized clicks
// and keystrokes, and reads what the person would see: the status line, which
// panel is visible, the button's own `disabled`, and what the listener's wait()
// answers.
//
// Nothing here reaches a vendor. The page asks its listener only, and the
// listener's vendor calls are the test's own functions; the one external script
// the page would load (the vendor's captcha ct4.js) is never fetched — the
// tests that need a widget define window.initAlicom4 before the page asks for
// it, which is also the shape the vendor's script leaves behind. The browser is
// given a resolver that answers nothing but loopback, so a stray request cannot
// leave the machine. With no browser found the browser tests are skipped and
// the source-level checks still run.

import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { after, test } from "node:test"

import { startSignIn } from "../lib/signinpage.mjs"
import { SCENE_MAX, wechatQrOf } from "../lib/internal.mjs"

const GIF = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
const TOKEN = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ username: "user_1", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.sig`

// CHROME is the browser this file drives, or null when none is installed. The
// tests that need one are skipped rather than failed: the suite runs on a CI
// image that may not carry a browser, and a source-level check is still run
// below for exactly that case.
// A browser that is there is used: the point of these tests is the page as a
// person runs it, and leaving them off by default meant the default suite
// proved nothing about them (2026-11-28 review). A machine without one skips
// them and still runs the source-level checks below; `CODAR_UI_TESTS=0` turns
// them off on purpose.
//
// Bun's runner is left out: driving Chrome through its WebSocket and child
// processes timed out at five seconds on both CI Macs and CI Linux while the
// same file passed under node (2026-11-28), and the packed-suite run is left
// out too — what it proves is that the tarball installs and starts, not how a
// browser paints.
const CHROME =
  typeof Bun === "undefined" &&
  !process.env.CODAR_TARBALL_GATE &&
  process.env.CODAR_UI_TESTS !== "0" &&
  (process.env.MAGPIE_CHROME ||
  [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
  ].find((p) => existsSync(p)) ||
  null)

// A global WebSocket, or nothing to test with: it is a global from Node 21,
// and `engines` says >=20, so on Node 20 every browser test threw
// `WebSocket is not defined` from inside launch() — after Chrome had been
// spawned and before it could be killed. Six orphaned browsers then held the
// test process open until CI's 15-minute limit cancelled the job, which is why
// the Node 20 job never once finished (2026-12-01).
const HAS_WS = typeof WebSocket === "function"
const skip =
  !process.env.MAGPIE_CHROME && CHROME === null && typeof Bun === "undefined" && !process.env.CODAR_TARBALL_GATE && process.env.CODAR_UI_TESTS !== "0"
    ? "no Chrome or Chromium to drive; set MAGPIE_CHROME"
    : !CHROME
      ? process.env.CODAR_UI_TESTS === "0"
        ? "browser tests are off (CODAR_UI_TESTS=0); npm run test:ui drives them"
        : process.env.CODAR_TARBALL_GATE
          ? "the packed run drives no browser (CODAR_TARBALL_GATE)"
          : typeof Bun !== "undefined"
            ? "bun drives no browser here; the suite runs this file under node"
            : "no Chrome or Chromium to drive; set MAGPIE_CHROME"
      : !HAS_WS
        ? "this Node has no global WebSocket (Node 21+); the page is driven over DevTools"
        : false
if (skip && typeof Bun === "undefined") console.log(`[ui] browser tests skipped: ${skip}`)

// A run killed hard (SIGKILL cannot unwind a handler) leaves a browser whose
// profile stays open and whose group outlives it: two such browsers sat for a
// day and a half while every later run left them alone (2026-12-28 review).
// Each launch writes its test and browser pid into the profile; a run sweeps
// the profiles whose test pid is gone before it starts, and takes the group
// down first. Only a marked profile with a dead owner is touched, so a sibling
// run whose pid is alive keeps its browsers.
const OWNER = "magpie-owner.json"
const liveBrowsers = new Map()

// alive says the pid exists: EPERM means it exists under another uid, which is still alive
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e?.code === "EPERM"
  }
}

// isChrome guards a recycled pid: a browser started a day and a half ago is likely gone and its
// number reused, and SIGKILLing whatever took it is worse than leaving a profile behind
// (2026-12-28 re-review). macOS and Linux answer with ps, Windows with tasklist; no answer at all
// — a platform with neither, a command that failed — is treated as "not known to be a browser",
// so the kill is withheld and only the profile directory is swept. One rule, both roads: the
// first version of this returned true on Windows and SIGKILLed a process the test had just
// started (CI run 52298560962).
// identifyPid is the question the guard asks, held apart so a row can take the answer away: an
// empty name means "this platform cannot say", and that is not permission to kill. The first
// version answered "yes, a browser" whenever the command was missing, and answered so on
// Windows, where it had no way to ask at all (2026-12-28 re-review).
let identifyPid = (pid) => {
  const [exe, args] = process.platform === "win32"
    ? ["tasklist", ["/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"]]
    : ["/bin/ps", ["-p", String(pid), "-o", "comm="]]
  try {
    const r = spawnSync(exe, args, { encoding: "utf8", timeout: 5000 })
    return r.status === 0 ? String(r.stdout || "") : ""
  } catch {
    return ""
  }
}
const isChrome = (pid) => {
  const name = identifyPid(pid)
  // The regex refuses an empty name on its own, so this clause states the rule rather than
  // enforcing it: a pid the platform cannot name is not a browser. The row that swaps the seam for
  // one that answers nothing stays green either way (2026-12-29 re-review, which is why the
  // sentence here says "defence in depth" and not "the guard").
  return name !== "" && /chrome|chromium/i.test(name)
}

// the sweep reads the temp directory, so it takes one as an argument: the tests point it at a
// private root, because a second concurrent run of this file otherwise sweeps their fixtures
// before their own sweep is asked (seen 2026-12-28: the row went red only while another copy
// of the suite was live)
function sweepStaleProfiles(root = tmpdir()) {
  const swept = []
  let names = []
  try { names = readdirSync(root) } catch { return swept }
  for (const name of names) {
    if (!name.startsWith("magpie-page-")) continue
    const dir = join(root, name)
    let owner
    try {
      const st = lstatSync(dir)
      // a symlink is unlinked, never followed: rmSync on a link removes the target's tree
      if (st.isSymbolicLink()) {
        rmSync(dir, { force: true })
        continue
      }
      owner = JSON.parse(readFileSync(join(dir, OWNER), "utf8"))
    } catch { continue }
    const ownerPid = Number(owner?.pid)
    const browserPid = Number(owner?.browser)
    if (!Number.isInteger(ownerPid) || ownerPid <= 0) continue
    if (alive(ownerPid)) continue
    if (Number.isInteger(browserPid) && browserPid > 0 && isChrome(browserPid)) {
      try {
        process.kill(-browserPid, "SIGKILL")
      } catch {
        try { process.kill(browserPid, "SIGKILL") } catch {}
      }
    }
    try { rmSync(dir, { recursive: true, force: true }) } catch { continue }
    swept.push(dir)
  }
  return swept
}

// a private temp root for the sweep tests: the sweep reads the whole directory, so a second
// concurrent run of this file would otherwise answer for its fixtures (seen 2026-12-28: the
// row went red only while another copy of the suite was live)
const sweepRoot = () => mkdtempSync(join(tmpdir(), "codar-sweep-"))

const sweepLive = () => {
  for (const { kill, profile } of liveBrowsers.values()) {
    try { kill() } catch {}
    try { rmSync(profile, { recursive: true, force: true }) } catch {}
  }
  liveBrowsers.clear()
}

sweepStaleProfiles()
process.on("exit", sweepLive)
const signalExit = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }
for (const sig of Object.keys(signalExit)) {
  process.once(sig, () => {
    sweepLive()
    process.exit(signalExit[sig])
  })
}

// withoutTestContext drops the runner's own marker so a nested `node --test` actually
// loads the file instead of standing in for the parent (2026-12-28 re-review)
const withoutTestContext = (env) => {
  const { NODE_TEST_CONTEXT: _ctx, ...rest } = env
  return rest
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// untilNode waits on the test's own bookkeeping, the way ui.until waits on the
// page's. A route answer that is in flight cannot be waited on with a fixed
// sleep: the margin between the stub's delay and the sleep is a race the suite
// wins only while the machine is idle (2026-12-23 review)
const untilNode = async (what, label, ms = 15_000) => {
  const since = Date.now()
  while (!what()) {
    if (Date.now() - since > ms) throw new Error(`timed out waiting for ${label}`)
    await sleep(50)
  }
}

test("a run that drives no browser still sweeps the stale profiles", { timeout: 120_000 }, async (t) => {
  // The sweep is what stops a hard-killed run's profile from sitting there for a day and a
  // half, and it runs at module load, before any browser is asked for: a CODAR_UI_TESTS=0 run
  // has no Chrome and must still clear the dead-owned ones (2026-12-28 re-review: the call sat
  // behind `if (CHROME)`, and no row could see the difference)
  // a silent `return` reads as coverage, which is the thing this file prints a reason to avoid
  if (typeof Bun !== "undefined") return t.skip("the nested `node --test` road is Node's own")
  const root = sweepRoot()
  const dir = mkdtempSync(join(root, "magpie-page-"))
  try {
    writeFileSync(join(dir, OWNER), JSON.stringify({ pid: 999_999, browser: 0 }))
    const child = spawnSync(
      process.execPath,
      ["--test", "--test-name-pattern", "nothing matches this name", fileURLToPath(import.meta.url)],
      // the child finds its temp directory through os.tmpdir(), which is what the load-time
      // sweep scans; that name is TMPDIR on macOS and Linux and TEMP on Windows (2026-12-28
      // re-review: setting only TMPDIR made the nested run sweep the real temp dir there)
      {
        env: { ...withoutTestContext(process.env), CODAR_UI_TESTS: "0", TMPDIR: root, TMP: root, TEMP: root },
        stdio: "ignore",
        timeout: 60_000,
      },
    )
    assert.equal(child.status, 0, `the no-browser run exited ${child.status}`)
    assert.equal(existsSync(dir), false, "its module load swept a profile whose owner is gone")
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

test("a remembered pid that is not a browser is left running", { timeout: 60_000 }, async (t) => {
  // the owner of a marked profile is long gone and the browser number it recorded has been
  // recycled to something else: signalling that pid would kill an unrelated process, so the
  // sweep checks it is a Chrome first (2026-12-28 re-review)
  // the guard asks the platform who owns a pid; where it cannot ask, it keeps the old
  // behaviour and there is nothing here to assert
  if (process.platform === "win32") {
    const probe = spawnSync("tasklist", ["/FI", "PID eq 0", "/NH", "/FO", "CSV"], { encoding: "utf8", timeout: 10_000 })
    if (probe.status !== 0) return t.skip("no tasklist, so no identity check to verify")
  }
  const root = sweepRoot()
  const dir = mkdtempSync(join(root, "magpie-page-"))
  let decoy = null
  try {
    decoy = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 30000)"], { stdio: "ignore", detached: true })
    writeFileSync(join(dir, OWNER), JSON.stringify({ pid: 999_999, browser: decoy.pid }))
    const swept = sweepStaleProfiles(root)
    assert.ok(swept.includes(dir), "the stale profile is still swept")
    assert.equal(existsSync(dir), false, "and its directory removed")
    // an unreaped child answers `kill(pid, 0)` as a zombie, so what the test asks is
    // whether the child reported its own death
    let died = null
    decoy.once("exit", (code, sig) => {
      died = sig ?? code
    })
    await sleep(500)
    assert.equal(died, null, "a pid that ps says is not a Chrome is never signalled")
  } finally {
    if (decoy) {
      try {
        process.kill(-decoy.pid, "SIGKILL")
      } catch {
        try { decoy.kill("SIGKILL") } catch {}
      }
    }
    rmSync(dir, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

test("a pid the platform cannot name is left running too", { timeout: 60_000 }, async (t) => {
  // "no answer" and "answer: not a browser" have to agree, and only a taken-away question shows
  // that a missing ps or tasklist is not read as consent (2026-12-28 re-review)
  const root = sweepRoot()
  const dir = mkdtempSync(join(root, "magpie-page-"))
  const asked = identifyPid
  let decoy = null
  try {
    decoy = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 30000)"], { stdio: "ignore", detached: true })
    identifyPid = () => ""
    writeFileSync(join(dir, OWNER), JSON.stringify({ pid: 999_999, browser: decoy.pid }))
    const swept = sweepStaleProfiles(root)
    assert.ok(swept.includes(dir), "the profile is still swept")
    let died = null
    decoy.once("exit", (code, sig) => {
      died = sig ?? code
    })
    await sleep(500)
    assert.equal(died, null, "a pid nobody could identify is not signalled either")
  } finally {
    identifyPid = asked
    if (decoy) {
      try {
        process.kill(-decoy.pid, "SIGKILL")
      } catch {
        try { decoy.kill("SIGKILL") } catch {}
      }
    }
    rmSync(dir, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

test("the sweep unlinks a symlinked profile without touching its target", { timeout: 60_000 }, () => {
  const root = sweepRoot()
  const victim = mkdtempSync(join(root, "magpie-victim-"))
  const link = join(root, "magpie-page-" + Math.random().toString(36).slice(2, 8))
  try {
    writeFileSync(join(victim, "keep.txt"), "keep")
    symlinkSync(victim, link, "dir")
    sweepStaleProfiles(root)
    assert.equal(existsSync(link), false, "the link itself is gone")
    assert.equal(existsSync(join(victim, "keep.txt")), true, "the target it pointed at is untouched")
  } finally {
    rmSync(link, { recursive: true, force: true })
    rmSync(victim, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

test("a browser profile left by a dead run is swept, a live one is kept", { timeout: 60_000 }, () => {
  const root = sweepRoot()
  const live = mkdtempSync(join(root, "magpie-page-"))
  const dead = mkdtempSync(join(root, "magpie-page-"))
  try {
    writeFileSync(join(live, OWNER), JSON.stringify({ pid: process.pid, browser: 0 }))
    const gone = spawnSync(process.execPath, ["-e", "0"], { stdio: "ignore", timeout: 20_000 })
    assert.ok(gone.pid > 0, "the dead run has a pid to record")
    writeFileSync(join(dead, OWNER), JSON.stringify({ pid: gone.pid, browser: 0 }))
    const swept = sweepStaleProfiles(root)
    assert.ok(swept.includes(dead), "the profile whose owner is gone is swept")
    assert.ok(!swept.includes(live), "the profile of this live run is kept")
    assert.equal(existsSync(dead), false, "and its directory is removed")
    assert.equal(existsSync(live), true, "while the live profile stays")
  } finally {
    rmSync(live, { recursive: true, force: true })
    rmSync(dead, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

// launch starts headless Chrome with a throwaway profile and answers a session
// on a blank target. The resolver rule is the offline guarantee: every name but
// loopback is unanswered, so the vendor's ct4.js and QR image cannot load even
// if a test got the script wrong.
async function startChrome() {
  const profile = mkdtempSync(join(tmpdir(), "magpie-page-"))
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--metrics-recording-only",
      `--user-data-dir=${profile}`,
      `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
      "about:blank",
    ],
    // Its own process group: Chrome answers SIGTERM by asking its helpers to
    // leave, and a browser that does not answer is killed — but a SIGKILL
    // reaches the parent alone, so the helpers survive re-parented to 1 with
    // the stderr pipe they inherited still open, and node waits on that pipe
    // forever. A group is the only handle that reaches them (2026-12-03).
    { stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32" },
  )
  try { writeFileSync(join(profile, OWNER), JSON.stringify({ pid: process.pid, browser: chrome.pid })) } catch {}
  let stderr = ""
  // Anything that throws between the spawn above and the object returned below
  // used to leave Chrome running with no handle to kill it: `close` was the
  // only killer, and it lives inside the object that was never built. Six of
  // those held the process open until CI cancelled the job (2026-12-01).
  // kill takes the whole group when there is one, so no helper outlives the
  // caller, and drops the stderr pipe either way: a pipe a surviving child
  // inherited is a handle node's event loop keeps, which is what held the
  // suite open after this file's tests had all passed (2026-06-03 measured
  // as a hung run; the helpers were re-parented to 1).
  const kill = (signal = "SIGKILL") => {
    try {
      if (process.platform !== "win32" && chrome.pid) process.kill(-chrome.pid, signal)
      else chrome.kill(signal)
    } catch {
      try { chrome.kill(signal) } catch {}
    }
    try { chrome.stderr?.destroy?.() } catch {}
  }
  const forget = () => {
    try { chrome.unref?.() } catch {}
    try { chrome.stderr?.unref?.() } catch {}
  }
  const abandon = () => {
    kill()
    forget()
    liveBrowsers.delete(chrome.pid)
    try { rmSync(profile, { recursive: true, force: true }) } catch {}
  }
  liveBrowsers.set(chrome.pid, { kill, profile })
  let wsUrl
  try {
    wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`chrome did not start: ${stderr.slice(-500)}`)), Number(process.env.DBG_TIMEOUT || 20000))
    const onExit = (code) => {
      clearTimeout(timer)
      reject(new Error(`chrome exited ${code}: ${stderr.slice(-500)}`))
    }
    chrome.once("exit", onExit)
    chrome.once("error", reject)
    chrome.stderr.on("data", (d) => {
      stderr += String(d)
      if (process.env.DBG_TIMEOUT) process.stderr.write("[chrome] " + String(d))
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(stderr)
      if (!m) return
      clearTimeout(timer)
      chrome.removeListener("exit", onExit)
      resolve(m[1])
    })
    })
  } catch (e) {
    abandon()
    throw e
  }
  // One long-lived DevTools socket carries the browser target and every page
  // session the tests open, flattened into one stream. Answers are matched by
  // id; everything else is an event, handed to the pages that asked for them.
  const ws = new WebSocket(wsUrl)
  ws.binaryType = "arraybuffer"
  const listeners = new Set()
  let next = 0
  const pending = new Map()
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data))
    if (msg.id !== undefined) {
      const waiting = pending.get(msg.id)
      if (!waiting) return
      pending.delete(msg.id)
      if (msg.error) waiting.reject(new Error(`${msg.error.message} (${waiting.method})`))
      else waiting.resolve(msg.result)
      return
    }
    for (const fn of listeners) fn(msg)
  })
  try {
    await new Promise((resolve, reject) => {
      ws.onopen = resolve
      ws.onerror = reject
    })
  } catch (e) {
    try { ws.close() } catch {}
    abandon()
    throw e
  }
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++next
      pending.set(id, { resolve, reject, method })
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  const close = () => {
    try { ws.close() } catch {}
    kill("SIGTERM")
    forget()
    liveBrowsers.delete(chrome.pid)
    // Chrome keeps writing its profile for a moment after SIGTERM (a lock
    // file, a last flush), and a directory it fills again after this call is
    // removed is an ENOTEMPTY after the test has ended — which node --test
    // reports as a failure of a test that already passed (2026-11-28 review).
    // Waiting for the child's exit, then retrying the removal, leaves no
    // activity behind.
    const remove = (tries = 0) => {
      try {
        rmSync(profile, { recursive: true, force: true })
      } catch (e) {
        if (tries >= 40 || (e?.code !== "ENOTEMPTY" && e?.code !== "EBUSY" && e?.code !== "EPERM")) return
        setTimeout(() => remove(tries + 1), 50).unref()
      }
    }
    if (chrome.exitCode !== null || chrome.signalCode !== null) {
      remove()
      return
    }
    chrome.once("exit", () => {
      // the parent is gone; anything it left behind still holds the pipe and
      // the profile, so the group is taken down here too
      kill()
      forget()
      remove()
    })
    // a browser that does not exit must not hold the profile forever
    setTimeout(() => {
      kill()
      remove()
    }, 2000).unref()
  }
  // onMessage subscribes to the socket's events and answers the way off() does.
  const onMessage = (fn) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  return { send, close, onMessage, profile, pid: chrome.pid }
}

// One Chrome serves the whole file: each cold start costs a throwaway profile
// and, on macOS, an APFS code_sign_clone of the app bundle, so ten launches per
// run was ten of each (measured 2026-12-28 by the system-disk check: 87 clones
// in a morning of suite runs). Tests still get a browser handle of their own
// whose close() releases the targets they opened; the shared Chrome goes when
// the file's tests are done. `CODAR_UI_REUSE=0` goes back to one Chrome per
// test, which is what a test that needs a clean profile asks for.
const REUSE = process.env.CODAR_UI_REUSE !== "0"
let shared = null
const sharedUsers = new Set()

async function launch() {
  if (!REUSE) return startChrome()
  shared ??= startChrome().catch((e) => {
    shared = null
    throw e
  })
  const base = await shared
  const targets = new Set()
  const offs = new Set()
  const handle = {
    onMessage: (fn) => {
      const off = base.onMessage(fn)
      offs.add(off)
      return () => {
        offs.delete(off)
        off()
      }
    },
    send: async (method, params = {}, sessionId) => {
      const r = await base.send(method, params, sessionId)
      if (method === "Target.createTarget" && r?.targetId) targets.add(r.targetId)
      if (method === "Target.closeTarget" && params?.targetId) targets.delete(params.targetId)
      return r
    },
    close: () => {
      for (const off of offs) {
        try { off() } catch {}
      }
      offs.clear()
      for (const targetId of targets) {
        try { base.send("Target.closeTarget", { targetId }).catch(() => {}) } catch {}
      }
      targets.clear()
      sharedUsers.delete(handle)
    },
  }
  sharedUsers.add(handle)
  return handle
}

// shutDown closes every handle's targets and the shared browser itself
async function shutDownChrome() {
  for (const handle of [...sharedUsers]) handle.close()
  const current = shared
  shared = null
  if (!current) return
  try {
    const base = await current
    base.close()
  } catch {}
}

after(async () => { await shutDownChrome() })

// openPage gives one page of its own: a target, a session, and the handful of
// protocol calls a test needs spelled out (evaluate, click, type, key, errors).
async function openPage(browser) {
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" })
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true })
  const errors = []
  const send = (method, params) => browser.send(method, params, sessionId)
  const wait = (name) => send("Runtime.evaluate", { expression: name, awaitPromise: true, returnByValue: true })
  // Runtime.exceptionThrown is a session-scoped event with no request of its
  // own: it is listened for on the browser socket and filtered by session.
  const off = browser.onMessage((msg) => {
    if (msg.sessionId !== sessionId || msg.method !== "Runtime.exceptionThrown") return
    const d = msg.params.exceptionDetails
    errors.push(d?.exception?.description ?? d?.text ?? "exception")
  })
  await send("Runtime.enable")
  await send("Page.enable")
  // A headless target is not the focused window, and focus() in a background
  // page is a no-op the keyboard tests would read as "the tab did not move".
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {})
  const page = {
    errors,
    // define installs a stub before the page's own script runs: the vendor's
    // captcha widget is the one piece of the page that is not ours, and the
    // stub stands in for the shape it leaves behind.
    define: (source) => send("Page.addScriptToEvaluateOnNewDocument", { source }),
    // goto loads the served page and resolves once its script has run (the QR
    // page's first /qr request is the readiness signal the caller waits for).
    goto: async (url) => {
      await send("Page.navigate", { url })
      for (let i = 0; i < 200; i++) {
        const r = await wait("document.readyState")
        if (r.result?.value === "complete") return
        await sleep(20)
      }
      throw new Error("the page never finished loading")
    },
    // eval runs fn's source in the page and answers its value. Callers write
    // plain source, not a function, so nothing is serialized implicitly.
    eval: async (source) => {
      const r = await send("Runtime.evaluate", { expression: source, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(`page threw: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
      return r.result?.value
    },
    // until polls the page until fn answers something truthy, then answers it.
    until: async (source, why, ms = 20000) => {
      const deadline = Date.now() + ms
      for (;;) {
        const got = await page.eval(source)
        if (got) return got
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${why}`)
        await sleep(20)
      }
    },
    // click is a real mouse press on the element's own box: the page's
    // listeners run because the browser dispatched them, not because a test
    // called them.
    click: async (selector) => {
      const box = await page.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
      if (!box) throw new Error(`no ${selector} on the page`)
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 })
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 })
    },
    // focus moves the page's focus without asking anything to happen: the key
    // that follows is the person's, not the page's.
    focus: (selector) => page.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.focus(); return document.activeElement === e })()`),
    type: async (selector, text) => {
      if (!(await page.focus(selector))) throw new Error(`no focusable ${selector}`)
      await send("Input.insertText", { text })
    },
    close: () => off(),
    key: async (name) => {
      const codes = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }
      const code = codes[name]
      if (!code) throw new Error(`no key ${name}`)
      for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code })
    },
  }
  return { page, sessionId, targetId }
}

// WIDGET stands in for the vendor's captcha script. The page loads ct4.js from
// the vendor's host, which the offline browser never resolves; defining
// initAlicom4 first is the page's own "the script is already here" path, and
// the box the stub answers with is the vendor widget's own vocabulary —
// showBox(), a person solving it (ok), closing it (cancel) and the widget's
// own error callback (error).
const WIDGET = `(() => {
  const say = (m, cls) => { const s = document.getElementById("status"); if (!s) return; s.textContent = m; s.className = cls || "" }
  window.box = {
    shown: false, ok: null, bad: null,
    appendTo() {},
    showBox() { this.shown = true },
    onSuccess(fn) { this.ok = fn },
    onError(fn) { this.bad = this.bad ? (e) => { try { this.bad(e) } catch {}; try { fn(e) } catch {} } : fn },
    getValidate() { return { lot_number: "lot", captcha_output: "out", pass_token: "pass", gen_time: "1" } },
    reset() { this.ok = null; this.bad = null },
    onClose(fn) { this.closeFn = fn },
    cancel() { this.reset(); this.closeFn?.() },
    cancelQuietly() { this.reset() },
    error() { const f = this.bad; this.reset(); if (f) f(new Error("widget error")); say("人机验证出错，请重试", "err") },
    asHost() { say("请使用微信扫码") },
  }
  window.initAlicom4 = (cfg, cb) => { window.__widgetCfg = cfg; window.__inits = (window.__inits || 0) + 1; cb(window.box) }
})()`

// status is the page's status line as the person reads it; ended says the page
// reached its last screen; panel says which tab's section is on screen.
const status = `document.getElementById("status").textContent`
const ended = `document.querySelector("main").classList.contains("ended")`
const panel = `(() => { const s = document.getElementById("panel-scan"), m = document.getElementById("panel-sms"); return s.hidden ? (m.hidden ? "none" : "sms") : "scan" })()`
const sendDisabled = `document.getElementById("send").disabled`
const refreshDisabled = `document.getElementById("refresh").disabled`
const focusName = `(() => { const a = document.activeElement; return a ? (a.id || a.className || a.tagName) : "" })()`

// ready is what every browser test starts with: the page served by this
// module, the widget stub installed before its script, and the page loaded.
async function ready(browser, options) {
  const page = await startSignIn({ pollMs: 60, ...options })
  const opened = await openPage(browser)
  await opened.page.define(WIDGET)
  await opened.page.goto(page.url)
  await opened.page.until(`document.readyState === "complete" && document.getElementById("qr")`, "the page body")
  return { page, ui: opened.page }
}

// answerOf waits for the listener's wait() to answer, or for the timeout to run
// out (the test's own bound on "the host is still sitting there").
const answerOf = (page, ms = 1500) => Promise.race([page.wait(), sleep(ms).then(() => "pending")])

test("a QR poll answering behind the SMS tab changes nothing on screen, and nothing the host is told", { skip, timeout: 60_000 }, async () => {
  // The defect: the page had one status line and one last screen for its two
  // ways in. A person on the SMS tab sent a code, the QR poll still running
  // wrote 「请使用微信扫码」 over 「验证码已发送」, and the next poll answering
  // the vendor's FAILED hid the form with the code in it and ended the sign-in
  // for the host — a sign-in the person never chose to end.
  const browser = await launch()
  let page
  try {
    let statusCalls = 0
    let firstAnswered = false
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: "scene-1", qrUrl: `data:image/gif;base64,${GIF}` }),
      status: async (scene) => {
        statusCalls += 1
        // this answer is in flight while the person switches tabs and sends a
        // code: it lands with the SMS tab on screen. The next one is FAILED.
        if (statusCalls === 1) {
          await new Promise((r) => setTimeout(r, 1200))
          firstAnswered = true
          return { state: "scanned", message: "已扫码，请在手机上确认" }
        }
        return { state: "error", message: "扫码登录失败" }
      },
      sendCode: async () => {},
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    })
    page = opened.page
    const ui = opened.ui
    await ui.until(`typeof window.box === "object"`, "the widget")

    await ui.click("#tab-sms")
    assert.equal(await ui.eval(panel), "sms", "the SMS form is the one on screen")
    await ui.until(`window.__inits >= 1`, "the SMS side's own script", 10000)

    await ui.type("#phone", "13800138000")
    await ui.click("#send")
    await ui.eval("window.box.ok()")
    await ui.until(`${JSON.stringify("验证码已发送，请查看短信")} === ${status}`, "the sent line")
    await ui.type("#code", "123456")

    // the poll that was answered while the person was on the SMS tab lands: the
    // page asks again only after it has read an answer, so the second call is
    // the proof the first one reached it
    await untilNode(() => firstAnswered && statusCalls >= 2, "the answered poll reaching the page")
    const line = await ui.eval(status)
    assert.equal(line, "验证码已发送，请查看短信", `a QR poll wrote over the SMS tab's status line: ${line}`)
    assert.equal(await ui.eval(panel), "sms", "and the form with the code in it is still on screen")

    // the FAILED poll is the whole bug: it used to hide the form with the
    // code in it and tell the host the sign-in failed
    await ui.until(`document.getElementById("qr").classList.contains("veil")`, "the failed scan held for the QR tab", 6000)
    assert.equal(await ui.eval(status), "验证码已发送，请查看短信", "a failed scan behind the SMS tab wrote over the form's line")
    assert.equal(await ui.eval(panel), "sms", "the form with the code in it is still on screen")
    assert.equal(await ui.eval(ended), false, "the page did not reach its last screen")
    const stillThere = await answerOf(page, 600)
    assert.equal(stillThere, "pending", `the host was told the sign-in ended: ${JSON.stringify(stillThere)}`)

    // and the SMS sign-in finishes: the terminal state is the side the person chose
    await ui.click("#go")
    const got = await answerOf(page, 4000)
    assert.equal(got?.token, TOKEN, `the SMS sign-in is the one that ended: ${JSON.stringify(got)}`)
    await ui.until(`!document.getElementById("done").hidden`, "the success screen")
    assert.deepEqual(ui.errors, [], "the page's script threw")
  } finally {
    page?.close()
    browser.close()
  }
})

test("a QR failure waits for the QR tab, and shows there when the person goes back", { skip, timeout: 60_000 }, async () => {
  // The QR tab is the window on the QR side: while it is not open its answers
  // are held — but the vendor's FAILED is that side's own ending, so it is
  // shown when the person returns to the tab, instead of being dropped.
  //
  // The switch happens between two polls rather than while one is hanging: the
  // held request used to race the page's own tab bookkeeping, and the same
  // test failed 2 runs in 6 under load (2026-11-29 review). The first poll
  // answers "waiting" and the person moves to the SMS form; the next poll is
  // made on that side and the vendor's answer is an error.
  const browser = await launch()
  let page
  try {
    // the failure is the vendor's answer to a poll made while the person is on
    // the SMS tab, which is the case this test is about: it is held, not
    // dropped, and shown when the QR tab comes back. The switch is decided by
    // the test (failNow), so the answer cannot land on the side it is meant to
    // test away from.
    let failNow = false
    // what the page has actually seen: an answer that returned, and no request
    // still open on the side the person left
    let settled = 0
    let inFlight = 0
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: "scene-1", qrUrl: `data:image/gif;base64,${GIF}` }),
      status: async () => {
        inFlight += 1
        try {
          const answer = failNow ? { state: "error", message: "扫码登录失败" } : { state: "waiting" }
          settled += 1
          return answer
        } finally {
          inFlight -= 1
        }
      },
      sendCode: async () => {},
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    })
    page = opened.page
    const ui = opened.ui
    await ui.until(`typeof window.box === "object"`, "the widget")
    await ui.click("#tab-sms")
    assert.equal(await ui.eval(panel), "sms")
    // a request sent before the click (and carrying the QR side) must be
    // answered, and nothing may still be open, before the next one is allowed to
    // fail: otherwise the vendor's failure can land on the side the person
    // already left and the listener settles the host — which is what this test
    // is about. The old wait was one poll period on a clock; this waits on the
    // page's own requests (2026-12-23 review)
    const before = settled
    await untilNode(() => settled >= before + 1 && inFlight === 0, "the pre-click poll settling on its own side")
    failNow = true
    await ui.until(`document.getElementById("qr").classList.contains("veil")`, "the failure held for the QR tab")
    assert.equal(await ui.eval(panel), "sms", "the SMS tab is not disturbed by it")
    assert.equal(await ui.eval(ended), false, "and the page has not ended")
    assert.equal(await answerOf(page, 500), "pending", "the host still waits: the person is on the SMS tab")

    await ui.click("#tab-scan")
    assert.equal(await ui.eval(panel), "scan", "the QR tab is open")
    // the failed code is shown as what it is — a code that is done, with a
    // fresh one a click away — not as the end of the person's sign-in
    assert.equal(await ui.eval(ended), false, "showing the failure does not end the sign-in")
    assert.equal(await ui.eval(refreshDisabled), false, "the refresh button is there to recover with")
    await ui.until(`(${status}).includes("扫码登录失败")`, "the held failure's sentence")
    assert.match(await ui.eval(status), /扫码登录失败/)
    assert.equal(await answerOf(page, 500), "pending", "the host is left to the person's own side")
  } finally {
    page?.close()
    browser.close()
  }
})
test("a QR done that hands over no token is the QR side's news, not the end of an SMS sign-in", { skip, timeout: 60_000 }, async () => {
  // A "done" the vendor answers without a token cannot be handed to the host,
  // so the page reports it as a failure. Reported it used to also *end* the
  // sign-in from any side: a QR poll answering this while the person types an
  // SMS code woke the host with a failure over the sign-in they were completing
  // — the same rule the refusal branch has kept since 2026-11-27, which this
  // branch did not carry (2026-12-23 review).
  let tokenless = false
  let settled = 0
  let inFlight = 0
  const browser = await launch()
  let page
  try {
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: "scene-1", qrUrl: `data:image/gif;base64,${GIF}` }),
      status: async () => {
        inFlight += 1
        try {
          const answer = tokenless ? { state: "done" } : { state: "waiting" }
          settled += 1
          return answer
        } finally {
          inFlight -= 1
        }
      },
      sendCode: async () => {},
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    })
    page = opened.page
    const ui = opened.ui
    await ui.until(`typeof window.box === "object"`, "the widget")
    await ui.click("#tab-sms")
    assert.equal(await ui.eval(panel), "sms")
    const before = settled
    await untilNode(() => settled >= before + 1 && inFlight === 0, "the pre-click poll settling on its own side")
    tokenless = true
    await untilNode(() => settled >= before + 2 && inFlight === 0, "the tokenless done arriving on the SMS side")
    assert.equal(await ui.eval(ended), false, "the page keeps the sign-in open: the person is on the SMS tab")
    assert.equal(await answerOf(page, 500), "pending", "the host is not woken with a failure over an in-flight SMS sign-in")
    assert.equal(await ui.eval(panel), "sms", "and the form they are filling in is still there")

    // On the QR side the same answer is that side's own ending: the person
    // recovers with a fresh code, and the next chain's answer closes it.
    await ui.click("#tab-scan")
    assert.equal(await ui.eval(panel), "scan", "the QR tab is open")
    await ui.until(`(${status}).includes("登录没有返回令牌")`, "the held sentence on its own tab")
    await ui.click("#refresh")
    const got = await answerOf(page, 8000)
    assert.equal(got?.error, "登录没有返回令牌，请重新发起登录", `the QR side ends its own sign-in: ${JSON.stringify(got)}`)
    assert.deepEqual(ui.errors, [], "the page's script threw")
  } finally {
    page?.close()
    browser.close()
  }
})

test("the QR tab's own failure is still the end when the QR tab is the one open", { skip, timeout: 60_000 }, async () => {
  const browser = await launch()
  let page
  try {
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: "scene-1", qrUrl: `data:image/gif;base64,${GIF}` }),
      status: async () => ({ state: "error", message: "扫码登录失败" }),
      sendCode: async () => {},
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    })
    page = opened.page
    await opened.ui.until(`document.querySelector("main").classList.contains("ended")`, "the failure screen")
    assert.equal(await opened.ui.eval(panel), "none", "the form is gone: the sign-in is over")
    const got = await answerOf(page, 2000)
    assert.equal(got?.error, "扫码登录失败", `wait() answers the failure: ${JSON.stringify(got)}`)
  } finally {
    page?.close()
    browser.close()
  }
})

test("closing the captcha box leaves the send button usable and the cooldown unspent", { skip, timeout: 60_000 }, async () => {
  // The defect: `sending` and `disabled` were set before the widget's box was
  // shown, and only a sent code's timer or a refused send put them back. A
  // person who closed the box had a dead button for good — though nothing had
  // been sent, so the page's own cooldown had nothing to spend.
  const browser = await launch()
  let page
  try {
    const sent = []
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: "scene-1", qrUrl: `data:image/gif;base64,${GIF}` }),
      status: async () => ({ state: "waiting" }),
      sendCode: async (phone) => { sent.push(phone) },
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    })
    page = opened.page
    const ui = opened.ui
    await ui.until(`typeof window.box === "object"`, "the widget")
    await ui.click("#tab-sms")
    await ui.until(`window.__inits >= 1`, "the SMS side's own script", 10000)

    // A widget that reports a close through the callback the page registered:
    // the page lets go of the attempt and says it can be retried.
    await ui.type("#phone", "13800138000")
    await ui.click("#send")
    assert.equal(await ui.eval("window.box.shown"), true, "the box was shown")
    await ui.eval("window.box.cancel()")
    await ui.until(`!${sendDisabled}`, "the button back after a close")
    assert.match(await ui.eval(status), /取消|重试|重新/, "the page says the check can be retried")
    assert.deepEqual(sent, [], "a closed box sent nothing")

    // A widget that says the box was closed by an error: the same recovery,
    // with the widget's own word for it.
    await ui.click("#send")
    await ui.eval("window.box.error()")
    await ui.until(`!${sendDisabled}`, "the button back after the widget's error")

    // And the retry works: the same click sends, and the cooldown the earlier
    // closes did not touch lets it through.
    await ui.click("#send")
    await ui.eval("window.box.ok()")
    await ui.until(`${JSON.stringify("验证码已发送，请查看短信")} === ${status}`, "the sent line")
    assert.deepEqual(sent, ["13800138000"], "the code was asked for once, by the person who asked")
    assert.deepEqual(ui.errors, [], "the page's script threw")
  } finally {
    page?.close()
    browser.close()
  }
})

test("a QR image that fails to load says how to recover, and a code that loads clears it", { skip, timeout: 60_000 }, async () => {
  // The defect: the box drew 「请使用微信扫码」 whatever the image did. Blocked
  // (naturalWidth 0, no error handler), the person was told to scan nothing.
  const browser = await launch()
  let page
  try {
    let codes = 0
    const opened = await ready(browser, {
      qrcode: async () => {
        codes += 1
        // the first code is on a host the offline browser cannot resolve: its
        // image fails the way a blocked one does
        return codes === 1 ? { scene: "scene-1", qrUrl: "https://codar-web.speedai.com/q1.png" } : { scene: "scene-2", qrUrl: `data:image/gif;base64,${GIF}` }
      },
      status: async () => ({ state: "waiting" }),
      sendCode: async () => {},
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    })
    page = opened.page
    const ui = opened.ui

    await ui.until(`${status}.includes("加载失败")`, "the image's failure to reach the status line")
    assert.match(await ui.eval(status), /二维码加载失败/, "the page says the code did not load")
    assert.match(await ui.eval(status), /刷新|重试/, "and what to do about it")
    assert.equal(await ui.eval(refreshDisabled), false, "the refresh button is there to press")

    await ui.click("#refresh")
    await ui.until(`(() => { const i = document.getElementById("qr").querySelector("img"); return i && i.complete && i.naturalWidth > 0 })()`, "the second code's image")
    await ui.until(`!${status}.includes("加载失败")`, "the failure line to go")
    assert.equal(await ui.eval(status), "请使用微信扫码", `a failure line outlived the code that loads: ${await ui.eval(status)}`)
    assert.equal(await ui.eval(refreshDisabled), false, "the refresh button stays usable")
    assert.equal(await ui.eval(ended), false, "a blocked image is not the end of the sign-in")
    assert.deepEqual(ui.errors, [], "the page's script threw")
  } finally {
    page?.close()
    browser.close()
  }
})

test("the tabs answer the arrow keys as tabs do, and a finished sign-in moves the focus to its end", { skip, timeout: 60_000 }, async () => {
  // Optional, and pinned because it is the difference between two buttons that
  // look like tabs and a tab list a keyboard can use: arrows move between the
  // tabs with one tab stop (roving tabindex), and the page's last screen —
  // which every form gives way to — takes the focus instead of leaving it on
  // a disabled button nobody can reach.
  const browser = await launch()
  let page
  try {
    // the sign-in finishes only when the keyboard half of this test is done:
    // a "done" on the first poll ended the page before the tabs could be
    // focused, and the test then failed for the wrong reason (2026-11-28)
    let finishNow = false
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: "scene-1", qrUrl: `data:image/gif;base64,${GIF}` }),
      status: async () => (finishNow ? { state: "done", token: TOKEN, username: "user_1" } : { state: "waiting" }),
      sendCode: async () => {},
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    })
    page = opened.page
    const ui = opened.ui
    const selected = `Array.from(document.querySelectorAll("[role=tab]")).map((t) => t.dataset.tab + ":" + t.getAttribute("aria-selected")).join(",")`
    const tabStops = `Array.from(document.querySelectorAll("[role=tab]")).map((t) => t.dataset.tab + ":" + t.tabIndex).join(",")`

    assert.equal(await ui.eval(selected), "scan:true,sms:false")
    assert.equal(await ui.eval(tabStops), "scan:0,sms:-1", "one tab stop for the pair")
    // the page must have finished its first layout before a programmatic
    // focus lands: a focus before that answers false and the test then blamed
    // the page for a race it did not have (2026-11-28)
    await ui.until(`document.readyState === "complete" && !document.getElementById("tab-scan").hidden`, "the page's first layout")
    assert.equal(await ui.focus("#tab-scan"), true, "the tab takes the focus")
    await ui.key("ArrowRight")
    await ui.until(`document.getElementById("tab-sms").getAttribute("aria-selected") === "true"`, "the arrow's switch")
    assert.equal(await ui.eval(panel), "sms", "the arrow showed the SMS form")
    assert.equal(await ui.eval(focusName), "tab-sms", "the focus followed the arrow")
    assert.equal(await ui.eval(tabStops), "scan:-1,sms:0", "and the tab stop moved with it")
    await ui.key("ArrowLeft")
    await ui.until(`document.getElementById("tab-scan").getAttribute("aria-selected") === "true"`, "the way back")
    assert.equal(await ui.eval(focusName), "tab-scan")

    // the QR sign-in finishes: the end screen takes the focus
    finishNow = true
    await ui.until(`!document.getElementById("done").hidden`, "the success screen")
    assert.equal(await ui.eval(focusName), "done", "the end screen is where the keyboard is left")
  } finally {
    page?.close()
    browser.close()
  }
})

// ---- the same three fixes, read off the page's own script -------------------
//
// A browser is the best witness, and the run above drives one when asked. These
// four checks need nothing but Node: they pin the exact structures the browser
// tests observed, so a machine without a browser still catches a change that
// undoes the fix.

const pageScript = async (options = {}) => {
  const page = await startSignIn({
    sendCode: async () => {},
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    ...options,
  })
  try {
    return await (await fetch(page.url)).text()
  } finally {
    page.close()
  }
}

test("a poll's state is written to its own side, and only the current side is shown", async () => {
  const html = await pageScript()
  // one slot per side, and the screen reads the current one: the QR poll
  // answering while the SMS tab is open cannot overwrite what is being typed
  // (2026-11-27 review)
  assert.match(html, /if \(current === side\) \{/, "a side's state is shown only while that side is current")
  // The rule, not the prose about it: the second assertion here used to match
  // a comment inside the page's script, which travels with the template and
  // therefore survived deleting the code it described (2026-12-15 review).
  assert.match(html, /statusOf\[side\] = \{ text: m, cls: cls \|\| "" \}/, "a side's state is kept in its own slot")
  assert.match(html, /if \(side !== current\) return/, "and a side that is not current writes nothing to the screen")
})

test("a captcha request that never answers is bounded, and a click during it says so", async () => {
  // A connection that neither loads nor errors (a dropped link, a captive
  // portal, a proxy holding the socket) fired neither handler, so the SMS tab —
  // the only way in for an IP-check account — was dead and said nothing
  // (2026-12-13 review, reproduced in a real browser with the request held
  // open). The rule is lifted out of the page's own script and run here, with
  // the page's own constant shortened so the test does not wait 20 s.
  const html = await pageScript()
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? ""
  assert.match(script, /const CAPTCHA_MS = 20000/, "the page carries the bound it promises")
  const at = script.indexOf("const CAPTCHA_MS")
  const end = script.indexOf("\n})", at)
  assert.ok(at >= 0 && end > at, "the loader is in the page")
  const source = script.slice(at, end + 3).replace("const CAPTCHA_MS = 20000", "const CAPTCHA_MS = 60")
  const run = new Function("document", "window", "setTimeout", "clearTimeout", `${source}\nreturn loadCaptcha`)
  // A document whose script never answers: appendChild records the element and
  // fires nothing, which is the case the page could not see.
  const appended = []
  const document = { createElement: () => ({ set onload(_v) {}, set onerror(_v) {}, src: "" }), head: { appendChild: (el) => appended.push(el) } }
  const loadCaptcha = run(document, { initAlicom4: undefined }, setTimeout, clearTimeout)
  const started = Date.now()
  await assert.rejects(loadCaptcha(), /验证码脚本加载超时/, "the wait is bounded and says why")
  assert.ok(Date.now() - started < 5000, "and it does not wait the page's full life for it")
  assert.equal(appended.length, 1, "the script was still asked for")
  // and the click during a load says something instead of returning silently
  assert.match(script, /if \(capLoading\) say\("人机验证正在加载/, "a click during the load is answered in words")
})

test("a widget that never calls back is bounded too", async () => {
  // The 2026-12-13 bound covered the script load only: a widget whose config
  // request neither called the init callback nor fired onError left the await
  // pending, capLoading stayed true, and every click said 人机验证正在加载
  // with no way out but a reload (2026-12-19 review). Run the page's own
  // initCaptcha here with the same constant shortened.
  const html = await pageScript()
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? ""
  const at = script.indexOf("const initCaptcha")
  assert.ok(at >= 0, "the page carries the widget init as its own bounded step")
  const end = script.indexOf("\n})", at)
  assert.ok(end > at, "and the step is a unit the test can lift out")
  const source = script.slice(at, end + 3)
  const run = new Function(
    "window",
    "setTimeout",
    "clearTimeout",
    "js",
    "captchaId",
    "CAPTCHA_MS",
    `let cap = null\n${source}\nreturn { initCaptcha, widget: () => cap }`,
  )
  // A widget that is asked and never answers.
  const silent = run({ initAlicom4: () => {} }, setTimeout, clearTimeout, (v) => JSON.stringify(v), "cid", 60)
  const started = Date.now()
  await assert.rejects(silent.initCaptcha(), /人机验证初始化超时/, "the wait is bounded and says why")
  assert.ok(Date.now() - started < 5000, "and it does not wait the page's full life")
  // A widget that answers resolves, and a late second answer cannot settle it
  // twice.
  const ok = run({ initAlicom4: (cfg, cb) => { cb({ appendTo() {}, onError() {} }); cb({ appendTo() {}, onError() {} }) } }, setTimeout, clearTimeout, (v) => JSON.stringify(v), "cid", 60)
  assert.ok(await ok.initCaptcha(), "a widget that answers is the widget")
  // and a widget that refuses through the config's own onError rejects with
  // that reason instead of waiting out the bound
  const bad = run(
    { initAlicom4: (cfg) => cfg.onError(new Error("captcha refused")) },
    setTimeout,
    clearTimeout,
    (v) => JSON.stringify(v),
    "cid",
    5000,
  )
  await assert.rejects(bad.initCaptcha(), /captcha refused/, "the widget's own error is the rejection")
  // A widget that answers after the bound rejected is a box nobody asked for:
  // appended then, it sat over the retry line while the page believed it had no
  // widget at all, and the next click put a second one under it
  // (2026-12-19 review).
  let appended = 0
  let hidden = 0
  const late = run(
    {
      initAlicom4: (cfg, cb) =>
        setTimeout(() => cb({ appendTo() { appended += 1 }, onError() {}, hideBox() { hidden += 1 } }), 20),
    },
    setTimeout,
    clearTimeout,
    (v) => JSON.stringify(v),
    "cid",
    5,
  )
  await assert.rejects(late.initCaptcha(), /人机验证初始化超时/, "the wait is bounded and says why")
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(appended, 0, "a widget that answers after the bound is not appended")
  assert.equal(hidden, 1, "and the page tells it to go away")
  assert.equal(late.widget(), null, "cap stays the widget the page says it does not have")
})

test("a failed captcha load puts the flag back and frees the button", async () => {
  const html = await pageScript()
  // the catch of the load, not the `let capReady = false` three lines above it:
  // a declaration matching is how a check that stopped asserting anything still
  // reads green
  const catchOf = /catch \(e\) \{\s*cap = null\s*capReady = false\s*if \(el\("send"\)\) el\("send"\)\.disabled = false/.exec(html)
  assert.ok(catchOf, "the failed load puts the flag back and frees the send button")
  assert.match(html, /人机验证加载失败：/, "and the page says what happened")
  assert.match(html, /请重试/, "and that the person can retry")
})

test("the page's own script compiles, whatever the template did to it", async () => {
  // The page is one template literal, so a backslash written for the page is
  // evaluated on the way there: a `\/` in a regex reached the browser as `/`,
  // and the whole script failed to parse — tabs, keyboard and every handler
  // with it, while the Node-side checks stayed green (2026-11-29 review).
  const html = await pageScript()
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? ""
  assert.ok(script.length > 100, "the page carries its script")
  assert.doesNotThrow(() => new Function(script), "the page's script parses")
})

test("only an image is ever put in the code's <img>, whatever the answer calls it", async () => {
  // The vendor's answer names the picture, and `img.src = url` took it as
  // given: a `javascript:` or `file:` answer named something the page would
  // then ask its own origin to load (2026-11-29 review). The rule is an image
  // data url or an https url.
  //
  // This used to assert that the source *contains* `safeQr` and `data:image`,
  // which passed with the function body replaced by `return String(u)` — the
  // check named the guard instead of asking it. The function is lifted out of
  // the page's own script and called here, so what is tested is the rule.
  const html = await pageScript()
  assert.ok(html.includes("const picture = safeQr(got.qr_url)"), "the answer goes through it before it is drawn")
  assert.ok(html.includes("二维码地址不可用"), "an address it will not draw is said, not shown blank")
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? ""
  const at = script.indexOf("const safeQr = ")
  assert.ok(at >= 0, "the page carries the rule")
  // up to the line that closes it: the function is four lines in the page
  const body = script.slice(at, script.indexOf("\n}", at) + 2)
  const safeQr = new Function(`${body}\nreturn safeQr`)()
  for (const good of ["data:image/png;base64,AAAA", "data:image/svg+xml;charset=utf-8,x", "https://mp.weixin.qq.com/qrcode?ticket=a"]) {
    assert.equal(safeQr(good), good, `${good.slice(0, 24)} is an address the page draws`)
  }
  for (const bad of [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "file:///etc/passwd",
    "blob:https://x/y",
    " data:image/png;base64,AAAA",
    "http://mp.weixin.qq.com/qrcode?ticket=a",
    "data:text/html,<script>alert(1)</script>",
    "",
    null,
  ]) {
    assert.equal(safeQr(bad), "", `the page does not draw ${JSON.stringify(bad)}`)
  }
})
test("a QR image that fails to load says how to recover", async () => {
  const html = await pageScript()
  const handler = /img\.onerror = \(\) => \{\s*qrBroken = true\s*guarded\("scan", "二维码加载失败[^"]*", "err"\)/.exec(html)
  assert.ok(handler, "the image's failure is handled and named, rather than left as a blank square")
  // and a code that really loads clears it, so the sentence does not outlive
  // the blank box
  assert.match(html, /img\.onload = \(\) => \{[\s\S]{0,120}?qrBroken = false/, "a loaded code clears the failure")
})

test("the end screens take the focus, and the tabs answer the arrow keys", async () => {
  const html = await pageScript()
  assert.match(html, /<div class="end" id="done" tabindex="-1"/, "the end screen is a focus target")
  assert.match(html, /ArrowRight|ArrowLeft/, "the tabs answer the arrow keys")
  assert.match(html, /tabindex="-1"/, "a roving tabindex keeps one tab in the tab order")
})

test("a poll that dies after the page finished cannot write over 登录成功", async () => {
  // Host-contract review 2026-12-05: say() had a `finished` guard, fail() did
  // not. The host closes the page in `finally` once a sign-in finishes; a QR
  // long-poll still in flight then rejected, lost() called fail(), and the
  // screen the person had just seen as 登录成功 flipped to 登录失败 with
  // 「登录页面已失效，请重新发起登录」 — while the host had saved the token.
  // Reproduced in headless Chrome. The browser case runs above when Chrome is
  // present; this one pins the guard in the page's own script on every runner.
  const html = await pageScript()
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? ""
  assert.match(script, /const fail = \(m\) => \{\s*\n\s*\/\/[\s\S]*?\n\s*if \(finished\) return/, "fail() refuses to write over a finished screen")
  // and there is still exactly one guard: the screen ends once, from done()
  assert.equal((script.match(/const end = \(id\)/g) ?? []).length, 1, "one last screen")
})

test("a fresh code and a cleared veil both drop the click-to-redraw handler", async () => {
  // veil() put a drawQr click handler on the box for the "点击重试" state, and
  // showQr() never took it off: a fresh code drawn afterwards still redrew
  // itself on a click (and a cleared veil left the handler behind) (2026-12-19
  // review). The page script is checked here, so the rule runs on every runner.
  const html = await pageScript()
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? ""
  assert.match(script, /const showQr = \(url\) => \{[\s\S]{0,220}?box\.onclick = null/, "showQr clears the box's click handler")
  assert.match(script, /if \(!text\) \{ box\.className = "qr"; box\.onclick = null; return \}/, "a cleared veil clears it too")
})

test("a failed redraw is held as a failure, with the refresh button usable", async () => {
  // Host-contract review 2026-12-05, reproduced in headless Chrome: with the
  // SMS tab open, a QR scene retired and the automatic redraw failing left
  // 「二维码已过期，正在刷新…」 and a dimmed code on the QR tab, with no
  // clickable way to redraw. The draw failure is that side's last word and
  // parks as a "fail" kind, which leaves the refresh button enabled.
  const html = await pageScript()
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? ""
  assert.match(script, /guarded\("scan", "二维码获取失败：" \+ e\.message, "err", "二维码获取失败，点击重试", "fail"\)/, "the draw failure is terminal for the QR side")
  // the stylesheet is in the same HTML, outside the script
  assert.match(html, /@media \(max-width: 360px\)/, "a phone-sized viewport has its own QR sizing")
  assert.match(html, /\.qr img \{ width: 100%; height: auto; aspect-ratio: 1 \}/, "the code shrinks to fit instead of clipping")
  assert.match(script, /e\.fatal \|\| e\.invalid/, "a refusal of the request itself ends the page; other failures are retried")
  assert.ok(!/e\.status === 400/.test(script), "and a listener 400 on its own is not an end: the wrong code and vendor failures answer 400 too")
})

test("a poll the listener refused as the request's own ends the page; a plain 400 is retried", { skip, timeout: 60_000 }, async () => {
  // The two 400s the listener answers are not the same: a name it will not
  // ask the vendor with is marked `invalid` and ends the page with its
  // sentence, while a vendor failure is a plain 400 the poll retries. A regex
  // over the page script pinned neither (2026-12-22 re-review).
  const browser = await launch()
  let page
  try {
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: "scene-1", qrUrl: `data:image/gif;base64,${GIF}` }),
      status: async () => ({ state: "waiting" }),
      sendCode: async () => {},
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    })
    page = opened.page
    const ui = opened.ui
    await ui.until(`typeof window.box === "object"`, "the widget")
    await ui.until(`${JSON.stringify("请使用微信扫码")} === ${status}`, "the first code on screen", 8000)
    await ui.eval(`(() => {
      window.__calls = []
      const real = window.fetch
      window.fetch = async (url, init) => {
        if (String(url).endsWith("/status")) {
          window.__calls.push(String(url))
          const body = window.__mode === "invalid" ? { error: "缺少 scene", invalid: true } : { error: "状态查询失败" }
          return new Response(JSON.stringify(body), { status: 400, headers: { "Content-Type": "application/json" } })
        }
        return real(url, init)
      }
    })()`)
    await ui.until(`window.__calls.length >= 2`, "the page retried the plain 400", 8000)
    assert.equal(await ui.eval(ended), false, "a 400 the listener did not mark as the request's own is a retry, not an end")
    await ui.eval(`window.__mode = "invalid"`)
    await ui.until(ended, "the sign-in ended on the marked refusal", 8000)
    assert.match(await ui.eval(status), /缺少 scene/, "and shows the listener's sentence")
    assert.deepEqual(ui.errors, [], "the page's script threw")
  } finally {
    page?.close()
    browser.close()
  }
})

test("a code the vendor refused leaves the form to try again", { skip, timeout: 60_000 }, async () => {
  // The listener answers 400 for a wrong SMS code (index.mjs wraps the
  // vendor's refusal in a plain Error), and the first cut of the page's 400
  // rule took that for its own fatal refusal: the first typo ended the screen,
  // hid the form and left the host's wait pending (2026-12-22 re-review).
  const browser = await launch()
  let page
  try {
    let tries = 0
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: "scene-1", qrUrl: `data:image/gif;base64,${GIF}` }),
      status: async () => ({ state: "waiting" }),
      sendCode: async () => {},
      verifyCode: async () => {
        tries += 1
        if (tries === 1) throw new Error("验证码错误")
        return { token: TOKEN, username: "user_1" }
      },
    })
    page = opened.page
    const ui = opened.ui
    await ui.until(`typeof window.box === "object"`, "the widget")
    await ui.click("#tab-sms")
    await ui.until(`window.__inits >= 1`, "the SMS side's own script", 10000)
    await ui.type("#phone", "13800138000")
    await ui.click("#send")
    await ui.eval("window.box.ok()")
    await ui.until(`${JSON.stringify("验证码已发送，请查看短信")} === ${status}`, "the sent line")
    await ui.type("#code", "000000")
    await ui.click("#go")
    await ui.until(`(${status}).includes("验证码错误")`, "the vendor's refusal on the line", 8000)
    assert.equal(await ui.eval(ended), false, "the sign-in is still open")
    assert.equal(await ui.eval(panel), "sms", "and the form is still the panel")
    assert.equal(await ui.eval(`document.getElementById("go").disabled`), false, "the button is usable again")
    // the second try goes through
    await ui.eval(`document.getElementById("code").value = ""`)
    await ui.type("#code", "123456")
    await ui.click("#go")
    await ui.until(ended, "the finished screen", 8000)
    assert.deepEqual(ui.errors, [], "the page's script threw")
  } finally {
    page?.close()
    browser.close()
  }
})

test("a refresh pressed over an open poll waits its turn", { skip, timeout: 60_000 }, async () => {
  // The listener answers one status at a time and refuses the next with 429
  // 「上一次请求尚未完成，请稍候」. Pressing refresh leaves the poll it orphaned
  // open, and the new chain asked anyway — so the code the person had just
  // asked for was reported as failing, on the page's own doing, and the
  // sentence said nothing anyone could act on (2026-12-22 review).
  const browser = await launch()
  let page
  try {
    let held = 0
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: `scene-${Date.now()}`, qrUrl: `data:image/gif;base64,${GIF}` }),
      status: async () => {
        held += 1
        await sleep(1200)
        held -= 1
        return { state: "waiting" }
      },
      sendCode: async () => {},
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    })
    page = opened.page
    const ui = opened.ui
    await ui.until(`typeof window.box === "object"`, "the widget")
    await ui.until(`${JSON.stringify("请使用微信扫码")} === ${status}`, "the first code on screen", 8000)
    // the press has to land while the poll is open on the listener: clicking
    // before the first poll arrived made the press the chain's first request,
    // and the barrier the test is about was never crossed (2026-12-22 re-review)
    for (let i = 0; i < 100 && held < 1; i += 1) await sleep(20)
    assert.ok(held >= 1, "the first poll is open on the listener")
    // a refresh while that poll is still open
    await ui.click("#refresh")
    const lines = []
    for (let i = 0; i < 12; i += 1) {
      await sleep(250)
      lines.push(await ui.eval(status))
    }
    const refused = lines.filter((l) => /尚未完成|状态查询失败/.test(l))
    assert.deepEqual(refused, [], `the page asked over its own open poll: ${lines.join(" | ")}`)
    assert.equal(await ui.eval(ended), false, "and the sign-in is still open")
    assert.ok(held >= 1, "the polls kept running")
    assert.deepEqual(ui.errors, [], "the page's script threw")
  } finally {
    page?.close()
    browser.close()
  }
})

test("a scene too long to be a scene is refused when the code is drawn", async () => {
  // /qr applied no bound while /status did: a vendor answer carrying a scene
  // past SCENE_MAX was drawn, and every poll the page then made was refused,
  // leaving a code on screen that could never be asked about (2026-12-22
  // re-review).
  const listener = await startSignIn({
    qrcode: async () => ({ scene: "s".repeat(SCENE_MAX + 1), qrUrl: `data:image/gif;base64,${GIF}` }),
    status: async () => ({ state: "waiting" }),
    sendCode: async () => {},
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
  })
  try {
    // the listener's own origin header and the URL under its path token: a
    // bare fetch was answered 403 by the origin check before the route ran
    const r = await fetch(new URL("qr", listener.url), {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: new URL(listener.url).origin },
      body: "{}",
    })
    assert.equal(r.status, 502, `a code with no usable name is not drawn: ${r.status}`)
    const said = await r.json().catch(() => ({}))
    assert.match(String(said.error ?? ""), /二维码数据不完整/, `and the sentence says so: ${JSON.stringify(said)}`)
  } finally {
    listener.close()
  }
})

test("a scene too long to be a scene is refused at the route", async () => {
  // The page posts the code's name back on every poll. A listener that carried
  // an unbounded one would hand it to the vendor and take the refusal for the
  // page's own mistake, so the bound is asked at the route as well as at the
  // answer it came from (2026-12-22 review).
  const asked = []
  const listener = await startSignIn({
    qrcode: async () => ({ scene: "scene-1", qrUrl: `data:image/gif;base64,${GIF}` }),
    status: async (scene) => {
      asked.push(scene)
      return { state: "waiting" }
    },
    sendCode: async () => {},
    verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
  })
  // the listener's own origin header and the URL under its path token: the
  // old fetch posted to `${listener.url}/status` (a double slash, 404) without
  // an Origin (403), so the route it names was never reached and the `!r.ok`
  // assertion passed on the listener's own refusal of the request
  // (2026-12-22 re-review)
  const post = (scene) =>
    fetch(new URL("status", listener.url), {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: new URL(listener.url).origin },
      body: JSON.stringify({ scene, tab: "scan" }),
    })
  try {
    // One character past the name's own bound: this is what reaches the
    // route's sceneOf. The first cut posted 20000 characters, past the
    // listener's MAX_BODY (16 KiB), so the body cap answered 413 and the
    // route's own rule was never asked (2026-12-22 re-review).
    const huge = "s".repeat(SCENE_MAX + 1)
    const r = await post(huge)
    assert.equal(r.status, 400, `the name's own bound refuses it: ${r.status}`)
    const said = await r.json().catch(() => ({}))
    assert.match(String(said.error ?? ""), /scene|缺少/, `and says what was wrong: ${JSON.stringify(said)}`)
    assert.equal(said.invalid, true, "the answer is marked as the request's own refusal so the page ends instead of repolling it")
    assert.deepEqual(asked, [], "and it never reached the vendor")
    // past the body cap the listener refuses the body itself, as its own answer
    const tooBig = await post("s".repeat(20000))
    assert.equal(tooBig.status, 413, "a body past MAX_BODY is refused as a body")
    assert.deepEqual(asked, [], "and that never reached the vendor either")
    // the reader on the way in holds the same rule: a scene of that size is no
    // scene at all, so the page is never handed one to post back
    assert.equal(wechatQrOf({ code: 200, data: { scene: huge, qr_url: "https://api.kuaipaper.com/qr.png" } }), null)
  } finally {
    listener.close()
  }
})

test("a code replaced out from under the page ends the sign-in for the host too", { skip, timeout: 60_000 }, async () => {
  // Two drivers on one URL each draw a code, so each one's poll is about a
  // scene the listener has retired — which is what opening the link in a second
  // window does. The page bounds that at four replaces and shows its last
  // screen; the listener heard nothing, so wait() stayed open for the page's
  // whole TTL and magpie reported 「登录已取消」 for a sign-in the person had
  // watched fail (2027-01-01 review, measured here: #bad on screen with
  // state.stage still "waiting" and wait() pending).
  const browser = await launch()
  let page
  try {
    let drawn = 0
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: `scene-${++drawn}`, qrUrl: `data:image/gif;base64,${GIF}` }),
      status: async () => ({ state: "waiting" }),
      sendCode: async () => ({}),
      verifyCode: async () => ({ token: TOKEN, username: "user_1" }),
    })
    page = opened.page
    const ui = opened.ui
    const origin = new URL(page.url).origin
    const churn = setInterval(() => {
      fetch(new URL("qr", page.url), { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: "{}" }).catch(() => {})
    }, 30)
    try {
      await ui.until(`${ended}`, "the page's last screen", 20000)
      const why = await ui.eval(`document.getElementById("bad-why").textContent`)
      assert.match(why, /已被多次替换/, `the page ended on some other road: ${why}`)
      const got = await answerOf(page, 1500)
      assert.notEqual(got, "pending", "the host is told the sign-in ended, not left for the TTL")
      assert.match(String(got?.error ?? ""), /已被多次替换/, `and told what the person read: ${JSON.stringify(got)}`)
    } finally {
      clearInterval(churn)
    }
    assert.deepEqual(ui.errors, [], "the page's script threw")
  } finally {
    page?.close()
    browser.close()
  }
})

test("a code the page will not draw is veiled with its own sentence", { skip, timeout: 60_000 }, async () => {
  // guarded() writes the box's veil only where it parks the answer for the
  // other tab, so on the tab the person is looking at a refused image URL left
  // the box saying 「正在获取二维码…」 with class "qr fresh" — a code still on
  // its way, over a box that will never hold one. That is the blank-box lie
  // img.onerror was written against, on the other road to the same box.
  const browser = await launch()
  let page
  try {
    const opened = await ready(browser, {
      qrcode: async () => ({ scene: "scene-1", qrUrl: "http://127.0.0.1:9/x.png" }),
      status: async () => ({ state: "waiting" }),
    })
    page = opened.page
    const ui = opened.ui
    // Readiness has to be the thing the row is about. `${status}` is non-empty from the
    // opening 「正在获取二维码…」, which the page writes before the awaited /qr answer
    // resolves — so under load this row raced past the veil and read "qr fresh"
    // (2027-01-01 review: failed inside a concurrent full run, 4/4 green alone). Waiting
    // for the refused-address sentence does not weaken it: `guarded` writes that line beside
    // the veil, so reverting the veil call still reddens the box assertions below.
    await ui.until(`${status}.includes("二维码地址不可用")`, "the page noticed the address it will not draw", 10000)
    const box = await ui.eval(`(() => { const b = document.getElementById("qr"); return { cls: b.className, veil: b.querySelector(".veil-text").textContent, again: b.classList.contains("again") } })()`)
    assert.match(box.veil, /二维码地址不可用/, `the box says nothing about the code it will not show: ${JSON.stringify(box)}`)
    assert.ok(box.cls.includes("veil"), `the code's own box is not dimmed: ${box.cls}`)
    assert.ok(box.again, "and the sentence the box gives is the click that redraws it")
    assert.equal(await ui.eval(`!!document.querySelector("#qr img")`), false, "nothing was drawn into it")
  } finally {
    page?.close()
    browser.close()
  }
})

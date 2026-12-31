// The sign-in layer's rules against synthetic vendor answers only: no real
// host, no real login, no check-in. The stubs answer from memory, so a test
// never depends on the vendor's clock or on a token that expires tomorrow.

import assert from "node:assert/strict"
import { test } from "node:test"

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"

// The sweep's audit is a child process: state its budget and then a larger one for the test
// that waits on it, as this repository's rule about children requires (Bun gives a test 5 s and
// Node gives none, so a missing budget kills the child and blames the child).
const AUDIT_MS = 120_000
const AUDIT_TEST_MS = AUDIT_MS + 60_000
// The published package ships no `scripts/`, so the tarball gate — which runs this file inside the
// packed tree — has nothing to audit. The skip is decided when the file loads, and it says why, so
// a skip is never mistaken for coverage (2026-12-31 review: the first cut asserted in the packed
// tree too, and one missing script made the whole release gate inherit a failure).
const SWEEP_SCRIPT = new URL("../scripts/member-sweep.mjs", import.meta.url)
const SWEEP_PRESENT = existsSync(SWEEP_SCRIPT)

import { CodarPlugin } from "../index.mjs"
import { expiredWord, refusalOf, tokenOf, unusableKey } from "../lib/internal.mjs"
import { testables } from "../lib/internal.mjs"

const {
  codeOf,
  errorCodeOf,
  expiresAt,
  login,
  refreshToken,
  retryAfterOf,
  wechatStatusOf,
} = testables

testables.nativeFetch = null
testables.chatFetch = null

// mkToken is shaped like the vendor's JWT; `sig` is a placeholder, since no
// signature is checked here — the claims are all these readers look at.
const mkToken = (claims) => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}.${"A".repeat(43)}`
}
const future = () => Math.floor(Date.now() / 1000) + 86400
const NAMED = mkToken({ username: "alice", exp: future() })
const SUB_ONLY = mkToken({ sub: "alice", exp: future() })

// withFetch routes every request to an in-memory Response. A route may state
// a status and a body; a loopback request (the sign-in page's own origin) is
// handed to the real fetch, and any other request without a route fails the
// test rather than reaching out to a host.
async function withFetch(routes, fn) {
  const real = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    const given = url instanceof Request ? url.url : url
    const u = String(given)
    const parsed = new URL(u)
    if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") return real(url, init)
    const method = String(url instanceof Request ? url.method : init?.method ?? "GET").toUpperCase()
    calls.push({
      url: u,
      method,
      init,
      headers: url instanceof Request ? url.headers : new Headers(init?.headers ?? {}),
    })
    const route = routes[`${method} ${parsed.pathname}`] ?? routes[parsed.pathname]
    assert.ok(route, `unexpected request to ${method} ${u}`)
    if (typeof route === "function") return route(u, init)
    // a route may be a bare body, or {body, status} when the status is the
    // point (a refusal that arrives as HTTP 401 rather than a business code)
    const said = Object.hasOwn(route, "body") ? route.body : route
    return new Response(JSON.stringify(said), { status: route.status ?? 200, headers: { "Content-Type": "application/json" } })
  }
  try {
    return await fn(calls)
  } finally {
    globalThis.fetch = real
  }
}

const loginRoute = (body, status = 200) => ({ "POST /v1/login": { body, status } })
const refreshRoute = (body, status = 200) => ({ "POST /v1/token/refresh": { body, status } })

// --- 1. every entrance that hands a token to the host reads the card's claim

// The IP verification entrance used to be the second row here; it is not a
// token handover any more (nothing spends the temp token), so the name says the
// one road this loop runs (2026-12-23 review).
test("the password login refuses a token without a username claim", async () => {
  for (const entry of [
    ["password", () => login("alice", "pw"), loginRoute({ code: 200, token: SUB_ONLY, username: "alice" })],
  ]) {
    const [name, call, routes] = entry
    await withFetch(routes, async () => {
      await assert.rejects(call(), (e) => /账号名/.test(e.message), `${name}: a sub-only token is not a sign-in`)
    })
    // the name echoed outside the token must not paper over the missing claim
    await withFetch(routes, async () => {
      await assert.rejects(call(), (e) => e.code === "no_username", `${name}: the refusal names the missing claim`)
    })
  }
})

test("a QR success without a username claim is an actionable error, not a done", async () => {
  const got = wechatStatusOf({ code: 200, data: { status: "SUCCESS", token: SUB_ONLY, username: "alice" } })
  assert.equal(got.state, "error")
  assert.match(got.message, /账号名/)
  assert.match(got.message, /重新登录|手机号登录/)
  assert.equal(got.token, undefined)
})

test("refresh refuses a renewed token without a username claim", async () => {
  await withFetch(refreshRoute({ code: 200, token: SUB_ONLY, username: "alice" }), async () => {
    await assert.rejects(refreshToken(NAMED), (e) => /账号名/.test(e.message), "a renewed token the card cannot read is not handed over")
  })
})

// --- 2. a refusal's code and signIn mark must not depend on the wrapper

test("a 401 is expired through every wrapper and every field", async () => {
  const expiredBodies = [
    { code: 401, message: "Token has expired" },
    { code: 200, data: { code: 401, message: "Token has expired" } },
    { code: 200, data: { code: 200, data: { error: { code: 401, message: "Token has expired" } } } },
    { code: 200, error: { code: 401 } },
    { code: 200, detail: { code: 401 } },
  ]
  for (const body of expiredBodies) {
    await withFetch(refreshRoute(body), async () => {
      await assert.rejects(refreshToken(NAMED), (e) => e.signIn === "expired", `${JSON.stringify(body)}: expired`)
    })
    await withFetch(refreshRoute(body, 401), async () => {
      await assert.rejects(refreshToken(NAMED), (e) => e.signIn === "expired", `${JSON.stringify(body)}: HTTP 401`)
    })
  }
})

test("the refusal code is the one read, not an outer 200", async () => {
  await withFetch(refreshRoute({ code: 200, error: { code: 401 } }), async () => {
    await assert.rejects(refreshToken(NAMED), (e) => e.signIn === "expired" && String(e.code) === "401", "error.code 401 is the refusal's code")
  })
  await withFetch(refreshRoute({ code: 200, data: { code: 403, message: "forbidden" } }), async () => {
    await assert.rejects(refreshToken(NAMED), (e) => String(e.code) === "403", "an inner 403 is the refusal's code")
  })
})

test("a 403 is classified by its words, not its number", async () => {
  // The vendor answers a dead sign-in and an account restriction with 403. The
  // same wording as the 401 case ("Token has expired") is still an expiry at
  // this status; a 403 that says only "forbidden" is not one, and a
  // restriction is never one.
  for (const status of [200, 403]) {
    await withFetch(refreshRoute({ code: 403, message: "Token has expired" }, status), async () => {
      await assert.rejects(refreshToken(NAMED), (e) => e.signIn === "expired" && String(e.code) === "403", `an expiry word at HTTP ${status} is an expiry`)
    })
  }
  await withFetch(refreshRoute({ code: 403, message: "forbidden" }, 403), async () => {
    await assert.rejects(refreshToken(NAMED), (e) => e.signIn !== "expired" && String(e.code) === "403", "a bare 403 is not an expired sign-in")
  })
})

test("an account restriction is never marked as an expired sign-in", async () => {
  for (const body of [
    { code: 403, error: { code: "account_restricted" }, message: "账号受限" },
    { code: 200, data: { code: 403, error: { code: "account_restricted" }, message: "账号受限" } },
    { code: 200, data: { code: "account_restricted", message: "账号受限" } },
  ]) {
    await withFetch(refreshRoute(body), async () => {
      // the refusal is named, not merely "not expired": a `no_token` or a
      // transport error would also pass a bare `signIn !== "expired"` check
      // (2026-11-28 review)
      await assert.rejects(
        refreshToken(NAMED),
        (e) => e.signIn === undefined && /^(?:403|account_restricted)$/.test(String(e.code)) && /受限/.test(String(e.message)),
        `${JSON.stringify(body)}: restriction is not expiry`,
      )
    })
    await withFetch(refreshRoute(body, 403), async () => {
      await assert.rejects(
        refreshToken(NAMED),
        (e) => e.signIn === undefined && /^(?:403|account_restricted)$/.test(String(e.code)),
        `${JSON.stringify(body)}: HTTP 403 restriction`,
      )
    })
  }
})

test(
  "one list of expiry words, and the refusal reader reads it",
  {
    timeout: AUDIT_TEST_MS,
    skip: SWEEP_PRESENT
      ? false
      : "the packed package carries no scripts/member-sweep.mjs; the audit guard runs in a checkout",
  },
  async () => {
  // The words that name a dead sign-in lived in six places with five lists:
  // `token_invalid` was in three of them and in none of the others, so a
  // renewal refused with that word was a plain failure on one path and an
  // expiry on another, and the card showed a generic error where a re-login
  // is the fix (2026-12-19 review). One exported list now, and this test
  // holds the refusal reader to it.
  for (const word of ["invalid_token", "token_expired", "token_invalid", "unauthorized"]) {
    assert.ok(expiredWord(word), `${word} is not in the shared list`)
    const refused = refusalOf({ code: 200, error: { code: word } }, 200)
    assert.equal(refused.signIn, "expired", `${word} is not an expiry to the refusal reader`)
  }
  assert.equal(expiredWord("some_other_error"), false, "a word that names no expiry is not one")
  // and the list is spelled once: a second copy is how the drift started. The
  // alternation itself is counted, not a single word, because the words also
  // appear in prose about the defect.
  const source = readFileSync(new URL("../lib/internal.mjs", import.meta.url), "utf8")
  assert.equal((source.match(/invalid_token\|token_expired\|token_invalid\|unauthorized/g) ?? []).length, 1, "the expiry words are spelled in more than one place")
  // …and so is the tense one. "A time the sentence has not reached" is read by two roads: the
  // quota window cuts its gap at these words, the assertion look excuses a verb whose head
  // carries one. A lane read 「配额下周才耗尽」 answered two ways — 下周 was in the window and not
  // in the look — and the lists sit inside larger literals, so nothing but this comparison
  // stops the next word from joining one and not the other. The three sets below are stated
  // out loud: what both roads read, what only the window reads because the words name a later
  // point in *this* sentence (之后/以后) or are the modal characters, and what only the look
  // reads because a past or a possibility is its question, not the window's (2026-12-31 review).
  const window = source.match(/\(\?!\(\?:([^)]*)\)\)\[/)
  const head = source.match(/其他\|别的\|其它\|([^)]*)\)\/\.test\(head\)/)
  assert.ok(window && head, "the tense alternations were not found — they were rewritten, not removed")
  const inWindow = new Set(window[1].split("|"))
  const inHead = new Set(head[1].split("|"))
  const both = ["明天", "明日", "后天", "下周", "下月", "明年", "今后"]
  const windowOnly = ["以后", "之后", "会", "将", "要"]
  const headOnly = ["之前", "以前", "昨天", "昨日", "上次", "曾经", "可能", "或许", "大概", "将要", "即将", "将来", "未来", "稍后", "下个", "下次"]
  for (const w of both) assert.ok(inWindow.has(w) && inHead.has(w), `${w}: one road reads a time the other does not`)
  for (const w of windowOnly) assert.ok(inWindow.has(w) && !inHead.has(w), `${w}: an assertion later in this sentence is not an excuse for the look`)
  for (const w of headOnly) assert.ok(inHead.has(w) && !inWindow.has(w), `${w}: only one road reads this, and the lists above say which`)
  assert.equal([...inWindow].sort().join(), [...both, ...windowOnly].sort().join(), "the window's list gained a word nobody declared")
  assert.equal([...inHead].filter((w) => headOnly.includes(w)).sort().join(), headOnly.slice().sort().join(), "the look's time list lost a declared word")
  const plugin = readFileSync(new URL("../index.mjs", import.meta.url), "utf8")
    // AGENTS.md claims a planted word makes `npm run sweep:members -- --audit` fail. A claim about
    // a tool is worth nothing unless something runs the tool, so the suite runs it: the audit reads
    // the two source files and the declared lists, it does not run the suite, and it finishes in a
    // second or two. The child states its own budget, larger than any limit inside it, as this
    // repository's rule about children requires.
    if (!SWEEP_PRESENT) return
    const child = spawnSync(process.execPath, ["scripts/member-sweep.mjs", "--audit"], {
      cwd: new URL("..", import.meta.url),
      encoding: "utf8",
      timeout: AUDIT_MS,
      env: { ...process.env, CODAR_OFFLINE: "1" },
    })
    assert.equal(
      child.status,
      0,
      `--audit exited ${child.status}:\n${String(child.stdout).slice(-500)}\n${String(child.stderr).slice(-200)}`,
    )
    assert.match(child.stdout, /audit holes 0 over (\d+) parsed groups \((\d+) declared\)/, "it says how much it actually looked at")
    assert.match(child.stdout, /(covered|SKIPPED)/, "and it distinguishes covered groups from structural ones")
    // The driver's own two rules, both measured by a lane rather than asserted in
    // prose (2026-12-31 review).
    //
    // One: a mutation that breaks the syntax has to put the file back. The first
    // version returned from the `node --check` catch before the restore, so the
    // leftover became the next case's baseline and both its RED and its GREEN
    // described a tree the repository does not have.
    const { runCase } = await import("../scripts/member-sweep.mjs")
    const drv = mkdtempSync(join(tmpdir(), "codar-sweep-driver-"))
    try {
      mkdirSync(join(drv, "test"), { recursive: true })
      writeFileSync(join(drv, "test", "plugin.test.mjs"), 'import { test } from "node:test"\ntest("probe", () => {}\n')
      const file = join(drv, "x.mjs")
      const original = "export const re = /(a|b)/\n"
      writeFileSync(file, original)
      const broken = runCase(drv, "x.mjs", (t) => t.replace("re = /(a|b)", "re = //;"), "probe")
      assert.equal(broken.status, "SYNTAX", "a mutation that does not compile is named, not silently skipped")
      assert.equal(readFileSync(file, "utf8"), original, "and the file it mutated came back whole")
      // The property is the file, not the child's verdict: under Bun the child
      // `--test` does not take --test-name-pattern, so the same case reports
      // RED-NOROW there and GREEN here. What both runtimes must show is that the
      // second case did not inherit the first one's mutant — it read a file that
      // compiled, which is what the leftover used to prevent.
      const next = runCase(drv, "x.mjs", (t) => t.replace("(a|b)", "(b)"), "probe")
      assert.notEqual(next.status, "SYNTAX", `the case after a syntax break saw a broken file: ${JSON.stringify(next)}`)
      assert.equal(readFileSync(file, "utf8"), original, "and it too left the file as it found it")
      // Two: an argument the driver does not know is refused, and so is a
      // selection that names nothing. `--auditt` used to run the ordinary sweep,
      // and `--group nope` printed an empty tally with exit 0.
      const stray = spawnSync(process.execPath, ["scripts/member-sweep.mjs", "--auditt"], {
        cwd: new URL("..", import.meta.url),
        encoding: "utf8",
        timeout: AUDIT_MS,
        env: { ...process.env, CODAR_OFFLINE: "1" },
      })
      assert.equal(stray.status, 2, `an unknown sweep flag ran a sweep: ${stray.stdout.slice(0, 200)}`)
      const nothing = spawnSync(process.execPath, ["scripts/member-sweep.mjs", "--group", "no-such-group"], {
        cwd: new URL("..", import.meta.url),
        encoding: "utf8",
        timeout: AUDIT_MS,
        env: { ...process.env, CODAR_OFFLINE: "1" },
      })
      assert.equal(nothing.status, 2, `a group that selects nothing exited ${nothing.status}: ${nothing.stdout.slice(0, 200)}`)
    } finally {
      rmSync(drv, { recursive: true, force: true })
    }
  const pluginCode = plugin.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n")
  assert.equal(/token_expired|invalid_token/.test(pluginCode), false, "index.mjs keeps its own copy of the list")
})

test("the expiry words are classified the same way at every depth", async () => {
  for (const body of [
    { code: 200, error: { code: "token_expired" } },
    { code: 200, data: { code: "invalid_token" } },
    { code: 200, message: "Token has expired" },
  ]) {
    await withFetch(refreshRoute(body), async () => {
      await assert.rejects(refreshToken(NAMED), (e) => e.signIn === "expired", `${JSON.stringify(body)}: expiry`)
    })
  }
})

// --- 3. password IP risk is read before success, and only handed over when
// the same answer actually carries a temp token and an account name.

test("an HTTP 200 ip_verify_required answer is a refusal, never a finished login", { timeout: 45_000 }, async () => {
  // The vendor stops this sign-in until a person passes its SMS check, and the
  // temp token it hands over is for /v1/user/verify_ip alone. Saved as a
  // finished sign-in it fails every request. The check is finished in Codar's
  // own app now: the plugin keeps no handover, because the host does not say
  // which account slot is asking (2026-11-27 review).
  const fresh = mkToken({ username: "alice", exp: future() + 10 })
  const temp = mkToken({ username: "alice", exp: future() })
  const p = await CodarPlugin()
  const password = p.auth.methods.find((m) => m.label === "科搭账号密码登录")
  await withFetch(loginRoute({ code: 200, status: "ip_verify_required", token: temp, username: "alice", phone: "13800138000" }), async () => {
    const out = await password.authorize({ username: "alice", password: "pw" })
    assert.equal(out.type, "failed", "the temp token is not handed to the host")
    assert.match(out.error, /短信安全验证/)
    assert.match(out.error, /科搭 App/, "the fix names where the check is finished")
    assert.equal(out.error.includes("科搭OAuth登录"), false, "no page promises to open the check")
    assert.equal(JSON.stringify(out).includes(temp), false, "the temp token is not in what the card shows")
  })
  // nothing is kept for a later page: the sign-in page is always the tabs
  const ctl = new AbortController()
  const sms = p.auth.methods.find((m) => m.label === "科搭OAuth登录")
  const opened = await sms.authorize({}, { signal: ctl.signal })
  try {
    const html = await (await fetch(opened.url)).text()
    assert.equal(/科搭短信安全验证/.test(html), false, "a handover survived into another sign-in's page")
    assert.match(html, /扫码登录/, "the page is the ordinary two tabs")
  } finally {
    ctl.abort()
  }
})

test("a wrapped 201 ip check is a refusal, and leaves nothing for another page", { timeout: 45_000 }, async () => {
  const temp = mkToken({ username: "alice", exp: future() })
  const good = { code: 200, data: { code: 201, status: "ip_verify_required", username: "alice", phone: "13800138000", token: temp } }
  const p = await CodarPlugin()
  const password = p.auth.methods.find((m) => m.label === "科搭账号密码登录")
  const sms = p.auth.methods.find((m) => m.label === "科搭OAuth登录")
  await withFetch(loginRoute(good), async () => {
    const out = await password.authorize({ username: "alice", password: "pw" })
    assert.equal(out.type, "failed")
    assert.match(out.error, /短信安全验证/)
  })
  // nothing is kept for a later page (the handover is gone: the host does not
  // name the account slot, so the check is finished in Codar's own app)
  const ctl = new AbortController()
  const opened = await sms.authorize({}, { signal: ctl.signal })
  try {
    const html = await (await fetch(opened.url)).text()
    assert.equal(/科搭短信安全验证/.test(html), false, "the wrapped 201 left a handover for another page")
    assert.match(html, /扫码登录/, "the wrapped 201 is a refusal, and the page is the ordinary tabs")
  } finally {
    ctl.abort()
  }

  // A 201 without the fields it promises is a plain failure: it cannot be
  // spent on verify_ip, so promising the OAuth page would send the person to
  // a step that cannot work.
  for (const [label, body] of [
    ["no temp token", { code: 201, status: "ip_verify_required", username: "alice", phone: "13800138000" }],
    ["wrapped, no temp token", { code: 200, data: { code: 201, status: "ip_verify_required", username: "alice", phone: "13800138000" } }],
    ["no name", { code: 201, status: "ip_verify_required", token: temp, phone: "13800138000" }],
  ]) {
    await withFetch(loginRoute(body), async () => {
      const out = await password.authorize({ username: "alice", password: "pw" })
      assert.equal(out.type, "failed")
      assert.doesNotMatch(out.error, /页面会直接打开安全验证|页面会直接打开/, `${label}: no false promise`)
      assert.match(out.error, /安全验证|短信验证|令牌/, `${label}: the error still says what the vendor asked for`)
    })
  }
})

// A synthetic refusal that has a status word but no 201 is still nothing the
// sign-in can finish; only the risk check's own handover fields change what is
// promised to the person.
test("an ip-risk status on a code 200 is refused before success", async () => {
  const temp = mkToken({ username: "alice", exp: future() })
  await withFetch(loginRoute({ code: 200, status: "ip_verify_required", token: temp, username: "alice", phone: "13800138000" }), async () => {
    await assert.rejects(login("alice", "pw"), (e) => Number(e.code) === 201 || /ip_verify/.test(String(e.code)), "the status alone names the check")
  })
})

// The probe the review used: a token that carries only `sub` is accepted by
// nothing that hands it to the host. Driven through index.mjs's password entry
// so a regression in `login`'s own gating is seen where the person would see
// it (the card's "no account name" line), not only in the lower layer.
test("the password entry never hands the host a token the card cannot name", async () => {
  const p = await CodarPlugin()
  const password = p.auth.methods.find((m) => m.label === "科搭账号密码登录")
  await withFetch(loginRoute({ code: 200, token: SUB_ONLY, username: "alice" }), async () => {
    const out = await password.authorize({ username: "alice", password: "pw" })
    assert.equal(out.type, "failed")
    assert.match(out.error, /账号名/)
    assert.match(out.error, /重新登录/, "the error says what to do")
    assert.ok(!JSON.stringify(out).includes(SUB_ONLY), "and does not keep the token in the answer")
  })
})

// A token's exp is a time the host will turn into an ISO string and Go will
// parse back with four year digits. An exp past the calendar (or multiplying
// past MAX_TIME_MS) was passed through: the sign-in result serialised to
// `expires: null`, and `new Date(expires).toISOString()` threw RangeError
// (2026-12-19 review).
test("a token exp the calendar cannot write is read as no expiry, not Infinity", () => {
  assert.equal(expiresAt(mkToken({ username: "alice", exp: 1e308 })), 0)
  assert.equal(expiresAt(mkToken({ username: "alice", exp: 253402300800 })), 0)
  assert.ok(expiresAt(NAMED) > Date.now(), "an ordinary exp is still the time it says")
  // and the sign-in result carries a number the host can write
  assert.equal(Number.isFinite(expiresAt(mkToken({ username: "alice", exp: 1e308 }))), true)
})

// A fractional Retry-After is not a number of seconds under RFC 9110
// (delay-seconds is 1*DIGIT) and the parse that once accepted it read
// "3600.5" as the year 3600; the suite pins the refusal in plugin.test.mjs.
// Here only the boundary: a stated integer still reads, and non-numbers do not.
test("Retry-After reads a whole number of seconds and nothing else", () => {
  assert.equal(retryAfterOf("0.5"), 0)
  assert.equal(retryAfterOf("3600"), 3600)
  assert.equal(retryAfterOf("3600.5"), 0, "RFC 9110 delay-seconds is an integer, and the old Date.parse read it as a year")
  assert.equal(retryAfterOf("0"), 0, "zero is still nothing to wait")
  assert.equal(retryAfterOf("not a date"), 0)
})

const TK = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VybmFtZSI6Im9uZSIsImV4cCI6OTk5OTk5OTk5OX0." + "a".repeat(43)

test("a key spelled with a character reference is not a key to send", () => {
  // One question, one answer: the readers that RECOGNISE a credential decode
  // character references (echoesKey, cutKey, scrubShapes all call `&#101;yeJ…`
  // the key), while the reader that SENDS one used to accept it because only a
  // wholly encoded run was refused. Measured 2027-01-01: loader answered
  // `apiKey` with it and refresh put it in an Authorization header.
  const { echoesIn } = testables
  const enc = "&#101;" + TK.slice(1)
  assert.equal(echoesIn([enc], TK), true, "the recognizing road does not see it either")
  assert.equal(tokenOf({ type: "api", key: enc }), "", "an entity-spelled key was handed out to send")
  assert.equal(unusableKey({ type: "api", key: enc }), true, "and the record said 'no sign-in' rather than 'unreadable'")
  assert.equal(tokenOf({ type: "api", key: TK }), TK, "an ordinary key still sends")
  assert.equal(tokenOf({ type: "api", key: "opaque%20key%20value" }), "opaque%20key%20value", "a percent sign is not an entity")
})
